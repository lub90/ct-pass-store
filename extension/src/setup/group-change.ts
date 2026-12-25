/**
 * Changing the users or admins group later (extension spec 16.5; no service group, wizard spec W5). The rights come
 * from the rights table only (`changesFor`): the grant on the new group and the removal from the old one are built
 * from the same rows, so nothing outside the table (16.2) is ever removed.
 *
 * Order of writes: grant on the new group → read back → `access` (the new group and `pendingGroupChange`) → revoke on
 * the old group → delete the old group (if chosen) → `access` without `pendingGroupChange`. An interruption leaves too
 * many rights, never too few. Past the `access` write the stored `pendingGroupChange` says what is left, so any session
 * can finish it (`finishGroupChange`). The rights check doesn't look at groups that are no longer assigned.
 * The operator check runs again before each write step (wizard spec 3.1 rule 5).
 */
import { CtForbiddenError, CtHttpError, type CtApi, type DomainRight, type PermissionChange } from 'ct-utils';
import type { AccessV2, PendingGroupChange } from '@/model/schemas';
import type { ExtensionStore } from '@/store/repository';
import { checkRights, loadRightsInput, type RightsFinding } from './check-rights';
import { categoryIds } from './facts';
import { ensureGroup } from './provision/groups';
import { withRightsRetry } from './provision/retry';
import { authIdOf, changesFor, rightKey, rowsFor, type RightIds, type RightTarget } from './rights';

export type GroupRole = 'users' | 'admins';

/** ChurchTools' limit for one `POST /permissions/bulk`. */
const MAX_BULK = 100;
const VIEW_GROUP = { module: 'churchgroup', key: 'view group' } as const;

export function chunked<T>(list: readonly T[], size = MAX_BULK): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

const asDelete = (changes: PermissionChange[]): PermissionChange[] => changes.map((c) => ({ ...c, operation: 'delete' }));

/** `revoke` without what `keep` still needs on the same role and right (a flag, or single selections). */
function minus(revoke: PermissionChange[], keep: PermissionChange[]): PermissionChange[] {
    return revoke.flatMap((c) => {
        const k = keep.find((x) => x.domainType === c.domainType && x.domainId === c.domainId && x.authId === c.authId);
        if (!k) return [c];
        if (c.dataId === undefined) return [];
        const rest = c.dataId.filter((id) => !(k.dataId ?? []).includes(id));
        return rest.length > 0 ? [{ ...c, dataId: rest }] : [];
    });
}

/**
 * Wizard spec 3.2 and extension spec 16.5: the revoke doesn't rely on how ChurchTools deletes single selections. `table` holds the table's rights
 * to remove (as `groupRevokes` builds them); `current` the rights each role holds now (`domainPermissions`). A
 * selection right becomes `replace` with what the role holds besides the table's IDs (empty removes it); a flag is
 * deleted. A right the role doesn't hold, or holds without any of the table's IDs, is not sent.
 */
export function revokeChanges(table: PermissionChange[], current: ReadonlyMap<number, DomainRight[]>): PermissionChange[] {
    return table.flatMap((c): PermissionChange[] => {
        const held = current.get(c.domainId)?.find((r) => r.authId === c.authId);
        if (!held) return [];
        if (c.dataId === undefined) return [{ domainType: c.domainType, domainId: c.domainId, operation: 'delete', authId: c.authId }];
        const remove = c.dataId;
        if (held.dataId === null || !held.dataId.some((id) => remove.includes(id))) return [];
        return [{ domainType: c.domainType, domainId: c.domainId, operation: 'replace', authId: c.authId, dataId: held.dataId.filter((id) => !remove.includes(id)) }];
    });
}

const groupTarget = (roleIds: number[]) => ({ kind: 'group' as const, roleIds });
const rowsOf = (holder: GroupRole, roleIds: number[], ids: RightIds): PermissionChange[] =>
    roleIds.length === 0 ? [] : holder === 'users' ? changesFor('users', groupTarget(roleIds), ids) : changesFor('admins', groupTarget(roleIds), ids);
/** A5 alone: the admins' „view group“ on the users group. */
const a5 = (adminRoleIds: number[], ids: RightIds): PermissionChange[] => {
    const authId = authIdOf(VIEW_GROUP, ids.catalog);
    return rowsOf('admins', adminRoleIds, ids).filter((c) => c.authId === authId);
};

export interface GroupIds {
    oldGroupId: number;
    newGroupId: number;
    /** The other role's group (the admins group for a users change, and the other way round). */
    otherGroupId: number;
}

export interface GroupRoleIds {
    /** Every role of the old group; `[]` when it is gone (nothing to remove there). */
    oldRoleIds: number[];
    newRoleIds: number[];
    /** Every role of the admins group (A5 follows the users group); used for a users change only. */
    adminRoleIds: number[];
}

/**
 * What the new group gets (and, for users, the admins' A5 on it). `ids` needs the OAuth client's numeric ID: a grant
 * without U3 would be too few. Throws before anything is sent for a new group that is the old one or the other role's
 * group, or that has no role.
 */
export function groupGrants(role: GroupRole, ids: RightIds, groups: GroupIds, roles: Omit<GroupRoleIds, 'oldRoleIds'>): PermissionChange[] {
    if (groups.newGroupId === groups.oldGroupId) throw new Error('The new group is the old one');
    if (groups.newGroupId === groups.otherGroupId) throw new Error('The new group is the other role’s group');
    if (roles.newRoleIds.length === 0) throw new Error('The new group has no role to grant rights to');
    if (ids.oauthClientId === undefined) throw new Error('The oauthClient ID is not known');
    if (role === 'users') return [...rowsOf('users', roles.newRoleIds, ids), ...a5(roles.adminRoleIds, { ...ids, usersGroupId: groups.newGroupId })];
    return rowsOf('admins', roles.newRoleIds, { ...ids, usersGroupId: groups.otherGroupId });
}

/**
 * What the old group loses (and, for users, the admins' A5 on it): the same rows, so nothing outside the table. A group
 * that also serves the other role keeps what that role needs. Without the OAuth client's ID U3 would stay unnoticed.
 */
export function groupRevokes(role: GroupRole, ids: RightIds, groups: GroupIds, roles: Omit<GroupRoleIds, 'newRoleIds'>): PermissionChange[] {
    if (ids.oauthClientId === undefined) throw new Error('The oauthClient ID is not known');
    const shared = groups.oldGroupId === groups.otherGroupId;
    if (role === 'users') {
        const revoke = [...asDelete(rowsOf('users', roles.oldRoleIds, ids)), ...asDelete(a5(roles.adminRoleIds, { ...ids, usersGroupId: groups.oldGroupId }))];
        return shared ? minus(revoke, rowsOf('admins', roles.oldRoleIds, { ...ids, usersGroupId: groups.newGroupId })) : revoke;
    }
    const withUsers = { ...ids, usersGroupId: groups.otherGroupId };
    const revoke = asDelete(rowsOf('admins', roles.oldRoleIds, withUsers));
    return shared ? minus(revoke, rowsOf('users', roles.oldRoleIds, withUsers)) : revoke;
}

/** One right of the plan, merged over the table's rows (A1 and A2 both give `view custom data`). */
export interface PlanItem {
    holder: GroupRole;
    right: string;
    on: RightTarget;
}

/** What the plan shows the new group gets and the old one loses (the same rows; 16.5 items 1 and 2). */
export function planItems(role: GroupRole): PlanItem[] {
    const rows = [...rowsFor(role), ...(role === 'users' ? rowsFor('admins').filter((r) => r.on === 'usersGroup') : [])];
    const items: PlanItem[] = [];
    for (const row of rows) {
        const right = rightKey(row);
        const holder = row.holder as GroupRole;
        const same = items.find((i) => i.holder === holder && i.right === right);
        if (same && Array.isArray(same.on) && Array.isArray(row.on)) same.on = [...new Set([...same.on, ...row.on])];
        else if (!same) items.push({ holder, right, on: Array.isArray(row.on) ? [...row.on] : row.on });
    }
    return items;
}

/**
 * `createdBySetup` on an existing group: one this change created on an earlier, failed try (`GroupChangeError.createdGroupId`),
 * reused instead of creating a second one.
 */
export type NewGroup = { kind: 'new'; name: string; members: number[] } | { kind: 'existing'; groupId: number; createdBySetup?: boolean };

export interface GroupChangeRequest {
    role: GroupRole;
    moduleId: number;
    /** The operator running it (W11: always a member of the admins group). */
    me: number;
    /** The group the change starts from, as the plan showed it. */
    oldGroup: { groupId: number; createdBySetup: boolean };
    target: NewGroup;
    /** Delete the old group at the end (only for one the setup created). */
    deleteOld: boolean;
}

export type GroupChangeStep = 'prepare' | 'group' | 'grant' | 'readBack' | 'access' | 'revoke' | 'delete' | 'clear';

/** A step failed; `step` says how far the change got (everything before it is written). */
export class GroupChangeError extends Error {
    readonly step: GroupChangeStep;
    readonly cause: unknown;
    /** A group this change created before `access` held it: reuse it on the next try. */
    readonly createdGroupId?: number;
    constructor(step: GroupChangeStep, cause: unknown, createdGroupId?: number) {
        super(`The group change stopped at step ${step}`);
        this.name = 'GroupChangeError';
        this.step = step;
        this.cause = cause;
        if (createdGroupId !== undefined) this.createdGroupId = createdGroupId;
    }
    /** `access` holds the new group and the open change: `finishGroupChange` does the rest. */
    get saved(): boolean {
        return this.step === 'revoke' || this.step === 'delete' || this.step === 'clear';
    }
}

/** The operator check failed before a write step (wizard spec 3.1 rule 5). */
export class NotOperatorError extends Error {
    constructor() {
        super('The person is no operator any more');
        this.name = 'NotOperatorError';
    }
}

/** `access` no longer holds what the change goes on from (the group, or the open change shown): another session changed it. */
export class GroupChangedElsewhereError extends Error {
    constructor() {
        super('access no longer holds what the change goes on from');
        this.name = 'GroupChangedElsewhereError';
    }
}

/** The rights of the new group didn't read back (ChurchTools answers 204 for IDs it ignores). */
export class RightsNotEffectiveError extends Error {
    readonly rights: string[];
    constructor(rights: string[]) {
        super(`Rights not effective: ${rights.join(', ')}`);
        this.name = 'RightsNotEffectiveError';
        this.rights = rights;
    }
}

/** No OAuth client with the settings' `oauthClientId` is listed, so U3 can't be granted. */
export class OAuthClientUnknownError extends Error {
    constructor() {
        super('The OAuth client of the settings is not known to ChurchTools');
        this.name = 'OAuthClientUnknownError';
    }
}

const gone = (e: unknown) => e instanceof CtHttpError && e.status === 404;

/** The roles of a group; `[]` for one that is gone. */
async function rolesOf(ct: CtApi, groupId: number): Promise<number[]> {
    try {
        return (await ct.groupRoles(groupId)).map((r) => r.id);
    } catch (e) {
        if (gone(e)) return [];
        throw e;
    }
}

/** The findings that say the new group (and, for users, the admins' A5 on it) doesn't hold its rights. */
function notEffective(role: GroupRole, findings: RightsFinding[]): string[] {
    const bad = findings.filter(
        (f) =>
            (f.holder === role && ((f.level === 'fail' && (f.rule === 1 || f.rule === 5)) || f.detail === 'rightsCheck.unverifiedRoles' || f.detail === 'rightsCheck.unverifiedRight')) ||
            (role === 'users' && f.holder === 'admins' && f.level === 'fail' && f.rule === 1 && f.right === rightKey(VIEW_GROUP)),
    );
    return [...new Set(bad.map((f) => f.right || f.detail))];
}

/** Adds the operator to an existing admins group they aren't an active member of, with the type's default role. */
async function addOperator(ct: CtApi, groupId: number, me: number): Promise<void> {
    let members: number[];
    try {
        members = (await ct.groupMembers(groupId)).map((m) => m.id);
    } catch (e) {
        // Members read their own group (A4): a group the operator may not read is one they aren't in.
        if (!(e instanceof CtForbiddenError)) throw e;
        members = [];
    }
    if (members.includes(me)) return;
    const type = (await ct.groupDetails(groupId)).groupTypeId;
    if (type === undefined) throw new Error(`The type of group ${groupId} is unknown`);
    await ct.addMember(groupId, me, await ct.defaultRole(type));
}

/** The rights each role holds now, read fresh right before the revoke. */
async function currentRights(ct: CtApi, roleIds: number[]): Promise<Map<number, DomainRight[]>> {
    const out = new Map<number, DomainRight[]>();
    for (const id of new Set(roleIds)) out.set(id, await ct.domainPermissions('group_role', id));
    return out;
}

/** The IDs the rights table needs, read fresh. */
async function tableIds(ct: CtApi, store: ExtensionStore, moduleId: number): Promise<RightIds & { oauthClientId: number }> {
    const settings = await store.readSettings();
    const identifier = settings.state === 'ok' ? settings.value.oauthClientId : undefined;
    if (identifier === undefined) throw new OAuthClientUnknownError();
    const oauthClientId = await ct.oauthClientNumericId(identifier);
    if (oauthClientId === null) throw new OAuthClientUnknownError();
    return { catalog: await ct.permissionDefinitions(), categories: await categoryIds(ct, moduleId), oauthClientId, departmentIds: [] };
}

/** `access` as long as it holds this open change; `null` when it was finished meanwhile. */
async function accessWith(store: ExtensionStore, pending: PendingGroupChange): Promise<AccessV2 | null> {
    const read = await store.readAccess();
    if (read.state !== 'ok') throw new GroupChangedElsewhereError();
    const now = read.value.pendingGroupChange;
    if (now === undefined) return null;
    if (now.role !== pending.role || now.oldGroupId !== pending.oldGroupId || now.deleteOld !== pending.deleteOld) throw new GroupChangedElsewhereError();
    return read.value;
}

/** Takes the table's rights from the old group. One that has its role again keeps them. */
async function revokeOld(ct: CtApi, store: ExtensionStore, moduleId: number, { role, oldGroupId }: PendingGroupChange, access: AccessV2): Promise<void> {
    if (access.groups[role].groupId === oldGroupId) return;
    const otherGroupId = access.groups[role === 'users' ? 'admins' : 'users'].groupId;
    const ids = await tableIds(ct, store, moduleId);
    const oldRoleIds = await rolesOf(ct, oldGroupId);
    const adminRoleIds = role === 'users' ? await rolesOf(ct, access.groups.admins.groupId) : [];
    const table = groupRevokes(role, ids, { oldGroupId, newGroupId: access.groups[role].groupId, otherGroupId }, { oldRoleIds, adminRoleIds });
    const changes = revokeChanges(table, await currentRights(ct, table.map((c) => c.domainId)));
    for (const part of chunked(changes)) await withRightsRetry(() => ct.applyPermissions(part));
}

/**
 * Finishes the open change `access` holds: revoke → delete → `access` without it. Used right after the change and later
 * in any session. `pending` is the open change as shown; another one stored now stops it, none means it is finished.
 * Everything is read fresh and each step can be repeated. The operator check runs before each step. `keepOld` skips the
 * delete; a group either role uses is never deleted. A failure is a `GroupChangeError`; the change then stays open.
 */
export async function finishGroupChange(
    ct: CtApi,
    store: ExtensionStore,
    { moduleId, pending, keepOld = false }: { moduleId: number; pending: PendingGroupChange; keepOld?: boolean },
    recheck: () => Promise<boolean>,
): Promise<void> {
    const steps: [GroupChangeStep, (access: AccessV2) => Promise<void>][] = [['revoke', (access) => revokeOld(ct, store, moduleId, pending, access)]];
    if (pending.deleteOld && !keepOld) {
        steps.push([
            'delete',
            async ({ groups }) => {
                if (groups.users.groupId === pending.oldGroupId || groups.admins.groupId === pending.oldGroupId) return;
                try {
                    await ct.deleteGroup(pending.oldGroupId);
                } catch (e) {
                    // Already gone: nothing left to delete.
                    if (!gone(e)) throw e;
                }
            },
        ]);
    }
    steps.push([
        'clear',
        async (access) => {
            const next = { ...access };
            delete next.pendingGroupChange;
            await store.saveAccess(next, access.revision);
        },
    ]);
    for (const [step, run] of steps) {
        try {
            if (!(await recheck())) throw new NotOperatorError();
            // Read again before each step: another session may have finished it, or assigned the group again.
            const access = await accessWith(store, pending);
            if (access === null) return;
            await run(access);
        } catch (e) {
            throw new GroupChangeError(step, e);
        }
    }
}

/**
 * Runs the change. `recheck` is the operator check with fresh rights; it runs before each write step and a `false`
 * stops the change there (`NotOperatorError`). Every failure is a `GroupChangeError` naming the step it stopped at;
 * past the `access` write (`saved`) `access` holds what is left, before it the error has the ID of a group it created.
 * While another change is open, a new one is refused.
 * Returns the new group as stored in `access`.
 */
export async function changeGroup(ct: CtApi, store: ExtensionStore, request: GroupChangeRequest, recheck: () => Promise<boolean>): Promise<{ groupId: number; createdBySetup: boolean }> {
    const { role } = request;
    const other: GroupRole = role === 'users' ? 'admins' : 'users';
    let step: GroupChangeStep = 'prepare';
    let createdGroupId: number | undefined;
    const write = async <T>(next: GroupChangeStep, run: () => Promise<T>): Promise<T> => {
        step = next;
        if (!(await recheck())) throw new NotOperatorError();
        return run();
    };
    let pending: PendingGroupChange;
    let result: { groupId: number; createdBySetup: boolean };
    try {
        // Everything is read before the first write: a missing ID stops the change while nothing is written.
        const read = await store.readAccess();
        if (read.state !== 'ok') throw new GroupChangedElsewhereError();
        // `access` holds one open change: a second one would lose what the first still has to do.
        if (read.value.pendingGroupChange) throw new GroupChangedElsewhereError();
        const stored = read.value.groups[role];
        // The delete relies on the stored `createdBySetup`: it must be the one the plan showed.
        if (stored.groupId !== request.oldGroup.groupId || stored.createdBySetup !== request.oldGroup.createdBySetup) throw new GroupChangedElsewhereError();
        const access: AccessV2 = read.value;
        const ids = await tableIds(ct, store, request.moduleId);
        const otherGroupId = access.groups[other].groupId;
        const adminRoleIds = role === 'users' ? await rolesOf(ct, access.groups.admins.groupId) : [];
        // Only needed after the `access` write, but an old group that can't be read must stop the change here.
        await rolesOf(ct, request.oldGroup.groupId);
        const { target } = request;
        if (target.kind === 'existing' && (target.groupId === request.oldGroup.groupId || target.groupId === otherGroupId)) throw new Error('Not a group to change to');

        const created = await write('group', async () => {
            if (target.kind === 'new') {
                const members = role === 'admins' ? [request.me, ...target.members] : target.members;
                return ensureGroup(ct, { kind: 'new', name: target.name }, members, (id) => (createdGroupId = id));
            }
            if (role === 'admins') await addOperator(ct, target.groupId, request.me);
            return { ...(await ensureGroup(ct, { kind: 'existing', groupId: target.groupId }, [])), createdBySetup: target.createdBySetup === true };
        });
        const groups: AccessV2['groups'] = { ...access.groups, [role]: { groupId: created.groupId, createdBySetup: created.createdBySetup } };
        const grant = groupGrants(role, ids, { oldGroupId: request.oldGroup.groupId, newGroupId: created.groupId, otherGroupId }, { newRoleIds: created.roleIds, adminRoleIds });

        await write('grant', async () => {
            for (const part of chunked(grant)) await withRightsRetry(() => ct.applyPermissions(part));
        });
        step = 'readBack';
        await withRightsRetry(
            async () => {
                const input = await loadRightsInput(ct, { ...ids, usersGroupId: groups.users.groupId }, { ...access, groups });
                const missing = notEffective(role, checkRights(input));
                if (missing.length > 0) throw new RightsNotEffectiveError(missing);
            },
            undefined,
            (e) => e instanceof RightsNotEffectiveError,
        );
        pending = { role, oldGroupId: request.oldGroup.groupId, deleteOld: request.deleteOld && stored.createdBySetup && request.oldGroup.groupId !== otherGroupId };
        const next: AccessV2 = { ...access, groups, pendingGroupChange: pending };
        await write('access', () => store.saveAccess(next, access.revision));
        result = groups[role];
    } catch (e) {
        throw new GroupChangeError(step, e, createdGroupId);
    }
    await finishGroupChange(ct, store, { moduleId: request.moduleId, pending }, recheck);
    return result;
}
