import { spawnSync } from 'node:child_process';
import forge from 'node-forge';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Permissions } from '@/ct/types';
import { createFakeChurchTools } from '@/dev/fake-churchtools';
import { generateKeyPair, PublicKeyExistsError, writePublicKey } from './keypair';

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

let pair: Awaited<ReturnType<typeof generateKeyPair>>;
beforeAll(async () => {
    pair = await generateKeyPair();
}, SLOW);

describe('generateKeyPair', () => {
    it('public key is RSA 4096 SPKI PEM', () => {
        expect(pair.publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----\r?\n/);
        const key = forge.pki.publicKeyFromPem(pair.publicKeyPem);
        expect(key.n.bitLength()).toBe(4096);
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
        let result: unknown = null;
        try {
            result = forge.pki.decryptRsaPrivateKey(pair.encryptedPrivateKeyPem, pair.password + 'x');
        } catch {
            // forge may throw instead of returning null
        }
        expect(result).toBeNull();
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

    it.skipIf(!hasPhp)('the backend accepts the public key', () => {
        const code =
            "require 'vendor/autoload.php'; $pem = stream_get_contents(STDIN); CtPassStore\\Infrastructure\\Crypto\\RsaPublicKey::fromPem($pem); echo 'ok';";
        const result = spawnSync('php', ['-r', code], { cwd: '../backend', input: pair.publicKeyPem, encoding: 'utf8' });
        expect(result.stdout, result.stderr).toBe('ok');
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

    it('writePublicKey refuses an existing key', async () => {
        const ct = fake(['{"publicKey":"OLD"}']);
        await expect(writePublicKey(ct, 7, 3, 'NEW')).rejects.toBeInstanceOf(PublicKeyExistsError);
        expect((await ct.values(7, 3)).map((v) => JSON.parse(v.value))).toEqual([{ publicKey: 'OLD' }]);
    });
});
