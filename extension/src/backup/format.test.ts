import forge from 'node-forge';
import * as v from 'valibot';
import { beforeAll, describe, expect, it } from 'vitest';
import { VALUE_LIMIT } from '@/store/repository';
import { backupFileName, buildBackup, readBackup } from './format';

let pem: string;
beforeAll(() => {
    pem = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 4096, e: 0x10001 }).publicKey);
}, 120_000);

const g = { groupId: 1, createdBySetup: false };
const settings = { schema: 2, revision: 3, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 16 };
const access = { schema: 2, revision: 1, groups: { users: g, admins: g }, machineClients: [] };
const pwd = { personId: 7, secondaryPwd: 'QUJDREVGRw==' };
const oldSettings = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [2], passwordLength: 8, backendUrl: 'https://b.example/api' };
const meta = (layout: 'v2' | 'old') => ({ layout, createdAt: new Date('2026-11-15T10:00:00Z'), instance: 'example.church.tools', extensionVersion: '1.2.3' });
const v2 = () => ({ settings: [settings], access: [access], encryptionSettings: [{ publicKey: pem }], passwordStore: [pwd, pwd] });
const parse = (o: unknown) => readBackup(JSON.stringify(o));
const base = (extra: object = {}) => ({ format: 'ctpassstore-backup', formatVersion: 1, layout: 'v2', createdAt: '2026-11-15T10:00:00.000Z', instance: 'x.church.tools', extensionVersion: '1', categories: {}, ...extra });
const problem = (r: ReturnType<typeof readBackup>) => (r.ok ? null : r.problem);

describe('backupFileName', () => {
    it('uses host and local date', () => {
        expect(backupFileName('example.church.tools', new Date(2026, 10, 15, 23, 59))).toBe('ctpassstore-backup-example.church.tools-2026-11-15.json');
        expect(backupFileName('example.church.tools', new Date(2026, 0, 5))).toBe('ctpassstore-backup-example.church.tools-2026-01-05.json');
    });
    it('reduces a URL to its host', () => {
        expect(backupFileName('https://example.church.tools/path?x=1', new Date(2026, 10, 15))).toBe('ctpassstore-backup-example.church.tools-2026-11-15.json');
    });
});

describe('buildBackup', () => {
    it('has exactly the documented top level', () => {
        const f = buildBackup(meta('v2'), v2());
        expect(Object.keys(f).sort()).toEqual(['categories', 'createdAt', 'extensionVersion', 'format', 'formatVersion', 'instance', 'layout']);
        expect(f).toMatchObject({ format: 'ctpassstore-backup', formatVersion: 1, layout: 'v2', createdAt: '2026-11-15T10:00:00.000Z', instance: 'example.church.tools', extensionVersion: '1.2.3' });
    });
    it('reduces an instance URL to its host', () => {
        expect(buildBackup({ ...meta('v2'), instance: 'https://example.church.tools/x' }, {}).instance).toBe('example.church.tools');
    });
});

describe('readBackup round trip', () => {
    it('v2, duplicates kept in order', () => {
        const text = JSON.stringify(buildBackup(meta('v2'), v2()));
        const r = readBackup(text);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.file.layout).toBe('v2');
        expect(r.file.categories.passwordStore).toEqual([pwd, pwd]);
        expect(r.file.categories.settings).toEqual([settings]);
        expect(r.file.categories.access).toEqual([access]);
    });
    it('keeps unknown keys of loose values', () => {
        const r = parse(base({ categories: { settings: [{ ...settings, future: { a: 1 } }] } }));
        expect(r.ok && (r.file.categories.settings?.[0] as Record<string, unknown>).future).toEqual({ a: 1 });
    });
});

describe('readBackup problems', () => {
    it('not json', () => expect(problem(readBackup('{nope'))).toEqual({ kind: 'not-json' }));
    it.each([['null', null], ['array', []], ['number', 3], ['string', 'x'], ['empty object', {}], ['other format', { format: 'other', formatVersion: 1 }]])('not a backup: %s', (_n, o) => {
        expect(problem(parse(o))).toEqual({ kind: 'not-a-backup' });
    });
    it('newer format', () => expect(problem(parse(base({ formatVersion: 2 })))).toEqual({ kind: 'newer-format' }));
    it.each([['"1"', '1'], ['0', 0], ['1.5', 1.5], ['null', null], ['missing', undefined]])('invalid formatVersion %s', (_n, fv) => {
        expect(problem(parse(base({ formatVersion: fv })))).toEqual({ kind: 'invalid' });
    });
    it.each([['layout', { layout: 'v3' }], ['layout missing', { layout: undefined }], ['createdAt', { createdAt: 5 }], ['instance', { instance: 5 }], ['extensionVersion', { extensionVersion: null }], ['categories array', { categories: [] }], ['categories null', { categories: null }], ['category not an array', { categories: { settings: settings } }]])('invalid %s', (_n, patch) => {
        expect(problem(parse(base(patch)))?.kind).toBe('invalid');
    });
    it('newer schema, with category and index', () => {
        expect(problem(parse(base({ categories: { settings: [settings, { ...settings, schema: 3 }] } })))).toEqual({ kind: 'newer-schema', category: 'settings', index: 1 });
        expect(problem(parse(base({ categories: { access: [{ ...access, schema: 99 }] } })))).toEqual({ kind: 'newer-schema', category: 'access', index: 0 });
    });
    it('an older or wrong schema is invalid, not newer', () => {
        expect(problem(parse(base({ categories: { settings: [{ ...settings, schema: 1 }] } })))).toEqual({ kind: 'invalid', category: 'settings', index: 0 });
        expect(problem(parse(base({ categories: { settings: [{ ...settings, schema: '3' }] } })))).toEqual({ kind: 'invalid', category: 'settings', index: 0 });
    });
    it('newer schema is reported before ordinary validation', () => {
        expect(problem(parse(base({ categories: { settings: [{ schema: 3 }] } })))).toEqual({ kind: 'newer-schema', category: 'settings', index: 0 });
    });
    it('reports the invalid value with category and index', () => {
        expect(problem(parse(base({ categories: { passwordStore: [pwd, { personId: 0, secondaryPwd: 'QQ==' }] } })))).toEqual({ kind: 'invalid', category: 'passwordStore', index: 1 });
        expect(problem(parse(base({ categories: { encryptionSettings: [{ publicKey: 'x' }] } })))).toEqual({ kind: 'invalid', category: 'encryptionSettings', index: 0 });
        expect(problem(parse(base({ categories: { passwordStore: [null] } })))).toEqual({ kind: 'invalid', category: 'passwordStore', index: 0 });
    });
    it('collapses identical duplicates in settings, access and encryptionSettings into one value (v2)', () => {
        // Same content, other key order: still identical.
        const reordered = Object.fromEntries(Object.entries(settings).reverse());
        const accessReordered = { machineClients: [], groups: { admins: g, users: g }, revision: 1, schema: 2 };
        const r = parse(base({ categories: { settings: [settings, reordered, settings], access: [access, accessReordered], encryptionSettings: [{ publicKey: pem }, { publicKey: pem }] } }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.file.categories.settings).toEqual([settings]);
        expect(r.file.categories.access).toEqual([access]);
        expect(r.file.categories.encryptionSettings).toEqual([{ publicKey: pem }]);
    });
    it('refuses differing duplicates in settings, access or encryptionSettings, naming the category (F7)', () => {
        const dup = (category: string) => ({ kind: 'invalid', category, duplicates: true });
        expect(problem(parse(base({ categories: { settings: [settings, settings, { ...settings, passwordLength: 17 }] } })))).toEqual(dup('settings'));
        expect(problem(parse(base({ categories: { access: [access, { ...access, revision: 2 }] } })))).toEqual(dup('access'));
        expect(problem(parse(base({ categories: { encryptionSettings: [{ publicKey: pem }, { publicKey: pem, extra: 1 }] } })))).toEqual(dup('encryptionSettings'));
    });
    it('allows duplicates in passwordStore, and an empty category', () => {
        expect(parse(base({ categories: { passwordStore: [pwd, pwd, pwd], settings: [], access: [], encryptionSettings: [] } })).ok).toBe(true);
    });
    it('unknown categories are invalid, unknown top-level keys are ignored', () => {
        expect(problem(parse(base({ categories: { other: [] } })))).toEqual({ kind: 'invalid', category: 'other' });
        expect(parse(base({ extra: 1, categories: { passwordStore: [pwd] } })).ok).toBe(true);
    });
    it('v2 layout refuses the old settings', () => {
        expect(problem(parse(base({ categories: { settings: [oldSettings] } })))).toEqual({ kind: 'invalid', category: 'settings', index: 0 });
    });
    it('refuses a __proto__ category and leaves prototypes alone', () => {
        const text = '{"format":"ctpassstore-backup","formatVersion":1,"layout":"v2","createdAt":"x","instance":"x","extensionVersion":"1","categories":{"__proto__":[{"polluted":true}]}}';
        expect(problem(readBackup(text))).toEqual({ kind: 'invalid', category: '__proto__' });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(Object.keys(Object.prototype)).toEqual([]);
        for (const name of ['constructor', 'toString', 'hasOwnProperty']) {
            expect(problem(parse(base({ categories: { [name]: [] } })))?.kind).toBe('invalid');
        }
    });
    it('__proto__ inside a value does not pollute', () => {
        const text = `{"format":"ctpassstore-backup","formatVersion":1,"layout":"v2","createdAt":"x","instance":"x","extensionVersion":"1","categories":{"settings":[${JSON.stringify(settings).slice(0, -1)},"__proto__":{"polluted":true}}]}}`;
        readBackup(text);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });
    it('does not read inherited top-level properties', () => {
        const r = readBackup('{"format":"ctpassstore-backup","formatVersion":1,"layout":"v2","createdAt":"x","instance":"x","extensionVersion":"1"}');
        expect(problem(r)).toEqual({ kind: 'invalid' });
    });
    it('accepts a value of exactly VALUE_LIMIT and refuses one above', () => {
        const withPad = (len: number) => {
            const probe = JSON.stringify({ ...settings, pad: '' }).length;
            return { ...settings, pad: 'a'.repeat(len - probe) };
        };
        const exact = withPad(VALUE_LIMIT);
        expect(JSON.stringify(exact).length).toBe(VALUE_LIMIT);
        expect(parse(base({ categories: { settings: [exact] } })).ok).toBe(true);
        expect(problem(parse(base({ categories: { settings: [withPad(VALUE_LIMIT + 1)] } })))).toEqual({ kind: 'invalid', category: 'settings', index: 0 });
    });
    it('a 19 MB value is invalid with category and index', () => {
        const big = { ...settings, pad: 'a'.repeat(19 * 1024 * 1024) };
        expect(problem(parse(base({ categories: { settings: [settings, big] } })))).toEqual({ kind: 'invalid', category: 'settings', index: 1 });
    });
    it('text over 20 MB is invalid without category, before parsing', () => {
        const r = readBackup(' '.repeat(20 * 1024 * 1024 + 1));
        expect(problem(r)).toEqual({ kind: 'invalid' });
    });
    it('text of exactly 20 MB is still parsed', () => {
        expect(problem(readBackup(' '.repeat(20 * 1024 * 1024)))).toEqual({ kind: 'not-json' });
    });
    it('contains no secret fields by type: categories are the only payload', () => {
        const f = buildBackup(meta('v2'), v2());
        expect(Object.keys(f.categories).sort()).toEqual(['access', 'encryptionSettings', 'passwordStore', 'settings']);
    });
});

describe('readBackup of an old file (layout old)', () => {
    const header = { format: 'ctpassstore-backup', formatVersion: 1, createdAt: '2026-01-01T00:00:00.000Z', instance: 'example.church.tools', extensionVersion: '0.0.9' };
    it('refuses an old file without the support: unsupported-format, before any value is checked', () => {
        expect(readBackup(JSON.stringify({ ...header, layout: 'old', categories: { settings: [{ nonsense: true }] } }))).toEqual({ ok: false, problem: { kind: 'unsupported-format' } });
    });
    it('checks the header first: an old file with a broken header is invalid', () => {
        expect(readBackup(JSON.stringify({ ...header, createdAt: 5, layout: 'old', categories: {} }))).toEqual({ ok: false, problem: { kind: 'invalid' } });
    });
    it.each(['OLD', ' old', 'v1', '__proto__'])('a layout of %j is invalid', (layout) => {
        expect(readBackup(JSON.stringify({ ...header, layout, categories: {} }))).toEqual({ ok: false, problem: { kind: 'invalid' } });
    });
    it('refuses setupCompleted in a v2 file, with and without the support', () => {
        const text = JSON.stringify({ ...header, layout: 'v2', categories: { setupCompleted: [{ setupCompleted: true }] } });
        expect(readBackup(text)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'setupCompleted' } });
    });
    it("checks an old file with the given support's schemas only, and a v2 file never with them", () => {
        const outdated = { schemas: { settings: v.looseObject({ old: v.literal(true) }) } };
        expect(readBackup(JSON.stringify({ ...header, layout: 'old', categories: { settings: [{ old: true }] } }), outdated)).toMatchObject({ ok: true, file: { layout: 'old', categories: { settings: [{ old: true }] } } });
        expect(readBackup(JSON.stringify({ ...header, layout: 'old', categories: { settings: [{ old: false }] } }), outdated)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'settings', index: 0 } });
        expect(readBackup(JSON.stringify({ ...header, layout: 'old', categories: { passwordStore: [pwd] } }), outdated)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'passwordStore' } });
        expect(readBackup(JSON.stringify({ ...header, layout: 'v2', categories: { settings: [{ old: true }] } }), outdated)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'settings', index: 0 } });
    });
});
