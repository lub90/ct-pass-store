import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CtApi } from '@/ct/api';
import type { CtValue, Permissions } from '@/ct/types';
import { createFakeChurchTools } from '@/dev/fake-churchtools';
import { OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import { collectBackup, downloadBackup, BackupValueError } from './collect';
import { buildBackup } from './format';

const OPERATOR = 1;
const MODULE = 7;
const NOW = new Date('2026-11-16T10:00:00Z');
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

const V2 = [
    { id: 11, name: 'settings' },
    { id: 12, name: 'access' },
    { id: 13, name: 'encryptionSettings' },
    { id: 14, name: 'passwordStore' },
];
const OLD = [
    { id: 11, name: 'settings' },
    { id: 13, name: 'encryptionSettings' },
    { id: 14, name: 'passwordStore' },
    { id: 15, name: 'setupCompleted' },
];
const v = (id: number, dataCategoryId: number, value: unknown): CtValue => ({ id, dataCategoryId, value: typeof value === 'string' ? value : JSON.stringify(value) });

/** The operator (a super admin) sees the categories and holds `view custom data` on `readable` only. */
function instance(categories: { id: number; name: string }[], values: CtValue[], readable: number[] = []) {
    return createFakeChurchTools({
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
}
const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };
const SETTINGS = { schema: 2, revision: 3, backendUrl: 'https://pw.example' };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('collectBackup', () => {
    it('a v2 instance gives the four categories with their parsed values, without ChurchTools IDs', async () => {
        const ct = instance(V2, [v(101, 11, SETTINGS), v(102, 12, { schema: 2, revision: 1 }), v(103, 13, { publicKey: 'PEM' }), v(104, 14, { personId: 5, secondaryPwd: 'AAAA' })], [11, 12, 13, 14]);
        const file = await collectBackup(ct, context, OPERATOR, NOW, 'ct.example');
        expect(file).toEqual(
            buildBackup(
                { layout: 'v2', createdAt: NOW, instance: 'ct.example', extensionVersion: expect.any(String) as unknown as string },
                { settings: [SETTINGS], access: [{ schema: 2, revision: 1 }], encryptionSettings: [{ publicKey: 'PEM' }], passwordStore: [{ personId: 5, secondaryPwd: 'AAAA' }] },
            ),
        );
        expect(file.format).toBe('ctpassstore-backup');
        expect(file.layout).toBe('v2');
        expect(JSON.stringify(file)).not.toMatch(/"id"|dataCategoryId/);
    });

    it('an old instance gives layout "old" with setupCompleted and no access category', async () => {
        const ct = instance(OLD, [v(101, 11, { adminUsers: [1] }), v(105, 15, { done: true }), v(104, 14, { personId: 5, secondaryPwd: 'AAAA' })], []);
        const file = await collectBackup(ct, context, OPERATOR, NOW, 'ct.example');
        expect(file.layout).toBe('old');
        expect(file.categories).toEqual({ settings: [{ adminUsers: [1] }], encryptionSettings: [], passwordStore: [{ personId: 5, secondaryPwd: 'AAAA' }], setupCompleted: [{ done: true }] });
    });

    it('detects the layout on the highest-ID settings value, as startup and the migration do (F5)', async () => {
        const OLD_VALUE = { adminUsers: [1], readAccessUsers: [] };
        const newestOld = instance(V2, [v(101, 11, SETTINGS), v(109, 11, OLD_VALUE)], [11]);
        expect((await collectBackup(newestOld, context, OPERATOR, NOW, 'ct.example')).layout).toBe('old');
        const newestV2 = instance(V2, [v(109, 11, SETTINGS), v(101, 11, OLD_VALUE)], [11]);
        expect((await collectBackup(newestV2, context, OPERATOR, NOW, 'ct.example')).layout).toBe('v2');
    });

    it('an old instance in the middle of the migration leaves `access` out (the old layout has none; its restore deletes it)', async () => {
        const ct = instance([...OLD, { id: 12, name: 'access' }], [v(101, 11, { adminUsers: [1] }), v(102, 12, { schema: 2, revision: 1 }), v(105, 15, { setupCompleted: true })], []);
        const file = await collectBackup(ct, context, OPERATOR, NOW, 'ct.example');
        expect(file.layout).toBe('old');
        expect(file.categories).not.toHaveProperty('access');
        expect(file.categories.setupCompleted).toEqual([{ setupCompleted: true }]);
    });

    it('keeps duplicates, in the order ChurchTools lists them', async () => {
        const ct = instance(V2, [v(101, 14, { personId: 5, secondaryPwd: 'AAAA' }), v(102, 14, { personId: 5, secondaryPwd: 'BBBB' }), v(103, 14, { personId: 5, secondaryPwd: 'AAAA' })], [14]);
        const file = await collectBackup(ct, context, OPERATOR, NOW, 'ct.example');
        expect(file.categories.passwordStore).toEqual([
            { personId: 5, secondaryPwd: 'AAAA' },
            { personId: 5, secondaryPwd: 'BBBB' },
            { personId: 5, secondaryPwd: 'AAAA' },
        ]);
    });

    it('a category the operator could not read before is readable after the grant, and the grant only adds', async () => {
        const ct = instance(V2, [v(101, 11, SETTINGS), v(104, 14, { personId: 5, secondaryPwd: 'AAAA' })], [11]);
        await expect(ct.values(MODULE, 14)).rejects.toThrow();
        const apply = vi.spyOn(ct, 'applyPermissions');
        const file = await collectBackup(ct, context, OPERATOR, NOW, 'ct.example');
        expect(file.categories.passwordStore).toHaveLength(1);
        expect(apply.mock.calls.flatMap(([changes]) => changes).every((c) => c.operation === 'save' && c.domainType === 'person' && c.domainId === OPERATOR)).toBe(true);
        // View-all of the categories and `view custom data` on every category, one bulk call for the data right.
        const data = apply.mock.calls.flatMap(([changes]) => changes).find((c) => c.dataId?.length === 4);
        expect(data?.dataId?.slice().sort()).toEqual([11, 12, 13, 14]);
    });

    it('also makes setupCompleted readable on an old instance', async () => {
        const ct = instance(OLD, [v(105, 15, { done: true })], []);
        const file = await collectBackup(ct, context, OPERATOR, NOW, 'ct.example');
        expect(file.categories.setupCompleted).toEqual([{ done: true }]);
    });

    it('stops with an error naming the category when a value is not JSON, and writes nothing', async () => {
        const ct = instance(V2, [v(101, 11, SETTINGS), v(102, 14, 'not json {')], [11, 14]);
        const create = vi.spyOn(ct, 'createValue');
        const update = vi.spyOn(ct, 'updateValue');
        const del = vi.spyOn(ct, 'deleteValue');
        const error = await collectBackup(ct, context, OPERATOR, NOW, 'ct.example').catch((e: unknown) => e);
        expect(error).toBeInstanceOf(BackupValueError);
        expect((error as BackupValueError).category).toBe('passwordStore');
        expect([create, update, del].every((s) => s.mock.calls.length === 0)).toBe(true);
    });

    it('throws OperatorRightsNotEffectiveError when the grant never becomes effective', async () => {
        const ct = instance(V2, [v(101, 11, SETTINGS)], []);
        const stuck: CtApi = { ...ct, applyPermissions: async () => undefined, globalPermissions: async () => structuredClone(NONE) };
        // seeAllCategories reads the direct grant back too; let that one pass.
        const origin = ct.domainPermissions.bind(ct);
        stuck.domainPermissions = async (...args) => (await origin(...args)).concat([]);
        const result = collectBackup(stuck, context, OPERATOR, NOW, 'ct.example').catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await result).toBeInstanceOf(OperatorRightsNotEffectiveError);
    });
});

describe('downloadBackup', () => {
    it('offers one application/json Blob as a download with the file name, then revokes the object URL', async () => {
        const types: string[] = [];
        const revoked: string[] = [];
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (b: Blob) => (types.push(b.type), 'blob:x/1') });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: (u: string) => void revoked.push(u) });
        const clicks: string[] = [];
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            clicks.push(this.download);
        });
        downloadBackup(buildBackup({ layout: 'v2', createdAt: NOW, instance: 'ct.example', extensionVersion: '1' }, { settings: [] }));
        await vi.runAllTimersAsync();
        expect(types).toEqual(['application/json']);
        expect(clicks).toHaveLength(1);
        expect(clicks[0]).toMatch(/^ctpassstore-backup-ct\.example-2026-11-1[56]\.json$/);
        expect(revoked).toEqual(['blob:x/1']);
        expect(document.querySelector('a[download]')).toBeNull();
    });
});
