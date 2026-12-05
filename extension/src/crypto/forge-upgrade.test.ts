import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { EncryptionSettingsSchema } from '../model/schemas';
import { rsaKeyFingerprint } from './fingerprint';

// A public key written by node-forge 1.4.0 (generated for this test, the private key was discarded). Read as bytes
// so the CRLF line ends stay exact, as stored keys have them.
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
    it('the installed node-forge is at least 1.4.4', () => {
        const { version } = createRequire(import.meta.url)('node-forge/package.json') as { version: string };
        const have = version.split('.').map(Number);
        const need = [1, 4, 4];
        const cmp = need.map((n, i) => have[i]! - n).find((d) => d !== 0) ?? 0;
        expect(cmp, `node-forge ${version}`).toBeGreaterThanOrEqual(0);
    });

    // A BEGIN line without END followed by long whitespace runs took forge < 1.4.4 seconds (quadratic regex).
    const hostile = '-----BEGIN PUBLIC KEY-----\n' + ' \n'.repeat(40_000) + 'x';

    it('a hostile publicKey is rejected quickly', { timeout: 60_000 }, () => {
        const start = performance.now();
        const result = v.safeParse(EncryptionSettingsSchema, { publicKey: hostile });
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
});
