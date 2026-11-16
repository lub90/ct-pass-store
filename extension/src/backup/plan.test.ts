import { describe, expect, it } from 'vitest';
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
