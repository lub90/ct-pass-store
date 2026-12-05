# node-forge 1.4.4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the extension from node-forge 1.4.0 to 1.4.4 (22 advisories, 8 high) and prove the key paths still behave the same.

**Architecture:** Exact version pin plus a hand-edited lockfile entry. Characterization tests on 1.4.0 first (stored public keys keep parsing, same fingerprint), then red tests that only 1.4.4 passes (version floor, PEM ReDoS), then the bump.

**Tech Stack:** TypeScript, Vitest, node-forge, valibot, npm 11 lockfile v3.

**Spec:** `docs/specs/node-forge-1.4.4-design.md`

## Global Constraints

- Work only in `extension/` and `docs/`; do not change ct-utils or any other repository.
- `"node-forge": "1.4.4"` exact pin; `@types/node-forge` stays `1.3.14`.
- Lockfile by hand: in `node_modules/node-forge` only `version` → `1.4.4`, `resolved` → `https://registry.npmjs.org/node-forge/-/node-forge-1.4.4.tgz`, `integrity` → `sha512-T6VRRpF3+czIGcXW/LOeoD7Ej28d8CF1UMEAbJyJRUtYMvyXAgxUPW2kbUibumvV9LiUQAznJOFyeYclzSJMMg==`. No other lockfile line changes (keep `@emnapi`, git+https entries). Do not run `npm install`/`npm update`, they rewrite git+https to git+ssh.
- Fixtures are test-only public keys generated for this test; never a real key, nothing from `.private-terms` or test configs.
- Do not bypass the pre-commit hook. Code, comments, docs and commits in English.
- Commit message trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A public key already stored in the KV store (forge 1.4.0 output: SPKI, CRLF line endings) must still pass `EncryptionSettingsSchema` and give the same fingerprint after the bump.
2. The PKCS#1 form (`BEGIN RSA PUBLIC KEY`) that `rsaKeyFingerprint` accepts must still parse.
3. A hostile `publicKey` value from the KV store must be rejected in well under a second, not hang the browser tab.
4. A freshly generated private key must still decrypt with its password and interoperate with openssl/PHP (existing `keypair.test.ts` covers this; it must stay green, not be skipped silently).
5. A later `npm install` must not silently fall back below 1.4.4 (version floor test).

---

### Task 1: node-forge 1.4.4 with compatibility and ReDoS tests [security-critical: crypto] (point A)

**Files:**
- Create: `extension/src/crypto/fixtures/forge-1.4.0-public-key.pem` (SPKI, CRLF, RSA 4096, e = 65537)
- Create: `extension/src/crypto/fixtures/forge-1.4.0-public-key.json` (`{ "fingerprint": "xxxx xxxx xxxx xxxx", "rsaPublicKeyPem": "<PKCS#1 PEM of the same key>" }`)
- Create: `extension/src/crypto/forge-upgrade.test.ts`
- Modify: `extension/package.json` (node-forge pin), `extension/package-lock.json` (one entry)
- Modify: `docs/threat-model.md`, `extension/CHANGELOG.md`, `TODO.md` (only if it has a node-forge entry)

**Interfaces:**
- Consumes: `EncryptionSettingsSchema` from `src/model/schemas.ts`, `rsaKeyFingerprint(pem: string): string | null` from `src/crypto/fingerprint.ts`, valibot `v.safeParse`.
- Produces: nothing other tasks use.

- [ ] **Step 1: Generate the fixture with the installed node-forge 1.4.0**

Confirm `node -p "require('node-forge/package.json').version"` prints `1.4.0`. With a throwaway script outside the repo (not committed), generate one RSA 4096 key with forge (`e: 0x10001`), write `forge.pki.publicKeyToPem(pub)` byte-for-byte (CRLF kept) to the `.pem` file, and `publicKeyToRSAPublicKeyPem(pub)` plus the fingerprint from `rsaKeyFingerprint` into the `.json`. Discard the private key. Check `.gitattributes`/editor settings keep CRLF in the `.pem` (add a `-text` attribute for `extension/src/crypto/fixtures/*.pem` if needed).

- [ ] **Step 2: Write the characterization tests (green on 1.4.0)**

In `forge-upgrade.test.ts`, describe `'node-forge upgrade: stored keys'`:
- `'the stored SPKI key (CRLF) passes EncryptionSettingsSchema'`: `expect(v.safeParse(EncryptionSettingsSchema, { publicKey: pem }).success).toBe(true)` and `expect(pem).toContain('\r\n')`.
- `'the stored key keeps its fingerprint'`: `expect(rsaKeyFingerprint(pem)).toBe(fixture.fingerprint)`, and the fingerprint equals SHA-256 (node:crypto) over the base64-decoded PEM body, first 16 hex in groups of 4 (independent check).
- `'the PKCS#1 form gives the same fingerprint'`: `expect(rsaKeyFingerprint(fixture.rsaPublicKeyPem)).toBe(fixture.fingerprint)`.

Run: `cd extension && npx vitest run src/crypto/forge-upgrade.test.ts` → PASS on 1.4.0.

- [ ] **Step 3: Write the red tests**

Describe `'node-forge upgrade: fixed advisories'`:
- `'the installed node-forge is at least 1.4.4'`: read `node-forge/package.json` (via `createRequire`) and assert the version is `>= 1.4.4` numerically per component.
- `'a hostile publicKey is rejected quickly'`: input `'-----BEGIN PUBLIC KEY-----\n' + ' \n'.repeat(40_000) + 'x'` (80 000 chars; measured ~7 s on 1.4.0, ~0 ms on 1.4.4). Measure `performance.now()` around `v.safeParse(EncryptionSettingsSchema, { publicKey })`; expect `success === false` and elapsed `< 500` ms. Same for `rsaKeyFingerprint(input)` → `null`, `< 500` ms. Give the test a timeout of 60 000 ms so the red run fails on the assertion, not on the timeout.

Run the file → the two new tests FAIL on 1.4.0 (version, elapsed time), the Step 2 tests PASS.

- [ ] **Step 4: Bump**

Edit `package.json` and the one lockfile entry exactly as in Global Constraints. Then `npm ci`.

- [ ] **Step 5: Verify**

- `npx vitest run src/crypto/forge-upgrade.test.ts` → all PASS.
- `npx -y npm@11.19.1 ci --dry-run` → no error.
- `git diff package-lock.json` → only the three node-forge lines.
- `npm run check` → typecheck, lint, all tests, build and dist check pass; `keypair.test.ts` openssl/PHP cases ran (not skipped) if `openssl`/`php` are on PATH — state which in the report.
- `npm audit` → 0 vulnerabilities.

- [ ] **Step 6: Docs**

- `docs/threat-model.md`: in the extension section, a row for "a hostile `publicKey` in the KV store hangs the tab through forge's PEM/ASN.1 parsing": mitigation node-forge ≥ 1.4.4 (linear PEM scanner, one-level BIT STRING decoding), test `forge-upgrade.test.ts`; residual risk: other parser bugs in forge, the value can only be written by holders of `edit custom data` on the category.
- `extension/CHANGELOG.md`: user-facing line (security update of the crypto library) and developer line (node-forge 1.4.4, lockfile hand edit).
- `TODO.md`: update or remove a node-forge entry if there is one.

- [ ] **Step 7: Commit**

```bash
git add extension/package.json extension/package-lock.json extension/src/crypto/fixtures extension/src/crypto/forge-upgrade.test.ts docs/threat-model.md extension/CHANGELOG.md TODO.md
git commit -m "Extension: node-forge 1.4.4 (22 advisories); tests for stored keys and the PEM ReDoS"
```
(Two commits are fine: tests+fixture first, bump+docs second.)

### Finish (controller, not a task)

Point A security review of Task 1; point B (`test-reviewer` + `security-reviewer` on the full diff from `37b570b`); `/security-review` scoped to `37b570b..HEAD`; then move lasting decisions into `extension/docs/development.md` (node-forge pin note, if any) and the threat model, and delete this plan and the design in the same branch.
