<script setup lang="ts">
/**
 * Step 5 „Gruppen“ (wizard spec 5, extension spec 16.5 with "no old group"): for `users` and `admins` a new group or an
 * existing one, then their rights with one `bulk` per group, read back, then `access` (ruling W18: right away, so a
 * reload never loses the group IDs). Order: grant → read back → `access`.
 *
 * - Resuming: a group stored in `access` that ChurchTools still has is kept; one created earlier in this session is
 *   reused by its name (`findCreated`); only what is missing is created.
 * - The operator is always a member of the admin group and can't be removed here (W11): a new group gets them, an
 *   existing one too if they aren't in it yet.
 * - The login right (U3, A1) needs the OAuth client of step 7 and is granted there.
 * - `bulk` answers 204 for IDs it ignores, so only the read-back (`loadRightsInput`, `checkRights`) proves the grant.
 *
 * Group names are ChurchTools data, shown as plain text. More members are added in ChurchTools afterwards.
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { CtForbiddenError, CtHttpError } from '../../ct/errors';
import type { AccessV2 } from '../../model/schemas';
import Banner from '../../ui/Banner.vue';
import ChoiceCard from '../../ui/ChoiceCard.vue';
import Field from '../../ui/Field.vue';
import Pill from '../../ui/Pill.vue';
import StatusLine from '../../ui/StatusLine.vue';
import { checkRights, loadRightsInput } from '../check-rights';
import type { SetupContext } from '../facts';
import type { SetupFacts } from '../plan';
import { ensureGroup, GroupWithoutRolesError } from '../provision/groups';
import { withRightsRetry } from '../provision/retry';
import { CATEGORY_NAMES, changesFor, type CategoryName, type RightIds } from '../rights';
import { findCreated, type CreatedObject, type SetupSession } from '../session';

type Role = 'users' | 'admins';
const ROLES: readonly Role[] = ['users', 'admins'];
/** ChurchTools data, so German in both languages (global constraints). */
const DEFAULT_NAMES: Record<Role, string> = { users: 'CtPassStore Nutzer', admins: 'CtPassStore Admins' };

const props = defineProps<{ facts: SetupFacts; context: SetupContext; session: SetupSession; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ created: [object: CreatedObject]; done: [] }>();
const { t } = useI18n();
const services = useServices();

interface Choice {
    kind: 'new' | 'existing';
    name: string;
    /** The typed ID of an existing group, and what ChurchTools said about it. */
    idText: string;
    found: { id: number; name: string } | 'missing' | null;
}
const choices = reactive<Record<Role, Choice>>({
    users: { kind: 'new', name: DEFAULT_NAMES.users, idText: '', found: null },
    admins: { kind: 'new', name: DEFAULT_NAMES.admins, idText: '', found: null },
});

/** The groups stored in `access` that ChurchTools still has: kept as they are. */
const kept = computed<Partial<Record<Role, { groupId: number; createdBySetup: boolean }>>>(() => {
    const groups = props.facts.access?.groups;
    const out: Partial<Record<Role, { groupId: number; createdBySetup: boolean }>> = {};
    for (const role of ROLES) {
        const stored = groups?.[role];
        if (stored && props.facts.existingGroupIds.includes(stored.groupId)) out[role] = { groupId: stored.groupId, createdBySetup: stored.createdBySetup };
    }
    return out;
});
const keptNames = reactive<Partial<Record<Role, string>>>({});

onMounted(async () => {
    for (const role of ROLES) {
        const stored = kept.value[role];
        if (!stored) continue;
        try {
            keptNames[role] = (await services.ct.groupDetails(stored.groupId)).name;
        } catch {
            // The ID is shown anyway.
        }
    }
});

async function lookup(role: Role): Promise<void> {
    const choice = choices[role];
    const text = choice.idText.trim();
    choice.found = null;
    if (!/^\d+$/.test(text)) return;
    const id = Number(text);
    try {
        const details = await services.ct.groupDetails(id);
        if (choice.idText.trim() === text) choice.found = { id, name: details.name };
    } catch {
        if (choice.idText.trim() === text) choice.found = 'missing';
    }
}

const nameOf = (role: Role): string => {
    const stored = kept.value[role];
    if (stored) return keptNames[role] ?? String(stored.groupId);
    const choice = choices[role];
    return choice.kind === 'new' ? choice.name.trim() : typeof choice.found === 'object' && choice.found ? choice.found.name : '';
};

/** What each role will use, for the checks before anything is written. */
const target = (role: Role): string | null => {
    if (kept.value[role]) return `id:${kept.value[role]!.groupId}`;
    const choice = choices[role];
    if (choice.kind === 'new') return choice.name.trim() === '' ? null : `name:${choice.name.trim()}`;
    return typeof choice.found === 'object' && choice.found !== null && String(choice.found.id) === choice.idText.trim() ? `id:${choice.found.id}` : null;
};
const sameGroup = computed(() => target('users') !== null && target('users') === target('admins'));
const valid = computed(() => ROLES.every((role) => target(role) !== null) && !sameGroup.value);

const running = ref(false);
const error = ref<string | null>(null);

class RightsNotEffectiveError extends Error {
    readonly group: string;
    readonly rights: string[];
    constructor(group: string, rights: string[]) {
        super(`The rights of a group are not effective: ${rights.join(', ')}`);
        this.group = group;
        this.rights = rights;
    }
}

/** The group a role uses: kept, existing, created earlier in this session, or new (noted as soon as it exists). */
async function resolve(role: Role, members: number[]): Promise<{ groupId: number; createdBySetup: boolean; roleIds: number[] }> {
    const { ct } = services;
    const stored = kept.value[role];
    if (stored) return { ...(await ensureGroup(ct, { kind: 'existing', groupId: stored.groupId }, [])), createdBySetup: stored.createdBySetup };
    const choice = choices[role];
    if (choice.kind === 'existing' && typeof choice.found === 'object' && choice.found !== null) return ensureGroup(ct, { kind: 'existing', groupId: choice.found.id }, []);
    const name = choice.name.trim();
    const before = findCreated(props.session, 'group', name);
    if (before) return { ...(await ensureGroup(ct, { kind: 'existing', groupId: Number(before.id) }, [])), createdBySetup: true };
    return ensureGroup(ct, { kind: 'new', name }, members, (groupId) => emit('created', { type: 'group', name, id: groupId }));
}

/** W11: the operator in the admin group, with the group type's default role if they aren't a member yet. */
async function keepOperator(groupId: number): Promise<void> {
    const { ct } = services;
    const me = props.context.me.id;
    if ((await ct.groupMembers(groupId)).some((m) => m.id === me)) return;
    const details = await ct.groupDetails(groupId);
    await ct.addMember(groupId, me, await ct.defaultRole(details.groupTypeId ?? 2));
}

async function grant(role: Role, roleIds: number[], ids: RightIds): Promise<void> {
    const changes = role === 'users' ? changesFor('users', { kind: 'group', roleIds }, ids, { without: 'oauthClient' }) : changesFor('admins', { kind: 'group', roleIds }, ids, { without: 'oauthClient' });
    await withRightsRetry(() => services.ct.applyPermissions(changes));
}

/** The read-back: a right of the table missing on a role, a group gone or inactive, or roles that can't be read. */
async function readBack(ids: RightIds, groups: AccessV2['groups']): Promise<void> {
    const findings = checkRights(await loadRightsInput(services.ct, ids, { schema: 2, revision: 1, groups, machineClients: [] }));
    for (const role of ROLES) {
        const bad = findings.filter(
            (f) => f.holder === role && ((f.level === 'fail' && (f.rule === 1 || f.rule === 5)) || f.detail === 'rightsCheck.unverifiedRoles'),
        );
        if (bad.length > 0) throw new RightsNotEffectiveError(nameOf(role), [...new Set(bad.map((f) => f.right || f.detail))]);
    }
}

async function saveAccess(groups: AccessV2['groups']): Promise<void> {
    const { store } = services;
    const read = await store.readAccess();
    if (read.state === 'missing') await store.saveAccess({ schema: 2, revision: 1, groups, machineClients: [] }, 0);
    else if (read.state === 'ok') await store.saveAccess({ ...read.value, groups }, read.value.revision);
    else throw new Error(`access can't be written: ${read.state}`);
}

async function run(): Promise<void> {
    if (running.value || !valid.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const { ct } = services;
        const listed = await ct.categories(props.context.moduleId);
        const categories = {} as Record<CategoryName, number>;
        for (const name of CATEGORY_NAMES) {
            const id = listed.find((c) => c.name === name)?.id;
            if (id === undefined) throw new Error(`Category ${name} is missing`);
            categories[name] = id;
        }
        const ids: RightIds = { catalog: await ct.permissionDefinitions(), categories, departmentIds: [] };

        const users = await resolve('users', []);
        await grant('users', users.roleIds, ids);
        ids.usersGroupId = users.groupId;
        const admins = await resolve('admins', [props.context.me.id]);
        await keepOperator(admins.groupId);
        await grant('admins', admins.roleIds, ids);

        const groups = {
            users: { groupId: users.groupId, createdBySetup: users.createdBySetup },
            admins: { groupId: admins.groupId, createdBySetup: admins.createdBySetup },
        };
        await readBack(ids, groups);
        await saveAccess(groups);
        emit('done');
    } catch (e) {
        if (e instanceof RightsNotEffectiveError) error.value = t('setup.groups.notEffective', { group: e.group, rights: e.rights.join(', ') });
        else if (e instanceof GroupWithoutRolesError) error.value = t('setup.groups.withoutRoles');
        else if (e instanceof CtHttpError && e.status === 404) error.value = t('setup.groups.gone');
        else if (e instanceof CtForbiddenError) error.value = t('setup.forbidden');
        else error.value = t('setup.failed');
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <p>{{ t('setup.groups.intro') }}</p>
    <section
        v-for="role in ROLES"
        :key="role"
        class="cps-setup__group"
        :class="`cps-setup__group--${role}`"
    >
        <h3>{{ t(`setup.groups.${role}`) }}</h3>
        <p class="cps-setup__muted">
            {{ t(`setup.groups.${role}Help`) }}
        </p>
        <p v-if="kept[role]">
            {{ t('setup.groups.kept', { id: kept[role]!.groupId }) }} <bdi>{{ keptNames[role] ?? '' }}</bdi>
        </p>
        <template v-else>
            <div class="cps-setup__choices">
                <ChoiceCard
                    v-model="choices[role].kind"
                    value="new"
                    :name="`cps-setup-${role}-kind`"
                    :label="t('setup.groups.new')"
                />
                <ChoiceCard
                    v-model="choices[role].kind"
                    value="existing"
                    :name="`cps-setup-${role}-kind`"
                    :label="t('setup.groups.existing')"
                />
            </div>
            <Field
                v-if="choices[role].kind === 'new'"
                :id="`cps-setup-${role}-name`"
                v-slot="{ id, describedby, invalid }"
                :label="t('setup.groups.name')"
                :error="choices[role].name.trim() === '' ? t('setup.groups.nameMissing') : undefined"
            >
                <input
                    :id="id"
                    v-model="choices[role].name"
                    type="text"
                    autocomplete="off"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
            </Field>
            <template v-else>
                <Field
                    :id="`cps-setup-${role}-id`"
                    v-slot="{ id, describedby, invalid }"
                    :label="t('setup.groups.groupId')"
                    :help="t('setup.groups.groupIdHelp')"
                    :error="choices[role].found === 'missing' ? t('setup.groups.notFound') : undefined"
                >
                    <input
                        :id="id"
                        v-model="choices[role].idText"
                        type="text"
                        inputmode="numeric"
                        autocomplete="off"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                        @change="lookup(role)"
                    >
                </Field>
                <p v-if="typeof choices[role].found === 'object' && choices[role].found">
                    {{ t('setup.groups.found') }} <bdi>{{ choices[role].found.name }}</bdi>
                </p>
            </template>
        </template>
        <template v-if="role === 'admins'">
            <h4>{{ t('setup.groups.members') }}</h4>
            <ul class="cps-setup__members">
                <li>
                    <bdi>{{ context.me.name }}</bdi>
                    <Pill kind="neutral">
                        {{ t('setup.groups.always') }}
                    </Pill>
                </li>
            </ul>
            <p class="cps-setup__muted">
                {{ t('setup.groups.operatorNote') }}
            </p>
        </template>
    </section>
    <p class="cps-setup__muted">
        {{ t('setup.groups.moreMembers') }}
    </p>
    <Banner
        v-if="sameGroup"
        kind="warning"
    >
        <p>{{ t('setup.groups.same') }}</p>
    </Banner>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.groups.working')"
    />
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <div class="cps-form-actions">
        <button
            type="button"
            class="cps-btn cps-btn--primary"
            :disabled="running || !valid"
            @click="run"
        >
            {{ t('setup.groups.submit') }}
        </button>
    </div>
</template>

<style scoped>
.cps-setup__group {
    display: flex;
    flex-direction: column;
    gap: var(--cps-space-2);
}
.cps-setup__group h3,
.cps-setup__group h4,
.cps-setup__group p {
    margin: 0;
}
.cps-setup__group h3 {
    font-size: var(--cps-size);
    font-weight: var(--cps-weight-strong);
}
.cps-setup__group h4 {
    font-size: var(--cps-size-sm);
    font-weight: var(--cps-weight-strong);
}
.cps-setup__choices {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cps-space-2);
}
.cps-setup__members {
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-setup__members li {
    display: flex;
    align-items: center;
    gap: var(--cps-space-2);
}
.cps-setup__muted {
    color: var(--cps-text-muted);
}
</style>
