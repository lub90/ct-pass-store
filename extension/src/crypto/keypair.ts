import forge from 'node-forge';
import type { CtApi } from '@/ct/api';

export interface GeneratedKeyPair {
    /** SPKI PEM (`BEGIN PUBLIC KEY`): what the backend accepts. */
    publicKeyPem: string;
    /** PKCS#8 `ENCRYPTED PRIVATE KEY`, AES-256. */
    encryptedPrivateKeyPem: string;
    /** Base64 of 24 random bytes. Shown once and never stored. */
    password: string;
}

/** `writePublicKey` found a value in `encryptionSettings`: an existing key is never replaced (wizard spec W7). */
export class PublicKeyExistsError extends Error {
    constructor() {
        super('encryptionSettings already holds a value; an existing key is never replaced');
        this.name = 'PublicKeyExistsError';
    }
}

const BITS = 4096;
const PASSWORD_BYTES = 24;

/** Generates the RSA 4096 key pair in the browser (node-forge). `workers: 0`: forge's worker mode loads a separate `prime.worker.js` by URL, which the
 * single-bundle build (`check-dist.js`) doesn't have; without it the browser would wait for a worker that never starts.
 * Takes several seconds; forge yields to the event loop in between. */
export async function generateKeyPair(): Promise<GeneratedKeyPair> {
    const { privateKey, publicKey } = await new Promise<forge.pki.rsa.KeyPair>((resolve, reject) => {
        forge.pki.rsa.generateKeyPair({ bits: BITS, workers: 0 }, (error, keys) => (error ? reject(error) : resolve(keys)));
    });
    const password = forge.util.encode64(forge.random.getBytesSync(PASSWORD_BYTES));
    return {
        publicKeyPem: forge.pki.publicKeyToPem(publicKey),
        encryptedPrivateKeyPem: forge.pki.encryptRsaPrivateKey(privateKey, password, { algorithm: 'aes256' }),
        password,
    };
}

/** Writes `{publicKey}` into `encryptionSettings`; refuses when the category already holds any value. */
export async function writePublicKey(ct: CtApi, moduleId: number, categoryId: number, pem: string): Promise<void> {
    if ((await ct.values(moduleId, categoryId)).length > 0) throw new PublicKeyExistsError();
    await ct.createValue(moduleId, categoryId, JSON.stringify({ publicKey: pem }));
}
