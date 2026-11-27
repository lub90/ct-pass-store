import forge from 'node-forge';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CtApi, CtValue, Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { BackupUnreadableError, collectBackup } from '@/backup/collect';
import { buildBackup, readBackup } from '@/backup/format';
import { DEMO_OLD_PUBLIC_KEY } from '@/dev/demo-data';
import { V000_BACKUP } from './backup';

/** Reading and collecting old files (layout old) with the support of the old installation (v0.0.0). */

let pem: string;
beforeAll(() => {
    pem = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 4096, e: 0x10001 }).publicKey);
}, 120_000);

const g = { groupId: 1, createdBySetup: false };
const settings = { schema: 2, revision: 3, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 16 };
const access = { schema: 2, revision: 1, groups: { users: g, admins: g }, machineClients: [] };
const pwd = { personId: 7, secondaryPwd: 'QUJDREVGRw==' };
const oldSettings = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [2], passwordLength: 8, backendUrl: 'https://b.example/api' };
const meta = { layout: 'old' as const, createdAt: new Date('2026-11-15T10:00:00Z'), instance: 'example.church.tools', extensionVersion: '1.2.3' };
const parse = (o: unknown) => readBackup(JSON.stringify(o), V000_BACKUP);
const base = (extra: object = {}) => ({ format: 'ctpassstore-backup', formatVersion: 1, layout: 'old', createdAt: '2026-11-15T10:00:00.000Z', instance: 'x.church.tools', extensionVersion: '1', categories: {}, ...extra });
const problem = (r: ReturnType<typeof readBackup>) => (r.ok ? null : r.problem);
const dup = (category: string) => ({ kind: 'invalid', category, duplicates: true });

describe('readBackup of an old file with V000_BACKUP', () => {
    it('old, with setupCompleted', () => {
        const cats = { settings: [oldSettings], encryptionSettings: [{ publicKey: pem }], passwordStore: [pwd], setupCompleted: [{ setupCompleted: true }] };
        const r = readBackup(JSON.stringify(buildBackup(meta, cats)), V000_BACKUP);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.file.categories.setupCompleted).toEqual([{ setupCompleted: true }]);
    });
    it('collapses identical duplicates in the old layout', () => {
        const reordered = Object.fromEntries(Object.entries(oldSettings).reverse());
        const r = parse(base({ categories: { settings: [oldSettings, reordered], encryptionSettings: [{ publicKey: pem }, { publicKey: pem }] } }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.file.categories.settings).toEqual([oldSettings]);
        expect(r.file.categories.encryptionSettings).toEqual([{ publicKey: pem }]);
    });
    it('refuses differing duplicates in settings, naming the category (F7)', () => {
        expect(problem(parse(base({ categories: { settings: [oldSettings, { ...oldSettings, adminUsers: [9] }] } })))).toEqual(dup('settings'));
        // Arrays keep their order: a reordered list is a different value.
        expect(problem(parse(base({ categories: { settings: [{ ...oldSettings, adminUsers: [1, 2] }, { ...oldSettings, adminUsers: [2, 1] }] } })))).toEqual(dup('settings'));
    });
    it('allows duplicates in setupCompleted', () => {
        expect(parse(base({ categories: { setupCompleted: [{ setupCompleted: true }, { setupCompleted: true }] } })).ok).toBe(true);
    });
    it('an old file with access is invalid', () => {
        expect(problem(parse(base({ categories: { access: [access] } })))).toEqual({ kind: 'invalid', category: 'access' });
    });
    it('refuses setupCompleted in a v2 file, with and without the support', () => {
        const text = JSON.stringify({ ...base({ layout: 'v2' }), categories: { setupCompleted: [{ setupCompleted: true }] } });
        expect(readBackup(text, V000_BACKUP)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'setupCompleted' } });
        expect(readBackup(text)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'setupCompleted' } });
    });
    it('old layout uses the old settings schema', () => {
        expect(parse(base({ categories: { settings: [oldSettings] } })).ok).toBe(true);
        expect(problem(parse(base({ categories: { settings: [settings] } })))).toEqual({ kind: 'invalid', category: 'settings', index: 0 });
    });
});

describe('V000_BACKUP', () => {
    it('names the marker, the category an old file never holds, and the text of a half-migrated instance', () => {
        expect(V000_BACKUP).toMatchObject({ marker: { name: 'setupCompleted', shorty: 'setC' }, absent: ['access'], texts: { halfMigrated: 'backup.halfMigrated' } });
    });
    it('a collected old file is half-migrated when its newest settings are already layout 2', () => {
        expect(V000_BACKUP.halfMigrated({ schema: 2, revision: 1 })).toBe(true);
        expect(V000_BACKUP.halfMigrated({ adminUsers: [1] })).toBe(false);
        expect(V000_BACKUP.halfMigrated(undefined)).toBe(false);
    });
});

describe('collectBackup of an old installation with V000_BACKUP', () => {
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
    const v = (id: number, dataCategoryId: number, value: unknown): CtValue => ({ id, dataCategoryId, value: JSON.stringify(value) });
    /** The operator (a super admin) sees the categories and holds `view custom data` on `readable` only. */
    const instance = (categories: { id: number; name: string }[], values: CtValue[], readable: number[] = []) =>
        createFakeChurchTools({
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
    const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };
    const collect = (ct: CtApi) => collectBackup(ct, context, OPERATOR, NOW, 'ct.example', V000_BACKUP);
    const SETTINGS = { schema: 2, revision: 3, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 16, backendUrl: 'https://pw.example' };
    const ACCESS = { schema: 2, revision: 1, groups: { users: { groupId: 40, createdBySetup: true }, admins: { groupId: 41, createdBySetup: true } }, machineClients: [] };
    const OLD_SETTINGS = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 8, backendUrl: 'https://pw.example' };
    const KEY = { publicKey: DEMO_OLD_PUBLIC_KEY };
    const MARKER = { setupCompleted: true };

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('an old instance gives layout "old" with setupCompleted and no access category', async () => {
        const file = await collect(instance(OLD, [v(101, 11, OLD_SETTINGS), v(105, 15, MARKER), v(104, 14, { personId: 5, secondaryPwd: 'AAAA' })], []));
        expect(file.layout).toBe('old');
        expect(file.categories).toEqual({ settings: [OLD_SETTINGS], encryptionSettings: [], passwordStore: [{ personId: 5, secondaryPwd: 'AAAA' }], setupCompleted: [MARKER] });
    });

    it('detects the layout on the highest-ID settings value, as startup and the migration do (F5)', async () => {
        // Probed below the reader's check: a file with both a v2 and an old settings value is refused by it.
        const unreadableOf = async (ct: CtApi) => (await collect(ct).catch((e: unknown) => e)) as BackupUnreadableError;
        expect((await unreadableOf(instance(V2, [v(101, 11, SETTINGS), v(109, 11, OLD_SETTINGS)], [11]))).layout).toBe('old');
        expect((await unreadableOf(instance(V2, [v(109, 11, SETTINGS), v(101, 11, OLD_SETTINGS)], [11]))).layout).toBe('v2');
    });

    it('an old instance in the middle of the migration leaves `access` out (the old layout has none; its restore deletes it)', async () => {
        const file = await collect(instance([...OLD, { id: 12, name: 'access' }], [v(101, 11, OLD_SETTINGS), v(102, 12, ACCESS), v(105, 15, MARKER)], []));
        expect(file.layout).toBe('old');
        expect(file.categories).not.toHaveProperty('access');
        expect(file.categories.setupCompleted).toEqual([{ setupCompleted: true }]);
    });

    it('also makes setupCompleted readable on an old instance', async () => {
        const file = await collect(instance(OLD, [v(105, 15, MARKER)], []));
        expect(file.categories.setupCompleted).toEqual([MARKER]);
    });

    it("a collected old file reads back with the restore's reader and the support (I3)", async () => {
        const oldFile = await collect(instance(OLD, [v(101, 11, OLD_SETTINGS), v(103, 13, KEY), v(104, 14, { personId: 5, secondaryPwd: 'AAAA' }), v(105, 15, MARKER)], []));
        expect(readBackup(JSON.stringify(oldFile), V000_BACKUP)).toMatchObject({ ok: true, file: { layout: 'old', categories: oldFile.categories } });
    });

    describe('a file the restore would refuse is never returned (I3)', () => {
        const refused = async (ct: CtApi) => {
            const error = await collect(ct).catch((e: unknown) => e);
            expect(error).toBeInstanceOf(BackupUnreadableError);
            return error as BackupUnreadableError;
        };

        it("a half-migrated instance (settings already v2, the marker still there) carries the support's text", async () => {
            const error = await refused(instance([...OLD, { id: 12, name: 'access' }], [v(101, 11, SETTINGS), v(102, 12, ACCESS), v(105, 15, MARKER)]));
            expect(error).toMatchObject({ outdatedText: 'backup.halfMigrated', category: 'settings', layout: 'old' });
        });

        it('differing duplicates in the old settings', async () => {
            const error = await refused(instance(OLD, [v(101, 11, OLD_SETTINGS), v(102, 11, { ...OLD_SETTINGS, passwordLength: 20 }), v(105, 15, MARKER)]));
            expect(error).toMatchObject({ outdatedText: null, category: 'settings', duplicates: true, layout: 'old' });
        });

        it('differing duplicates in v2 settings, with the support given', async () => {
            const error = await refused(instance(V2, [v(101, 11, SETTINGS), v(102, 11, { ...SETTINGS, passwordLength: 20 })]));
            expect(error).toMatchObject({ outdatedText: null, category: 'settings', duplicates: true, layout: 'v2' });
        });
    });
});
