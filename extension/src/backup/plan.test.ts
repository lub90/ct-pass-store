import forge from 'node-forge';
import { beforeAll, describe, expect, it } from 'vitest';
import { rsaKeyFingerprint } from '@/crypto/fingerprint';
import type { BackupCategory, ParsedBackup } from './format';
import { VALUE_LIMIT } from '@/store/repository';
import { planRestore, type CurrentState } from './plan';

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

describe('planRestore write order', () => {
    it('plans v2 in the order encryptionSettings, passwordStore, access, settings', () => {
        const plan = planRestore(
            file({ settings: [{ a: 1 }], access: [{ b: 1 }], passwordStore: [pw(1)], encryptionSettings: [{ publicKey: 'k' }] }),
            state(),
        );
        expect(plan.writes.map((w) => w.category)).toEqual(['encryptionSettings', 'passwordStore', 'access', 'settings']);
        expect(plan.layout).toBe('v2');
    });

    it('plans the old layout with setupCompleted before settings', () => {
        const plan = planRestore(
            file({ settings: [{}], setupCompleted: [{}], passwordStore: [pw(1)], encryptionSettings: [{ publicKey: 'k' }] }, { layout: 'old' }),
            state(),
        );
        expect(plan.writes.map((w) => w.category)).toEqual(['encryptionSettings', 'passwordStore', 'setupCompleted', 'settings']);
        expect(plan.layout).toBe('old');
    });

    it('neither deletes nor writes a category the file lacks', () => {
        const plan = planRestore(file({ settings: [{ x: 1 }] }), state({ access: [{}], settings: [{}, {}] }));
        expect(plan.writes).toEqual([{ category: 'settings', deleteCount: 2, values: [{ x: 1, revision: 1 }] }]);
    });

    it('plans nothing for an empty file', () => {
        expect(planRestore(file({}), state({ passwordStore: [pw(1)] })).writes).toEqual([]);
    });

    it('plans encryptionSettings and passwordStore together, the absent one with no values', () => {
        const onlyKey = planRestore(file({ encryptionSettings: [{ publicKey: 'k' }] }), state({ passwordStore: [pw(1), pw(2)] }));
        expect(onlyKey.writes).toEqual([
            { category: 'encryptionSettings', deleteCount: 0, values: [{ publicKey: 'k' }] },
            { category: 'passwordStore', deleteCount: 2, values: [] },
        ]);
        const onlyPw = planRestore(file({ passwordStore: [pw(3)] }), state({ encryptionSettings: [{ publicKey: 'k' }] }));
        expect(onlyPw.writes).toEqual([
            { category: 'encryptionSettings', deleteCount: 1, values: [] },
            { category: 'passwordStore', deleteCount: 0, values: [pw(3)] },
        ]);
    });

    it('uses the number of current values as deleteCount, 0 for a missing category', () => {
        const plan = planRestore(file({ access: [{ a: 1 }] }), state({}, { missingCategories: ['access'] }));
        expect(plan.writes).toEqual([{ category: 'access', deleteCount: 0, values: [{ a: 1, revision: 1 }] }]);
    });

    it('deletes setupCompleted last when a v2 file goes into an instance that has it', () => {
        const plan = planRestore(file({ settings: [{}], access: [{}] }), state({ setupCompleted: [{}, {}] }));
        expect(plan.writes.map((w) => w.category)).toEqual(['access', 'settings', 'setupCompleted']);
        expect(plan.writes.at(-1)).toEqual({ category: 'setupCompleted', deleteCount: 2, values: [] });
        expect(plan.layout).toBe('v2');
    });

    it('deletes the setupCompleted category (I1) after settings when the restored settings hold backendUrl', () => {
        const settings = { schema: 2, revision: 1, backendUrl: 'https://pw.example' };
        const plan = planRestore(file({ settings: [settings], access: [{}] }), state({ setupCompleted: [{}] }));
        expect(plan.writes.map((w) => w.category)).toEqual(['access', 'settings', 'setupCompleted']);
        expect(plan.writes.at(-1)).toEqual({ category: 'setupCompleted', deleteCount: 1, values: [], deleteCategory: true });
        expect(plan.markerKept).toBe(false);
        // An empty marker category is deleted too: the category alone makes the layout old.
        const empty = planRestore(file({ settings: [settings] }), state({ setupCompleted: [] }));
        expect(empty.writes.at(-1)).toEqual({ category: 'setupCompleted', deleteCount: 0, values: [], deleteCategory: true });
    });

    it('keeps the setupCompleted category, and says so, when the restored settings hold no backendUrl', () => {
        const plan = planRestore(file({ settings: [{ schema: 2, revision: 1 }] }), state({ setupCompleted: [{}] }));
        expect(plan.writes.some((w) => w.deleteCategory)).toBe(false);
        expect(plan.markerKept).toBe(true);
        const noSettings = planRestore(file({ access: [{}] }), state({ setupCompleted: [], settings: [{ schema: 2, backendUrl: 'https://pw.example' }] }));
        expect(noSettings.writes.some((w) => w.deleteCategory)).toBe(false);
        expect(noSettings.markerKept).toBe(true);
        expect(planRestore(file({ settings: [{}] }), state()).markerKept).toBe(false);
        expect(planRestore(file({ setupCompleted: [{}] }, { layout: 'old' }), state({ setupCompleted: [{}] })).markerKept).toBe(false);
    });

    it('does not plan setupCompleted when the instance has none or the file is old', () => {
        expect(planRestore(file({ settings: [{}] }), state({ setupCompleted: [] })).writes.map((w) => w.category)).toEqual(['settings']);
        const old = planRestore(file({ setupCompleted: [{}] }, { layout: 'old' }), state({ setupCompleted: [{}] }));
        expect(old.writes).toEqual([{ category: 'setupCompleted', deleteCount: 1, values: [{}] }]);
    });
});

describe('planRestore old layout into an instance with access', () => {
    it('deletes the access values last', () => {
        const plan = planRestore(file({ settings: [{}] }, { layout: 'old' }), state({ access: [{}, {}, {}] }));
        expect(plan.writes.map((w) => w.category)).toEqual(['settings', 'access']);
        expect(plan.writes.at(-1)).toEqual({ category: 'access', deleteCount: 3, values: [] });
    });
    it('plans nothing for access when the instance has none', () => {
        expect(planRestore(file({ settings: [{}] }, { layout: 'old' }), state({ access: [] })).writes.map((w) => w.category)).toEqual(['settings']);
    });
});

describe('planRestore needsTypedHost and otherInstance', () => {
    it('needs the typed host only when a current category has a value', () => {
        expect(planRestore(file({}), state()).needsTypedHost).toBe(false);
        expect(planRestore(file({}), state({ settings: [], access: [] })).needsTypedHost).toBe(false);
        expect(planRestore(file({}), state({ settings: [], passwordStore: [pw(1)] })).needsTypedHost).toBe(true);
    });

    it('is not another instance for the same host, ignoring case, URL form and port-less scheme', () => {
        const plan = planRestore(file({}, { instance: 'https://Church.Example.org/' }), state({}, { instance: 'church.example.ORG' }));
        expect(plan.otherInstance).toBe(false);
        expect(plan.fileInstance).toBe('church.example.org');
        expect(plan.currentInstance).toBe('church.example.org');
    });

    it('compares a bare host:port with a URL of the same host', () => {
        const plan = planRestore(file({}, { instance: 'Host.example.org:8080' }), state({}, { instance: 'https://host.example.org:8080' }));
        expect(plan.otherInstance).toBe(false);
        expect(plan.fileInstance).toBe('host.example.org');
    });

    it('flags another instance and exposes both hosts', () => {
        const plan = planRestore(file({}, { instance: 'old.example.org' }), state({}, { instance: 'https://new.example.org' }));
        expect(plan.otherInstance).toBe(true);
        expect(plan.fileInstance).toBe('old.example.org');
        expect(plan.currentInstance).toBe('new.example.org');
    });
});

describe('planRestore backendUrlChange', () => {
    const s = (backendUrl: unknown) => [{ backendUrl }];
    it('is null when the file has no settings', () => {
        expect(planRestore(file({}), state({ settings: s('https://a') })).backendUrlChange).toBeNull();
    });
    it('is null when equal, ignoring trailing slashes', () => {
        expect(planRestore(file({ settings: s('https://a/') }), state({ settings: s('https://a') })).backendUrlChange).toBeNull();
        expect(planRestore(file({ settings: s(null) }), state({ settings: s(null) })).backendUrlChange).toBeNull();
    });
    it('reports from and to when they differ', () => {
        const plan = planRestore(file({ settings: s('https://b//') }), state({ settings: s('https://a/') }));
        expect(plan.backendUrlChange).toEqual({ from: 'https://a', to: 'https://b' });
    });
    it('counts a missing value as null', () => {
        expect(planRestore(file({ settings: s('https://b') }), state({})).backendUrlChange).toEqual({ from: null, to: 'https://b' });
        expect(planRestore(file({ settings: s(undefined) }), state({ settings: s('https://a') })).backendUrlChange).toEqual({
            from: 'https://a',
            to: null,
        });
    });
});

describe('planRestore keyChange', () => {
    const k = (publicKey: string) => [{ publicKey }];
    it('counts all current passwordStore entries when the key differs', () => {
        const plan = planRestore(file({ encryptionSettings: k('new') }), state({ encryptionSettings: k('old'), passwordStore: [pw(1), pw(2), pw(3)] }));
        expect(plan.keyChange).toEqual({ unreadable: 3 });
    });
    it('is null when the keys are equal after trimming', () => {
        const plan = planRestore(file({ encryptionSettings: k('key\n') }), state({ encryptionSettings: k(' key'), passwordStore: [pw(1)] }));
        expect(plan.keyChange).toBeNull();
    });
    it('is null without a current key or without a key in the file', () => {
        expect(planRestore(file({ encryptionSettings: k('new') }), state({ passwordStore: [pw(1)] })).keyChange).toBeNull();
        expect(planRestore(file({ encryptionSettings: k('new') }), state({ encryptionSettings: [] })).keyChange).toBeNull();
        expect(planRestore(file({ settings: [{}] }), state({ encryptionSettings: k('old') })).keyChange).toBeNull();
    });
    it('reports 0 unreadable when the keys differ but nothing is stored', () => {
        expect(planRestore(file({ encryptionSettings: k('new') }), state({ encryptionSettings: k('old') })).keyChange).toEqual({ unreadable: 0 });
    });
});

describe('planRestore converted', () => {
    it('is empty for current schemas', () => {
        expect(planRestore(file({ settings: [{ schema: 2 }], access: [{ schema: 2 }] }), state()).converted).toEqual([]);
    });
    it('names each category once with its lowest older schema', () => {
        const plan = planRestore(file({ settings: [{ schema: 2 }, { schema: 1 }, { schema: 1 }], access: [{ schema: 1 }] }), state());
        expect(plan.converted).toEqual([
            { category: 'settings', fromSchema: 1 },
            { category: 'access', fromSchema: 1 },
        ]);
    });
    it('ignores values without a numeric schema and other categories and old-layout files', () => {
        expect(planRestore(file({ settings: [{}, { schema: 'x' }], passwordStore: [{ schema: 1 }] }), state()).converted).toEqual([]);
        expect(planRestore(file({ settings: [{ schema: 1 }] }, { layout: 'old' }), state()).converted).toEqual([]);
    });
    it('does not convert the values to write (only the revision is raised)', () => {
        const values = [{ schema: 1, a: 1 }];
        expect(planRestore(file({ settings: values }), state()).writes[0]!.values).toEqual([{ schema: 1, a: 1, revision: 1 }]);
    });
});

describe('planRestore comparison', () => {
    it('lists categories present now or in the file with counts, null when the file lacks it', () => {
        const plan = planRestore(
            file({ settings: [{}], passwordStore: [pw(1), pw(2)] }),
            state({ access: [{}, {}], settings: [{}] }, { missingCategories: ['encryptionSettings', 'passwordStore'] }),
        );
        expect(plan.comparison).toEqual([
            { category: 'settings', current: 1, file: 1 },
            { category: 'access', current: 2, file: null },
            // Emptied by the pair rule (only both or neither): written with nothing.
            { category: 'encryptionSettings', current: 0, file: 0 },
            { category: 'passwordStore', current: 0, file: 2 },
        ]);
    });
    it('a category the pair rule empties shows 0 from the file, not „unchanged“', () => {
        const plan = planRestore(file({ passwordStore: [pw(1)] }), state({ encryptionSettings: [{ publicKey: 'k' }], passwordStore: [pw(2)] }));
        expect(plan.comparison.find((c) => c.category === 'encryptionSettings')).toEqual({ category: 'encryptionSettings', current: 1, file: 0 });
        const other = planRestore(file({ encryptionSettings: [{ publicKey: 'k' }] }), state({ passwordStore: [pw(2)] }));
        expect(other.comparison.find((c) => c.category === 'passwordStore')).toEqual({ category: 'passwordStore', current: 1, file: 0 });
    });
    it('a category only deleted (setupCompleted into v2, access into the old layout) shows 0 from the file', () => {
        expect(planRestore(file({ settings: [{}] }), state({ setupCompleted: [{}] })).comparison.find((c) => c.category === 'setupCompleted')).toEqual({ category: 'setupCompleted', current: 1, file: 0 });
        expect(planRestore(file({ settings: [{}] }, { layout: 'old' }), state({ access: [{}] })).comparison.find((c) => c.category === 'access')).toEqual({ category: 'access', current: 1, file: 0 });
    });
    it('is empty when nothing is anywhere', () => {
        expect(planRestore(file({}), state()).comparison).toEqual([]);
    });
});

describe('planRestore: settings and access as the store would write them (F2, F8)', () => {
    const settings = { schema: 2, revision: 3, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 16 };
    const client = (id: string, name: string) => ({ id, name, publicKeys: ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'], permissions: ['entries:read'], createdAt: '2026-11-01' });
    const access = (clients: unknown[], revision = 1) => ({ schema: 2, revision, groups: { users: { groupId: 1, createdBySetup: true }, admins: { groupId: 2, createdBySetup: true } }, machineClients: clients });
    const valuesOf = (plan: ReturnType<typeof planRestore>, category: BackupCategory) => plan.writes.find((w) => w.category === category)?.values;

    it.each([
        ['an IDN host', 'https://p\u0430ypal.example', 'backendUrl-host'],
        ['an invisible character', 'https://pw.exam\u00ADple', 'backendUrl-invisible'],
        ['a host the browser rewrites', 'https://0x7f000001', 'backendUrl-host'],
    ])('refuses a new backendUrl with %s and plans no write at all', (_n, backendUrl, key) => {
        const plan = planRestore(file({ settings: [{ ...settings, backendUrl }], passwordStore: [pw(1)] }), state({ settings: [{ ...settings, backendUrl: 'https://pw.example' }] }));
        expect(plan.refusal).toEqual({ category: 'settings', problem: { key } });
        expect(plan.writes).toEqual([]);
    });

    it('keeps the current backendUrl as it is, compared without trailing slashes', () => {
        const plan = planRestore(file({ settings: [{ ...settings, backendUrl: 'https://p\u0430ypal.example/' }] }), state({ settings: [{ ...settings, backendUrl: 'https://p\u0430ypal.example' }] }));
        expect(plan.refusal).toBeNull();
        expect(valuesOf(plan, 'settings')).toEqual([{ ...settings, backendUrl: 'https://p\u0430ypal.example', revision: 4 }]);
    });

    it('with differing duplicate current values no address counts as the current one', () => {
        const odd = 'https://p\u0430ypal.example';
        const plan = planRestore(file({ settings: [{ ...settings, backendUrl: odd }] }), state({ settings: [{ ...settings, backendUrl: odd }, { ...settings, backendUrl: odd, revision: 9 }] }));
        expect(plan.refusal).toEqual({ category: 'settings', problem: { key: 'backendUrl-host' } });
    });

    it('identical duplicate current values count as one stored value; all of them are still deleted', () => {
        const odd = 'https://p\u0430ypal.example';
        const current = { ...settings, backendUrl: odd };
        const reordered = Object.fromEntries(Object.entries(current).reverse());
        const plan = planRestore(file({ settings: [{ ...settings, backendUrl: odd }] }), state({ settings: [current, reordered] }));
        expect(plan.refusal).toBeNull();
        expect(plan.backendUrlChange).toBeNull();
        expect(plan.writes).toEqual([{ category: 'settings', deleteCount: 2, values: [{ ...current, revision: 4 }] }]);
    });

    it('backendUrlChange.from reads the collapsed current value', () => {
        const a = { ...settings, backendUrl: 'https://a.example' };
        const plan = planRestore(file({ settings: [{ ...settings, backendUrl: 'https://b.example' }] }), state({ settings: [a, Object.fromEntries(Object.entries(a).reverse())] }));
        expect(plan.backendUrlChange).toEqual({ from: 'https://a.example', to: 'https://b.example' });
    });

    it('strips the retired v1 keys from a v2 settings value', () => {
        const plan = planRestore(file({ settings: [{ ...settings, adminUsers: [66], readAccessUsers: [67], machineClients: [{ id: 'x' }] }] }), state());
        expect(valuesOf(plan, 'settings')).toEqual([{ ...settings, revision: 4 }]);
    });

    it('refuses a new machine-client name with bidi controls, naming the client', () => {
        const plan = planRestore(file({ access: [access([client('abc', 'evil\u202Eexe.')])] }), state({ access: [access([client('abc', 'Report')])] }));
        expect(plan.refusal).toEqual({ category: 'access', problem: { key: 'clientName-bidi', clientId: 'abc' } });
        expect(plan.writes).toEqual([]);
    });

    it('keeps a current machine-client name with bidi controls', () => {
        const name = 'x\u202Ey';
        const plan = planRestore(file({ access: [access([client('abc', name)])] }), state({ access: [access([client('abc', name)], 5)] }));
        expect(plan.refusal).toBeNull();
        expect(valuesOf(plan, 'access')).toEqual([access([client('abc', name)], 6)]);
    });

    it('raises the revision above the current one and the file’s', () => {
        expect(valuesOf(planRestore(file({ settings: [settings] }), state({ settings: [{ ...settings, revision: 7 }] })), 'settings')).toEqual([{ ...settings, revision: 8 }]);
        expect(valuesOf(planRestore(file({ settings: [{ ...settings, revision: 5 }] }), state({ settings: [{ ...settings, revision: 2 }] })), 'settings')).toEqual([{ ...settings, revision: 6 }]);
        expect(valuesOf(planRestore(file({ access: [access([], 2)] }), state({ access: [access([], 4), access([], 9)] })), 'access')).toEqual([access([], 10)]);
        // A current value that isn't JSON, or has no usable revision, counts as 0.
        expect(valuesOf(planRestore(file({ settings: [settings] }), state({ settings: ['not json', { revision: 2 ** 60 }] })), 'settings')).toEqual([{ ...settings, revision: 4 }]);
    });

    it('refuses a revision that leaves no room to raise it', () => {
        const plan = planRestore(file({ settings: [{ ...settings, revision: Number.MAX_SAFE_INTEGER - 1 }] }), state());
        expect(plan.refusal).toEqual({ category: 'settings', problem: { key: 'revision' } });
        expect(plan.writes).toEqual([]);
    });

    it('refuses a value the raised revision makes larger than VALUE_LIMIT', () => {
        const probe = JSON.stringify({ ...settings, revision: 4, pad: '' }).length;
        const fits = { ...settings, pad: 'a'.repeat(VALUE_LIMIT - probe) };
        expect(planRestore(file({ settings: [fits] }), state()).refusal).toBeNull();
        const plan = planRestore(file({ settings: [fits] }), state({ settings: [{ revision: 10 }] }));
        expect(plan.refusal).toEqual({ category: 'settings', problem: { key: 'too-large' } });
    });

    it('is not refused and changes nothing else for other categories and the old layout', () => {
        const old = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 8, backendUrl: 'https://pw.example' };
        const plan = planRestore(file({ settings: [old], passwordStore: [pw(1)] }, { layout: 'old' }), state());
        expect(plan.refusal).toBeNull();
        expect(valuesOf(plan, 'settings')).toEqual([old]);
        expect(valuesOf(plan, 'passwordStore')).toEqual([pw(1)]);
    });
});

describe('planRestore accessChange (F1): what the restore changes in access', () => {
    const keyOf = (n: number) => Buffer.alloc(32, n).toString('base64url');
    const KEY_A = keyOf(1);
    const KEY_B = keyOf(2);
    const KEY_C = keyOf(3);
    const client = (id: string, key: string, over: Record<string, unknown> = {}) => ({ id, name: `Client ${id}`, publicKeys: [key], permissions: ['entries:read'], createdAt: '2026-11-01', ...over });
    const access = (over: Record<string, unknown> = {}) => ({
        schema: 2,
        revision: 3,
        groups: { users: { groupId: 40, createdBySetup: true }, admins: { groupId: 41, createdBySetup: true } },
        serviceUser: { personId: 2900, createdBySetup: true },
        machineClients: [] as unknown[],
        ...over,
    });

    it('names the groups and the service user of the file and now, marking what differs', () => {
        const fileAccess = access({ groups: { users: { groupId: 40, createdBySetup: true }, admins: { groupId: 666, createdBySetup: false } }, serviceUser: { personId: 777, createdBySetup: false } });
        const plan = planRestore(file({ access: [fileAccess] }), state({ access: [access()] }));
        expect(plan.accessChange).toMatchObject({
            noCurrent: false,
            groups: [
                { role: 'users', file: 40, current: 40, differs: false },
                { role: 'admins', file: 666, current: 41, differs: true },
            ],
            serviceUser: { file: 777, current: 2900, differs: true },
        });
        expect(plan.accessMissing).toBe(false);
    });

    it('lists machine clients added, removed and changed by id, and counts the unchanged ones', () => {
        const now = access({ machineClients: [client('same', KEY_A), client('gone', KEY_B, { createdBy: 12 }), client('swap', KEY_C)] });
        const fromFile = access({ machineClients: [client('same', KEY_A), client('new', keyOf(4), { createdBy: 13, permissions: [] }), client('swap', keyOf(5))] });
        const change = planRestore(file({ access: [fromFile] }), state({ access: [now] })).accessChange!;
        expect(change.clients.unchanged).toBe(1);
        expect(change.clients.added).toEqual([{ id: 'new', name: 'Client new', createdBy: 13, canRead: false, fingerprints: [expect.any(String)] }]);
        expect(change.clients.removed).toEqual([{ id: 'gone', name: 'Client gone', createdBy: 12, canRead: true, fingerprints: [expect.any(String)] }]);
        expect(change.clients.changed.map((c) => c.id)).toEqual(['swap']);
        // The file's version of a changed client: its new key.
        expect(change.clients.changed[0]!.fingerprints).not.toEqual(change.clients.removed[0]!.fingerprints);
        expect(change.clients.added[0]!.fingerprints[0]).toHaveLength(16);
    });

    it('after a reinstall (no access now) everything in the file is new', () => {
        const fromFile = access({ machineClients: [client('one', KEY_A)] });
        for (const current of [state(), state({ access: [] })]) {
            const change = planRestore(file({ access: [fromFile] }), current).accessChange!;
            expect(change.noCurrent).toBe(true);
            expect(change.groups).toEqual([
                { role: 'users', file: 40, current: null, differs: true },
                { role: 'admins', file: 41, current: null, differs: true },
            ]);
            expect(change.serviceUser).toEqual({ file: 2900, current: null, differs: true });
            expect(change.clients.added.map((c) => c.id)).toEqual(['one']);
            expect(change.clients.unchanged).toBe(0);
        }
    });

    it('several different current values count as no current value: everything is shown as new', () => {
        const change = planRestore(file({ access: [access()] }), state({ access: [access(), access({ revision: 9 })] })).accessChange!;
        expect(change.noCurrent).toBe(true);
        expect(change.groups.every((g) => g.differs)).toBe(true);
    });

    it('reads a current value that is invalid leniently, and does not break on one that is not an object', () => {
        const odd = { groups: { users: { groupId: 'x' } }, machineClients: [{ id: 5 }, client('ok', KEY_A)] };
        const change = planRestore(file({ access: [access({ machineClients: [client('ok', KEY_A)] })] }), state({ access: [odd] })).accessChange!;
        expect(change.groups[0]).toEqual({ role: 'users', file: 40, current: null, differs: true });
        expect(change.serviceUser.current).toBeNull();
        expect(change.clients).toMatchObject({ added: [], removed: [], changed: [], unchanged: 1 });
        expect(planRestore(file({ access: [access()] }), state({ access: ['not json'] })).accessChange!.noCurrent).toBe(true);
    });

    it('is null for a file without access; a v2 one says so (m17), an old-layout one does not', () => {
        const v2 = planRestore(file({ settings: [{}] }), state({ access: [access()] }));
        expect(v2.accessChange).toBeNull();
        expect(v2.accessMissing).toBe(true);
        const old = planRestore(file({ settings: [{}] }, { layout: 'old' }), state());
        expect(old.accessChange).toBeNull();
        expect(old.accessMissing).toBe(false);
    });

    it('is null for a refused file', () => {
        const plan = planRestore(file({ access: [access({ machineClients: [client('x', KEY_A, { name: 'a‮b' })] })] }), state());
        expect(plan.refusal).not.toBeNull();
        expect(plan.accessChange).toBeNull();
    });
});

describe('planRestore keyFingerprints (F1)', () => {
    let pemA: string;
    let pemB: string;
    beforeAll(() => {
        pemA = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 }).publicKey);
        pemB = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 }).publicKey);
    }, 60_000);

    it('shows the file’s and the current key fingerprint when the restore writes encryptionSettings', () => {
        const plan = planRestore(file({ encryptionSettings: [{ publicKey: pemA }] }), state({ encryptionSettings: [{ publicKey: pemB }] }));
        expect(plan.keyFingerprints).toEqual({ file: { state: 'ok', fingerprint: rsaKeyFingerprint(pemA) }, current: { state: 'ok', fingerprint: rsaKeyFingerprint(pemB) }, differs: true });
    });

    it('the same key does not differ', () => {
        const plan = planRestore(file({ encryptionSettings: [{ publicKey: pemA }] }), state({ encryptionSettings: [{ publicKey: `${pemA}\n` }] }));
        expect(plan.keyFingerprints?.differs).toBe(false);
    });

    it('no key now (after a reinstall) is „none“, in any layout', () => {
        for (const layout of ['v2', 'old'] as const) {
            const plan = planRestore(file({ encryptionSettings: [{ publicKey: pemA }] }, { layout }), state());
            expect(plan.keyFingerprints).toEqual({ file: { state: 'ok', fingerprint: rsaKeyFingerprint(pemA) }, current: { state: 'none' }, differs: true });
        }
    });

    it('a file that empties encryptionSettings (pair rule) shows „none“ from the file; an unreadable key is „invalid“', () => {
        const plan = planRestore(file({ passwordStore: [pw(1)] }), state({ encryptionSettings: [{ publicKey: 'PEM' }] }));
        expect(plan.keyFingerprints).toEqual({ file: { state: 'none' }, current: { state: 'invalid' }, differs: true });
    });

    it('is null when the restore leaves encryptionSettings alone', () => {
        expect(planRestore(file({ settings: [{}] }), state({ encryptionSettings: [{ publicKey: pemA }] })).keyFingerprints).toBeNull();
    });
});
