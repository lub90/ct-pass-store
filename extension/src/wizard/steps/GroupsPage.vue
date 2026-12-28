<script setup lang="ts">
/**
 * Step 5 „Gruppen“ (wizard spec 5, extension spec 16.5 with "no old group"): for `users` and `admins` a new group or an
 * existing one, and the people to add. Order (wizard spec 5 step 5):
 * 1. both groups resolved (kept, existing, reused or created, empty at first),
 * 2. `access` written with both, so a reload never creates a group twice,
 * 3. members added (picked people; the operator in the admin group, W11),
 * 4. rights granted with one `bulk` per group, then read back (with the waits for ChurchTools' rights cache).
 * The planner counts stored groups as done only once their rights read back (`groupRightsOk`), so a failed grant
 * brings this page back with the stored groups kept, and the grant is repeated on them.
 *
 * - Resuming: a group stored in `access` that ChurchTools still has is kept; one created earlier in this session is
 *   reused by its name (`findCreated`); only what is missing is created.
 * - Members are added with the group type's default role (without a role even members can't read the group); people
 *   who are members already stay as they are.
 * - The login right (U3, A1) needs the OAuth client of step 7 and is granted there.
 *
 * Group and person names are ChurchTools data, shown as plain text.
 *
 * `prefillAdmins` start as the admin group's people to add; `adminsNote`, when not empty, is shown in the admins block
 * (the migration's support: the outdated installation's admins who still exist, and those ChurchTools no longer has).
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { CtForbiddenError, CtHttpError } from 'ct-utils';
import type { AccessV2 } from '../../model/schemas';
import { Banner, ChoiceCard, Field, PersonPicker, type PersonOption, Pill, StatusLine } from 'ct-extension-utils';
import { readBackGroups, type SetupContext } from '@/setup/facts';
import type { SetupFacts } from '@/setup/plan';
import { ensureGroup, GroupWithoutRolesError, TEAM_GROUP_TYPE } from '@/setup/provision/groups';
import { withRightsRetry } from '@/setup/provision/retry';
import { CATEGORY_NAMES, changesFor, type CategoryName, type RightIds } from '@/setup/rights';
import { findCreated, type CreatedObject, type SetupSession } from '@/setup/session';
import { failureText, unusable } from '@/wizard/failure';

type Role = 'users' | 'admins';
const ROLES: readonly Role[] = ['users', 'admins'];
/** ChurchTools data, so German in both languages (global constraints). */
const DEFAULT_NAMES: Record<Role, string> = { users: 'CtPassStore Nutzer', admins: 'CtPassStore Admins' };

const props = defineProps<{
    facts: SetupFacts;
    context: SetupContext;
    session: SetupSession;
    recheck: () => Promise<boolean>;
    prefillAdmins?: PersonOption[];
    adminsNote?: string;
}>();
const emit = defineEmits<{ created: [object: CreatedObject]; done: [] }>();
const { t } = useI18n();
const services = useServices();

interface Choice {
    kind: 'new' | 'existing';
    name: string;
    /** The typed ID of an existing group, and what ChurchTools said about it (`failed`: it couldn't be asked). */
    idText: string;
    found: { id: number; name: string } | 'missing' | 'failed' | null;
    /** The people to add (the operator in the admin group is added anyway and not listed here). */
    members: PersonOption[];
    /** The picker's current selection; moved into `members` at once. */
    picked: PersonOption | null;
}
const newChoice = (role: Role): Choice => ({ kind: 'new', name: DEFAULT_NAMES[role], idText: '', found: null, members: [], picked: null });
const choices = reactive<Record<Role, Choice>>({ users: newChoice('users'), admins: newChoice('admins') });
// The operator is in the admin group anyway (W11) and not listed.
choices.admins.members = (props.prefillAdmins ?? []).filter((person, i, all) => person.id !== props.context.me.id && all.findIndex((p) => p.id === person.id) === i);

for (const role of ROLES) {
    watch(
        () => choices[role].picked,
        (person) => {
            if (!person) return;
            const choice = choices[role];
            const operator = role === 'admins' && person.id === props.context.me.id;
            if (!operator && !choice.members.some((m) => m.id === person.id)) choice.members.push(person);
            choice.picked = null;
        },
    );
}
const removeMember = (role: Role, id: number): void => {
    choices[role].members = choices[role].members.filter((m) => m.id !== id);
};
/** Texts of the last failed lookup per role and of the last failed person search. */
const lookupFailed = reactive<Partial<Record<Role, string>>>({});
const searchFailed = ref('');
async function searchPersons(query: string): Promise<PersonOption[]> {
    try {
        return await services.ct.searchPersons(query);
    } catch (e) {
        searchFailed.value = failureText(t, e);
        throw e;
    }
}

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
    } catch (e) {
        if (choice.idText.trim() !== text) return;
        const unseen = e instanceof CtForbiddenError || (e instanceof CtHttpError && e.status === 404);
        if (!unseen) lookupFailed[role] = failureText(t, e);
        choice.found = unseen ? 'missing' : 'failed';
    }
}
const foundGroup = (choice: Choice): { id: number; name: string } | null => (typeof choice.found === 'object' && choice.found !== null ? choice.found : null);

const nameOf = (role: Role): string => {
    const stored = kept.value[role];
    if (stored) return keptNames[role] ?? String(stored.groupId);
    const choice = choices[role];
    return choice.kind === 'new' ? choice.name.trim() : (foundGroup(choice)?.name ?? '');
};

/** What each role will use, for the checks before anything is written. */
const target = (role: Role): string | null => {
    if (kept.value[role]) return `id:${kept.value[role]!.groupId}`;
    const choice = choices[role];
    if (choice.kind === 'new') return choice.name.trim() === '' ? null : `name:${choice.name.trim()}`;
    const found = foundGroup(choice);
    return found !== null && String(found.id) === choice.idText.trim() ? `id:${found.id}` : null;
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

interface Resolved {
    groupId: number;
    createdBySetup: boolean;
    roleIds: number[];
    /** Created just now: empty, of the team type. */
    fresh: boolean;
}

/** The group a role uses: kept, existing, created earlier in this session, or new and empty (noted as soon as it exists). */
async function resolve(role: Role): Promise<Resolved> {
    const { ct } = services;
    const existing = async (groupId: number, createdBySetup: boolean): Promise<Resolved> => ({
        ...(await ensureGroup(ct, { kind: 'existing', groupId }, [])),
        createdBySetup,
        fresh: false,
    });
    const stored = kept.value[role];
    if (stored) return existing(stored.groupId, stored.createdBySetup);
    const choice = choices[role];
    const found = foundGroup(choice);
    if (choice.kind === 'existing' && found) return existing(found.id, false);
    const name = choice.name.trim();
    const before = findCreated(props.session, 'group', name);
    if (before) return existing(Number(before.id), true);
    const created = await ensureGroup(ct, { kind: 'new', name }, [], (groupId) => emit('created', { type: 'group', name, id: groupId }));
    return { ...created, fresh: true };
}

/** Adds the people who aren't active members yet, with the group type's default role; members stay as they are. */
async function addMembers(group: Resolved, people: number[]): Promise<void> {
    const { ct } = services;
    if (people.length === 0) return;
    // Reading the members of an existing group needs membership or „view group“ (a super admin alone may lack it).
    const present = group.fresh ? [] : (await ct.groupMembers(group.groupId)).map((m) => m.id);
    const missing = [...new Set(people)].filter((id) => !present.includes(id));
    if (missing.length === 0) return;
    const type = group.fresh ? TEAM_GROUP_TYPE : (await ct.groupDetails(group.groupId)).groupTypeId;
    if (type === undefined) throw new Error(`The type of group ${group.groupId} is unknown`);
    const roleId = await ct.defaultRole(type);
    for (const personId of missing) await ct.addMember(group.groupId, personId, roleId);
}

async function grant(role: Role, roleIds: number[], ids: RightIds): Promise<void> {
    const changes = role === 'users' ? changesFor('users', { kind: 'group', roleIds }, ids, { without: 'oauthClient' }) : changesFor('admins', { kind: 'group', roleIds }, ids, { without: 'oauthClient' });
    await withRightsRetry(() => services.ct.applyPermissions(changes));
}

/** The read-back, repeated with the waits of ChurchTools' rights cache (`withRightsRetry`) before it fails. */
async function readBack(ids: RightIds, groups: AccessV2['groups']): Promise<void> {
    await withRightsRetry(
        async () => {
            const [problem] = await readBackGroups(services.ct, ids, groups);
            if (problem) throw new RightsNotEffectiveError(nameOf(problem.role), problem.rights);
        },
        undefined,
        (e) => e instanceof RightsNotEffectiveError,
    );
}

async function saveAccess(groups: AccessV2['groups']): Promise<void> {
    const { store } = services;
    const read = await store.readAccess();
    if (read.state === 'missing') await store.saveAccess({ schema: 2, revision: 1, groups, machineClients: [] }, 0);
    else if (read.state === 'ok') {
        const same = ROLES.every((role) => read.value.groups[role].groupId === groups[role].groupId && read.value.groups[role].createdBySetup === groups[role].createdBySetup);
        if (!same) await store.saveAccess({ ...read.value, groups }, read.value.revision);
    } else throw unusable('access', read.state);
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

        const users = await resolve('users');
        const admins = await resolve('admins');
        const groups = {
            users: { groupId: users.groupId, createdBySetup: users.createdBySetup },
            admins: { groupId: admins.groupId, createdBySetup: admins.createdBySetup },
        };
        await saveAccess(groups);

        await addMembers(users, choices.users.members.map((m) => m.id));
        await addMembers(admins, [props.context.me.id, ...choices.admins.members.map((m) => m.id)]);
        await grant('users', users.roleIds, ids);
        ids.usersGroupId = users.groupId;
        await grant('admins', admins.roleIds, ids);
        await readBack(ids, groups);
        emit('done');
    } catch (e) {
        if (e instanceof RightsNotEffectiveError) error.value = t('setup.groups.notEffective', { group: e.group, rights: e.rights.join(', ') });
        else if (e instanceof GroupWithoutRolesError) error.value = t('setup.groups.withoutRoles');
        else if (e instanceof CtHttpError && e.status === 404) error.value = t('setup.groups.gone');
        else error.value = failureText(t, e);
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
                <p v-if="foundGroup(choices[role])">
                    {{ t('setup.groups.found') }} <bdi>{{ foundGroup(choices[role])!.name }}</bdi>
                </p>
                <p
                    v-else-if="choices[role].found === 'failed'"
                    role="alert"
                >
                    {{ lookupFailed[role] }}
                </p>
            </template>
        </template>
        <h4>{{ t('setup.groups.members') }}</h4>
        <ul class="cps-setup__members">
            <li v-if="role === 'admins'">
                <bdi>{{ context.me.name }}</bdi>
                <Pill kind="neutral">
                    {{ t('setup.groups.always') }}
                </Pill>
            </li>
            <li
                v-for="person in choices[role].members"
                :key="person.id"
            >
                <bdi>{{ person.name }}</bdi>
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    @click="removeMember(role, person.id)"
                >
                    {{ t('setup.groups.remove', { name: person.name }) }}
                </button>
            </li>
        </ul>
        <p
            v-if="role === 'admins'"
            class="cps-setup__muted"
        >
            {{ t('setup.groups.operatorNote') }}
        </p>
        <p
            v-if="role === 'admins' && adminsNote"
            class="cps-setup__missing-admins"
        >
            {{ adminsNote }}
        </p>
        <PersonPicker
            v-model:selected="choices[role].picked"
            :search="searchPersons"
            :label="t('setup.groups.addMember')"
            :empty-text="t('setup.groups.noHits')"
            :error-text="searchFailed"
        />
    </section>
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
    <div class="ceu-form-actions">
        <button
            type="button"
            class="ceu-btn ceu-btn--primary"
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
    gap: var(--ceu-space-2);
}
.cps-setup__group h3,
.cps-setup__group h4,
.cps-setup__group p {
    margin: 0;
}
.cps-setup__group h3 {
    font-size: var(--ceu-size);
    font-weight: var(--ceu-weight-strong);
}
.cps-setup__group h4 {
    font-size: var(--ceu-size-sm);
    font-weight: var(--ceu-weight-strong);
}
.cps-setup__choices {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ceu-space-2);
}
.cps-setup__members {
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-setup__members li {
    display: flex;
    align-items: center;
    gap: var(--ceu-space-2);
}
.cps-setup__muted {
    color: var(--ceu-text-muted);
}
</style>
