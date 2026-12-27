import forge from 'node-forge';
import type { CtApi } from 'ct-utils';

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
    /** `ownStored`: the key to write is among the stored values, so its private key may still be needed. */
    readonly ownStored: boolean;

    constructor(ownStored: boolean) {
        super('encryptionSettings already holds a value; an existing key is never replaced');
        this.name = 'PublicKeyExistsError';
        this.ownStored = ownStored;
    }
}

/** Key generation needs WebCrypto (a secure HTTPS context): forge's fallbacks would hang or seed from `Math.random`. */
export class KeyGenerationUnavailableError extends Error {
    constructor() {
        super('Key generation needs WebCrypto, which browsers offer only in a secure (HTTPS) context');
        this.name = 'KeyGenerationUnavailableError';
    }
}

const BITS = 4096;
const PASSWORD_BYTES = 24;

/**
 * Generates the RSA 4096 key pair in the browser with node-forge. With WebCrypto forge generates the key natively
 * (`crypto.subtle.generateKey`; Node's crypto in tests) and draws random bytes from `crypto.getRandomValues`. Without
 * it forge would fall back to a pure-JS prime search that starts `new Worker('forge/prime.worker.js')`, a file the
 * single-bundle build doesn't ship (the promise would never settle), and to a `Math.random` seed; so both are required
 * and the call rejects with `KeyGenerationUnavailableError` otherwise. No `workers` option: it is unused on the native path.
 *
 * The private key is forge's PKCS#8 `ENCRYPTED PRIVATE KEY`: PBES2, PBKDF2-HMAC-SHA1 with 2048 iterations and an
 * 8-byte salt, AES-256-CBC.
 */
export async function generateKeyPair(): Promise<GeneratedKeyPair> {
    // forge's native path needs both generateKey and exportKey of `crypto.subtle`.
    const subtle = globalThis.crypto?.subtle;
    if (typeof subtle?.generateKey !== 'function' || typeof subtle?.exportKey !== 'function' || typeof globalThis.crypto?.getRandomValues !== 'function') {
        throw new KeyGenerationUnavailableError();
    }
    const { privateKey, publicKey } = await new Promise<forge.pki.rsa.KeyPair>((resolve, reject) => {
        forge.pki.rsa.generateKeyPair({ bits: BITS, e: 0x10001 }, (error, keys) => (error ? reject(error) : resolve(keys)));
    });
    const password = forge.util.encode64(forge.random.getBytesSync(PASSWORD_BYTES));
    return {
        publicKeyPem: forge.pki.publicKeyToPem(publicKey),
        encryptedPrivateKeyPem: forge.pki.encryptRsaPrivateKey(privateKey, password, { algorithm: 'aes256' }),
        password,
    };
}

/** The stored value's `publicKey`, or `undefined` for anything else. */
function storedKey(value: string): unknown {
    try {
        return (JSON.parse(value) as { publicKey?: unknown } | null)?.publicKey;
    } catch {
        return undefined;
    }
}

/**
 * Writes `{publicKey}` into `encryptionSettings`; refuses when the category already holds another value. This very key
 * as the only value is an earlier try whose answer got lost: it counts as written, or the caller would take its own
 * key for somebody else's and drop the private key.
 */
export async function writePublicKey(ct: CtApi, moduleId: number, categoryId: number, pem: string): Promise<void> {
    const existing = await ct.values(moduleId, categoryId);
    const ownStored = existing.some((v) => storedKey(v.value) === pem);
    if (existing.length === 1 && ownStored) return;
    if (existing.length > 0) throw new PublicKeyExistsError(ownStored);
    await ct.createValue(moduleId, categoryId, JSON.stringify({ publicKey: pem }));
}
