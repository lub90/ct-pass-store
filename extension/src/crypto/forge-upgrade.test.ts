import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { EncryptionSettingsSchema } from '../model/schemas';
import { rsaKeyFingerprint } from './fingerprint';

// A public key written by node-forge 1.4.0 (generated for this test, the private key was discarded). Provenance:
// generated once with node-forge 1.4.0 (`forge.pki.rsa.generateKeyPair({ bits: 4096, e: 0x10001 })`, then
// `publicKeyToPem` and `publicKeyToRSAPublicKeyPem`). The file is read without newline conversion, and
// `.gitattributes` (-text) keeps the CRLF line ends exactly as stored keys have them.
const fixtureDir = resolve(__dirname, 'fixtures');
const pem = readFileSync(resolve(fixtureDir, 'forge-1.4.0-public-key.pem'), 'utf8');
const fixture = JSON.parse(readFileSync(resolve(fixtureDir, 'forge-1.4.0-public-key.json'), 'utf8')) as {
    fingerprint: string;
    rsaPublicKeyPem: string;
};

describe('node-forge upgrade: stored keys', () => {
    it('the stored SPKI key (CRLF) passes EncryptionSettingsSchema', () => {
        expect(pem).toContain('\r\n');
        expect(v.safeParse(EncryptionSettingsSchema, { publicKey: pem }).success).toBe(true);
    });

    it('the stored key keeps its fingerprint', () => {
        expect(rsaKeyFingerprint(pem)).toBe(fixture.fingerprint);

        // Independent check: SHA-256 over the DER of the PEM body, first 16 hex characters in groups of four.
        const body = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
        const hex = createHash('sha256').update(Buffer.from(body, 'base64')).digest('hex').slice(0, 16);
        expect(fixture.fingerprint).toBe(hex.match(/.{4}/g)!.join(' '));
    });

    it('the PKCS#1 form gives the same fingerprint', () => {
        expect(rsaKeyFingerprint(fixture.rsaPublicKeyPem)).toBe(fixture.fingerprint);
    });
});

describe('node-forge upgrade: fixed advisories', () => {
    it('the installed node-forge is at least 1.6.0', () => {
        const { version } = createRequire(import.meta.url)('node-forge/package.json') as { version: string };
        const have = version.split('.').map(Number);
        const need = [1, 6, 0];
        const cmp = need.map((n, i) => have[i]! - n).find((d) => d !== 0) ?? 0;
        expect(cmp, `node-forge ${version}`).toBeGreaterThanOrEqual(0);
    });

    // A BEGIN line without END followed by long whitespace runs took forge < 1.4.4 seconds (quadratic regex).
    const hostile = '-----BEGIN PUBLIC KEY-----\n' + ' \n'.repeat(40_000) + 'x';

    it('a hostile publicKey is rejected quickly', { timeout: 60_000 }, () => {
        const start = performance.now();
        const result = v.safeParse(EncryptionSettingsSchema, {
            publicKey: hostile,
        });
        const elapsed = performance.now() - start;
        expect(result.success).toBe(false);
        expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(500);
    });

    it('a hostile publicKey gives no fingerprint, quickly', { timeout: 60_000 }, () => {
        const start = performance.now();
        const result = rsaKeyFingerprint(hostile);
        const elapsed = performance.now() - start;
        expect(result).toBeNull();
        expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(500);
    });

    // node-forge <= 1.4.0 decoded nested BIT STRINGs recursively in asn1.fromDer, quadratic in the nesting depth.
    const derLength = (n: number): Buffer =>
        n < 0x80 ? Buffer.from([n]) : Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
    const der = (tag: number, content: Buffer): Buffer =>
        Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);

    function nestedBitStringPem(depth: number): string {
        // Innermost content: an ASN.1 NULL. Each level is a BIT STRING: 0x00 (unused bits) + the inner BIT STRING.
        let inner: Buffer = Buffer.from([0x05, 0x00]);
        for (let i = 0; i < depth; i++) inner = der(0x03, Buffer.concat([Buffer.from([0x00]), inner]));
        const algorithm = der(0x30, Buffer.from('06092a864886f70d0101010500', 'hex')); // rsaEncryption, NULL
        const spki = der(0x30, Buffer.concat([algorithm, inner]));
        const b64 = spki
            .toString('base64')
            .match(/.{1,64}/g)!
            .join('\n');
        return `-----BEGIN PUBLIC KEY-----\n${b64}\n-----END PUBLIC KEY-----`;
    }

    const nested = nestedBitStringPem(5_000);

    it('a deeply nested BIT STRING publicKey is rejected quickly', { timeout: 60_000 }, () => {
        const start = performance.now();
        const result = v.safeParse(EncryptionSettingsSchema, {
            publicKey: nested,
        });
        const elapsed = performance.now() - start;
        expect(result.success).toBe(false);
        expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(500);
    });

    it('a deeply nested BIT STRING publicKey gives no fingerprint, quickly', { timeout: 60_000 }, () => {
        const start = performance.now();
        const result = rsaKeyFingerprint(nested);
        const elapsed = performance.now() - start;
        expect(result).toBeNull();
        expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(500);
    });

    // node-forge < 1.4.5 read past the end of a BIT STRING: contents that claim the length of all following siblings
    // made each BIT STRING parse them all, quadratic in their number.
    function siblingBitStringsPem(count: number): string {
        const siblings: Buffer[] = [];
        for (let following = 0; siblings.length < count; following += 7) {
            siblings.unshift(der(0x03, Buffer.from([0x00, 0x30, 0x82, following >> 8, following & 0xff])));
        }
        return `-----BEGIN PUBLIC KEY-----\n${der(0x30, Buffer.concat(siblings)).toString('base64')}\n-----END PUBLIC KEY-----`;
    }

    const siblings = siblingBitStringsPem(9_000);

    it('a publicKey of many sibling BIT STRINGs is rejected quickly', { timeout: 60_000 }, () => {
        const start = performance.now();
        const result = v.safeParse(EncryptionSettingsSchema, { publicKey: siblings });
        const elapsed = performance.now() - start;
        expect(result.success).toBe(false);
        expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(500);
    });

    it('a publicKey of many sibling BIT STRINGs gives no fingerprint, quickly', { timeout: 60_000 }, () => {
        const start = performance.now();
        const result = rsaKeyFingerprint(siblings);
        const elapsed = performance.now() - start;
        expect(result).toBeNull();
        expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(500);
    });

    // node-forge < 1.5.0 skipped a block without END and read the next one; other parsers read the first.
    it('a truncated key followed by a valid one is refused, not read as the second key', () => {
        const truncated = pem.slice(0, pem.indexOf('-----END'));
        expect(v.safeParse(EncryptionSettingsSchema, { publicKey: truncated + pem }).success).toBe(false);
        expect(rsaKeyFingerprint(truncated + pem)).toBeNull();
    });
});
