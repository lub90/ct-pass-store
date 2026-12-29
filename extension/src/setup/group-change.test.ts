import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChurchToolsKv, CtForbiddenError, CtHttpError, type CtApi, type PermissionCatalog, type PermissionChange, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { ConflictError } from '@/model/errors';
import type { PendingGroupChange } from '@/model/schemas';
import { ExtensionStore } from '@/store/repository';
import {
    changeGroup,
    finishGroupChange,
    GroupChangedElsewhereError,
    GroupChangeError,
    groupGrants,
    groupRevokes,
    NotOperatorError,
    OAuthClientUnknownError,
    planItems,
    revokeChanges,
    RightsNotEffectiveError,
    type GroupChangeRequest,
    type GroupIds,
    type GroupRole,
    type GroupRoleIds,
} from './group-change';
import { changesFor, type RightIds } from './rights';

/** A catalog shaped like the fake's: the module at 2050 …, the other modules at 101 …. */
const CATALOG: PermissionCatalog = new Map([
    ['ctpassstore:view', 2050],
    ['ctpassstore:view custom category', 2051],
    ['ctpassstore:create custom category', 2052],
    ['ctpassstore:view custom data', 2055],
    ['ctpassstore:create custom data', 2056],
    ['ctpassstore:edit custom data', 2057],
    ['ctpassstore:delete custom data', 2058],
    ['churchcore:login to external system', 104],
    ['churchgroup:view group', 105],
]);
const IDS: RightIds = { catalog: CATALOG, categories: { settings: 1, access: 2, encryptionSettings: 3, passwordStore: 4 }, oauthClientId: 9, departmentIds: [] };

const sorted = (changes: PermissionChange[]) => [...changes].sort((a, b) => a.domainId - b.domainId || a.authId - b.authId);
const role = (domainId: number, operation: PermissionChange['operation'], authId: number, dataId?: number[]): PermissionChange => ({
    domainType: 'group_role',
    domainId,
    operation,
    authId,
    ...(dataId ? { dataId } : {}),
});

const groupChanges = (role: GroupRole, ids: RightIds, groups: GroupIds, roles: GroupRoleIds) => ({ grant: groupGrants(role, ids, groups, roles), revoke: groupRevokes(role, ids, groups, roles) });

describe('groupGrants and groupRevokes (extension spec 16.5)', () => {
    it('users: grants U1–U3 on every role of the new group and A5 on the new users group to the admins; revokes the same on the old', () => {
        const { grant, revoke } = groupChanges('users', IDS, { oldGroupId: 40, newGroupId: 43, otherGroupId: 41 }, { oldRoleIds: [400], newRoleIds: [430, 431], adminRoleIds: [410] });
        expect(sorted(grant)).toEqual(
            sorted([
                ...[430, 431].flatMap((id) => [role(id, 'save', 2050), role(id, 'save', 2051, [1]), role(id, 'save', 2055, [1]), role(id, 'save', 104, [9])]),
                role(410, 'save', 105, [43]),
            ]),
        );
        // Only the table's rights, with `delete` and the same selections: never other rights, never the whole right
        // where the table names a selection.
        expect(sorted(revoke)).toEqual(sorted([role(400, 'delete', 2050), role(400, 'delete', 2051, [1]), role(400, 'delete', 2055, [1]), role(400, 'delete', 104, [9]), role(410, 'delete', 105, [40])]));
    });

    it('admins: A1, A2 and A5 (on the current users group) on the new roles; the same removed from the old roles', () => {
        const { grant, revoke } = groupChanges('admins', IDS, { oldGroupId: 41, newGroupId: 44, otherGroupId: 40 }, { oldRoleIds: [410], newRoleIds: [440], adminRoleIds: [410] });
        expect(sorted(grant)).toEqual(sorted([role(440, 'save', 2050), role(440, 'save', 2051, [1, 2]), role(440, 'save', 2055, [1, 2]), role(440, 'save', 104, [9]), role(440, 'save', 105, [40])]));
        expect(sorted(revoke)).toEqual(sorted([role(410, 'delete', 2050), role(410, 'delete', 2051, [1, 2]), role(410, 'delete', 2055, [1, 2]), role(410, 'delete', 104, [9]), role(410, 'delete', 105, [40])]));
    });

    it('an old group that is gone (no roles) revokes nothing there', () => {
        const { revoke } = groupChanges('admins', IDS, { oldGroupId: 41, newGroupId: 44, otherGroupId: 40 }, { oldRoleIds: [], newRoleIds: [440], adminRoleIds: [] });
        expect(revoke).toEqual([]);
    });

    it('an old users group that is also the admins group keeps what the admins need there', () => {
        const { revoke } = groupChanges('users', IDS, { oldGroupId: 41, newGroupId: 43, otherGroupId: 41 }, { oldRoleIds: [410], newRoleIds: [430], adminRoleIds: [410] });
        // U1–U3 are A1: all stay; only A5 on the old users group goes.
        expect(revoke).toEqual([role(410, 'delete', 105, [41])]);
    });

    it('an old admins group that is also the users group keeps U1–U3 there', () => {
        const { revoke } = groupChanges('admins', IDS, { oldGroupId: 40, newGroupId: 44, otherGroupId: 40 }, { oldRoleIds: [400], newRoleIds: [440], adminRoleIds: [400] });
        expect(sorted(revoke)).toEqual(sorted([role(400, 'delete', 2051, [2]), role(400, 'delete', 2055, [2]), role(400, 'delete', 105, [40])]));
    });

    it('refuses a new group that is the old one or the other role’s group, and one without roles', () => {
        const roles = { oldRoleIds: [400], newRoleIds: [430], adminRoleIds: [410] };
        expect(() => groupChanges('users', IDS, { oldGroupId: 40, newGroupId: 40, otherGroupId: 41 }, roles)).toThrow();
        expect(() => groupChanges('users', IDS, { oldGroupId: 40, newGroupId: 41, otherGroupId: 41 }, roles)).toThrow();
        expect(() => groupChanges('users', IDS, { oldGroupId: 40, newGroupId: 43, otherGroupId: 41 }, { ...roles, newRoleIds: [] })).toThrow();
    });

    it('needs the OAuth client’s ID: without it nothing is planned (a grant without U3 would be too few)', () => {
        const without: RightIds = { ...IDS };
        delete without.oauthClientId;
        const groups = { oldGroupId: 40, newGroupId: 43, otherGroupId: 41 };
        const roles = { oldRoleIds: [400], newRoleIds: [430], adminRoleIds: [410] };
        expect(() => groupGrants('users', without, groups, roles)).toThrow('oauthClient');
        // Without it U3 would silently stay on the old group.
        expect(() => groupRevokes('users', without, groups, roles)).toThrow('oauthClient');
    });
});

describe('revokeChanges (wizard spec 3.2: independent of how ChurchTools deletes a selection)', () => {
    const table = [role(400, 'delete', 2050), role(400, 'delete', 2055, [1]), role(400, 'delete', 104, [9]), role(410, 'delete', 105, [40])];

    it('writes each selection right as `replace` with what stays besides the table’s IDs; flags are deleted', () => {
        const current = new Map([
            [400, [{ authId: 2050, dataId: null }, { authId: 2055, dataId: [1, 3] }, { authId: 104, dataId: [9, 77] }]],
            [410, [{ authId: 105, dataId: [40, 50] }]],
        ]);
        expect(sorted(revokeChanges(table, current))).toEqual(sorted([role(400, 'delete', 2050), role(400, 'replace', 2055, [3]), role(400, 'replace', 104, [77]), role(410, 'replace', 105, [50])]));
    });

    it('a selection holding only the table’s IDs becomes an empty replace (removes it)', () => {
        const current = new Map([[400, [{ authId: 2050, dataId: null }, { authId: 2055, dataId: [1] }, { authId: 104, dataId: [9] }]]]);
        expect(sorted(revokeChanges(table.slice(0, 3), current))).toEqual(sorted([role(400, 'delete', 2050), role(400, 'replace', 2055, []), role(400, 'replace', 104, [])]));
    });

    it('sends nothing for a right the role doesn’t hold, or holds without any of the table’s IDs', () => {
        const current = new Map([[400, [{ authId: 2055, dataId: [3] }]]]);
        expect(revokeChanges(table.slice(1, 3), current)).toEqual([]);
        expect(revokeChanges(table.slice(1, 3), new Map())).toEqual([]);
    });

    it('a flag the role doesn’t hold is not sent', () => {
        expect(revokeChanges([role(400, 'delete', 2050)], new Map([[400, []]]))).toEqual([]);
    });
});

describe('planItems', () => {
    it('lists the table rows per holder, merged per right; users also name the admins’ view group', () => {
        expect(planItems('users')).toEqual([
            { holder: 'users', right: 'ctpassstore:view', on: null },
            { holder: 'users', right: 'ctpassstore:view custom category', on: ['settings'] },
            { holder: 'users', right: 'ctpassstore:view custom data', on: ['settings'] },
            { holder: 'users', right: 'churchcore:login to external system', on: 'oauthClient' },
            { holder: 'admins', right: 'churchgroup:view group', on: 'usersGroup' },
        ]);
        expect(planItems('admins')).toEqual([
            { holder: 'admins', right: 'ctpassstore:view', on: null },
            { holder: 'admins', right: 'ctpassstore:view custom category', on: ['settings', 'access'] },
            { holder: 'admins', right: 'ctpassstore:view custom data', on: ['settings', 'access'] },
            { holder: 'admins', right: 'churchcore:login to external system', on: 'oauthClient' },
            { holder: 'admins', right: 'churchgroup:view group', on: 'usersGroup' },
        ]);
    });
});

// --- changeGroup against the in-memory ChurchTools and the real store ---

const ME = 1;
const ALL_CATEGORIES = [11, 12, 13, 14];
const OPERATOR: Permissions = {
    view: true,
    'create custom category': true,
    'view custom category': ALL_CATEGORIES,
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': ALL_CATEGORIES,
    'create custom data': ALL_CATEGORIES,
    'edit custom data': ALL_CATEGORIES,
    'delete custom data': ALL_CATEGORIES,
};
const ACCESS_VALUE = { schema: 2, revision: 3, groups: { users: { groupId: 40, createdBySetup: true }, admins: { groupId: 41, createdBySetup: true } }, machineClients: [] };
const SETTINGS_VALUE = { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 16, backendUrl: 'https://pw.example', oauthClientId: 'oc-1' };

async function world(o: { access?: unknown; oauthClients?: { id: number; identifier: string }[] } = {}) {
    const fake = createFakeChurchTools({
        moduleKey: 'ctpassstore',
        moduleId: 7,
        currentPersonId: ME,
        persons: [
            { id: ME, firstName: 'Olga', lastName: 'Operator' },
            { id: 2, firstName: 'Bert', lastName: 'B' },
            { id: 3, firstName: 'Cleo', lastName: 'C' },
        ],
        groups: [
            { id: 40, name: 'CtPassStore Nutzer', memberIds: [ME, 2] },
            { id: 41, name: 'CtPassStore Admins', memberIds: [ME] },
            { id: 43, name: 'Gemeinde', memberIds: [2, 3] },
            { id: 44, name: 'Leitung', memberIds: [3] },
        ],
        viewGroupIds: [40, 43],
        groupRoles: [
            { id: 400, groupId: 40, isDefault: true },
            { id: 410, groupId: 41, isDefault: true },
            { id: 430, groupId: 43, isDefault: true },
            { id: 431, groupId: 43 },
            { id: 440, groupId: 44, isDefault: true },
        ],
        categories: [
            { id: 11, name: 'settings', shorty: 'settings' },
            { id: 12, name: 'access', shorty: 'access' },
            { id: 13, name: 'encryptionSettings', shorty: 'eSett' },
            { id: 14, name: 'passwordStore', shorty: 'pwdSt' },
        ],
        values: [
            { id: 101, dataCategoryId: 11, value: JSON.stringify(SETTINGS_VALUE) },
            { id: 102, dataCategoryId: 12, value: JSON.stringify(o.access ?? ACCESS_VALUE) },
        ],
        permissions: OPERATOR,
        superAdminIds: [ME],
        oauthClients: o.oauthClients ?? [{ id: 5, identifier: 'oc-1' }],
    });
    const catalog = await fake.permissionDefinitions();
    const ids: RightIds = { catalog, categories: { settings: 11, access: 12, encryptionSettings: 13, passwordStore: 14 }, oauthClientId: 5, usersGroupId: 40, departmentIds: [] };
    // The table's rights on the stored groups, and one right the church gave the users group itself.
    await fake.applyPermissions([...changesFor('users', { kind: 'group', roleIds: [400] }, ids), ...changesFor('admins', { kind: 'group', roleIds: [410] }, ids)]);
    const churchdbView = catalog.get('churchdb:view')!;
    await fake.applyPermissions([{ domainType: 'group_role', domainId: 400, operation: 'save', authId: churchdbView }]);

    const events: string[] = [];
    const ct: CtApi = {
        ...fake,
        applyPermissions: (changes) => (events.push(changes[0]?.operation === 'save' ? 'grant' : 'revoke'), fake.applyPermissions(changes)),
        deleteGroup: (id) => (events.push(`delete ${id}`), fake.deleteGroup(id)),
        createGroup: (name, type) => (events.push(`create ${name}`), fake.createGroup(name, type)),
    };
    const store = new ExtensionStore(new ChurchToolsKv(ct, 'ctpassstore'));
    const save = store.saveAccess.bind(store);
    store.saveAccess = (next, revision, drop) => (events.push(next.pendingGroupChange ? 'access' : 'clear'), save(next, revision, drop));
    const storedAccess = async () => JSON.parse((await fake.values(7, 12))[0]!.value) as typeof ACCESS_VALUE & { pendingGroupChange?: PendingGroupChange };
    const rights = async (roleId: number) => Object.fromEntries((await fake.domainPermissions('group_role', roleId)).map((r) => [[...catalog].find(([, id]) => id === r.authId)![0], r.dataId]));
    return { fake, ct, store, events, storedAccess, rights, ids };
}

const yes = () => Promise.resolve(true);
const usersTo = (target: GroupChangeRequest['target'], deleteOld = false): GroupChangeRequest => ({ role: 'users', moduleId: 7, me: ME, oldGroup: { groupId: 40, createdBySetup: true }, target, deleteOld });
const failure = (e: unknown) => e as GroupChangeError;

describe('changeGroup (16.5 write order)', () => {
    afterEach(() => vi.useRealTimers());

    it('users to an existing group: grant → access → revoke; only the table’s rights leave the old group', async () => {
        const w = await world();
        expect(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 43 }), yes)).toEqual({ groupId: 43, createdBySetup: false });
        expect(w.events).toEqual(['grant', 'access', 'revoke', 'clear']);
        expect((await w.storedAccess()).groups).toEqual({ users: { groupId: 43, createdBySetup: false }, admins: { groupId: 41, createdBySetup: true } });
        // The new group with the open change, then without it.
        expect((await w.storedAccess()).revision).toBe(5);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
        for (const role of [430, 431]) {
            expect(await w.rights(role)).toEqual({
                'ctpassstore:view': null,
                'ctpassstore:view custom category': [11],
                'ctpassstore:view custom data': [11],
                'churchcore:login to external system': [5],
            });
        }
        // The church's own right stays; the table's are gone.
        expect(await w.rights(400)).toEqual({ 'churchdb:view': null });
        // A5 follows the users group.
        expect((await w.rights(410))['churchgroup:view group']).toEqual([43]);
        // Kept unless asked to delete.
        expect((await w.fake.groupDetails(40)).id).toBe(40);
    });

    it('users to a new group with members, deleting the old one (created by the setup): delete comes last', async () => {
        const w = await world();
        const result = await changeGroup(w.ct, w.store, usersTo({ kind: 'new', name: 'Neue Nutzer', members: [2, 3] }, true), yes);
        expect(w.events).toEqual(['create Neue Nutzer', 'grant', 'access', 'revoke', 'delete 40', 'clear']);
        expect(result.createdBySetup).toBe(true);
        expect(w.fake.memberRoles(result.groupId).map((m) => m.personId)).toEqual([2, 3]);
        await expect(w.fake.groupDetails(40)).rejects.toMatchObject({ status: 404 });
    });

    it('never deletes an old group the setup didn’t create, even when asked', async () => {
        const w = await world({ access: { ...ACCESS_VALUE, groups: { ...ACCESS_VALUE.groups, users: { groupId: 40, createdBySetup: false } } } });
        await changeGroup(w.ct, w.store, { ...usersTo({ kind: 'existing', groupId: 43 }, true), oldGroup: { groupId: 40, createdBySetup: false } }, yes);
        expect(w.events).toEqual(['grant', 'access', 'revoke', 'clear']);
    });

    it('admins to an existing group the operator isn’t in: the operator is added first (W11)', async () => {
        const w = await world();
        await changeGroup(w.ct, w.store, { role: 'admins', moduleId: 7, me: ME, oldGroup: { groupId: 41, createdBySetup: true }, target: { kind: 'existing', groupId: 44 }, deleteOld: false }, yes);
        expect(w.fake.memberRoles(44)).toEqual([{ personId: ME, roleId: 901 }]);
        expect((await w.storedAccess()).groups.admins).toEqual({ groupId: 44, createdBySetup: false });
        expect((await w.rights(440))['churchgroup:view group']).toEqual([40]);
        expect(await w.rights(410)).toEqual({});
    });

    it('admins to a new group: the operator is always a member', async () => {
        const w = await world();
        const result = await changeGroup(w.ct, w.store, { role: 'admins', moduleId: 7, me: ME, oldGroup: { groupId: 41, createdBySetup: true }, target: { kind: 'new', name: 'Neue Admins', members: [3] }, deleteOld: false }, yes);
        expect(w.fake.memberRoles(result.groupId).map((m) => m.personId).sort()).toEqual([ME, 3]);
    });

    it('the operator check fails before the access write: stops there, the new group keeps its rights, nothing revoked', async () => {
        const w = await world();
        const answers = [true, true, false];
        const error = failure(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 43 }), () => Promise.resolve(answers.shift() ?? false)).catch((e: unknown) => e));
        expect(error).toBeInstanceOf(GroupChangeError);
        expect(error.step).toBe('access');
        expect(error.cause).toBeInstanceOf(NotOperatorError);
        expect(w.events).toEqual(['grant']);
        expect((await w.storedAccess()).groups.users.groupId).toBe(40);
        expect((await w.rights(400))['ctpassstore:view']).toBeNull();
    });

    it('the operator check fails at the start: nothing is written at all', async () => {
        const w = await world();
        const error = failure(await changeGroup(w.ct, w.store, usersTo({ kind: 'new', name: 'X', members: [] }), () => Promise.resolve(false)).catch((e: unknown) => e));
        expect(error.step).toBe('group');
        expect(w.events).toEqual([]);
    });

    it('rights that don’t read back stop the change before access is written (bulk answers 204 without effect)', async () => {
        vi.useFakeTimers();
        const w = await world();
        const ignored: CtApi = { ...w.ct, applyPermissions: (changes) => (w.events.push('ignored'), changes[0]?.operation === 'save' ? Promise.resolve() : w.ct.applyPermissions(changes)) };
        const run = changeGroup(ignored, w.store, usersTo({ kind: 'existing', groupId: 43 }), yes).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
        const error = failure(await run);
        expect(error.step).toBe('readBack');
        expect(error.cause).toBeInstanceOf(RightsNotEffectiveError);
        expect(w.events).toEqual(['ignored']);
        expect((await w.storedAccess()).groups.users.groupId).toBe(40);
    });

    it.each(['grant', 'revoke'])('tries the %s again that ChurchTools refuses because of its rights cache (403)', async (refused) => {
        vi.useFakeTimers();
        const w = await world();
        const attempts: string[] = [];
        const ct: CtApi = {
            ...w.ct,
            applyPermissions: (changes) => {
                const kind = changes[0]?.operation === 'save' ? 'grant' : 'revoke';
                attempts.push(kind);
                return kind === refused && attempts.filter((x) => x === kind).length === 1 ? Promise.reject(new CtForbiddenError()) : w.ct.applyPermissions(changes);
            },
        };
        const run = changeGroup(ct, w.store, usersTo({ kind: 'existing', groupId: 43 }), yes).catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await run).toEqual({ groupId: 43, createdBySetup: false });
        expect(attempts).toEqual(refused === 'grant' ? ['grant', 'grant', 'revoke'] : ['grant', 'revoke', 'revoke']);
        expect(w.events).toEqual(['grant', 'access', 'revoke', 'clear']);
        expect(await w.rights(400)).toEqual({ 'churchdb:view': null });
    });

    it('away from a group that is already deleted: the change goes through, the admins’ view right follows', async () => {
        const w = await world();
        await w.fake.deleteGroup(40);
        expect(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 43 }), yes)).toEqual({ groupId: 43, createdBySetup: false });
        expect((await w.rights(430))['ctpassstore:view']).toBeNull();
        expect((await w.rights(410))['churchgroup:view group']).toEqual([43]);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it('a conflict on the access write stops before the revoke', async () => {
        const w = await world();
        w.store.saveAccess = () => Promise.reject(new ConflictError(9));
        const error = failure(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 43 }), yes).catch((e: unknown) => e));
        expect(error.step).toBe('access');
        expect(error.cause).toBeInstanceOf(ConflictError);
        expect(w.events).toEqual(['grant']);
    });

    it('access changed elsewhere (another group stored now): nothing is written', async () => {
        const w = await world({ access: { ...ACCESS_VALUE, groups: { ...ACCESS_VALUE.groups, users: { groupId: 44, createdBySetup: false } } } });
        const error = failure(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 43 }), yes).catch((e: unknown) => e));
        expect(error.step).toBe('prepare');
        expect(error.cause).toBeInstanceOf(GroupChangedElsewhereError);
        expect(w.events).toEqual([]);
    });

    it('an OAuth client ChurchTools doesn’t list: nothing is written (U3 can’t be granted)', async () => {
        const w = await world({ oauthClients: [] });
        const error = failure(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 43 }), yes).catch((e: unknown) => e));
        expect(error.step).toBe('prepare');
        expect(error.cause).toBeInstanceOf(OAuthClientUnknownError);
        expect(w.events).toEqual([]);
    });

    it('refuses the other role’s group as the new one before writing', async () => {
        const w = await world();
        const error = failure(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 41 }), yes).catch((e: unknown) => e));
        expect(error.step).toBe('prepare');
        expect(w.events).toEqual([]);
    });
});

describe('changeGroup: church rights, resuming and reuse', () => {
    /** The worst case the revoke guards against (wizard spec 3.2): a `delete` with selections drops the whole assignment. */
    const deleteDropsAll = (ct: CtApi): CtApi => ({
        ...ct,
        applyPermissions: (changes) => ct.applyPermissions(changes.map((c) => (c.operation === 'delete' ? { domainType: c.domainType, domainId: c.domainId, operation: 'delete', authId: c.authId } : c))),
    });

    it('keeps the church’s selections on the old roles: login for another OAuth client, view group on another group', async () => {
        const w = await world();
        const login = w.ids.catalog.get('churchcore:login to external system')!;
        const viewGroup = w.ids.catalog.get('churchgroup:view group')!;
        await w.fake.applyPermissions([
            { domainType: 'group_role', domainId: 400, operation: 'save', authId: login, dataId: [77] },
            { domainType: 'group_role', domainId: 410, operation: 'save', authId: viewGroup, dataId: [99] },
        ]);
        await changeGroup(deleteDropsAll(w.ct), w.store, usersTo({ kind: 'existing', groupId: 43 }), yes);
        expect(await w.rights(400)).toEqual({ 'churchdb:view': null, 'churchcore:login to external system': [77] });
        expect([...((await w.rights(410))['churchgroup:view group'] as number[])].sort()).toEqual([43, 99]);
    });

    it('a stored createdBySetup that differs from the plan’s: nothing is written', async () => {
        const w = await world({ access: { ...ACCESS_VALUE, groups: { ...ACCESS_VALUE.groups, users: { groupId: 40, createdBySetup: false } } } });
        const error = failure(await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: 43 }, true), yes).catch((e: unknown) => e));
        expect(error.step).toBe('prepare');
        expect(error.cause).toBeInstanceOf(GroupChangedElsewhereError);
        expect(w.events).toEqual([]);
    });

    it('a failure after creating the new group names it; the retry reuses it as created by the setup', async () => {
        const w = await world();
        let fail = true;
        const flaky: CtApi = { ...w.ct, applyPermissions: (c) => (fail ? ((fail = false), Promise.reject(new CtHttpError(500))) : w.ct.applyPermissions(c)) };
        const error = failure(await changeGroup(flaky, w.store, usersTo({ kind: 'new', name: 'Neue Nutzer', members: [2] }), yes).catch((e: unknown) => e));
        expect(error.step).toBe('grant');
        expect(error.createdGroupId).toBeGreaterThan(0);
        await changeGroup(w.ct, w.store, usersTo({ kind: 'existing', groupId: error.createdGroupId!, createdBySetup: true }), yes);
        expect(w.events.filter((e) => e.startsWith('create'))).toEqual(['create Neue Nutzer']);
        expect((await w.storedAccess()).groups.users).toEqual({ groupId: error.createdGroupId, createdBySetup: true });
    });
});

// --- An interrupted change (16.5): the open change is stored and finished from there ---

describe.each([
    { role: 'users', old: 40, oldRole: 400, target: 43 },
    { role: 'admins', old: 41, oldRole: 410, target: 44 },
] as const)('an interrupted change of the $role group', ({ role, old, oldRole, target }) => {
    const request = (deleteOld = false): GroupChangeRequest => ({ role, moduleId: 7, me: ME, oldGroup: { groupId: old, createdBySetup: true }, target: { kind: 'existing', groupId: target }, deleteOld });
    type World = Awaited<ReturnType<typeof world>>;
    /** Both old groups hold a right the church gave them itself; it must stay. */
    const kept = { 'churchdb:view': null };
    const churchWorld = async (): Promise<World> => {
        const w = await world();
        await w.fake.applyPermissions([{ domainType: 'group_role', domainId: oldRole, operation: 'save', authId: w.ids.catalog.get('churchdb:view')! }]);
        return w;
    };
    /** Runs the change with calls that fail after the `access` write, and forgets the error (like a closed tab). */
    async function interrupted(w: World, broken: Partial<CtApi>, deleteOld = false): Promise<GroupChangeError> {
        const error = failure(await changeGroup({ ...w.ct, ...broken }, w.store, request(deleteOld), yes).catch((e: unknown) => e));
        w.events.length = 0;
        return error;
    }
    const noRevoke = (w: World): Partial<CtApi> => ({ applyPermissions: (c) => (c[0]?.operation === 'save' ? w.ct.applyPermissions(c) : Promise.reject(new CtHttpError(500))) });
    const noDelete: Partial<CtApi> = { deleteGroup: () => Promise.reject(new CtHttpError(500)) };
    /** Another session: only what is stored is known. */
    const finish = async (w: World, o: { keepOld?: boolean } = {}, recheck = yes) => {
        const pending = (await w.storedAccess()).pendingGroupChange!;
        return finishGroupChange(w.ct, new ExtensionStore(new ChurchToolsKv(w.ct, 'ctpassstore')), { moduleId: 7, pending, ...o }, recheck);
    };

    it('stopped before the revoke: access holds the new group and names the old one; another session finishes', async () => {
        const w = await churchWorld();
        const error = await interrupted(w, noRevoke(w));
        expect(error.step).toBe('revoke');
        expect(error.saved).toBe(true);
        const stored = await w.storedAccess();
        expect(stored.groups[role].groupId).toBe(target);
        expect(stored.pendingGroupChange).toEqual({ role, oldGroupId: old, deleteOld: false });
        expect((await w.rights(oldRole))['ctpassstore:view']).toBeNull();
        await finish(w);
        expect(w.events).toEqual(['revoke']);
        expect(await w.rights(oldRole)).toEqual(kept);
        expect((await w.rights(role === 'users' ? 410 : 440))['churchgroup:view group']).toEqual([role === 'users' ? 43 : 40]);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
        expect((await w.fake.groupDetails(old)).id).toBe(old);
    });

    it('stopped before the revoke with the delete chosen: finishing revokes, then deletes', async () => {
        const w = await world();
        await interrupted(w, noRevoke(w), true);
        expect((await w.storedAccess()).pendingGroupChange).toEqual({ role, oldGroupId: old, deleteOld: true });
        await finish(w);
        expect(w.events).toEqual(['revoke', `delete ${old}`]);
        await expect(w.fake.groupDetails(old)).rejects.toMatchObject({ status: 404 });
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it('only the delete is left: finishing deletes and sends no rights', async () => {
        const w = await world();
        const error = await interrupted(w, noDelete, true);
        expect(error.step).toBe('delete');
        expect((await w.storedAccess()).pendingGroupChange).toEqual({ role, oldGroupId: old, deleteOld: true });
        await finish(w);
        expect(w.events).toEqual([`delete ${old}`]);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it('finishing without the delete keeps the group, but takes its rights', async () => {
        const w = await churchWorld();
        await interrupted(w, noRevoke(w), true);
        await finish(w, { keepOld: true });
        expect(w.events).toEqual(['revoke']);
        expect((await w.fake.groupDetails(old)).id).toBe(old);
        expect(await w.rights(oldRole)).toEqual(kept);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it('only the last save is left (the group is deleted already): finishing just clears the open change', async () => {
        const w = await world();
        await interrupted(w, noDelete, true);
        await w.fake.deleteGroup(old);
        await finish(w);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
        expect((await w.storedAccess()).groups[role].groupId).toBe(target);
    });

    it.each([
        ['a conflict', () => new ConflictError(9)],
        ['no answer', () => new CtHttpError(500)],
    ])('the last save fails (%s): the change says so, stays open, and can be finished', async (_what, cause) => {
        const w = await churchWorld();
        const save = w.store.saveAccess;
        w.store.saveAccess = (next, revision, drop) => (next.pendingGroupChange ? save(next, revision, drop) : Promise.reject(cause()));
        const error = await interrupted(w, {});
        expect(error.step).toBe('clear');
        expect(error.saved).toBe(true);
        expect(error.cause).toEqual(cause());
        expect((await w.storedAccess()).pendingGroupChange).toEqual({ role, oldGroupId: old, deleteOld: false });
        await finish(w);
        expect(w.events).toEqual([]);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it('the old group can’t be read: stops before anything is written', async () => {
        const w = await churchWorld();
        const error = await interrupted(w, { groupRoles: (id) => (id === old ? Promise.reject(new CtForbiddenError('no', 'view group')) : w.ct.groupRoles(id)) });
        expect(error.step).toBe('prepare');
        expect(await w.storedAccess()).toEqual(ACCESS_VALUE);
    });

    it('the group is the current one again (assigned elsewhere): it keeps its rights and isn’t deleted', async () => {
        const w = await world();
        await interrupted(w, noRevoke(w), true);
        const now = await w.store.readAccess();
        if (now.state !== 'ok') throw new Error('not ok');
        await w.store.saveAccess({ ...now.value, groups: { ...now.value.groups, [role]: { groupId: old, createdBySetup: true } } }, now.value.revision);
        w.events.length = 0;
        const before = await w.rights(oldRole);
        await finish(w);
        expect(w.events).toEqual([]);
        expect(await w.rights(oldRole)).toEqual(before);
        expect((await w.fake.groupDetails(old)).id).toBe(old);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it('the group now serves the other role: it keeps what that role needs and isn’t deleted', async () => {
        const w = await world();
        await interrupted(w, noRevoke(w), true);
        const other = role === 'users' ? 'admins' : 'users';
        const now = await w.store.readAccess();
        if (now.state !== 'ok') throw new Error('not ok');
        await w.store.saveAccess({ ...now.value, groups: { ...now.value.groups, [other]: { groupId: old, createdBySetup: true } } }, now.value.revision);
        await finish(w);
        expect((await w.rights(oldRole))['ctpassstore:view']).toBeNull();
        expect((await w.rights(oldRole))['ctpassstore:view custom data']).toEqual([11]);
        expect((await w.fake.groupDetails(old)).id).toBe(old);
        expect(await w.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it.each([
        ['revoke', 0, []],
        ['delete', 1, ['revoke']],
        ['clear', 2, ['revoke', 'delete']],
    ] as const)('the operator check runs before the step %s: it stops there and the change stays open', async (step, passes, events) => {
        const w = await world();
        await interrupted(w, noRevoke(w), true);
        let left: number = passes;
        const error = failure(await finish(w, {}, () => Promise.resolve(left-- > 0)).catch((e: unknown) => e));
        expect(error.step).toBe(step);
        expect(error.cause).toBeInstanceOf(NotOperatorError);
        expect(w.events.map((e) => e.split(' ')[0])).toEqual(events);
        expect((await w.storedAccess()).pendingGroupChange).toEqual({ role, oldGroupId: old, deleteOld: true });
    });

    it('an old group both roles share is never marked for deletion', async () => {
        const both = { groupId: old, createdBySetup: true };
        const w = await world({ access: { ...ACCESS_VALUE, groups: { users: both, admins: both } } });
        const save = w.store.saveAccess;
        w.store.saveAccess = (next, revision, drop) => (next.pendingGroupChange ? save(next, revision, drop) : Promise.reject(new CtHttpError(500)));
        await interrupted(w, {}, true);
        expect((await w.storedAccess()).pendingGroupChange).toEqual({ role, oldGroupId: old, deleteOld: false });
    });

    it('no second change while one is open: nothing is written', async () => {
        const w = await world();
        await interrupted(w, noRevoke(w));
        const stored = await w.storedAccess();
        const again: GroupChangeRequest = { ...request(), oldGroup: stored.groups[role], target: { kind: 'new', name: 'Noch eine', members: [] } };
        const error = failure(await changeGroup(w.ct, w.store, again, yes).catch((e: unknown) => e));
        expect(error.step).toBe('prepare');
        expect(error.saved).toBe(false);
        expect(error.cause).toBeInstanceOf(GroupChangedElsewhereError);
        expect(w.events).toEqual([]);
        expect(await w.storedAccess()).toEqual(stored);
    });
});

describe('finishGroupChange against what is stored', () => {
    const pending: PendingGroupChange = { role: 'users', oldGroupId: 44, deleteOld: true };
    const run = (w: Awaited<ReturnType<typeof world>>, shown: PendingGroupChange) => finishGroupChange(w.ct, w.store, { moduleId: 7, pending: shown }, yes);

    it('finished elsewhere already: nothing is written', async () => {
        const w = await world();
        await run(w, pending);
        expect(w.events).toEqual([]);
        expect((await w.fake.groupDetails(44)).id).toBe(44);
    });

    it.each([
        ['role', { ...pending, role: 'admins' as const }],
        ['group', { ...pending, oldGroupId: 43 }],
        ['delete', { ...pending, deleteOld: false }],
    ])('another open change than the one shown (%s): nothing is written', async (_what, shown) => {
        const w = await world({ access: { ...ACCESS_VALUE, pendingGroupChange: pending } });
        const error = failure(await run(w, shown).catch((e: unknown) => e));
        expect(error.cause).toBeInstanceOf(GroupChangedElsewhereError);
        expect(w.events).toEqual([]);
    });

    it('finished elsewhere between revoke and delete (the group kept there): it isn’t deleted here', async () => {
        const w = await world({ access: { ...ACCESS_VALUE, groups: { ...ACCESS_VALUE.groups, users: { groupId: 43, createdBySetup: false } }, pendingGroupChange: { ...pending, oldGroupId: 40 } } });
        const elsewhere: CtApi = {
            ...w.ct,
            applyPermissions: async (changes) => {
                await w.ct.applyPermissions(changes);
                await w.fake.updateValue(7, 12, 102, JSON.stringify({ ...ACCESS_VALUE, revision: 4, groups: { ...ACCESS_VALUE.groups, users: { groupId: 43, createdBySetup: false } } }));
            },
        };
        await finishGroupChange(elsewhere, w.store, { moduleId: 7, pending: { ...pending, oldGroupId: 40 } }, yes);
        expect(w.events).toEqual(['revoke']);
        expect((await w.fake.groupDetails(40)).id).toBe(40);
    });

    it('a planted open change on a church group takes only the table’s rights there', async () => {
        const w = await world({ access: { ...ACCESS_VALUE, pendingGroupChange: { ...pending, deleteOld: false } } });
        const churchdbView = w.ids.catalog.get('churchdb:view')!;
        await w.fake.applyPermissions([...changesFor('users', { kind: 'group', roleIds: [440] }, w.ids), { domainType: 'group_role', domainId: 440, operation: 'save', authId: churchdbView }]);
        await run(w, { ...pending, deleteOld: false });
        expect(await w.rights(440)).toEqual({ 'churchdb:view': null });
        expect(w.events).toEqual(['revoke', 'clear']);
    });

    it('without the OAuth client nothing is written and the change stays open (U3 would stay on the group)', async () => {
        const w = await world({ oauthClients: [], access: { ...ACCESS_VALUE, pendingGroupChange: pending } });
        const error = failure(await run(w, pending).catch((e: unknown) => e));
        expect(error.step).toBe('revoke');
        expect(error.cause).toBeInstanceOf(OAuthClientUnknownError);
        expect(w.events).toEqual([]);
        expect((await w.storedAccess()).pendingGroupChange).toEqual(pending);
    });
});
