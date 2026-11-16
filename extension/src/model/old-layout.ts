import forge from 'node-forge';
import * as v from 'valibot';

/**
 * Schemas of the old (layout 1) values a backup may hold, and of the two categories both layouts share
 * (wizard spec 8.1). Unknown fields are allowed, like the live schemas do.
 */

const PersonId = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

/** The old unversioned `settings` value. The old `machineClients` entries are checked by the migration, not here. */
export const OldSettingsSchema = v.looseObject({
    requirePasswordForPasswordChange: v.boolean(),
    allowCustomPassword: v.boolean(),
    adminUsers: v.array(PersonId),
    readAccessUsers: v.array(PersonId),
    passwordLength: v.pipe(v.number(), v.integer(), v.minValue(8)),
    backendUrl: v.string(),
    machineClients: v.optional(v.array(v.unknown())),
});

export const SetupCompletedSchema = v.looseObject({ setupCompleted: v.boolean() });

/** The backend accepts RSA keys of at least 4096 bits with the public exponent 65537 only (e = 1 or 3 would make ciphertexts readable). */
const MIN_KEY_BITS = 4096;
const EXPONENT = '65537';
function isRsa4096PublicKey(pem: string): boolean {
    try {
        const key = forge.pki.publicKeyFromPem(pem) as forge.pki.rsa.PublicKey;
        return typeof key.n?.bitLength === 'function' && key.n.bitLength() >= MIN_KEY_BITS && key.e?.toString(10) === EXPONENT;
    } catch {
        return false;
    }
}

export const EncryptionSettingsSchema = v.looseObject({
    publicKey: v.pipe(v.string(), v.check(isRsa4096PublicKey, `must be an RSA public key of at least ${MIN_KEY_BITS} bits with the exponent ${EXPONENT}`)),
});

export const PasswordEntrySchema = v.looseObject({
    personId: PersonId,
    secondaryPwd: v.pipe(v.string(), v.nonEmpty(), v.base64()),
});
