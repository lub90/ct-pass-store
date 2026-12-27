import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import forge from 'node-forge';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { generateKeyPair, KeyGenerationUnavailableError, PublicKeyExistsError, writePublicKey } from './keypair';
import { phpCrossCheckMode } from './php-cross-check';

const NO_RIGHTS: Permissions = {
    view: true,
    'create custom category': false,
    'view custom category': [3],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};
const SLOW = 120_000;
const onPath = (cmd: string) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).error === undefined;
const hasOpenssl = onPath('openssl');
const hasPhp = onPath('php');
// The backend sits next to extension/, found from this file (like rights-doc.test.ts), wherever tests are started.
const backendDir = resolve(__dirname, '../../../backend');
// Runs with PHP and backend/vendor; extension.yml sets CPS_PHP_CROSS_CHECK=1, so there a missing PHP or vendor fails
// the case instead of skipping it. The release build sets nothing and installs no backend, so it skips.
const hasVendor = existsSync(`${backendDir}/vendor/autoload.php`);
const runPhpCrossCheck = phpCrossCheckMode(process.env, hasPhp, hasVendor) === 'run';

let pair: Awaited<ReturnType<typeof generateKeyPair>>;
beforeAll(async () => {
    pair = await generateKeyPair();
}, SLOW);

describe('generateKeyPair', () => {
    it('public key is RSA 4096 SPKI PEM', () => {
        expect(pair.publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----\r?\n/);
        const key = forge.pki.publicKeyFromPem(pair.publicKeyPem);
        expect(key.n.bitLength()).toBe(4096);
        // The extension and the backend accept only e = 65537.
        expect(key.e.toString(10)).toBe('65537');
    });

    it('private key PEM is ENCRYPTED PRIVATE KEY', () => {
        expect(pair.encryptedPrivateKeyPem).toMatch(/^-----BEGIN ENCRYPTED PRIVATE KEY-----\r?\n/);
        expect(pair.encryptedPrivateKeyPem).not.toContain('RSA PRIVATE KEY');
    });

    it('the password is base64 of 24 random bytes', () => {
        expect(forge.util.decode64(pair.password)).toHaveLength(24);
    });

    it('the password decrypts it and the pair matches', () => {
        const priv = forge.pki.decryptRsaPrivateKey(pair.encryptedPrivateKeyPem, pair.password);
        expect(priv).not.toBeNull();
        const pub = forge.pki.publicKeyFromPem(pair.publicKeyPem);
        const cipher = pub.encrypt('secret', 'RSA-OAEP', { md: forge.md.sha256.create() });
        expect(priv.decrypt(cipher, 'RSA-OAEP', { md: forge.md.sha256.create() })).toBe('secret');
    });

    it("the wrong password doesn't", () => {
        // The right password gives a key, so this can't pass on a broken code path.
        expect(forge.pki.decryptRsaPrivateKey(pair.encryptedPrivateKeyPem, pair.password)).not.toBeNull();
        // forge answers a wrong password with `null` or, depending on the bytes the wrong key decrypts to, with an
        // Error from its own DER/ASN.1 parse (messages measured over 300 wrong passwords); never with a usable key.
        let outcome: unknown;
        try {
            outcome = forge.pki.decryptRsaPrivateKey(pair.encryptedPrivateKeyPem, pair.password + 'x');
        } catch (error) {
            outcome = error;
        }
        if (outcome !== null) {
            expect(outcome).toBeInstanceOf(Error);
            expect((outcome as Error).message).toMatch(/DER|ASN\.1|bits supported/);
        }
    });

    it.skipIf(!hasOpenssl)('openssl reads the private key with the password', () => {
        const result = spawnSync('openssl', ['pkcs8', '-in', '-', '-passin', 'env:PW'], {
            input: pair.encryptedPrivateKeyPem,
            env: { ...process.env, PW: pair.password },
            encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('BEGIN PRIVATE KEY');
    });

    it.skipIf(!runPhpCrossCheck)('the backend accepts the public key', () => {
        const code =
            "require 'vendor/autoload.php'; $pem = stream_get_contents(STDIN); CtPassStore\\Infrastructure\\Crypto\\RsaPublicKey::fromPem($pem); echo 'ok';";
        const result = spawnSync('php', ['-r', code], { cwd: backendDir, input: pair.publicKeyPem, encoding: 'utf8' });
        expect(result.stdout, result.error ? `php didn't start in ${backendDir}: ${result.error.message}` : result.stderr).toBe('ok');
    });
});

describe('generateKeyPair without WebCrypto', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('rejects without crypto.subtle and starts no Worker', async () => {
        const worker = vi.fn();
        vi.stubGlobal('Worker', worker);
        vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
        await expect(generateKeyPair()).rejects.toBeInstanceOf(KeyGenerationUnavailableError);
        expect(worker).not.toHaveBeenCalled();
    });

    it('rejects without crypto.subtle.exportKey and starts no Worker', async () => {
        const worker = vi.fn();
        vi.stubGlobal('Worker', worker);
        vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto), subtle: { generateKey: crypto.subtle.generateKey.bind(crypto.subtle) } });
        await expect(generateKeyPair()).rejects.toBeInstanceOf(KeyGenerationUnavailableError);
        expect(worker).not.toHaveBeenCalled();
    });

    it('rejects without crypto.getRandomValues', async () => {
        vi.stubGlobal('crypto', { subtle: crypto.subtle });
        await expect(generateKeyPair()).rejects.toBeInstanceOf(KeyGenerationUnavailableError);
    });

    it('rejects without any crypto', async () => {
        vi.stubGlobal('crypto', undefined);
        await expect(generateKeyPair()).rejects.toBeInstanceOf(KeyGenerationUnavailableError);
    });
});

describe('writePublicKey', () => {
    const fake = (values: string[]) =>
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: 1,
            persons: [{ id: 1, firstName: 'A', lastName: 'B' }],
            groups: [],
            categories: [{ id: 3, name: 'encryptionSettings', shorty: 'eSett' }],
            values: values.map((value, i) => ({ id: i + 1, dataCategoryId: 3, value })),
            permissions: { ...NO_RIGHTS, 'view custom data': [3], 'create custom data': [3] },
            superAdminIds: [1],
        });

    it('writes {publicKey} when the category is empty', async () => {
        const ct = fake([]);
        await writePublicKey(ct, 7, 3, 'PEM');
        expect((await ct.values(7, 3)).map((v) => JSON.parse(v.value))).toEqual([{ publicKey: 'PEM' }]);
    });

    it('the same key stored by an earlier try whose answer got lost counts as written, once', async () => {
        const ct = fake([]);
        await writePublicKey(ct, 7, 3, 'PEM');
        await writePublicKey(ct, 7, 3, 'PEM');
        expect((await ct.values(7, 3)).map((v) => JSON.parse(v.value))).toEqual([{ publicKey: 'PEM' }]);
    });

    it.each([
        ['next to another value', ['{"publicKey":"PEM"}', '{"publicKey":"OTHER"}'], true],
        ['behind another value', ['{"publicKey":"OTHER"}', '{"publicKey":"PEM"}'], true],
        ['in a value that isn’t JSON', ['PEM'], false],
        ['in a value without publicKey', ['null'], false],
    ])('the same key %s is still refused, and the error says whether it is stored', async (_, values, ownStored) => {
        const error: unknown = await writePublicKey(fake(values), 7, 3, 'PEM').catch((e: unknown) => e);
        expect(error).toBeInstanceOf(PublicKeyExistsError);
        expect(error).toHaveProperty('ownStored', ownStored);
    });

    it('writePublicKey refuses an existing key', async () => {
        const ct = fake(['{"publicKey":"OLD"}']);
        await expect(writePublicKey(ct, 7, 3, 'NEW')).rejects.toBeInstanceOf(PublicKeyExistsError);
        expect((await ct.values(7, 3)).map((v) => JSON.parse(v.value))).toEqual([{ publicKey: 'OLD' }]);
    });
});
