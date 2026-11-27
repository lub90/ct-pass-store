import forge from 'node-forge';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildBackup, readBackup } from '@/backup/format';
import { V000_BACKUP } from './backup';

/** Reading old files (layout old) with the support of the old installation (v0.0.0). */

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
        expect(problem(parse(base({ layout: 'old', categories: { settings: [oldSettings, { ...oldSettings, adminUsers: [9] }] } })))).toEqual(dup('settings'));
        // Arrays keep their order: a reordered list is a different value.
        expect(problem(parse(base({ layout: 'old', categories: { settings: [{ ...oldSettings, adminUsers: [1, 2] }, { ...oldSettings, adminUsers: [2, 1] }] } })))).toEqual(dup('settings'));
    });
    it('allows duplicates in setupCompleted', () => {
        expect(parse(base({ layout: 'old', categories: { setupCompleted: [{ setupCompleted: true }, { setupCompleted: true }] } })).ok).toBe(true);
    });
    it('an old file with access is invalid', () => {
        expect(problem(parse(base({ layout: 'old', categories: { access: [access] } })))).toEqual({ kind: 'invalid', category: 'access' });
    });
    it('refuses setupCompleted in a v2 file, with and without the support', () => {
        const text = JSON.stringify({ ...base({ layout: 'v2' }), categories: { setupCompleted: [{ setupCompleted: true }] } });
        expect(readBackup(text, V000_BACKUP)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'setupCompleted' } });
        expect(readBackup(text)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'setupCompleted' } });
    });
    it('old layout uses the old settings schema', () => {
        expect(parse(base({ layout: 'old', categories: { settings: [oldSettings] } })).ok).toBe(true);
        expect(problem(parse(base({ layout: 'old', categories: { settings: [settings] } })))).toEqual({ kind: 'invalid', category: 'settings', index: 0 });
    });
});
