/**
 * Changing the users or admins group later (extension spec 16.5; no service group, wizard spec W5). The rights come
 * from the rights table only (`changesFor`): the grant on the new group and the removal from the old one are built
 * from the same rows, so nothing outside the table (16.2) is ever removed.
 *
 * Order of writes: grant on the new group → read back → `access.groups` → revoke on the old group → delete the old
 * group (if chosen). An interruption leaves too many rights, never too few; the rights check shows what's left.
 * The operator check runs again before each write step (wizard spec 3.1 rule 5).
 */
import type { CtApi } from '@/ct/api';
import { CtForbiddenError, CtHttpError } from '@/ct/errors';
import type { PermissionChange } from '@/ct/types';
import type { AccessV2 } from '@/model/schemas';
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
    /** Every role of the admins group (A5 follows the users group). */
    adminRoleIds: number[];
}

/**
 * The bulk changes of a group change. `ids` needs the OAuth client's numeric ID: U3 is part of both sets, and a grant
 * without it would be too few. Throws before anything is sent for a new group that is the old one or the other
 * role's group, or that has no role.
 */
export function groupChanges(role: GroupRole, ids: RightIds, groups: GroupIds, roles: GroupRoleIds): { grant: PermissionChange[]; revoke: PermissionChange[] } {
    if (groups.newGroupId === groups.oldGroupId) throw new Error('The new group is the old one');
    if (groups.newGroupId === groups.otherGroupId) throw new Error('The new group is the other role’s group');
    if (roles.newRoleIds.length === 0) throw new Error('The new group has no role to grant rights to');
    if (ids.oauthClientId === undefined) throw new Error('The oauthClient ID is not known');
    const other: GroupRole = role === 'users' ? 'admins' : 'users';
    if (role === 'users') {
        const after = { ...ids, usersGroupId: groups.newGroupId };
        const before = { ...ids, usersGroupId: groups.oldGroupId };
        const grant = [...rowsOf('users', roles.newRoleIds, ids), ...a5(roles.adminRoleIds, after)];
        let revoke = [...asDelete(rowsOf('users', roles.oldRoleIds, ids)), ...asDelete(a5(roles.adminRoleIds, before))];
        // A stored users group that is also the admins group: the admins keep their rights there.
        if (groups.oldGroupId === groups.otherGroupId) revoke = minus(revoke, rowsOf(other, roles.oldRoleIds, after));
        return { grant, revoke };
    }
    const withUsers = { ...ids, usersGroupId: groups.otherGroupId };
    const grant = rowsOf('admins', roles.newRoleIds, withUsers);
    let revoke = asDelete(rowsOf('admins', roles.oldRoleIds, withUsers));
    if (groups.oldGroupId === groups.otherGroupId) revoke = minus(revoke, rowsOf(other, roles.oldRoleIds, withUsers));
    return { grant, revoke };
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

export type NewGroup = { kind: 'new'; name: string; members: number[] } | { kind: 'existing'; groupId: number };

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

export type GroupChangeStep = 'prepare' | 'group' | 'grant' | 'readBack' | 'access' | 'revoke' | 'delete';

/** A step failed; `step` says how far the change got (everything before it is written). */
export class GroupChangeError extends Error {
    readonly step: GroupChangeStep;
    readonly cause: unknown;
    constructor(step: GroupChangeStep, cause: unknown) {
        super(`The group change stopped at step ${step}`);
        this.name = 'GroupChangeError';
        this.step = step;
        this.cause = cause;
    }
}

/** The operator check failed before a write step (wizard spec 3.1 rule 5). */
export class NotOperatorError extends Error {
    constructor() {
        super('The person is no operator any more');
        this.name = 'NotOperatorError';
    }
}

/** What `access` must still hold for the change to go on: another tab may have changed it meanwhile. */
export class GroupChangedElsewhereError extends Error {
    constructor() {
        super('access no longer holds the group the change started from');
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

/**
 * Runs the change. `recheck` is the operator check with fresh rights; it runs before each write step and a `false`
 * stops the change there (`NotOperatorError`). Every failure is a `GroupChangeError` naming the step it stopped at.
 * Returns the new group as stored in `access`.
 */
export async function changeGroup(ct: CtApi, store: ExtensionStore, request: GroupChangeRequest, recheck: () => Promise<boolean>): Promise<{ groupId: number; createdBySetup: boolean }> {
    const { role } = request;
    const other: GroupRole = role === 'users' ? 'admins' : 'users';
    let step: GroupChangeStep = 'prepare';
    const write = async <T>(next: GroupChangeStep, run: () => Promise<T>): Promise<T> => {
        step = next;
        if (!(await recheck())) throw new NotOperatorError();
        return run();
    };
    try {
        // Everything is read before the first write: a missing ID stops the change while nothing is written.
        const read = await store.readAccess();
        if (read.state !== 'ok' || read.value.groups[role].groupId !== request.oldGroup.groupId) throw new GroupChangedElsewhereError();
        const access: AccessV2 = read.value;
        const settings = await store.readSettings();
        const identifier = settings.state === 'ok' ? settings.value.oauthClientId : undefined;
        if (identifier === undefined) throw new OAuthClientUnknownError();
        const oauthClientId = await ct.oauthClientNumericId(identifier);
        if (oauthClientId === null) throw new OAuthClientUnknownError();
        const ids: RightIds = { catalog: await ct.permissionDefinitions(), categories: await categoryIds(ct, request.moduleId), oauthClientId, departmentIds: [] };
        const otherGroupId = access.groups[other].groupId;
        const oldRoleIds = await rolesOf(ct, request.oldGroup.groupId);
        const adminRoleIds = role === 'users' ? await rolesOf(ct, access.groups.admins.groupId) : oldRoleIds;
        const { target } = request;
        if (target.kind === 'existing' && (target.groupId === request.oldGroup.groupId || target.groupId === otherGroupId)) throw new Error('Not a group to change to');

        const created = await write('group', async () => {
            if (target.kind === 'new') {
                const members = role === 'admins' ? [request.me, ...target.members] : target.members;
                return ensureGroup(ct, { kind: 'new', name: target.name }, members);
            }
            if (role === 'admins') await addOperator(ct, target.groupId, request.me);
            return ensureGroup(ct, { kind: 'existing', groupId: target.groupId }, []);
        });
        const groups: AccessV2['groups'] = { ...access.groups, [role]: { groupId: created.groupId, createdBySetup: created.createdBySetup } };
        const { grant, revoke } = groupChanges(
            role,
            ids,
            { oldGroupId: request.oldGroup.groupId, newGroupId: created.groupId, otherGroupId },
            { oldRoleIds, newRoleIds: created.roleIds, adminRoleIds },
        );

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
        await write('access', () => store.saveAccess({ ...access, groups }, access.revision));
        await write('revoke', async () => {
            for (const part of chunked(revoke)) await withRightsRetry(() => ct.applyPermissions(part));
        });
        if (request.deleteOld && request.oldGroup.createdBySetup && request.oldGroup.groupId !== otherGroupId) {
            await write('delete', async () => {
                try {
                    await ct.deleteGroup(request.oldGroup.groupId);
                } catch (e) {
                    // Already gone: nothing left to delete.
                    if (!gone(e)) throw e;
                }
            });
        }
        return groups[role];
    } catch (e) {
        throw new GroupChangeError(step, e);
    }
}
