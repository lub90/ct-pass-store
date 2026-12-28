import { CtHttpError, NotAuthenticatedError, type CtApi, type CtGroupDetails, type DomainRight, type Holder, type OriginEntry } from 'ct-utils';
import type { AccessV2 } from '@/model/schemas';
import { authIdOf, CATEGORY_NAMES, dataIdsOf, rightKey, rowsFor, type CategoryName, type RightHolder, type RightIds, type RightRow } from './rights';

/**
 * The rights check (extension spec 16.4 with wizard spec 3.4): `checkRights` is pure and compares what
 * `loadRightsInput` read from ChurchTools with the rights table. Display only: nothing is changed here.
 */

/** A part that couldn't be loaded; the check then says it couldn't verify it instead of reporting ok. */
export type Unknown = 'unknown';

/** Effective rights in the shape of `GET /permissions/global`: module → right → value (flag, level or IDs). */
export type EffectiveRights = Record<string, Record<string, unknown>>;

export interface GroupInput {
    groupId: number;
    createdBySetup: boolean;
    /** `'missing'`: ChurchTools answered 404 (the group was deleted). */
    details: CtGroupDetails | 'missing' | Unknown;
    /** Every role of the group with the rights granted directly to it. */
    roles: { roleId: number; rights: DomainRight[] }[] | Unknown;
    /** Active members (only the admins' are needed: they may read `access`). */
    memberIds: number[] | Unknown;
}

export interface ServiceUserInput {
    personId: number;
    createdBySetup: boolean;
    /** Effective rights from all origins (status, groups, person), as the backend sees them (wizard spec 3.4). */
    rights: EffectiveRights | 'missing' | Unknown;
}

/** The persons who hold one right (`"module:key"`), on one category for the category rights. */
export interface HolderList {
    right: string;
    category?: CategoryName;
    holders: Holder[];
}

/** A person status and whether it gives a level for a person's own data. */
export interface OwnDataStatus {
    name: string;
    given: boolean;
}

export interface RightsInput {
    ids: RightIds;
    groups: { users: GroupInput; admins: GroupInput };
    /** `null`: `access` names no service user. */
    serviceUser: ServiceUserInput | null;
    /** Persons who pass the operator check (W3); O1 on them isn't reported (wizard spec 3.4). */
    operatorIds: number[];
    /** Rule 4: holders of the write rights on every category and of reading `access`. */
    categoryHolders: HolderList[] | Unknown;
    /** Rule 6 (c): holders of the rights that edit the admin group's memberships. */
    membershipEditors: HolderList[] | Unknown;
    /** Every person status: whether members see their own login name can depend on it. */
    ownDataStatuses: OwnDataStatus[] | Unknown;
}

export interface RightsFinding {
    level: 'ok' | 'warn' | 'fail';
    rule: 1 | 2 | 3 | 4 | 5 | 6;
    /** `users`, `admins`, `serviceUser`, `others`, or `person <id>`. */
    holder: string;
    /** `"module:key"`, with the category in brackets for rule 4; a setting name for rule 6 (b); `''` for none. */
    right: string;
    /** An i18n key under `rightsCheck`; `right` fills `{right}`, `statuses` fills `{statuses}`. */
    detail: string;
    /** The names of the statuses a finding is about. */
    statuses?: string[];
    roleId?: number;
    personId?: number;
}

const MODULE = 'ctpassstore';
/** Without it ChurchTools hides a person's own login name, and they can't log in to the backend. */
const OWN_DATA = 'churchdb:security level view own data';
const WRITE_KEYS = ['create custom data', 'edit custom data', 'delete custom data'] as const;
/** Rule 4 looks at writing any category (`encryptionSettings` too: its public key decides who can read new entries) and at reading `access`. */
export const RULE4_RIGHTS: readonly { key: string; category: CategoryName }[] = [
    ...WRITE_KEYS.flatMap((key) => CATEGORY_NAMES.map((category) => ({ key, category }))),
    { key: 'view custom data', category: 'access' },
];
/** Rule 6 (c): the rights to edit memberships of the admin group or of its group type. */
const MEMBERSHIP_RIGHTS: readonly { right: string; data?: 'group' | 'groupType' }[] = [
    { right: 'churchdb:edit group memberships' },
    { right: 'churchdb:edit group memberships of group', data: 'group' },
    { right: 'churchdb:edit group memberships of grouptype', data: 'groupType' },
    { right: 'churchdb:administer groups' },
    { right: 'churchcore:administer persons' },
];
/** ASSUMPTION (not measured): ChurchTools' default group status 1 is "active"; the setup creates groups with it. */
const ACTIVE_STATUS = 1;

// The backend's rules for the service user (backend spec 4.8, ServiceUserRightsCheck); both checks must agree.
const ADMINISTRATIVE = ['administer settings', 'administer persons', 'administer custom modules'];
const CHURCHDB_EXCESS = [
    'create person',
    'write access',
    'delete persons',
    'edit person visibility',
    'push/pull archive',
    'export data',
    'edit bulkletter',
    'create print labels',
    'send sms',
    'edit relations',
    'administer global filters',
    'edit masterdata',
    'edit group',
    'delete group',
    'create groups of grouptype',
    'edit groups of grouptype',
    'delete groups of grouptype',
    'edit group memberships of grouptype',
    'edit group memberships of group',
    'administer groups',
    'edit group memberships',
];

const isEmptyList = (v: unknown) => Array.isArray(v) && v.length === 0;
const covers = (have: number[] | null, need: number[]) => have !== null && (have.includes(-1) || need.every((id) => have.includes(id)));
/** A security level of 1 or more: whether it is high enough depends on the instance, and the backend's setup finds out. */
const hasLevel = (v: unknown) => Array.isArray(v) && v.some((level) => Number.isInteger(level) && level >= 1);
const holderName = (personId: number) => `person ${personId}`;

/** The rows of a holder with their data IDs on this instance; rows whose IDs aren't known yet are `null`. */
function resolved(holder: RightHolder, ids: RightIds): { row: RightRow; authId: number | undefined; data: number[] | undefined | null }[] {
    return rowsFor(holder).map((row) => {
        let data: number[] | undefined | null;
        try {
            data = dataIdsOf(row, ids);
        } catch {
            data = null;
        }
        return { row, authId: ids.catalog.get(rightKey(row)), data };
    });
}

function groupFindings(holder: 'users' | 'admins', group: GroupInput, ids: RightIds): RightsFinding[] {
    const f = (level: RightsFinding['level'], rule: RightsFinding['rule'], detail: string, right = '', roleId?: number): RightsFinding => ({
        level,
        rule,
        holder,
        ...(roleId === undefined ? {} : { roleId }),
        right,
        detail: `rightsCheck.${detail}`,
    });
    // Rule 5.
    if (group.details === 'missing') return [f('fail', 5, 'groupMissing')];
    const out: RightsFinding[] = [];
    if (group.details === 'unknown' || group.details.groupStatusId === undefined) out.push(f('warn', 5, 'unverifiedGroup'));
    else if (group.details.groupStatusId !== ACTIVE_STATUS) out.push(f('fail', 5, 'groupInactive'));
    if (group.roles === 'unknown') return [...out, f('warn', 1, 'unverifiedRoles')];

    const rows = resolved(holder, ids);
    const names = new Map([...ids.catalog].map(([key, authId]) => [authId, key]));
    // Rule 1: every role needs every row (rights go to every role; membership in any role counts).
    for (const { row, authId, data } of rows) {
        if (data === null) {
            out.push(f('warn', 1, 'unverifiedRight', rightKey(row)));
            continue;
        }
        if (group.roles.length === 0) out.push(f('fail', 1, 'missing', rightKey(row)));
        for (const role of group.roles) {
            const have = role.rights.find((r) => r.authId === authId);
            if (authId === undefined || !have || (data !== undefined && !covers(have.dataId, data))) out.push(f('fail', 1, 'missing', rightKey(row), role.roleId));
        }
    }
    // Rules 2 and 3: rights beyond the table, per role.
    for (const role of group.roles) {
        for (const right of role.rights) {
            const name = names.get(right.authId) ?? `authId ${right.authId}`;
            const own = name.startsWith(`${MODULE}:`);
            // The operator guide tells the church to give this right to the roles where the statuses don't.
            if (!own && (!group.createdBySetup || name === OWN_DATA)) continue;
            const allowed = rows.filter((r) => r.authId === right.authId);
            const allowedIds = allowed.flatMap((r) => r.data ?? []);
            const flagOnly = allowed.length > 0 && allowed.every((r) => r.data === undefined);
            const beyond = allowed.length === 0 || (!flagOnly && right.dataId !== null && right.dataId.some((id) => !allowedIds.includes(id)));
            if (beyond) out.push(f('warn', own ? 2 : 3, own ? 'extraExtension' : 'extraOther', name, role.roleId));
        }
    }
    return out;
}

/**
 * Whether the group's members see their own login name (operator guide). Which status and role a member has isn't
 * read, so only „every role“ or „every status gives it“ is ok. Which level is enough depends on the instance: any
 * level passes.
 */
function ownDataFindings(holder: 'users' | 'admins', group: GroupInput, input: RightsInput): RightsFinding[] {
    if (group.details === 'missing' || group.roles === 'unknown') return []; // reported by `groupFindings`
    const f = (detail: string, statuses?: string[]): RightsFinding[] => [
        { level: 'warn', rule: 1, holder, right: OWN_DATA, detail: `rightsCheck.${detail}`, ...(statuses ? { statuses } : {}) },
    ];
    const authId = input.ids.catalog.get(OWN_DATA);
    if (authId === undefined) return f('unverifiedOwnData');
    const roles = group.roles.map((role) => role.rights.some((r) => r.authId === authId && hasLevel(r.dataId)));
    if (roles.length > 0 && roles.every(Boolean)) return [];
    const statuses = input.ownDataStatuses;
    if (statuses === 'unknown' || statuses.length === 0) return f('unverifiedOwnData');
    const without = statuses.filter((s) => !s.given).map((s) => s.name);
    if (without.length === 0) return [];
    return without.length === statuses.length && !roles.some(Boolean) ? f('ownDataMissing') : f('ownDataPartly', without);
}

/**
 * The service user against S1–S4 and the backend's rules (spec 4.8): everything is a fail, as in the backend. Also
 * the read-back after granting S1–S4 (`grantServiceUser`), so both use one rule set.
 */
export function serviceUserFindings(input: ServiceUserInput | null, ids: RightIds): RightsFinding[] {
    const f = (rule: RightsFinding['rule'], detail: string, right = '', level: RightsFinding['level'] = 'fail'): RightsFinding => ({
        level,
        rule,
        holder: 'serviceUser',
        right,
        detail: `rightsCheck.${detail}`,
    });
    if (input === null) return [f(5, 'serviceUserNotMapped')];
    if (input.rights === 'missing') return [f(5, 'serviceUserMissing')];
    if (input.rights === 'unknown') return [f(1, 'unverifiedServiceUser', '', 'warn')];
    const rights = input.rights;
    const value = (module: string, key: string): unknown => rights[module]?.[key];
    const out: RightsFinding[] = [];

    // Rule 1: S1–S4. Fail closed: only `true` is a flag, only a list of the IDs is a selection.
    for (const { row, data } of resolved('serviceUser', ids)) {
        const v = value(row.module, row.key);
        if (data === null) out.push(f(1, 'unverifiedRight', rightKey(row), 'warn'));
        else if (row.on === 'ownData' ? !hasLevel(v) : data === undefined ? v !== true : !(Array.isArray(v) && covers(v as number[], data))) out.push(f(1, 'missing', rightKey(row)));
    }
    // Rule 2: module rights beyond S1–S3; anything unexpected counts as granted.
    const ccc = value(MODULE, 'create custom category');
    if (ccc !== undefined && ccc !== false) out.push(f(2, 'extraExtension', `${MODULE}:create custom category`));
    for (const key of ['edit custom category', 'delete custom category']) {
        const v = value(MODULE, key);
        if (v !== undefined && !isEmptyList(v)) out.push(f(2, 'extraExtension', `${MODULE}:${key}`));
    }
    for (const key of WRITE_KEYS) {
        const v = value(MODULE, key);
        if (v !== undefined && !(Array.isArray(v) && v.every((id) => id === ids.categories.passwordStore))) out.push(f(2, 'extraExtension', `${MODULE}:${key}`));
    }
    // Rule 3: administrative rights, the churchdb deny-list and the person security level.
    for (const key of ADMINISTRATIVE) {
        const v = value('churchcore', key);
        if (v !== undefined && v !== false) out.push(f(3, 'administrative', `churchcore:${key}`));
    }
    for (const key of CHURCHDB_EXCESS) {
        const v = value('churchdb', key);
        if (v !== undefined && v !== false && !isEmptyList(v)) out.push(f(3, 'administrative', `churchdb:${key}`));
    }
    const levels = value('churchdb', 'security level person') ?? [];
    if (!Array.isArray(levels) || levels.some((l) => l !== 1)) out.push(f(3, 'securityLevel', 'churchdb:security level person'));
    return out;
}

/** Rule 4: who else may write a category or read `access`. Entitled are the table's holders and the operators. */
function othersFindings(input: RightsInput): RightsFinding[] {
    if (input.categoryHolders === 'unknown') return [{ level: 'warn', rule: 4, holder: 'others', right: '', detail: 'rightsCheck.unverifiedHolders' }];
    const members = (g: GroupInput) => (g.memberIds === 'unknown' ? [] : g.memberIds);
    const grants = (holder: RightHolder, key: string, category: CategoryName) =>
        rowsFor(holder).some((r) => r.module === MODULE && r.key === key && Array.isArray(r.on) && r.on.includes(category));
    const entitled = (personId: number, key: string, category: CategoryName) =>
        input.operatorIds.includes(personId) ||
        (input.serviceUser?.personId === personId && grants('serviceUser', key, category)) ||
        (members(input.groups.admins).includes(personId) && grants('admins', key, category)) ||
        (members(input.groups.users).includes(personId) && grants('users', key, category));
    const out: RightsFinding[] = [];
    const seen = new Set<string>();
    for (const list of input.categoryHolders) {
        const key = list.right.startsWith(`${MODULE}:`) ? list.right.slice(MODULE.length + 1) : undefined;
        const category = list.category;
        if (!key || !category || !RULE4_RIGHTS.some((r) => r.key === key && r.category === category)) continue;
        for (const h of list.holders) {
            // Measured: the `superAdmin` origin alone gives none of the module's rights.
            if (h.originTypes.length > 0 && h.originTypes.every((t) => t === 'superAdmin')) continue;
            const id = `${h.personId}:${list.right}:${category}`;
            if (entitled(h.personId, key, category) || seen.has(id)) continue;
            seen.add(id);
            out.push({ level: 'warn', rule: 4, holder: holderName(h.personId), personId: h.personId, right: `${list.right} (${category})`, detail: 'rightsCheck.othersWithAccess' });
        }
    }
    return out;
}

/** Rule 6: who controls the admin group's membership (16.1: they become admin at their next login). */
function membershipFindings(input: RightsInput): RightsFinding[] {
    const details = input.groups.admins.details;
    const f = (detail: string, right = '', holder = 'admins', personId?: number): RightsFinding => ({
        level: 'warn',
        rule: 6,
        holder,
        ...(personId === undefined ? {} : { personId }),
        right,
        detail: `rightsCheck.${detail}`,
    });
    const out: RightsFinding[] = [];
    if (details === 'missing') return out;
    // (a) Leader roles with group-internal rights: their auth IDs aren't in the global catalog (not measured yet).
    out.push(f('leaderRolesUnverified'));
    // (b) Settings that let people in without an admin.
    if (details === 'unknown') {
        for (const setting of ['isOpenForMembers', 'autoAccept', 'dynamicGroupStatus']) out.push(f('unverifiedAdminGroupSettings', setting));
    } else {
        if (details.isOpenForMembers === undefined) out.push(f('unverifiedAdminGroupSettings', 'isOpenForMembers'));
        else if (details.isOpenForMembers) out.push(f('adminGroupOpen'));
        if (details.autoAccept === undefined) out.push(f('unverifiedAdminGroupSettings', 'autoAccept'));
        else if (details.autoAccept) out.push(f('adminGroupAutoAccept'));
        if (details.dynamicGroupStatus === undefined) out.push(f('unverifiedAdminGroupSettings', 'dynamicGroupStatus'));
        else if (details.dynamicGroupStatus !== null && details.dynamicGroupStatus !== 'none') out.push(f('adminGroupDynamic'));
    }
    // (c) Persons with a right to edit the memberships; the operator is trusted (always an admin, W11).
    if (input.membershipEditors === 'unknown') return [...out, f('unverifiedMembership')];
    const seen = new Set<string>();
    for (const list of input.membershipEditors) {
        for (const h of list.holders) {
            const id = `${h.personId}:${list.right}`;
            if (input.operatorIds.includes(h.personId) || seen.has(id)) continue;
            seen.add(id);
            out.push(f('membershipEditor', list.right, holderName(h.personId), h.personId));
        }
    }
    return out;
}

export function checkRights(input: RightsInput): RightsFinding[] {
    const users = [...groupFindings('users', input.groups.users, input.ids), ...ownDataFindings('users', input.groups.users, input)];
    const admins = [...groupFindings('admins', input.groups.admins, input.ids), ...ownDataFindings('admins', input.groups.admins, input)];
    const service = serviceUserFindings(input.serviceUser, input.ids);
    const ok = (holder: string, own: RightsFinding[]): RightsFinding[] => (own.length === 0 ? [{ level: 'ok', rule: 1, holder, right: '', detail: 'rightsCheck.ok' }] : []);
    return [...users, ...admins, ...service, ...othersFindings(input), ...membershipFindings(input), ...ok('users', users), ...ok('admins', admins), ...ok('serviceUser', service)];
}

/** A person's origins as effective rights in the shape of `GET /permissions/global`. */
export function effectiveRightsOf(origins: OriginEntry[]): EffectiveRights {
    const rights: EffectiveRights = {};
    for (const o of origins) (rights[o.module] ??= {})[o.auth] = o.effectiveValue;
    return rights;
}

/** Runs a load step; anything but an expired session becomes `fallback`. */
async function orElse<T, F>(load: () => Promise<T>, fallback: (error: unknown) => F): Promise<T | F> {
    try {
        return await load();
    } catch (error) {
        if (error instanceof NotAuthenticatedError) throw error;
        return fallback(error);
    }
}
const gone = (error: unknown) => error instanceof CtHttpError && error.status === 404;

async function loadGroup(ct: CtApi, ref: { groupId: number; createdBySetup: boolean }): Promise<GroupInput> {
    const details = await orElse(
        () => ct.groupDetails(ref.groupId),
        (e): 'missing' | Unknown => (gone(e) ? 'missing' : 'unknown'),
    );
    const roles = await orElse(
        async () => Promise.all((await ct.groupRoles(ref.groupId)).map(async (role) => ({ roleId: role.id, rights: await ct.domainPermissions('group_role', role.id) }))),
        (): Unknown => 'unknown',
    );
    const memberIds = await orElse(async () => (await ct.groupMembers(ref.groupId)).map((m) => m.id), (): Unknown => 'unknown');
    return { groupId: ref.groupId, createdBySetup: ref.createdBySetup, details, roles, memberIds };
}

/** Which statuses give a level for own data; one request per status instead of one per member. */
async function loadOwnDataStatuses(ct: CtApi, ids: RightIds): Promise<OwnDataStatus[]> {
    const authId = ids.catalog.get(OWN_DATA);
    const { statuses } = await ct.personMasterdata();
    return Promise.all(
        statuses.map(async ({ id, name }) => ({ name, given: (await ct.domainPermissions('status', id)).some((r) => r.authId === authId && hasLevel(r.dataId)) })),
    );
}

/** Operators (W3): the `superAdmin` origin plus `view` and `create custom category` from an own grant. */
async function loadOperators(ct: CtApi, ids: RightIds): Promise<number[]> {
    const own = (h: Holder) => h.originTypes.some((t) => t !== 'superAdmin');
    const view = await ct.permissionHolders(authIdOf({ module: MODULE, key: 'view' }, ids.catalog));
    const create = await ct.permissionHolders(authIdOf({ module: MODULE, key: 'create custom category' }, ids.catalog));
    return create.filter((h) => own(h) && h.originTypes.includes('superAdmin') && view.some((v) => v.personId === h.personId && own(v))).map((h) => h.personId);
}

/**
 * Reads everything `checkRights` needs. Each part that can't be loaded is `unknown` (a deleted group or service user
 * is `missing`), so the check says it couldn't verify it. Also usable right after granting: `bulk` accepts unknown
 * IDs without effect, so only reading back proves a grant.
 */
export async function loadRightsInput(ct: CtApi, ids: RightIds, access: AccessV2): Promise<RightsInput> {
    const [users, admins] = await Promise.all([loadGroup(ct, access.groups.users), loadGroup(ct, access.groups.admins)]);
    const ref = access.serviceUser;
    const serviceUser: ServiceUserInput | null = ref
        ? {
              personId: ref.personId,
              createdBySetup: ref.createdBySetup,
              rights: await orElse(
                  async () => effectiveRightsOf(await ct.permissionOrigins(ref.personId)),
                  (e): 'missing' | Unknown => (gone(e) ? 'missing' : 'unknown'),
              ),
          }
        : null;
    const operatorIds = await orElse(() => loadOperators(ct, ids), () => []);
    const categoryHolders = await orElse(
        () =>
            Promise.all(
                RULE4_RIGHTS.map(async ({ key, category }) => ({
                    right: `${MODULE}:${key}`,
                    category,
                    holders: await ct.permissionHolders(authIdOf({ module: MODULE, key }, ids.catalog), ids.categories[category]),
                })),
            ),
        (): Unknown => 'unknown',
    );
    const groupTypeId = typeof admins.details === 'object' ? admins.details.groupTypeId : undefined;
    const membershipEditors = await orElse(
        () =>
            Promise.all(
                MEMBERSHIP_RIGHTS.map(async ({ right, data }) => {
                    const [module, key] = right.split(':') as [string, string];
                    const dataId = data === 'group' ? access.groups.admins.groupId : data === 'groupType' ? groupTypeId : undefined;
                    if (data !== undefined && dataId === undefined) throw new Error('The admin group’s type is unknown');
                    return { right, holders: await ct.permissionHolders(authIdOf({ module, key }, ids.catalog), dataId) };
                }),
            ),
        (): Unknown => 'unknown',
    );
    const ownDataStatuses = await orElse(() => loadOwnDataStatuses(ct, ids), (): Unknown => 'unknown');
    return { ids, groups: { users, admins }, serviceUser, operatorIds, categoryHolders, membershipEditors, ownDataStatuses };
}
