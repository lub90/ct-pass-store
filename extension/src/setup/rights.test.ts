import { describe, expect, it } from 'vitest';
import type { PermissionCatalog } from 'ct-utils';
import { changesFor, RIGHTS, type RightIds } from './rights';

/** A catalog shaped like the fake's: the module at 2050 …, the other modules at 101 …. */
const CATALOG: PermissionCatalog = new Map([
    ['ctpassstore:view', 2050],
    ['ctpassstore:view custom category', 2051],
    ['ctpassstore:create custom category', 2052],
    ['ctpassstore:edit custom category', 2053],
    ['ctpassstore:delete custom category', 2054],
    ['ctpassstore:view custom data', 2055],
    ['ctpassstore:create custom data', 2056],
    ['ctpassstore:edit custom data', 2057],
    ['ctpassstore:delete custom data', 2058],
    ['churchcore:administer settings', 101],
    ['churchcore:administer persons', 102],
    ['churchcore:administer custom modules', 103],
    ['churchcore:login to external system', 104],
    ['churchgroup:view group', 105],
    ['churchdb:view', 106],
    ['churchdb:view alldata', 107],
    ['churchdb:view archive', 108],
    ['churchdb:view hidden persons', 109],
    ['churchdb:security level view own data', 110],
]);

const IDS: RightIds = {
    catalog: CATALOG,
    categories: { settings: 1, access: 2, encryptionSettings: 3, passwordStore: 4 },
    oauthClientId: 9,
    usersGroupId: 20,
    departmentIds: [1, 2],
};

const ALL = ['settings', 'access', 'encryptionSettings', 'passwordStore'];

describe('the rights table', () => {
    it('has exactly the rows of wizard spec 3.2', () => {
        expect(RIGHTS.map((r) => [r.id, r.holder, `${r.module}:${r.key}`, r.on])).toEqual([
            ['U1', 'users', 'ctpassstore:view', null],
            ['U2', 'users', 'ctpassstore:view custom category', ['settings']],
            ['U2', 'users', 'ctpassstore:view custom data', ['settings']],
            ['U3', 'users', 'churchcore:login to external system', 'oauthClient'],
            ['A1', 'admins', 'ctpassstore:view', null],
            ['A1', 'admins', 'ctpassstore:view custom category', ['settings']],
            ['A1', 'admins', 'ctpassstore:view custom data', ['settings']],
            ['A1', 'admins', 'churchcore:login to external system', 'oauthClient'],
            ['A2', 'admins', 'ctpassstore:view custom category', ['access']],
            ['A2', 'admins', 'ctpassstore:view custom data', ['access']],
            ['A5', 'admins', 'churchgroup:view group', 'usersGroup'],
            ['S1', 'serviceUser', 'ctpassstore:view', null],
            ['S2', 'serviceUser', 'ctpassstore:view custom category', ALL],
            ['S2', 'serviceUser', 'ctpassstore:view custom data', ALL],
            ['S3', 'serviceUser', 'ctpassstore:create custom data', ['passwordStore']],
            ['S3', 'serviceUser', 'ctpassstore:edit custom data', ['passwordStore']],
            ['S3', 'serviceUser', 'ctpassstore:delete custom data', ['passwordStore']],
            ['S4', 'serviceUser', 'churchdb:view', null],
            ['S4', 'serviceUser', 'churchdb:view alldata', 'allDepartments'],
            ['S4', 'serviceUser', 'churchdb:view archive', null],
            ['S4', 'serviceUser', 'churchdb:view hidden persons', null],
            ['S4', 'serviceUser', 'churchdb:security level view own data', 'ownData'],
            ...['view custom category', 'view custom data', 'create custom data', 'edit custom data', 'delete custom data'].map((key) => ['O1', 'operator', `ctpassstore:${key}`, ALL]),
        ]);
    });

    it('has no A3 (removed, W2) and no A4 (members read their own group without a right)', () => {
        expect(RIGHTS.some((r) => r.id === 'A4' || (r.id as string) === 'A3')).toBe(false);
    });

    it('no row grants a category create/edit/delete right or a write right on encryptionSettings', () => {
        // O1 (operator, a person, not a role) writes encryptionSettings by wizard spec 3.2; "never granted" (16.2) is about roles.
        const roleRows = RIGHTS.filter((r) => r.holder !== 'operator');
        for (const row of roleRows) {
            expect(['create custom category', 'edit custom category', 'delete custom category'], row.id).not.toContain(row.key);
            if (['create custom data', 'edit custom data', 'delete custom data'].includes(row.key)) {
                expect(row.on, row.id).not.toContain('encryptionSettings');
            }
        }
        // And no role writes settings or access, and users and admins have nothing on passwordStore.
        for (const row of roleRows.filter((r) => r.key.endsWith('custom data') && !r.key.startsWith('view'))) expect(row.on).toEqual(['passwordStore']);
        for (const row of roleRows.filter((r) => r.holder !== 'serviceUser')) expect(Array.isArray(row.on) ? row.on : []).not.toContain('passwordStore');
    });
});

describe('changesFor', () => {
    it('gives S1–S4 as person changes for the service user', () => {
        expect(changesFor('serviceUser', { kind: 'person', personId: 77 }, IDS)).toEqual([
            { domainType: 'person', domainId: 77, operation: 'save', authId: 2050 },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 2051, dataId: [1, 2, 3, 4] },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 2055, dataId: [1, 2, 3, 4] },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 2056, dataId: [4] },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 2057, dataId: [4] },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 2058, dataId: [4] },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 106 },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 107, dataId: [1, 2] },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 108 },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 109 },
            { domainType: 'person', domainId: 77, operation: 'save', authId: 110, dataId: [2] },
        ]);
    });

    it('gives one change per role and right for the admins (A1 and A2 merged per right)', () => {
        const changes = changesFor('admins', { kind: 'group', roleIds: [31, 32] }, IDS);
        const forRole = (roleId: number) => [
            { domainType: 'group_role', domainId: roleId, operation: 'save', authId: 2050 },
            { domainType: 'group_role', domainId: roleId, operation: 'save', authId: 2051, dataId: [1, 2] },
            { domainType: 'group_role', domainId: roleId, operation: 'save', authId: 2055, dataId: [1, 2] },
            { domainType: 'group_role', domainId: roleId, operation: 'save', authId: 104, dataId: [9] },
            { domainType: 'group_role', domainId: roleId, operation: 'save', authId: 105, dataId: [20] },
        ];
        expect(changes).toEqual([...forRole(31), ...forRole(32)]);
        // ChurchTools gets each (domain, right) once per bulk.
        expect(new Set(changes.map((c) => `${c.domainId}:${c.authId}`)).size).toBe(changes.length);
    });

    it('gives U1–U3 for the users group and O1 for the operator', () => {
        expect(changesFor('users', { kind: 'group', roleIds: [40] }, IDS).map((c) => [c.authId, c.dataId])).toEqual([
            [2050, undefined],
            [2051, [1]],
            [2055, [1]],
            [104, [9]],
        ]);
        const o1 = changesFor('operator', { kind: 'person', personId: 5 }, IDS);
        expect(o1.map((c) => c.authId)).toEqual([2051, 2055, 2056, 2057, 2058]);
        expect(o1.every((c) => c.domainType === 'person' && c.domainId === 5 && c.dataId?.join() === '1,2,3,4')).toBe(true);
    });

    it('leaves out the login right only when asked (setup step 5: the OAuth client comes in step 7)', () => {
        const ids = { ...IDS, oauthClientId: undefined };
        expect(changesFor('users', { kind: 'group', roleIds: [40] }, ids, { without: 'oauthClient' }).map((c) => c.authId)).toEqual([2050, 2051, 2055]);
        expect(changesFor('admins', { kind: 'group', roleIds: [41] }, ids, { without: 'oauthClient' }).map((c) => c.authId)).toEqual([2050, 2051, 2055, 105]);
        // With the client known, the option still leaves only the login right out.
        expect(changesFor('users', { kind: 'group', roleIds: [40] }, IDS, { without: 'oauthClient' }).some((c) => c.authId === 104)).toBe(false);
    });

    it('refuses when an ID the table needs is missing, instead of granting less', () => {
        const users = { kind: 'group' as const, roleIds: [40] };
        expect(() => changesFor('users', users, { ...IDS, oauthClientId: undefined })).toThrow('oauthClient');
        expect(() => changesFor('admins', users, { ...IDS, usersGroupId: undefined })).toThrow('usersGroup');
        expect(() => changesFor('serviceUser', { kind: 'person', personId: 7 }, { ...IDS, departmentIds: [] })).toThrow('department');
        const catalog = new Map(CATALOG);
        catalog.delete('churchdb:view archive');
        expect(() => changesFor('serviceUser', { kind: 'person', personId: 7 }, { ...IDS, catalog })).toThrow('churchdb:view archive');
        expect(() => changesFor('users', { kind: 'group', roleIds: [] }, IDS)).toThrow('role');
    });

    it('refuses a holder on the wrong kind of target, so no role ever gets O1 or S1–S4', () => {
        const person = { kind: 'person' as const, personId: 5 };
        const roles = { kind: 'group' as const, roleIds: [40] };
        // Data reaches this from anywhere at runtime; the overloads alone don't stop it.
        const call = changesFor as (holder: string, target: unknown, ids: RightIds) => unknown;
        expect(() => call('operator', roles, IDS)).toThrow('operator');
        expect(() => call('serviceUser', roles, IDS)).toThrow('serviceUser');
        expect(() => call('users', person, IDS)).toThrow('users');
        expect(() => call('admins', person, IDS)).toThrow('admins');
        expect(() => call('nobody', person, IDS)).toThrow('nobody');
        expect(() => call('admins', { kind: 'group', roleIds: [0] }, IDS)).toThrow();
    });
});
