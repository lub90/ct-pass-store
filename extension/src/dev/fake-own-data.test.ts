import { createFakeChurchTools } from 'ct-utils/testing';
import { describe, expect, it } from 'vitest';
import { withOwnDataLevel } from './fake-own-data';

const OWN = 'security level view own data';
const fake = (superAdminIds = [1], statusLevel?: number) =>
    withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: 1,
            persons: [1, 2].map((id) => ({ id, firstName: 'P', lastName: 'X' })),
            groups: [],
            categories: [],
            values: [],
            permissions: { view: true, 'create custom category': false, 'view custom category': [], 'edit custom category': [], 'delete custom category': [], 'view custom data': [], 'create custom data': [], 'edit custom data': [], 'delete custom data': [] },
            superAdminIds,
        }),
        statusLevel,
    );
const save = (authId: number, dataId: number[]) => ({ domainType: 'person' as const, domainId: 2, operation: 'save' as const, authId, dataId });

describe('withOwnDataLevel', () => {
    it('adds the right: a save adds to the row, the highest level is effective (measured 2026-12-25)', async () => {
        const ct = fake();
        const authId = (await ct.permissionDefinitions()).get(`churchdb:${OWN}`)!;
        const own = async () => (await ct.permissionOrigins(2)).filter((o) => o.auth === OWN).map((o) => o.effectiveValue);
        expect(await own()).toEqual([]);
        await ct.applyPermissions([save(authId, [1])]);
        await ct.applyPermissions([save(authId, [2])]);
        expect(await own()).toEqual([[2]]);
        expect(await ct.domainPermissions('person', 2)).toEqual([{ authId, dataId: [1, 2] }]);
        await ct.applyPermissions([{ ...save(authId, [1, 2]), operation: 'delete' }]);
        expect(await own()).toEqual([]);
        expect(await ct.domainPermissions('person', 2)).toEqual([]);
    });

    it('replace clears the row first', async () => {
        const ct = fake();
        const authId = (await ct.permissionDefinitions()).get(`churchdb:${OWN}`)!;
        await ct.applyPermissions([save(authId, [1, 3])]);
        await ct.applyPermissions([{ ...save(authId, [2]), operation: 'replace' }]);
        expect(await ct.domainPermissions('person', 2)).toEqual([{ authId, dataId: [2] }]);
    });

    it('keeps a person apart from a status with the same ID, in grants and in reads', async () => {
        const ct = fake();
        const authId = (await ct.permissionDefinitions()).get(`churchdb:${OWN}`)!;
        await ct.applyPermissions([{ ...save(authId, [2]), domainType: 'status' }]);
        expect(await ct.domainPermissions('person', 2)).toEqual([]);
        await ct.applyPermissions([save(authId, [2])]);
        await ct.applyPermissions([{ ...save(authId, [2]), operation: 'delete' }]);
        expect(await ct.domainPermissions('status', 2)).toEqual([{ authId, dataId: [2] }]);
    });

    it('every status gives the wanted level until it is changed; other domains don’t', async () => {
        const ct = fake([1], 1);
        const authId = (await ct.permissionDefinitions()).get(`churchdb:${OWN}`)!;
        await ct.applyPermissions([{ ...save(authId, [1]), domainType: 'status', operation: 'delete' }]);
        expect(await ct.domainPermissions('status', 0)).toEqual([{ authId, dataId: [1] }]);
        expect(await ct.domainPermissions('status', 2)).toEqual([]);
        expect(await ct.domainPermissions('group_role', 0)).toEqual([]);
        expect(await ct.domainPermissions('person', 2)).toEqual([]);
    });

    it('its as() views have the right too', async () => {
        const ct = fake([1, 2]);
        expect((await ct.as(2).permissionDefinitions()).has(`churchdb:${OWN}`)).toBe(true);
    });

    it('stays atomic and keeps the fake’s own rules: a refused bulk grants nothing', async () => {
        const ct = fake();
        const authId = (await ct.permissionDefinitions()).get(`churchdb:${OWN}`)!;
        await expect(ct.applyPermissions([save(authId, [2]), save(999_999, [1])])).rejects.toMatchObject({ status: 400 });
        expect(await ct.domainPermissions('person', 2)).toEqual([]);
        await expect(fake([]).applyPermissions([save(authId, [2])])).rejects.toThrow();
    });
});
