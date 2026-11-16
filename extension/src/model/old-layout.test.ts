import forge from 'node-forge';
import * as v from 'valibot';
import { beforeAll, describe, expect, it } from 'vitest';
import { EncryptionSettingsSchema, OldSettingsSchema, PasswordEntrySchema, SetupCompletedSchema } from './old-layout';

const old = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1, 2], readAccessUsers: [3], passwordLength: 8, backendUrl: 'https://x.example/api' };
const ok = (schema: v.GenericSchema, value: unknown) => v.safeParse(schema, value).success;

describe('old layout schemas', () => {
    it('accepts old settings, with and without machineClients', () => {
        expect(ok(OldSettingsSchema, old)).toBe(true);
        expect(ok(OldSettingsSchema, { ...old, machineClients: [{ id: 'a' }, 'garbage'] })).toBe(true);
    });
    it.each([
        ['passwordLength below 8', { passwordLength: 7 }],
        ['fractional passwordLength', { passwordLength: 8.5 }],
        ['non-boolean flag', { allowCustomPassword: 'yes' }],
        ['adminUsers with zero', { adminUsers: [0] }],
        ['adminUsers with a string', { adminUsers: ['1'] }],
        ['readAccessUsers not an array', { readAccessUsers: 3 }],
        ['backendUrl not a string', { backendUrl: 5 }],
        ['machineClients not an array', { machineClients: {} }],
    ])('rejects %s', (_n, patch) => {
        expect(ok(OldSettingsSchema, { ...old, ...patch })).toBe(false);
    });
    it('checks setupCompleted and the password entry', () => {
        expect(ok(SetupCompletedSchema, { setupCompleted: true })).toBe(true);
        expect(ok(SetupCompletedSchema, { setupCompleted: 'true' })).toBe(false);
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
