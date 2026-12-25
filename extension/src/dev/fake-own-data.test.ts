import { createFakeChurchTools } from 'ct-utils/testing';
import { describe, expect, it } from 'vitest';
import { withOwnDataLevel } from './fake-own-data';

const OWN = 'security level view own data';
const fake = (superAdminIds = [1]) =>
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

    it('stays atomic and keeps the fake’s own rules: a refused bulk grants nothing', async () => {
        const ct = fake();
        const authId = (await ct.permissionDefinitions()).get(`churchdb:${OWN}`)!;
        await expect(ct.applyPermissions([save(authId, [2]), save(999_999, [1])])).rejects.toMatchObject({ status: 400 });
        expect(await ct.domainPermissions('person', 2)).toEqual([]);
        await expect(fake([]).applyPermissions([save(authId, [2])])).rejects.toThrow();
    });
});
