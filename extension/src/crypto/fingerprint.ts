import forge from 'node-forge';
import { sha256 } from '../admin/machine-clients';

/** Hex characters of an RSA key fingerprint: 64 bits, enough to tell two keys apart by eye. */
const HEX_LENGTH = 16;

/**
 * A short fingerprint of the RSA public key in `encryptionSettings` (any layout, SPKI or PKCS#1 PEM): the first 16 hex
 * characters of SHA-256 over the key's SPKI DER, in groups of four (`3f2a 9c01 …`). The same for every PEM form of
 * one key, so an operator can compare the key of a backup with the current one. `null` if it isn't an RSA public key.
 */
export function rsaKeyFingerprint(pem: string): string | null {
    let der: string;
    try {
        const key = forge.pki.publicKeyFromPem(pem.trim()) as forge.pki.rsa.PublicKey;
        if (typeof key.n?.bitLength !== 'function') return null;
        der = forge.asn1.toDer(forge.pki.publicKeyToAsn1(key)).getBytes();
    } catch {
        return null;
    }
    const digest = sha256(Uint8Array.from(der, (c) => c.charCodeAt(0)));
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, HEX_LENGTH);
    return hex.match(/.{4}/g)!.join(' ');
}
