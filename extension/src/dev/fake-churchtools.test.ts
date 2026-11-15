/** Fake-only controls (not part of the contract). */
import { describe, expect, it } from 'vitest';
import { CtForbiddenError } from '@/ct/errors';
import { createFakeChurchTools, type FakeCtSeed } from './fake-churchtools';

const NONE = {
    view: true,
    'create custom category': false,
    'view custom category': [],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [1],
    'edit custom data': [],
    'delete custom data': [],
};

describe('fake ChurchTools dumpValues', () => {
    it('returns every value, also of categories the person cannot read, as copies', async () => {
        const fake = createFakeChurchTools({
            moduleKey: 'k',
            moduleId: 7,
            currentPersonId: 1,
            persons: [{ id: 1, firstName: 'A', lastName: 'B' }],
            groups: [],
            categories: [{ id: 1, name: 'one', shorty: 'one' }, { id: 2, name: 'two', shorty: 'two' }],
            values: [{ id: 5, dataCategoryId: 2, value: '"x"' }],
            permissions: NONE,
        });
        await fake.createValue(7, 1, '"y"');
        const dump = fake.dumpValues();
        expect(dump).toEqual([
            { id: 5, dataCategoryId: 2, value: '"x"' },
            { id: 6, dataCategoryId: 1, value: '"y"' },
        ]);
        dump[0]!.value = 'changed';
        expect(fake.dumpValues()[0]!.value).toBe('"x"');
    });
});

const seed = (over: Partial<FakeCtSeed> = {}): FakeCtSeed => ({
    moduleKey: 'k',
    moduleId: 7,
    currentPersonId: 1,
    persons: [
        { id: 1, firstName: 'A', lastName: 'B' },
        { id: 2, firstName: 'C', lastName: 'D' },
    ],
    groups: [],
    categories: [],
    values: [],
    permissions: NONE,
    ...over,
});

describe('fake ChurchTools rights catalog and admin gate', () => {
    it('lists the rights in the order measured on the instance (2050 … 2058)', async () => {
        const catalog = await createFakeChurchTools(seed({ superAdminIds: [1] })).permissionDefinitions();
        expect([...catalog]).toEqual([
            ['k:view', 2050],
            ['k:view custom category', 2051],
            ['k:create custom category', 2052],
            ['k:edit custom category', 2053],
            ['k:delete custom category', 2054],
            ['k:view custom data', 2055],
            ['k:create custom data', 2056],
            ['k:edit custom data', 2057],
            ['k:delete custom data', 2058],
        ]);
    });

    it('answers definitions, origins and holders with 403 (missing administer persons) for a non-admin', async () => {
        const fake = createFakeChurchTools(seed());
        for (const call of [() => fake.permissionDefinitions(), () => fake.permissionOrigins(1), () => fake.permissionHolders(2050)]) {
            const e = await call().catch((x: unknown) => x);
            expect(e).toBeInstanceOf(CtForbiddenError);
            expect(e).toMatchObject({ missing: 'administer persons' });
        }
    });

    it('a super admin (seed superAdminIds) may read them, and has the superAdmin origin on every right', async () => {
        const fake = createFakeChurchTools(seed({ superAdminIds: [1] }));
        const origins = await fake.permissionOrigins(1);
        expect(origins).toHaveLength(9);
        expect(origins.every((o) => o.originTypes.includes('superAdmin'))).toBe(true);
        await expect(fake.permissionHolders(2050)).resolves.toEqual([{ personId: 1, originTypes: expect.arrayContaining(['superAdmin']) }]);
        // The origin lists the right, but a super admin doesn't hold the module's rights by that alone.
        expect(await fake.globalPermissions()).toMatchObject({ 'create custom category': false });
        // The gate follows the current person: the same fake as a non-admin is refused.
        await expect(fake.as(2).permissionOrigins(2)).rejects.toBeInstanceOf(CtForbiddenError);
    });
});
