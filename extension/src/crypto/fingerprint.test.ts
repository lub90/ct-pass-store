import { createHash } from 'node:crypto';
import forge from 'node-forge';
import { beforeAll, describe, expect, it } from 'vitest';
import { rsaKeyFingerprint } from './fingerprint';

let key: forge.pki.rsa.PublicKey;
let spkiPem: string;
let other: string;
beforeAll(() => {
    key = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 }).publicKey;
    spkiPem = forge.pki.publicKeyToPem(key);
    other = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 }).publicKey);
}, 60_000);

/** The expected value computed independently: SHA-256 (node) over the SPKI DER, first 16 hex characters in groups of 4. */
function expected(pem: string): string {
    const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
    const hex = createHash('sha256').update(der).digest('hex').slice(0, 16);
    return hex.match(/.{4}/g)!.join(' ');
}

describe('rsaKeyFingerprint', () => {
    it('is the first 16 hex characters of SHA-256 over the SPKI DER, in groups of four', () => {
        expect(rsaKeyFingerprint(spkiPem)).toBe(expected(spkiPem));
        expect(rsaKeyFingerprint(spkiPem)).toMatch(/^[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$/);
    });

    it('is the same for the key as PKCS#1 PEM and with surrounding whitespace', () => {
        const pkcs1 = forge.pki.publicKeyToRSAPublicKeyPem(key);
        expect(pkcs1).toContain('BEGIN RSA PUBLIC KEY');
        expect(rsaKeyFingerprint(pkcs1)).toBe(expected(spkiPem));
        expect(rsaKeyFingerprint(`\n  ${spkiPem}  \n`)).toBe(expected(spkiPem));
    });

    it('differs for another key', () => {
        expect(rsaKeyFingerprint(other)).not.toBe(rsaKeyFingerprint(spkiPem));
    });

    it('is null for anything that is not an RSA public key', () => {
        expect(rsaKeyFingerprint('PEM')).toBeNull();
        expect(rsaKeyFingerprint('')).toBeNull();
        expect(rsaKeyFingerprint('-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----')).toBeNull();
    });
});
