import { describe, expect, it } from 'vitest';
import { ChurchToolsKv, type CtValue, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import type { AccessV2 } from '@/model/schemas';
import { ExtensionStore } from '@/store/repository';
import { loadMigrationFacts, machineClientsMovedOf } from './facts';

const OPERATOR = 1;
const MODULE = 7;
const NONE: Permissions = {
    view: true,
    'create custom category': true,
    'view custom category': [],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};
const OLD_CATEGORIES = [
    { id: 11, name: 'settings' },
    { id: 13, name: 'encryptionSettings' },
    { id: 14, name: 'passwordStore' },
    { id: 15, name: 'setupCompleted' },
];
const value = (id: number, dataCategoryId: number, v: unknown): CtValue => ({ id, dataCategoryId, value: typeof v === 'string' ? v : JSON.stringify(v) });

const key = (byte: number) => btoa(String.fromCharCode(...new Array<number>(32).fill(byte)));
const client = (id: string, keys: string[] = [key(1)]) => ({ id, name: id, publicKeys: keys, permissions: ['entries:read'], createdAt: '2026-01-02' });
const OLD = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 10, backendUrl: 'https://old.example' };
const STANDARD_VALUES = [value(101, 11, OLD), value(103, 13, { publicKey: 'PEM' }), value(104, 14, { personId: 5, secondaryPwd: 'AAAA' }), value(105, 15, { setupCompleted: true })];

/** The operator (a super admin) sees the categories and holds `view custom data` on `readable` only (as before the backup). */
function instance(categories = OLD_CATEGORIES, values: CtValue[] = STANDARD_VALUES, readable: number[] = categories.map((c) => c.id)) {
    const ct = createFakeChurchTools({
        moduleKey: 'ctpassstore',
        moduleId: MODULE,
        currentPersonId: OPERATOR,
        persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
        groups: [],
        categories: categories.map((c) => ({ ...c, shorty: c.name })),
        values,
        permissions: { ...NONE, 'view custom category': categories.map((c) => c.id), 'view custom data': readable },
        superAdminIds: [OPERATOR],
    });
    return { ct, store: new ExtensionStore(new ChurchToolsKv(ct, 'ctpassstore')) };
}
const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };

describe('loadMigrationFacts', () => {
    it('an old installation: the old settings raw, the marker, a key and entries, nothing moved; the setup facts as part A reads them', async () => {
        const { ct, store } = instance();
        const facts = await loadMigrationFacts(ct, store, context);
        expect(facts).toMatchObject({
            oldSettings: OLD,
            settingsIsV2: false,
            setupCompletedExists: true,
            machineClientsMoved: false,
            encryptionSettingsEmpty: false,
            passwordStoreHasEntries: true,
            operator: { operator: true },
            access: null,
            settings: null,
        });
        expect(facts.categories.access).toBe(false);
    });

    it('reads only: nothing is written and no right is granted', async () => {
        const { ct, store } = instance();
        const before = ct.dumpValues();
        const permissions = await ct.globalPermissions();
        await loadMigrationFacts(ct, store, context);
        expect(ct.dumpValues()).toEqual(before);
        expect(await ct.globalPermissions()).toEqual(permissions);
    });

    it('values it may not read yet (before the backup grants view custom data) are unknown, not empty', async () => {
        const { ct, store } = instance(OLD_CATEGORIES, STANDARD_VALUES, []);
        const facts = await loadMigrationFacts(ct, store, context);
        expect(facts).toMatchObject({ oldSettings: null, settingsIsV2: false, setupCompletedExists: true, encryptionSettingsEmpty: null, passwordStoreHasEntries: null });
    });

    it('a missing key with entries, and empty or missing categories', async () => {
        const { ct, store } = instance(OLD_CATEGORIES, [value(101, 11, OLD), value(104, 14, { personId: 5, secondaryPwd: 'AAAA' })]);
        expect(await loadMigrationFacts(ct, store, context)).toMatchObject({ encryptionSettingsEmpty: true, passwordStoreHasEntries: true });

        const only = instance([{ id: 11, name: 'settings' }], [value(101, 11, OLD)]);
        expect(await loadMigrationFacts(only.ct, only.store, context)).toMatchObject({ encryptionSettingsEmpty: true, passwordStoreHasEntries: false, setupCompletedExists: false });
    });

    it('settings already layout 2 (interrupted after step 9): no old settings any more, clients count as moved', async () => {
        const { ct, store } = instance(OLD_CATEGORIES, [value(101, 11, { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12 }), ...STANDARD_VALUES.slice(1)]);
        expect(await loadMigrationFacts(ct, store, context)).toMatchObject({ oldSettings: null, settingsIsV2: true, setupCompletedExists: true, machineClientsMoved: true });
    });

    it('a settings value that is not JSON is handed on as its text (the conversion names it), the newest of several wins', async () => {
        const broken = instance(OLD_CATEGORIES, [value(101, 11, '{nope'), ...STANDARD_VALUES.slice(1)]);
        expect((await loadMigrationFacts(broken.ct, broken.store, context)).oldSettings).toBe('{nope');

        const several = instance(OLD_CATEGORIES, [value(109, 11, { ...OLD, passwordLength: 20 }), value(101, 11, OLD), ...STANDARD_VALUES.slice(1)]);
        expect((await loadMigrationFacts(several.ct, several.store, context)).oldSettings).toEqual({ ...OLD, passwordLength: 20 });
    });

    it('an empty settings category: no old settings', async () => {
        const { ct, store } = instance(OLD_CATEGORIES, STANDARD_VALUES.slice(1));
        expect(await loadMigrationFacts(ct, store, context)).toMatchObject({ oldSettings: null, settingsIsV2: false });
    });
});

describe('loadMigrationFacts: duplicate settings values (I2)', () => {
    it('old values with differing content are told; identical ones are not', async () => {
        const differing = instance(OLD_CATEGORIES, [value(109, 11, { ...OLD, passwordLength: 20 }), value(101, 11, OLD), ...STANDARD_VALUES.slice(1)]);
        expect((await loadMigrationFacts(differing.ct, differing.store, context)).oldSettingsDiffer).toBe(true);
        // The same content with another key order is identical.
        const reordered = Object.fromEntries(Object.entries(OLD).reverse());
        const identical = instance(OLD_CATEGORIES, [value(109, 11, reordered), value(101, 11, OLD), ...STANDARD_VALUES.slice(1)]);
        expect((await loadMigrationFacts(identical.ct, identical.store, context)).oldSettingsDiffer).toBe(false);
        const single = instance();
        expect((await loadMigrationFacts(single.ct, single.store, context)).oldSettingsDiffer).toBe(false);
    });

    it('after step 9 wrote the newest value but before the older old ones were deleted: settings are read from the newest', async () => {
        const all = OLD_CATEGORIES.map((c) => c.id);
        const v2 = { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12, oauthClientId: 'c1' };
        const { ct, store } = instance(OLD_CATEGORIES, [value(109, 11, v2), value(101, 11, OLD), ...STANDARD_VALUES.slice(1)]);
        ct.setPermissions({ ...NONE, 'view custom category': all, 'edit custom category': all, 'view custom data': all, 'create custom data': all, 'edit custom data': all, 'delete custom data': all });
        const facts = await loadMigrationFacts(ct, store, context);
        expect(facts).toMatchObject({ settingsIsV2: true, oldSettingsDiffer: false, settings: { oauthClientId: 'c1' } });
    });

    describe('the newest value is the migration’s own only when it is exactly step 9’s conversion of the older ones (r2)', () => {
        const all = OLD_CATEGORIES.map((c) => c.id);
        const converted = { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12 };
        async function settingsRead(newest: unknown, older: unknown[] = [OLD]) {
            // The newest has the highest value ID.
            const settings = [value(200, 11, newest), ...older.map((o, i) => value(101 + i, 11, o))];
            const { ct, store } = instance(OLD_CATEGORIES, [...settings, ...STANDARD_VALUES.slice(1)]);
            ct.setPermissions({ ...NONE, 'view custom category': all, 'edit custom category': all, 'view custom data': all, 'create custom data': all, 'edit custom data': all, 'delete custom data': all });
            return (await loadMigrationFacts(ct, store, context)).settings;
        }

        it('an exact match (any key order, identical older duplicates) is accepted', async () => {
            expect(await settingsRead({ ...converted, oauthClientId: 'c1' })).toEqual({ oauthClientId: 'c1' });
            const reordered = Object.fromEntries(Object.entries({ ...converted, oauthClientId: 'c1' }).reverse());
            expect(await settingsRead(reordered, [OLD, OLD])).toEqual({ oauthClientId: 'c1' });
        });

        it('a planted backendUrl, a changed or extra field, or a missing or empty oauthClientId is refused', async () => {
            expect(await settingsRead({ ...converted, oauthClientId: 'c1', backendUrl: 'https://evil.example' })).toBeNull();
            expect(await settingsRead({ ...converted, oauthClientId: 'c1', passwordLength: 20 })).toBeNull();
            expect(await settingsRead({ ...converted, oauthClientId: 'c1', allowCustomPassword: true })).toBeNull();
            expect(await settingsRead({ ...converted, oauthClientId: 'c1', revision: 2 })).toBeNull();
            expect(await settingsRead({ ...converted, oauthClientId: '' })).toBeNull();
            expect(await settingsRead(converted)).toBeNull();
        });

        it('older values that differ, or that step 9 could not convert, are no proof either', async () => {
            expect(await settingsRead({ ...converted, oauthClientId: 'c1' }, [OLD, { ...OLD, passwordLength: 20 }])).toBeNull();
            expect(await settingsRead({ ...converted, oauthClientId: 'c1' }, [{ ...OLD, passwordLength: 4 }])).toBeNull();
        });
    });
});

describe('loadMigrationFacts: access not readable yet (N2)', () => {
    it("a category that exists without the operator's rights effective yet is unreadable, not missing", async () => {
        const v2 = { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12, oauthClientId: 'c1' };
        const categories = [...OLD_CATEGORIES, { id: 12, name: 'access' }];
        const { ct, store } = instance(categories, [value(101, 11, v2), value(102, 12, { schema: 2 }), ...STANDARD_VALUES.slice(1)]);
        expect(await loadMigrationFacts(ct, store, context)).toMatchObject({ access: null, settingsIsV2: true, accessUnreadable: true });
        // Settings without O1 are no such sign (before step 4 the operator never holds it).
        const fresh = instance(OLD_CATEGORIES, [value(101, 11, v2), ...STANDARD_VALUES.slice(1)]);
        expect((await loadMigrationFacts(fresh.ct, fresh.store, context)).accessUnreadable).toBe(false);
    });

    it('a missing access category is not unreadable', async () => {
        const { ct, store } = instance();
        expect((await loadMigrationFacts(ct, store, context)).accessUnreadable).toBe(false);
    });
});

describe('machineClientsMovedOf', () => {
    const access = (clients: unknown[]): AccessV2 =>
        ({ schema: 2, revision: 2, groups: { users: { groupId: 10, createdBySetup: true }, admins: { groupId: 11, createdBySetup: true } }, machineClients: clients }) as AccessV2;
    const old = (clients: unknown[]) => ({ ...OLD, machineClients: clients });

    it('true once every valid old client is in access', () => {
        expect(machineClientsMovedOf(old([client('radius'), client('other', [key(2)])]), access([client('radius'), client('other', [key(2)])]))).toBe(true);
        // Invalid old entries are dropped, never moved, so they don't count.
        expect(machineClientsMovedOf(old([client('radius'), { id: 'bad' }]), access([client('radius')]))).toBe(true);
    });

    it('false while one is missing, without access, or with nothing to move (the page is still shown once)', () => {
        expect(machineClientsMovedOf(old([client('radius'), client('other', [key(2)])]), access([client('radius')]))).toBe(false);
        expect(machineClientsMovedOf(old([client('radius')]), null)).toBe(false);
        expect(machineClientsMovedOf(old([]), access([]))).toBe(false);
        expect(machineClientsMovedOf(OLD, access([]))).toBe(false);
        expect(machineClientsMovedOf(null, access([]))).toBe(false);
    });
});
