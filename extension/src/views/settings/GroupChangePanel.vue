<script setup lang="ts">
/**
 * „Gruppe ändern“ on „Zugriff“ (extension spec 16.5; no service group, wizard spec W5): the operator picks an existing
 * group or creates a new one (with members), sees the plan, then the change runs in the order of `changeGroup`.
 *
 * The plan names (1) the rights the new group gets and (2) the only rights the old one loses (the table's, 16.2), (3)
 * deleting the old group, offered only for one the setup created and unticked, and (4) the warnings: for `users` how
 * many people lose access; for `admins` an existing group the operator isn't in. The operator is always a member of
 * the admins group (W11): a new one gets them as a fixed member, an existing one gets them added after they typed the
 * group's name. The operator check runs again before each write step.
 *
 * Group and person names are ChurchTools data, shown as plain text (isolated).
 */
import { computed, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { EXTENSION_KEY } from '../../config';
import { CtForbiddenError, CtHttpError } from '../../ct/errors';
import { ConflictError } from '../../model/errors';
import type { AccessV2 } from '../../model/schemas';
import { loadOperator } from '../../setup/facts';
import {
    changeGroup,
    finishGroupChange,
    GroupChangedElsewhereError,
    GroupChangeError,
    NotOperatorError,
    OAuthClientUnknownError,
    planItems,
    RightsNotEffectiveError,
    type GroupRole,
    type PlanItem,
    type RemainingSteps,
} from '../../setup/group-change';
import Banner from '../../ui/Banner.vue';
import ChoiceCard from '../../ui/ChoiceCard.vue';
import Field from '../../ui/Field.vue';
import PersonPicker, { type PersonOption } from '../../ui/PersonPicker.vue';
import Pill from '../../ui/Pill.vue';
import StatusLine from '../../ui/StatusLine.vue';
import { isolate } from '../../ui/text';
import { useConfirm } from '../../ui/useConfirm';

/** ChurchTools data, so German in both languages (global constraints). */
const DEFAULT_NAMES: Record<GroupRole, string> = { users: 'CtPassStore Nutzer', admins: 'CtPassStore Admins' };

const props = defineProps<{ role: GroupRole; access: AccessV2; oldName: string }>();
/** `cancel`: `stale` when `access` changed already (steps were left), so the page reads again. */
const emit = defineEmits<{ done: []; cancel: [stale: boolean] }>();
const { t } = useI18n();
const services = useServices();
const confirm = useConfirm();

const other = computed<GroupRole>(() => (props.role === 'users' ? 'admins' : 'users'));
const oldGroup = computed(() => props.access.groups[props.role]);

const me = shallowRef<PersonOption | null>(null);
onMounted(async () => {
    try {
        const who = await services.ct.whoami();
        me.value = { id: who.id, name: `${who.firstName} ${who.lastName}`.trim() };
    } catch {
        // Without it nothing can be changed (the button stays disabled).
    }
});

const choice = reactive({
    kind: 'new' as 'new' | 'existing',
    name: DEFAULT_NAMES[props.role],
    idText: '',
    found: null as { id: number; name: string } | 'missing' | 'failed' | null,
    members: [] as PersonOption[],
    picked: null as PersonOption | null,
});

watch(
    () => choice.picked,
    (person) => {
        if (!person) return;
        const operator = props.role === 'admins' && person.id === me.value?.id;
        if (!operator && !choice.members.some((m) => m.id === person.id)) choice.members.push(person);
        choice.picked = null;
    },
);
const removeMember = (id: number): void => {
    choice.members = choice.members.filter((m) => m.id !== id);
};
const searchPersons = (query: string): Promise<PersonOption[]> => services.ct.searchPersons(query);

async function lookup(): Promise<void> {
    const text = choice.idText.trim();
    choice.found = null;
    if (!/^\d+$/.test(text)) return;
    const id = Number(text);
    try {
        const details = await services.ct.groupDetails(id);
        if (choice.idText.trim() === text) choice.found = { id, name: details.name };
    } catch (e) {
        if (choice.idText.trim() !== text) return;
        const unseen = e instanceof CtForbiddenError || (e instanceof CtHttpError && e.status === 404);
        choice.found = unseen ? 'missing' : 'failed';
    }
}
const found = computed(() => (typeof choice.found === 'object' && choice.found !== null && String(choice.found.id) === choice.idText.trim() ? choice.found : null));

/** Why the chosen existing group can't be used, if it can't. */
const refusal = computed<string | null>(() => {
    if (choice.kind !== 'existing' || !found.value) return null;
    if (found.value.id === oldGroup.value.groupId) return t('access.change.same');
    if (found.value.id === props.access.groups[other.value].groupId) return t('access.change.other');
    return null;
});
const newName = computed(() => (choice.kind === 'new' ? choice.name.trim() : (found.value?.name ?? '')));
const valid = computed(() => me.value !== null && (choice.kind === 'new' ? newName.value !== '' : found.value !== null && refusal.value === null));

interface Plan {
    name: string;
    items: PlanItem[];
    /** `users`: people who lose access (`unknown`: couldn't be counted). */
    lose: number | 'unknown' | null;
    /** `admins`, existing group: the operator isn't a member. */
    notMember: boolean;
    /** Security M6: the old group's active members, shown next to the delete offer (`null`: no offer). */
    oldMembers: number | 'unknown' | null;
}
const plan = shallowRef<Plan | null>(null);
const planError = ref(false);
const deleteOld = ref(false);
const running = ref(false);
const error = ref<string | null>(null);
/** `access` holds the new group already; these steps are left (revoke, delete). */
const remaining = shallowRef<RemainingSteps | null>(null);
/** A group this panel created on a failed try: chosen as „existing“ and stored as created by the setup. */
const reused = ref<number | null>(null);

// Another choice makes the plan shown stale.
watch(
    () => [choice.kind, choice.name, choice.idText, choice.members.length],
    () => {
        plan.value = null;
        deleteOld.value = false;
    },
);

const memberIds = async (groupId: number): Promise<number[]> => (await services.ct.groupMembers(groupId)).map((m) => m.id);

async function showPlan(): Promise<void> {
    if (!valid.value || running.value) return;
    planError.value = false;
    error.value = null;
    const existing = choice.kind === 'existing' ? found.value : null;
    let lose: Plan['lose'] = null;
    let notMember = false;
    let oldMembers: Plan['oldMembers'] = null;
    const offerDelete = oldGroup.value.createdBySetup;
    try {
        if (props.role === 'users') {
            try {
                const before = await memberIds(oldGroup.value.groupId);
                if (offerDelete) oldMembers = before.length;
                const after = existing ? await memberIds(existing.id) : choice.members.map((m) => m.id);
                lose = before.filter((id) => !after.includes(id)).length;
            } catch {
                lose = 'unknown';
                if (offerDelete && oldMembers === null) oldMembers = 'unknown';
            }
        } else if (offerDelete) {
            try {
                oldMembers = (await memberIds(oldGroup.value.groupId)).length;
            } catch {
                oldMembers = 'unknown';
            }
        }
        if (props.role === 'admins' && existing) {
            try {
                notMember = !(await memberIds(existing.id)).includes(me.value!.id);
            } catch (e) {
                // Members read their own group (A4): one the operator may not read is one they aren't in.
                if (!(e instanceof CtForbiddenError)) throw e;
                notMember = true;
            }
        }
    } catch {
        planError.value = true;
        return;
    }
    plan.value = { name: newName.value, items: planItems(props.role), lose, notMember, oldMembers };
}

const targetText = (item: PlanItem): string => {
    if (item.on === null) return '';
    if (item.on === 'oauthClient') return t('access.change.oauthClient');
    if (item.on === 'usersGroup') return t('access.change.usersGroup');
    if (item.on === 'allDepartments') return '';
    return item.on.join(', ');
};
const itemText = (item: PlanItem): string => {
    const target = targetText(item);
    const text = target === '' ? item.right : `${item.right} (${target})`;
    return item.holder === props.role ? text : t('access.change.adminsItem', { right: text });
};

function failureText(e: unknown): string {
    const step = e instanceof GroupChangeError ? e.step : 'prepare';
    const cause = e instanceof GroupChangeError ? e.cause : e;
    if (e instanceof GroupChangeError && e.remaining) {
        const left = e.remaining.revoke.length > 0 ? t('access.change.remainingRevoke', { name: isolate(props.oldName) }) : t('access.change.remainingDelete', { name: isolate(props.oldName) });
        return cause instanceof NotOperatorError ? `${t('access.change.notOperator')} ${left}` : left;
    }
    const partial = t('access.change.partial', { step: t(`access.change.steps.${step}`) });
    const nothing = step === 'prepare' || (step === 'group' && cause instanceof NotOperatorError);
    const after = nothing ? t('access.change.nothingWritten') : partial;
    if (cause instanceof NotOperatorError) return `${t('access.change.notOperator')} ${after}`;
    if (cause instanceof GroupChangedElsewhereError || cause instanceof ConflictError) return `${t('access.change.elsewhere')} ${after}`;
    if (cause instanceof OAuthClientUnknownError) return `${t('access.change.oauthUnknown')} ${after}`;
    if (cause instanceof RightsNotEffectiveError) return `${t('access.change.notEffective', { rights: cause.rights.join(', ') })} ${after}`;
    return nothing ? `${t('access.change.failed')} ${after}` : partial;
}

async function run(): Promise<void> {
    const shown = plan.value;
    const operator = me.value;
    if (!shown || !operator || running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (shown.notMember) {
            const answer = await confirm({
                title: t('access.change.confirmTitle'),
                text: t('access.change.confirmText', { name: isolate(shown.name) }),
                confirmLabel: t('access.change.submit'),
                cancelLabel: t('common.cancel'),
                danger: true,
                field: { label: t('access.change.confirmLabel'), type: 'text', mustEqual: shown.name },
            });
            if (!answer.confirmed || plan.value !== shown) return;
        }
        const moduleId = await services.ct.moduleId(EXTENSION_KEY);
        if (moduleId === null) throw new Error('The module is missing');
        const existing = choice.kind === 'existing' ? found.value : null;
        const target = existing
            ? { kind: 'existing' as const, groupId: existing.id, ...(reused.value === existing.id ? { createdBySetup: true } : {}) }
            : { kind: 'new' as const, name: shown.name, members: choice.members.map((m) => m.id) };
        await changeGroup(
            services.ct,
            services.store,
            {
                role: props.role,
                moduleId,
                me: operator.id,
                oldGroup: { ...oldGroup.value },
                target,
                deleteOld: deleteOld.value && oldGroup.value.createdBySetup,
            },
            async () => (await loadOperator(services.ct, operator.id)).operator,
        );
        emit('done');
    } catch (e) {
        error.value = failureText(e);
        if (e instanceof GroupChangeError && e.remaining) {
            remaining.value = e.remaining;
            plan.value = null;
        } else if (e instanceof GroupChangeError && e.createdGroupId !== undefined) {
            // The next try uses the group created now instead of creating a second one.
            reused.value = e.createdGroupId;
            choice.kind = 'existing';
            choice.idText = String(e.createdGroupId);
            choice.found = { id: e.createdGroupId, name: shown.name };
            error.value = `${error.value} ${t('access.change.reused', { name: isolate(shown.name) })}`;
        }
    } finally {
        running.value = false;
    }
}

/** The steps left after a failed revoke or delete, with the operator check before each. */
async function finishLeft(): Promise<void> {
    const left = remaining.value;
    const operator = me.value;
    if (!left || !operator || running.value) return;
    running.value = true;
    error.value = null;
    try {
        await finishGroupChange(services.ct, left, async () => (await loadOperator(services.ct, operator.id)).operator);
        emit('done');
    } catch (e) {
        error.value = failureText(e);
        if (e instanceof GroupChangeError && e.remaining) remaining.value = e.remaining;
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <section
        class="cps-groupchange"
        :class="`cps-groupchange--${role}`"
    >
        <h3>{{ t('access.change.title', { role: t(`access.roles.${role}`) }) }}</h3>
        <div
            v-if="remaining"
            class="cps-form-actions"
        >
            <button
                type="button"
                class="cps-btn cps-btn--primary"
                :disabled="running"
                @click="finishLeft()"
            >
                {{ t('access.change.finish') }}
            </button>
            <button
                type="button"
                class="cps-btn cps-btn--ghost"
                :disabled="running"
                @click="emit('cancel', true)"
            >
                {{ t('common.cancel') }}
            </button>
        </div>
        <template v-else>
            <div class="cps-groupchange__choices">
                <ChoiceCard
                    v-model="choice.kind"
                    value="new"
                    :name="`cps-groupchange-${role}-kind`"
                    :label="t('access.change.new')"
                />
                <ChoiceCard
                    v-model="choice.kind"
                    value="existing"
                    :name="`cps-groupchange-${role}-kind`"
                    :label="t('access.change.existing')"
                />
            </div>
            <template v-if="choice.kind === 'new'">
                <Field
                    :id="`cps-groupchange-${role}-name`"
                    v-slot="{ id, describedby, invalid }"
                    :label="t('access.change.name')"
                    :error="choice.name.trim() === '' ? t('access.change.nameMissing') : undefined"
                >
                    <input
                        :id="id"
                        v-model="choice.name"
                        type="text"
                        autocomplete="off"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                    >
                </Field>
                <h4>{{ t('access.change.members') }}</h4>
                <ul class="cps-groupchange__members">
                    <li v-if="role === 'admins' && me">
                        <bdi>{{ me.name }}</bdi>
                        <Pill kind="neutral">
                            {{ t('access.change.always') }}
                        </Pill>
                    </li>
                    <li
                        v-for="person in choice.members"
                        :key="person.id"
                    >
                        <bdi>{{ person.name }}</bdi>
                        <button
                            type="button"
                            class="cps-btn cps-btn--ghost"
                            @click="removeMember(person.id)"
                        >
                            {{ t('access.change.removeMember', { name: person.name }) }}
                        </button>
                    </li>
                </ul>
                <p
                    v-if="role === 'admins'"
                    class="cps-groupchange__muted"
                >
                    {{ t('access.change.operatorNote') }}
                </p>
                <PersonPicker
                    v-model:selected="choice.picked"
                    :search="searchPersons"
                    :label="t('access.change.addMember')"
                    :empty-text="t('access.change.noHits')"
                    :error-text="t('access.change.lookupFailed')"
                />
            </template>
            <template v-else>
                <Field
                    :id="`cps-groupchange-${role}-id`"
                    v-slot="{ id, describedby, invalid }"
                    :label="t('access.change.groupId')"
                    :help="t('access.change.groupIdHelp')"
                    :error="choice.found === 'missing' ? t('access.change.notFound') : (refusal ?? undefined)"
                >
                    <input
                        :id="id"
                        v-model="choice.idText"
                        type="text"
                        inputmode="numeric"
                        autocomplete="off"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                        @change="lookup()"
                    >
                </Field>
                <p v-if="found">
                    {{ t('access.change.found') }} <bdi>{{ found.name }}</bdi>
                </p>
                <p
                    v-else-if="choice.found === 'failed'"
                    role="alert"
                >
                    {{ t('access.change.lookupFailed') }}
                </p>
            </template>

            <div class="cps-form-actions">
                <button
                    type="button"
                    class="cps-btn cps-btn--ghost"
                    :disabled="!valid || running"
                    @click="showPlan()"
                >
                    {{ t('access.change.showPlan') }}
                </button>
                <button
                    type="button"
                    class="cps-btn cps-btn--ghost"
                    :disabled="running"
                    @click="emit('cancel', false)"
                >
                    {{ t('common.cancel') }}
                </button>
            </div>
        </template>
        <p
            v-if="planError"
            role="alert"
        >
            {{ t('access.change.planFailed') }}
        </p>

        <div
            v-if="plan"
            class="cps-groupchange__plan"
        >
            <div class="cps-groupchange__grant">
                <p>{{ t('access.change.grantTitle', { name: isolate(plan.name) }) }}</p>
                <ul>
                    <li
                        v-for="item in plan.items"
                        :key="`${item.holder}:${item.right}`"
                    >
                        {{ itemText(item) }}
                    </li>
                </ul>
            </div>
            <div class="cps-groupchange__revoke">
                <p>{{ t('access.change.revokeTitle', { name: isolate(oldName) }) }}</p>
                <ul>
                    <li
                        v-for="item in plan.items"
                        :key="`${item.holder}:${item.right}`"
                    >
                        {{ itemText(item) }}
                    </li>
                </ul>
            </div>
            <label
                v-if="oldGroup.createdBySetup"
                class="cps-groupchange__delete"
            >
                <input
                    v-model="deleteOld"
                    type="checkbox"
                >
                <span>
                    {{ t('access.change.deleteOld', { name: isolate(oldName) }) }}
                    <template v-if="plan.oldMembers === 'unknown'">{{ t('access.change.oldMembersUnknown') }}</template>
                    <template v-else-if="plan.oldMembers !== null">{{ t('access.change.oldMembers', { n: plan.oldMembers }, plan.oldMembers) }}</template>
                </span>
            </label>
            <Banner
                v-if="plan.notMember || (plan.lose !== null && plan.lose !== 0)"
                kind="warning"
                class="cps-groupchange__warning"
            >
                <p v-if="plan.notMember">
                    {{ t('access.change.notMember') }}
                </p>
                <p v-if="plan.lose === 'unknown'">
                    {{ t('access.change.loseUnknown') }}
                </p>
                <p v-else-if="typeof plan.lose === 'number'">
                    {{ t('access.change.loseAccess', { n: plan.lose }, plan.lose) }}
                </p>
            </Banner>
            <div class="cps-form-actions">
                <button
                    type="button"
                    class="cps-btn cps-btn--danger"
                    :disabled="running"
                    @click="run()"
                >
                    {{ t('access.change.submit') }}
                </button>
            </div>
        </div>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('access.change.working')"
        />
        <p
            v-if="error"
            class="cps-groupchange__error"
            role="alert"
        >
            {{ error }}
        </p>
    </section>
</template>

<style scoped>
.cps-groupchange {
    display: flex;
    flex-direction: column;
    gap: var(--cps-space-2);
    margin-top: var(--cps-space-2);
    padding-top: var(--cps-space-3);
    border-top: 1px solid var(--cps-divider);
}
.cps-groupchange h3,
.cps-groupchange h4,
.cps-groupchange p {
    margin: 0;
}
.cps-groupchange h3 {
    font-size: var(--cps-size);
    font-weight: var(--cps-weight-strong);
}
.cps-groupchange h4 {
    font-size: var(--cps-size-sm);
    font-weight: var(--cps-weight-strong);
}
.cps-groupchange__choices {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cps-space-2);
}
.cps-groupchange__members {
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-groupchange__members li {
    display: flex;
    align-items: center;
    gap: var(--cps-space-2);
}
.cps-groupchange__plan {
    display: flex;
    flex-direction: column;
    gap: var(--cps-space-2);
}
.cps-groupchange__plan ul {
    margin: 0;
    padding-left: var(--cps-space-4);
}
.cps-groupchange__delete {
    display: flex;
    gap: var(--cps-space-2);
    align-items: flex-start;
}
.cps-groupchange__muted {
    color: var(--cps-text-muted);
    font-size: var(--cps-size-sm);
}
.cps-groupchange__error {
    padding-left: var(--cps-space-2);
    border-left: 3px solid var(--cps-danger);
}
</style>
