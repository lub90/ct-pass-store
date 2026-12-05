# 📝 CtPassStore TODOs

Open issues and planned improvements, roughly ordered by severity.

## Release

- [ ] **Release 0.1.0 of backend and extension**
  Both CHANGELOGs mark `0.1.0` as `Unreleased`, and the README says the release waits for ct-radius. The release workflows run on the tags `backend-v*` and `extension-v*`; `bin/release-check.php` and `extension/scripts/release-check.js` accept only a real date. Once ct-radius is adapted to the new backend (see "ct-radius" below): run the contract tests by hand, set the date in both CHANGELOGs, tag.

## Bugs & Robustness

- [ ] **Backend: be ready for required CSRF tokens**
  ChurchTools currently accepts REST write requests without a CSRF token, but the instance configuration has a `csrf_enabled` flag. If ChurchTools starts requiring them, our KV writes could fail. The extension is covered: its client sends a `CSRF-Token` with every REST write (`ct-utils`, `src/client.ts`).
  - Open, backend: decide whether our own ChurchTools client (D1 in [`docs/specs/backend-spec.md`](docs/specs/backend-spec.md)) needs to fetch `GET /api/csrftoken` for writes made with the service user's login token.

- [ ] **Backend: settings/access cache trusts a stored expiry after a backward clock jump** (MINOR)
  [`SignedFileCache`](backend/src/Infrastructure/Store/SignedFileCache.php) stores an absolute expiry. If the server clock goes back (NTP correction, VM restore), a cached `access` record can live longer than `SETTINGS_CACHE_SECONDS` (at most 300 s), so removing a machine client or key can take longer than the 5-minute promise (backend spec 4.4a).
  - Fix: don't trust an expiry later than `now + cacheSeconds` on read in `KvSettingsRepository`, as [`CachedPersonDirectory`](backend/src/Infrastructure/ChurchTools/CachedPersonDirectory.php) already does; test with a record written at a later clock value.

## Performance

- [ ] **Every request loads every user's password entry** (low priority: measured fast enough up to 500 entries)
  Reads and writes fetch the whole `passwordStore` category and filter it in PHP, because the ChurchTools KV store has no read of a single value and no filter. Measured from a hosted server (see [`docs/specs/backend-spec.md`](docs/specs/backend-spec.md) 6.1, "Store size"), a read at 500 entries takes about 0.13 s cached and 0.19 s uncached, so this matters only for stores far beyond 500 entries.
  - If needed: split `passwordStore` into a fixed number of categories (e.g. by `personId mod 16`), so a read lists only one small category. This changes the backend and the extension.
  - Re-check when ChurchTools' reworked KV store arrives; it may offer reads by key.

## Security

- [ ] **ChurchTools connections time out under parallel load**
  With 10 parallel PUTs through the local backend (`LiveEntriesTest`), several `whoami` calls failed with a connect timeout after 5 s (cURL error 28) and the backend answered `502 upstream-unavailable`. With 5 parallel PUTs it happens in roughly one of five runs, sometimes on a sequential request right after the burst. The backend fails closed and no data was damaged.
  - Checked: the instance has three IPv4 addresses and no IPv6; each answers in ~40 ms on its own.
  - Unclear: connection limiting at the ChurchTools edge, or the local DNS resolver (cURL counts DNS toward the connect timeout). Check from the production web host; the log names the cURL error number.
  - Relevant for bursts (e.g. ct-radius) and another reason for the cache of backend spec 6.1.

- [ ] **Security store on shared hosting: check `flock` and keep an eye on the replay file**
  The `jti` replay cache and the primary-password counters ([`SignedFileStore.php`](backend/src/Infrastructure/Store/SignedFileStore.php)) rely on `flock`, which is reliable between PHP workers on one server but may not be on web space mounted over NFS. Check this on the production host. Also, every machine request rewrites its client's whole `jti` list under an exclusive lock; the list holds about requests per second × 330 s entries. That's fine for a parish, but at many RADIUS logins per second the file becomes a bottleneck; then split it by a `jti` prefix.

- [ ] **Permission setup: check the group-internal rights**
  The setup wizard provisions the groups and rights itself and reads them back, and „Zugriff“ shows the rights check (extension spec 16.4) to operators. Open: measure the group-internal rights (`+edit basic group memberships`, `+remove from group`-style rights of leader roles) and how to find their auth IDs over REST (they aren't in `GET /api/permissions/definitions?scope=global`). Until then the rights check reports rule 6 (a) of extension spec 16.4 ("a role of the admin group can edit its memberships") as "couldn't verify" (`extension/src/setup/check-rights.ts`).

- [ ] **Old release ZIP of the extension contains the test instance URL**
  The release build does not (`extension/scripts/check-dist.js` fails on it). Rebuild the old release ZIP, and replace it wherever it was published.

- [ ] **No key-rotation story**
  Stored passwords can't be re-encrypted under a new key, because nobody holds the plaintext. Rotating the key (or recovering from a leaked private key) means every user has to reset their password.
  - Document the procedure and support it in the UI (e.g. a "key rotated, please reset your password" state). [`backend/docs/configuration.md`](backend/docs/configuration.md), "Rotating secrets", covers the secrets but not the key pair.
  - Build a wizard for replacing the key pair, as a separate, explicit operator action with a warning that every stored password is lost. Not part of the setup wizard: setup, re-arm, migration and restore keep an existing key (wizard spec W7).

- [ ] **Migration rights cleanup: also find grants nobody holds right now**
  Step 7 finds module-right assignments only through their current holders (accepted risk #69 in [`docs/threat-model.md`](docs/threat-model.md)). Read `domainPermissions('status', id)` for every status (cheap); group roles of empty groups have no cheap enumeration (look for an API).

- [ ] **Mail all admins when the backend address (`backendUrl`) changes**
  A changed address redirects users' passwords to another server, so every admin should notice at once.

- [ ] **Decide: reject a secondary password equal to the ChurchTools password**
  A user who reuses the ChurchTools password as secondary password gives ct-radius, and anyone who can decrypt `passwordStore`, that password in plaintext (threat model, "Open feature decision"). Options: the backend rejects equal `primaryPwd` and `secondaryPwd`; the extension warns.

## Features

- [ ] **Require the current secondary password for a password reset**
  On top of the option that asks for the primary ChurchTools password (`requirePasswordForPasswordChange`): a user would also have to give their current secondary password before it is replaced.

- [ ] **Service-specific access rights depending on groups**
  Today a machine client may fetch every person's password. Let the access depend on ChurchTools groups, so that one service sees only the passwords of its own groups.

## Data Management

- [ ] **Optional: waiting period before the cleanup deletes entries of gone persons**
  Protects against human mistakes in ChurchTools such as a mass archive by accident; reads already refuse gone persons, so waiting costs no security. Not built for now (maintainer decision).

## Testing & Tooling

- [ ] **Make the extension tests less tied to markup and wording (later refactor)**
  The tests pin behaviour well, but many find elements by styling class (373 uses of 103 `.cps-…` classes) and 91 expectations repeat German sentences verbatim. Moving pages around or renaming classes then means many test edits.
  - Find elements by role, label or a dedicated `data-test` attribute instead of styling classes.
  - Compare texts through their translation keys, except where the spec fixes the exact wording.
  - Not urgent; do it before a larger UI restructuring.

- [ ] **`keypair.test.ts` PHP cross-check: skip without `backend/vendor`**
  `keypair.test.ts` PHP cross-check: skip when `backend/vendor/autoload.php` is missing, or install the backend in the extension CI.

- [ ] **Branch protection for `main` (needs access to the GitHub settings)**
  A required check whose workflow doesn't start because of its `paths:` filter stays "pending" and blocks the pull request; a job skipped by `if:` counts as passed.
  - First step: require only the checks that always run, the two jobs of `.github/workflows/repository.yml` ("secret scan (gitleaks)" and "pre-commit privacy check").
  - If the backend and extension checks should be required too: replace the workflow-level `paths:` in `backend.yml` and `extension.yml` with a first job that finds the changed files, and run the real jobs with `if:` on its output.

- [ ] **Re-review the follow-up tests of the privacy check**
  The later tests in `scripts/check-private.test.mjs` (the follow-up round for `scripts/check-private.mjs`, with its minor findings) were not re-reviewed by the test reviewer (maintainer decision); include them in the next review round.

- [ ] **Use a minimal service user on the whole test instance**
  Already in place: the backend under test runs with a minimal service user's token from `phpunit.xml`; the admin token in `config/credentials.php` is used only by the load test to create and delete its load persons (`backend/docs/development.md`). Still to check: that no other test or tool of the test instance runs as an admin (person 1) service user.

## Dependencies & Shared Code

The extension uses `lub90/ct-utils` and `lub90/ct-extension-utils` by Git tag (`ct-utils` `#v0.1.1`, `ct-extension-utils` `#v0.1.0`); extension spec 5.2 and E2 explain the split, [`docs/architecture.md`](docs/architecture.md), "Shared libraries by Git tag", the reasons.

- [ ] **Clean up the subtree leftovers in ct-radius**
  Replace the subtree copies in `extension/src/ct-utils/`, `extension/src/ct-extension-utils/` and `typescript/src/ct-utils/` with the tagged packages (part of the ct-radius rework), then remove the copies and their git remotes.

- [ ] **Shared libraries v0.1.2** (v0.1.1 of ct-utils was the security release)
  - ct-utils: comments still point to ct-pass-store specs and name ct-radius (`src/api.ts`, `src/client.ts`, `src/types.ts`) and a test title in `src/testing/ct-contract.ts` cites a process ID; state the facts inline.
  - ct-utils: `ct-utils/fake` should also export the types `FakeControls`, `FakePerson`, `FakeGroup` (as `./testing` does).
  - ct-utils README: in Node a process stays alive until the client's abort timer runs out (default 15 s; churchtools-client never clears it).
  - ct-extension-utils: `files` ships the `*.test.ts` files; add `"!src/**/*.test.ts"`.
  - Smaller items: empty `baseUrl`/`loginToken` not rejected, guard regex details.

- [ ] **How ct-radius gets the contract sandbox (decision: it stays in `backend/tests/Sandbox/`)**
  The sandbox is a thin wrapper around the backend's code. In its own repository it would need ct-pass-store while ct-pass-store's contract tests needed it, a dependency ring. ct-radius would also be the wrong home, because the extension uses it as well. Today ct-radius pins a commit in `typescript/tests/contract/ct-pass-store.lock`, exports `backend/` with `git archive` and runs `composer install` itself (ct-radius has a matching TODO). Only the way it is handed out should change:
  - **Option 1 (preferred): pin a backend tag instead of a commit.** Once the backend gets version tags (e.g. `backend-v1.0.0`), ct-radius pins the tag. The CHANGELOG entry of that version says what changed in the sandbox interface (`backend/docs/development.md`, "Contract sandbox (interface for ct-radius)").
  - **Option 2 (only if the composer step in ct-radius becomes a burden): a sandbox artifact per release.** CI builds a second zip next to the release zip, with `backend/`, `tests/Sandbox/` and a ready `--no-dev` vendor. Optionally it also includes the classes of ct-radius's parity run. ct-radius then only downloads it and needs neither composer nor a ct-pass-store checkout. The release zip itself stays without `tests/`.

- [ ] **Consider publishing the shared libraries to a package registry**
  The libraries are consumed as Git-tag dependencies (`github:lub90/<lib>#vX.Y.Z`), which is enough for our own projects. A registry is only worth it if other people's extensions use them.

## Code Cleanup

Comments and test titles should cite the spec rule they mean, never a process ID that no tracked document defines. The extension cites no ledger ruling W16–W25, no "Task N" and no "the plan asks"; `extension/src/guards/process-ids.test.ts` keeps it so. About 150 further review-ID citations remain in the extension's comments and test titles (F1–F8, I1–I8, M1–M11, m-numbers such as m17, "point A/B", "round N", "Review Focus N", "controller ruling"); find them from `extension/` with `git grep -nE "\b[FIMm][0-9]+[ab]?\b|Review Focus|fix round|round [0-9]|point[- ]A|point B|[Rr]uling|controller|Final review|security review" -- src e2e` (Q-numbers of the backend spec and the backend test catalog's case IDs are defined and stay). The backend cleanup below replaces the same kind of citations in `backend/src` and `backend/tests` ("Review Focus N", "I3", "Security M3", "controller ruling").

- [ ] **Backend code cleanup**
  - `Kernel::runCleanup` takes 10 parameters; an entry-script regex test exists only because of it.
  - The tuning-example comment-wording test.
  - `FileMachineClientUsage` writes an hourly usage log line and puts every machine read through one locked file.
  - A self-check that can't fail in production.
  - The load-test suite: its question is answered (fast enough up to 500 entries from a hosted server); remove it or keep only what still earns its place.
  - The `CORS` key in `credentials.php` could be derived by the backend from `CT_API_URL`. The threat model keeps their equality a tested invariant (`FileInstallerTest`).

- [ ] **Leftover minor review findings of the migration and the backup (wizard parts B and C)**
  None affects security. Fix them when the code is touched next.
  - Code: `machineClientsOf` yields nothing when the old settings don't parse (callers must check `convertSettings` first); `loadMigrationFacts` reads categories and `encryptionSettings` twice; the rights cleanup's `FLAGS` list is hard-coded, `applyCleanup` trusts its input (pass only `cleanupCandidates` items), its chunked path is unreachable and `orFallback` swallows every error; also exclude `rights.categoryId` by ID (defence in depth); `ensureCategories` re-reads before creating; the category read-back exists twice (`collect.ts`, `restore.ts`); `collect.ts` uses the literal `'ctpassstore'` instead of `EXTENSION_KEY`; `plan.ts` imports `VALUE_LIMIT` from the store (move to a constants module); `crypto/fingerprint.ts` imports `sha256` from `admin/` (layering).
  - Behaviour and texts: step 6 merges by ID only, so a key clash gives a generic error; the rights step hides all operator items on the marker (its comment overstates) and keeps a stale list after a failed reload; `adminCandidates` errors offer no retry; the `keyLost` heading shows the wrong step number; a backup without a `v2` category omits it without a note; `BackupView` hides a 403 behind a generic error; a restore file without `backendUrl` only warns and offers no reconnect; the restore's `run()` doesn't re-check `ready` after the `backendUrl` dialog; `restoredAccess` has no fallback to the current `access`; a prepare error names the first write's category; a missing category in the unreadable stop's grant shows the generic error; the unreadable stop shows nothing when its operator check fails.
  - Tests: no test pins that `AccessSchema` drops `groups.service` on restore; the „no secret fields“ test in `format.test.ts` is hollow; weak `r.ok && …` assertions in `convert.test.ts`; gaps for an invalid and a valid client with the same ID, for `settingsIsV2` with `keyLost`, the key step, a failed operator check before migration writes, a resume after the rights or service-user step, the creator cap and a failed creator lookup, the `setupCompleted` read-back getting stuck and the 999 ms boundary, `OperatorRightsNotEffectiveError` on the unreadable stop, and an older `settings` value already in the layout of v0.1.0; the over-limit test asserts only a generic throw; hard-coded `authId` 2054 in tests; a cwd-relative `readFileSync`; `layout.test.ts` is an integration test.
  - Demo and browser tests: the demo backup has an empty `encryptionSettings`/`passwordStore` (no valid RSA demo key), so the browser restore covers only `settings` and `access`; the migration browser test doesn't assert the end state and selects options by index; the restore browser test changes rather than deletes a value and hard-codes German texts and the seed; its secret regex guesses.
  - Contract cases: `expect(read.ok)` without a reason and no non-empty check; the undo comment of a right without selection; `TEMP_CATEGORY` shared by two cases; a comment says „up to 30 s“ where it is 6 s; the follow-up text in the status case's report describes the old flow.
  - Docs: misplaced JSDoc in `fake-churchtools.ts`; long lines in the user guide, `docs/specs/extension-spec.md` §12 and the README status line; the user guide says „instance's name“ where it means the host.

- [ ] **Leftover minor review findings of the docs cleanup**
  None affects security.
  - `extension/src/i18n/keys.test.ts` (the `cronMissed` link check): it checks only the English heading, not the German one; it builds the path to `backend/docs/operations.md` from `process.cwd()`, so it fails when run from another folder; it puts the heading into a regular expression without escaping it.
  - `scripts/check-docs.mjs` doesn't handle rarer Markdown syntax (CRLF line endings, indented code fences, headings with more than six `#` and the like). None of it occurs in the repository today; add it with a test once it does.
  - The sub-points of "Leftover minor review findings of the migration and the backup" above were checked only by sample; check each one before fixing it.
  - Long table rows in `CONTRIBUTING.md` and `backend/docs/configuration.md`.

- [ ] **Leftover minor review findings of the extension cleanup**
  None affects security.
  - Leak check (`extension/src/views/settings/storage-spy.ts`): a property-assigned storage write that is removed again before the end of a run is not seen (end-state check); `cookieStore` and `caches.match`/`has` are not covered; the negative self-checks use a bare `toThrow()` and don't say which expectation failed; an object logged twice in one value is printed in full only once.
  - Tests that read internals: the second barrier in `ServiceUserPage.test.ts` reads `<script setup>` computeds through `vm`; `backup/outdated.test.ts` pins the `singleSupport` wiring with a regex on the source line.
  - The skip check in `extension/src/app.test.ts` (folder's row-3 tests) reads the file as text and misses `.runIf(false)` and cases inside `/* */`.
  - Slow tests: three test files generate an RSA-4096 key in `beforeAll` (`collect.test.ts`, `format.test.ts`, `migrations/v0.0.0/backup.test.ts`); a fixed test-only PEM or one shared fixture would be faster and deterministic.
  - Duplication kept so the migration folder stays self-contained: `PersonId` in `model/schemas.ts` and `migrations/v0.0.0/schemas.ts`, backup test fixtures, `MemoryStorage` in demo tests.
  - `MigrationView.vue` builds its own `ChurchToolsKv` for the in-place settings conversion instead of using the injected store (same behaviour).

- [ ] **KeyPage: 44 px touch target for the confirm checkbox**
  The label of the key step's confirm checkbox (`KeyPage.vue`) has no 44 px minimum height like the one on the migration's backup step (`src/migrations/v0.0.0/pages/BackupStep.vue`). Check on a phone; no route test covers it.

## Documentation

- [ ] Document the procedure for offboarding users (key-pair rotation: see "No key-rotation story").

## ct-radius (after the backend changes)

These items belong to the separate repository [lub90/ct-radius](https://github.com/lub90/ct-radius). Most of them have to be done once the backend's API changes (new error format, status codes, authentication) are in place. Paths are relative to that repository.

- [ ] **Adapt to the new backend API**
  The only backend call is in `typescript/src/core/modules/ct-groups/CtPasswordService.ts` (`getEncryptedPwd`).
  - Today every `404` counts as "user has no password", so a wrong backend URL or route silently rejects every login. With the new error format, check the problem `type` and treat everything except "no entry" as an error.
  - Log `title`/`detail` of problem responses instead of the raw body.
  - Treat `person-not-found` (the person is deleted or archived in ChurchTools) as "reject the login", like `entry-not-found` (backend spec 4.5).
  - Switch to the new authentication scheme. The ct-radius account no longer needs to be a "Read Access User" in the ct-pass-store settings (`readAccessUsers` is removed); it's registered as a machine client instead (update ct-radius' `docs/setup.md`). Use the new paths under `/v1/`. The header is built in one place (line ~56), but the token is currently the same `CT_API_TOKEN` that's used for ChurchTools itself. Separate the two.
  - ct-radius starts a new Node process for every RADIUS request, so in-memory caches don't survive. If the new scheme uses short-lived tokens, persist them (e.g. in the existing SQLite cache) instead of fetching a new one per login.
  - Update the tests that assert the exact request and the `404` handling (`tests/core/modules/ct-groups/CtPasswordService.test.ts`).

- [ ] **Decide where the backend URL comes from**
  Today ct-radius reads `backendUrl` from the ct-pass-store extension's `settings` category in ChurchTools. That costs 3 ChurchTools calls per login and couples both projects to the KV layout. Alternative: configure the URL locally in ct-radius.
  - If it stays in the KV store: a missing `backendUrl` currently crashes with a `TypeError` (`CtGroupsModule.ts`, `getPasswordServerUrl`). Validate it and fail with a clear message.
  - Document that the ct-radius account needs "view custom data" on the ct-pass-store `settings` category.

- [ ] **Robustness of the backend call**
  - Add a timeout to the `fetch` call (e.g. `AbortSignal.timeout`). Today there's none; only FreeRADIUS' exec timeout applies.
  - The base64 check before decryption is ineffective (`Buffer.from` never throws). Validate the format properly.
  - Check whether a "no password" result should fall through to the next module (e.g. ct-guests) instead of rejecting immediately.

- [ ] **Keep the password character set in sync with the backend**
  ct-radius rejects passwords with characters outside `[A-Za-z0-9!@$%&*-_+=?.]` (`typescript/src/types/isAllowedString.ts`). The backend's password policy must use the same set. Treat it as a shared contract and document it in both projects; let ct-radius run the shared parity fixture `shared/password-policy-cases.json` (backend spec, "Parity fixture"; the backend runs it in `PasswordPolicyTest`, the extension in `extension/src/password/rules.test.ts`) so a change on one side fails on the other (threat model #19).

- [ ] **Key loader for the setup's key pair (wizard spec 14.4)**
  The setup writes the private key as PKCS#8 `ENCRYPTED PRIVATE KEY` (AES-256-CBC, PBES2 with PBKDF2-HMAC-SHA1, 2048 iterations, 8-byte salt) with a password of base64 of 24 random bytes. ct-radius' key loader has to read that format with a password. This can't be tested in this repository; check it against a key from the setup.

- [ ] **Guest passwords are stored in cleartext**
  The ct-guests module stores guest passwords in cleartext in the `ctradius` extension's KV category `guests` and in its SQLite cache. That contradicts the README, which says passwords are never stored. Decide whether to encrypt them like ct-pass-store does, or document the risk.

- [ ] **Bring ct-radius out of prototype state**
  - Add CI (lint, typecheck, tests) and an ESLint config. There's none today.
  - Add tests for `getPasswordServerUrl` and `ExtensionData`.
  - The `ct-utils` / `ct-extension-utils` copies are duplicated (in `typescript/` and `extension/`) and nearly identical to ct-pass-store's subtree. Use the shared upstream (subtree or package) instead.
  - Replace `any` in `ExtensionData`.
  - Fix the package metadata (`"name": "typescript"`, version `1.0.0`).
  - Update the outdated README (guests are still listed as "planned").
  - Remove the leftover LLM prompt file `commands`.
