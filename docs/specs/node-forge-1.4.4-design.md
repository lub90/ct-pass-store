# node-forge 1.4.4 (security update) — design

Short design for a small change. Approved by the maintainer on 2026-12-05.

## Intent

`npm audit` reports 22 advisories against node-forge 1.4.0 (8 high), all fixed in 1.4.4.
The extension uses node-forge for its key material, so it moves to 1.4.4 and proves that
nothing it relies on changed behaviour.

## Where node-forge runs (non-test code)

- `src/crypto/keypair.ts`: RSA 4096 generation (`pki.rsa.generateKeyPair` with WebCrypto),
  `random.getBytesSync`, `pki.encryptRsaPrivateKey` (PBES2, AES-256), `publicKeyToPem`.
- `src/model/schemas.ts` and `src/crypto/fingerprint.ts`: `publicKeyFromPem` on public keys
  read from the ChurchTools KV store; `publicKeyToAsn1` and `asn1.toDer` for fingerprints.
- `src/admin/machine-clients.ts`: `md.sha256`.

Advisories that reach these paths: the PEM decoding ReDoS (`pem.decode`) and the BIT STRING
resource exhaustion in `asn1.fromDer`, both on PEMs read from the KV store (browser hang,
no disclosure). TLS, PKCS#12, X.509 chains, signature verification and `forge.http` are not
used.

## What changes in 1.4.0 → 1.4.4 that touches us

- `pem.js`: the PEM scanner is rewritten (same matches as the old regex, linear time).
- `asn1.fromDer`: BIT STRINGs are decoded one level only; OID first arcs are range-checked.
- `rsa.js`: private keys must be two-prime, version 0 (forge itself writes those).
- `prng.js`: Node's `randomBytes` is read as `'binary'` (before, the UTF-8 default dropped
  entropy in Node; the browser path uses `crypto.getRandomValues` and was not affected).

The real risk of the update is a stricter parser that rejects public keys already stored.

## Approaches

1. **Branch from `fix/ct-utils-0.1.1` (chosen).** That branch carries the hand-edited
   lockfile (`@emnapi`, git+https) that `npm ci` with npm 11.19.1 needs. Cost: this branch
   merges after ct-utils.
2. Branch from `feature/backend-code-cleanup`. Independent, but lockfile conflicts and a red
   npm 11.19.1 check until ct-utils is merged.

## Design

- `extension/package.json`: `"node-forge": "1.4.4"` (exact pin, as before).
  `@types/node-forge` stays at 1.3.14.
- `extension/package-lock.json`, by hand: only `version`, `resolved` and `integrity` of
  `node_modules/node-forge` (integrity from the registry). No other entry changes.
- Tests first (TDD), one task, `[security-critical: crypto] (point A)`:
  - Compatibility: a fixed public key PEM written by 1.4.0 (a fixture generated for the
    test, no real key) still parses with 1.4.4 through the code paths in `schemas.ts` and
    `fingerprint.ts`, with the same fingerprint as before.
  - An encrypted private key written by `generateKeyPair` still decrypts with the password
    (round trip through `decryptRsaPrivateKey`).
  - A hostile PEM (a BEGIN line without END and long whitespace runs) is rejected quickly
    by the schema check instead of hanging.
  - Version guard: the installed node-forge is 1.4.4 or later.
- Verify: `npm ci`, `npx -y npm@11.19.1 ci --dry-run`, `npm run check`, `npm audit`
  (expected: no findings).
- Docs: one threat-model line (residual risk of the PEM/ASN.1 parsing on KV input),
  `extension/CHANGELOG.md`, the TODO entry if one exists.

## Left to the builder

Exact test file placement and the size of the hostile input, as long as it would take
seconds with 1.4.0.
