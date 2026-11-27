import forge from 'node-forge';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChurchToolsKv, type CtApi, type CtValue, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { BackupUnreadableError, collectBackup } from '@/backup/collect';
import { buildBackup, readBackup, type BackupCategory, type ParsedBackup } from '@/backup/format';
import { planRestore, type CurrentState, type RestorePlan, type WriteStep } from '@/backup/plan';
import { executeRestore, RestoreError } from '@/backup/restore';
import { rsaKeyFingerprint } from '@/crypto/fingerprint';
import { DEMO_OLD_PUBLIC_KEY } from '@/dev/demo-data';
import { ExtensionStore } from '@/store/repository';
import { V000_BACKUP } from './backup';
import { deleteSetupCompleted, grantSetupCompleted, SETUP_COMPLETED } from './marker';

/** Reading, collecting, planning and restoring old files (layout old) with the support of the old installation (v0.0.0). */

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
        expect(V000_BACKUP).toMatchObject({ marker: { name: 'setupCompleted', shorty: 'setC' }, absent: ['access'], texts: { halfMigrated: 'migration.backupHalfMigrated' } });
    });
    it("gives the old file's write order, the marker's rules and the text of a kept marker", () => {
        expect(V000_BACKUP.marker).toBe(SETUP_COMPLETED);
        expect(V000_BACKUP.order).toEqual(['encryptionSettings', 'passwordStore', 'setupCompleted', 'settings']);
        expect(V000_BACKUP.grantMarker).toBe(grantSetupCompleted);
        expect(V000_BACKUP.deleteMarker).toBe(deleteSetupCompleted);
        expect(V000_BACKUP.texts.markerKept).toBe('migration.restore.markerKept');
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
            expect(error).toMatchObject({ outdatedText: 'migration.backupHalfMigrated', category: 'settings', layout: 'old' });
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

describe('planRestore with V000_BACKUP', () => {
    const file = (categories: Partial<Record<BackupCategory, unknown[]>>, over: Partial<ParsedBackup> = {}): ParsedBackup => ({
        format: 'ctpassstore-backup',
        formatVersion: 1,
        layout: 'v2',
        createdAt: '2026-11-16T10:00:00.000Z',
        instance: 'church.example.org',
        extensionVersion: '1.0.0',
        categories,
        ...over,
    });
    const state = (categories: CurrentState['categories'] = {}, over: Partial<CurrentState> = {}): CurrentState => ({
        instance: 'church.example.org',
        categories,
        missingCategories: [],
        ...over,
    });
    const pw = (n: number) => ({ personId: n, secondaryPwd: 'QUJD' });
    const plan = (f: ParsedBackup, s: CurrentState) => planRestore(f, s, V000_BACKUP);
    const valuesOf = (p: RestorePlan, category: BackupCategory) => p.writes.find((w) => w.category === category)?.values;

    it('plans the old layout with setupCompleted before settings', () => {
        const p = plan(
            file({ settings: [{}], setupCompleted: [{}], passwordStore: [pw(1)], encryptionSettings: [{ publicKey: 'k' }] }, { layout: 'old' }),
            state(),
        );
        expect(p.writes.map((w) => w.category)).toEqual(['encryptionSettings', 'passwordStore', 'setupCompleted', 'settings']);
        expect(p.layout).toBe('old');
    });

    it('deletes setupCompleted last when a v2 file goes into an instance that has it', () => {
        const p = plan(file({ settings: [{}], access: [{}] }), state({ setupCompleted: [{}, {}] }));
        expect(p.writes.map((w) => w.category)).toEqual(['access', 'settings', 'setupCompleted']);
        expect(p.writes.at(-1)).toEqual({ category: 'setupCompleted', deleteCount: 2, values: [] });
        expect(p.layout).toBe('v2');
    });

    it('deletes the setupCompleted category (I1) after settings when the restored settings hold backendUrl', () => {
        const settings = { schema: 2, revision: 1, backendUrl: 'https://pw.example' };
        const p = plan(file({ settings: [settings], access: [{}] }), state({ setupCompleted: [{}] }));
        expect(p.writes.map((w) => w.category)).toEqual(['access', 'settings', 'setupCompleted']);
        expect(p.writes.at(-1)).toEqual({ category: 'setupCompleted', deleteCount: 1, values: [], deleteCategory: true });
        expect(p.markerKept).toBe(false);
        // An empty marker category is deleted too: the category alone makes the layout old.
        const empty = plan(file({ settings: [settings] }), state({ setupCompleted: [] }));
        expect(empty.writes.at(-1)).toEqual({ category: 'setupCompleted', deleteCount: 0, values: [], deleteCategory: true });
    });

    it('keeps the setupCompleted category, and says so, when the restored settings hold no backendUrl', () => {
        const p = plan(file({ settings: [{ schema: 2, revision: 1 }] }), state({ setupCompleted: [{}] }));
        expect(p.writes.some((w) => w.deleteCategory)).toBe(false);
        expect(p.markerKept).toBe(true);
        const noSettings = plan(file({ access: [{}] }), state({ setupCompleted: [], settings: [{ schema: 2, backendUrl: 'https://pw.example' }] }));
        expect(noSettings.writes.some((w) => w.deleteCategory)).toBe(false);
        expect(noSettings.markerKept).toBe(true);
        expect(plan(file({ settings: [{}] }), state()).markerKept).toBe(false);
        expect(plan(file({ setupCompleted: [{}] }, { layout: 'old' }), state({ setupCompleted: [{}] })).markerKept).toBe(false);
    });

    it('does not plan setupCompleted when the instance has none or the file is old', () => {
        expect(plan(file({ settings: [{}] }), state({ setupCompleted: [] })).writes.map((w) => w.category)).toEqual(['settings']);
        const old = plan(file({ setupCompleted: [{}] }, { layout: 'old' }), state({ setupCompleted: [{}] }));
        expect(old.writes).toEqual([{ category: 'setupCompleted', deleteCount: 1, values: [{}] }]);
    });

    describe('old layout into an instance with access', () => {
        it('deletes the access values last', () => {
            const p = plan(file({ settings: [{}] }, { layout: 'old' }), state({ access: [{}, {}, {}] }));
            expect(p.writes.map((w) => w.category)).toEqual(['settings', 'access']);
            expect(p.writes.at(-1)).toEqual({ category: 'access', deleteCount: 3, values: [] });
        });
        it('plans nothing for access when the instance has none', () => {
            expect(plan(file({ settings: [{}] }, { layout: 'old' }), state({ access: [] })).writes.map((w) => w.category)).toEqual(['settings']);
        });
    });

    it('converts nothing in an old-layout file', () => {
        expect(plan(file({ settings: [{ schema: 1 }] }, { layout: 'old' }), state()).converted).toEqual([]);
    });

    it('a category only deleted (setupCompleted into v2, access into the old layout) shows 0 from the file', () => {
        expect(plan(file({ settings: [{}] }), state({ setupCompleted: [{}] })).comparison.find((c) => c.category === 'setupCompleted')).toEqual({ category: 'setupCompleted', current: 1, file: 0 });
        expect(plan(file({ settings: [{}] }, { layout: 'old' }), state({ access: [{}] })).comparison.find((c) => c.category === 'access')).toEqual({ category: 'access', current: 1, file: 0 });
    });

    it('is not refused and changes nothing else for other categories and the old layout', () => {
        const old = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 8, backendUrl: 'https://pw.example' };
        const p = plan(file({ settings: [old], passwordStore: [pw(1)] }, { layout: 'old' }), state());
        expect(p.refusal).toBeNull();
        expect(valuesOf(p, 'settings')).toEqual([old]);
        expect(valuesOf(p, 'passwordStore')).toEqual([pw(1)]);
    });

    it('an old-layout file without access does not say that no group rights are checked (m17)', () => {
        const old = plan(file({ settings: [{}] }, { layout: 'old' }), state());
        expect(old.accessChange).toBeNull();
        expect(old.accessMissing).toBe(false);
    });

    it('no key now (after a reinstall) is „none“ in the old layout too', () => {
        const p = plan(file({ encryptionSettings: [{ publicKey: pem }] }, { layout: 'old' }), state());
        expect(p.keyFingerprints).toEqual({ file: { state: 'ok', fingerprint: rsaKeyFingerprint(pem) }, current: { state: 'none' }, differs: true });
    });
});

describe('executeRestore with V000_BACKUP', () => {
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
    ];
    const v = (id: number, dataCategoryId: number, value: unknown): CtValue => ({ id, dataCategoryId, value: JSON.stringify(value) });
    const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };
    /** The operator (super admin) sees the categories and holds no data rights yet: O1 comes from the restore. */
    const instance = (categories: { id: number; name: string }[], values: CtValue[]) =>
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: MODULE,
            currentPersonId: OPERATOR,
            persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
            groups: [],
            categories: categories.map((c) => ({ ...c, shorty: c.name })),
            values,
            permissions: { ...NONE, 'view custom category': categories.map((c) => c.id) },
            superAdminIds: [OPERATOR],
        });
    const plan = (writes: WriteStep[]): Pick<RestorePlan, 'writes'> => ({ writes });
    const step = (category: WriteStep['category'], deleteCount: number, values: unknown[]): WriteStep => ({ category, deleteCount, values });
    const existing = () => [v(101, 11, { schema: 2, revision: 1 }), v(102, 12, { schema: 2, revision: 0 }), v(103, 13, { publicKey: 'OLD' }), v(104, 14, { personId: 1, secondaryPwd: 'X' }), v(105, 14, { personId: 2, secondaryPwd: 'Y' })];
    async function run(ct: CtApi, p: Pick<RestorePlan, 'writes'>) {
        const done = executeRestore(ct, context, OPERATOR, p, () => undefined, async () => true, V000_BACKUP).then(
            () => undefined,
            (e: unknown) => e,
        );
        await vi.runAllTimersAsync();
        return done;
    }
    const stored = async (ct: CtApi, id: number): Promise<unknown[]> => (await ct.values(MODULE, id)).map((x) => JSON.parse(x.value) as unknown);

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('creates the category, grants the data rights on it and writes the values', async () => {
        const ct = instance(OLD, []);
        const apply = vi.spyOn(ct, 'applyPermissions');
        expect(await run(ct, plan([step('setupCompleted', 0, [{ done: true }]), step('settings', 0, [{ adminUsers: [1] }])]))).toBeUndefined();
        const category = (await ct.categories(MODULE)).find((c) => c.name === 'setupCompleted')!;
        expect(await stored(ct, category.id)).toEqual([{ done: true }]);
        const dataChanges = apply.mock.calls.flatMap(([c]) => c).filter((c) => c.dataId?.length === 1 && c.dataId[0] === category.id);
        expect(dataChanges.length).toBeGreaterThanOrEqual(3);
    });

    it('a layout-2 restore with backendUrl deletes the setupCompleted category, so the layout is new (I1)', async () => {
        const ct = instance([...V2, { id: 15, name: 'setupCompleted' }], [...existing(), v(201, 15, { setupCompleted: true })]);
        const settings = { schema: 2, revision: 1, backendUrl: 'https://pw.example' };
        const parsed = { format: 'ctpassstore-backup', formatVersion: 1, layout: 'v2', createdAt: '2026-11-16T10:00:00.000Z', instance: 'church.example.org', extensionVersion: '1.0.0', categories: { settings: [settings] } } as const;
        const current = { instance: 'church.example.org', categories: { settings: [{ schema: 2, revision: 1 }], setupCompleted: [{ setupCompleted: true }] }, missingCategories: [] };
        const planned = planRestore(parsed as unknown as ParsedBackup, current, V000_BACKUP);
        expect(await run(ct, planned)).toBeUndefined();
        const kv = new ChurchToolsKv(ct, 'ctpassstore');
        expect(await kv.categoryNames()).not.toContain('setupCompleted');
        expect((await new ExtensionStore(kv).readStartup()).outdatedLayout).toBe(false);
    });

    it('a second run of a deleteCategory step after the category is gone is a no-op, not a failure', async () => {
        const ct = instance(V2, existing());
        const settingsStep = step('settings', 1, [{ schema: 2, revision: 3, backendUrl: 'https://pw.example' }]);
        const markerStep: WriteStep = { category: 'setupCompleted', deleteCount: 1, values: [], deleteCategory: true };
        expect(await run(ct, plan([settingsStep, markerStep]))).toBeUndefined();
        expect((await ct.categories(MODULE)).map((c) => c.name)).not.toContain('setupCompleted');
    });

    it('a delete-only step uses the existing category and never creates one', async () => {
        const ct = instance([...OLD, { id: 15, name: 'setupCompleted' }], [v(201, 15, { done: true })]);
        const create = vi.spyOn(ct, 'createCategory');
        expect(await run(ct, plan([step('setupCompleted', 1, [])]))).toBeUndefined();
        expect(create).not.toHaveBeenCalledWith(MODULE, expect.objectContaining({ name: 'setupCompleted' }));
        expect(await stored(ct, 15)).toEqual([]);
    });

    it.each(['settings', 'passwordStore'] as const)('a deleteCategory step on %s is refused while preparing and writes nothing, naming that step', async (category) => {
        const ct = instance([...V2, { id: 15, name: 'setupCompleted' }], [...existing(), v(201, 15, { setupCompleted: true })]);
        const writes = [vi.spyOn(ct, 'applyPermissions'), vi.spyOn(ct, 'createCategory'), vi.spyOn(ct, 'deleteCategory'), vi.spyOn(ct, 'createValue'), vi.spyOn(ct, 'updateValue'), vi.spyOn(ct, 'deleteValue')];
        const error = (await run(ct, plan([step('encryptionSettings', 1, [{ publicKey: 'K' }]), { category, deleteCount: 1, values: [], deleteCategory: true }]))) as RestoreError;
        expect(error).toBeInstanceOf(RestoreError);
        expect({ step: error.step, category: error.category, reason: error.reason }).toEqual({ step: -1, category, reason: 'prepare' });
        for (const write of writes) expect(write).not.toHaveBeenCalled();
        expect((await ct.categories(MODULE)).map((c) => c.name)).toContain(category);
    });
});
