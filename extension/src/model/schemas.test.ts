import forge from 'node-forge';
import * as v from 'valibot';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PageTextsInput } from '@/i18n/custom-texts';
import { AccessSchema, bareUrl, EncryptionSettingsSchema, MachineClientSchema, PasswordEntrySchema, SettingsSchema, withoutTrailingSlashes, type SettingsTexts } from './schemas';

const key32 = btoa('a'.repeat(32));
const client = { id: 'ct-radius', name: 'Radius', publicKeys: [key32], permissions: ['entries:read'], createdAt: '2026-01-01' };

describe('schemas', () => {
    it('SettingsTexts is assignable to PageTextsInput', () => {
        const texts: SettingsTexts = { de: { title: 'a' } };
        const input: PageTextsInput = texts;
        expect(input).toBe(texts);
    });

    it('accepts 32-byte keys as base64 and base64url, rejects others', () => {
        const url = btoa(String.fromCharCode(...new Uint8Array(32).fill(251))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const ok = (k: string) => v.safeParse(MachineClientSchema, { ...client, publicKeys: [k] }).success;
        expect(ok(key32)).toBe(true);
        expect(ok(url)).toBe(true);
        expect(ok(btoa('a'.repeat(31)))).toBe(false);
        expect(ok('not base64!')).toBe(false);
        expect(v.safeParse(MachineClientSchema, { ...client, publicKeys: [] }).success).toBe(false);
    });

    it('checks the client id, permissions and groups', () => {
        expect(v.safeParse(MachineClientSchema, { ...client, id: 'AB' }).success).toBe(false);
        expect(v.safeParse(MachineClientSchema, { ...client, permissions: ['entries:write'] }).success).toBe(false);
        const g = { groupId: 1, createdBySetup: false };
        const access = { schema: 2, revision: 1, groups: { users: g, admins: g }, machineClients: [client] };
        expect(v.safeParse(AccessSchema, access).success).toBe(true);
        expect(v.safeParse(AccessSchema, { ...access, groups: { ...access.groups, admins: { groupId: 0, createdBySetup: true } } }).success).toBe(false);
    });

    it('rejects non-string texts', () => {
        const base = { schema: 2, revision: 1, requirePasswordForPasswordChange: false, allowCustomPassword: true, passwordLength: 16, backendUrl: 'https://b.example' };
        expect(v.safeParse(SettingsSchema, { ...base, texts: { de: { title: 5 } } }).success).toBe(false);
        expect(v.safeParse(SettingsSchema, { ...base, texts: { de: { title: 'ok' } } }).success).toBe(true);
    });

    it('rejects duplicate client ids and keys shared between clients (also base64 vs base64url)', () => {
        const g = { groupId: 1, createdBySetup: false };
        const access = (machineClients: unknown[]) => ({ schema: 2, revision: 1, groups: { users: g, admins: g }, machineClients });
        const bytes = String.fromCharCode(...new Uint8Array(32).fill(251));
        const std = btoa(bytes);
        const url = std.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const other = { ...client, id: 'second' };
        const ok = (c: unknown[]) => v.safeParse(AccessSchema, access(c)).success;
        expect(ok([client, other])).toBe(false);
        expect(ok([client, { ...other, publicKeys: [key32] }])).toBe(false);
        expect(ok([{ ...client, publicKeys: [std] }, { ...other, publicKeys: [url] }])).toBe(false);
        expect(ok([client, { ...other, id: 'third', publicKeys: [url] }])).toBe(true);
    });

    it('requires safe positive integer group ids', () => {
        const g = { groupId: 1, createdBySetup: false };
        const bad = { schema: 2, revision: 1, groups: { users: g, admins: { groupId: 2 ** 60, createdBySetup: false } }, machineClients: [] };
        expect(v.safeParse(AccessSchema, bad).success).toBe(false);
    });

    it('an open group change is optional; its role, group ID and delete flag are checked', () => {
        const g = { groupId: 1, createdBySetup: false };
        const base = { schema: 2, revision: 1, groups: { users: g, admins: g }, machineClients: [] };
        const pending = { role: 'users', oldGroupId: 40, deleteOld: true };
        const ok = (pendingGroupChange: unknown) => v.safeParse(AccessSchema, { ...base, pendingGroupChange }).success;
        expect(v.safeParse(AccessSchema, base).success).toBe(true);
        expect(ok(pending)).toBe(true);
        expect(ok({ ...pending, role: 'admins', deleteOld: false })).toBe(true);
        for (const bad of [null, { ...pending, role: 'service' }, { ...pending, oldGroupId: 0 }, { ...pending, oldGroupId: 1.5 }, { ...pending, oldGroupId: '40' }, { ...pending, deleteOld: 'yes' }, { role: 'users', oldGroupId: 40 }]) {
            expect(ok(bad), JSON.stringify(bad)).toBe(false);
        }
    });

    it('never throws on malformed keys', () => {
        const g = { groupId: 1, createdBySetup: false };
        for (const bad of ['!!!', 'AAAAA', 'A']) {
            const value = { schema: 2, revision: 1, groups: { users: g, admins: g }, machineClients: [{ ...client, publicKeys: [bad] }, { ...client, id: 'other', publicKeys: [bad] }] };
            expect(v.safeParse(AccessSchema, value).success).toBe(false);
        }
    });
});

describe('withoutTrailingSlashes (backend spec 3.2: the one normalization of backendUrl)', () => {
    it('removes every trailing slash and nothing else', () => {
        expect(withoutTrailingSlashes('https://pw.example/')).toBe('https://pw.example');
        expect(withoutTrailingSlashes('https://pw.example/api///')).toBe('https://pw.example/api');
        expect(withoutTrailingSlashes('https://pw.example/a/b')).toBe('https://pw.example/a/b');
        expect(withoutTrailingSlashes('https://pw.example/ ')).toBe('https://pw.example/ ');
        expect(withoutTrailingSlashes('///')).toBe('');
        expect(withoutTrailingSlashes('')).toBe('');
    });

    it('bareUrl: the same for text, null for a missing address or one that is no text', () => {
        expect(bareUrl('https://pw.example//')).toBe('https://pw.example');
        expect(bareUrl('')).toBe('');
        for (const x of [undefined, null, 5, ['https://pw.example'], { url: 'x' }]) expect(bareUrl(x)).toBeNull();
    });
});

describe('schemas shared by every layout', () => {
    const ok = (schema: v.GenericSchema, value: unknown) => v.safeParse(schema, value).success;
    it('checks the password entry', () => {
        expect(ok(PasswordEntrySchema, { personId: 5, secondaryPwd: 'QUJD' })).toBe(true);
        for (const bad of [{ personId: 0, secondaryPwd: 'QUJD' }, { personId: 1.5, secondaryPwd: 'QUJD' }, { personId: 2 ** 53, secondaryPwd: 'QUJD' }, { personId: 1, secondaryPwd: '' }, { personId: 1, secondaryPwd: 'not base64!' }, { personId: 1 }]) {
            expect(ok(PasswordEntrySchema, bad)).toBe(false);
        }
    });
    describe('publicKey', () => {
        let pem4096: string;
        let pem2048: string;
        beforeAll(() => {
            // Generated once; slow-ish but deterministic enough in node.
            pem2048 = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 }).publicKey);
            pem4096 = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 4096, e: 0x10001 }).publicKey);
        }, 120_000);
        it('accepts an RSA 4096 key only', () => {
            expect(ok(EncryptionSettingsSchema, { publicKey: pem4096 })).toBe(true);
            expect(ok(EncryptionSettingsSchema, { publicKey: pem2048 })).toBe(false);
            expect(ok(EncryptionSettingsSchema, { publicKey: 'nonsense' })).toBe(false);
            expect(ok(EncryptionSettingsSchema, { publicKey: '' })).toBe(false);
            expect(ok(EncryptionSettingsSchema, { publicKey: 5 })).toBe(false);
            expect(ok(EncryptionSettingsSchema, {})).toBe(false);
        });
        it('refuses a 4096-bit key whose exponent is not 65537 (e=1 or e=3 would make ciphertexts readable)', () => {
            const { n } = forge.pki.publicKeyFromPem(pem4096);
            const withExponent = (e: number) => forge.pki.publicKeyToPem(forge.pki.setRsaPublicKey(n, new forge.jsbn.BigInteger(String(e))));
            expect(ok(EncryptionSettingsSchema, { publicKey: withExponent(65537) })).toBe(true);
            for (const e of [1, 3, 17, 65539]) expect(ok(EncryptionSettingsSchema, { publicKey: withExponent(e) })).toBe(false);
            const issue = v.safeParse(EncryptionSettingsSchema, { publicKey: withExponent(3) });
            expect(issue.success ? '' : issue.issues[0].message).toContain('65537');
        });
    });
});
