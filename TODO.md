# 📝 CtPassStore TODOs

Open issues and planned improvements, roughly ordered by severity.

## Bugs & Robustness

- [x] **Race condition creates duplicate password entries** (plan 2.3 and 2.7: duplicates heal, vanished values are tolerated; tested with interleaved and parallel requests)
  [`KvPasswordRepository.php`](backend/src/Infrastructure/Kv/KvPasswordRepository.php) (formerly `ChurchToolsStore.php`) does read-all → filter → create without any locking. Two concurrent PUTs for the same person (e.g. a double-click) can create two entries. After that, `getPwd()` returns `null` (it requires exactly one match) and `putPwd()` throws on every call, so the user is locked out until the data is cleaned up by hand.
  - Make PUT tolerate existing duplicates (keep the newest entry, delete the rest).
  - Unify the ID comparison: `getPwd()` uses `==`, while `putPwd()`/`deletePwd()` use `===`. An entry stored with a string `personId` is found by one and missed by the other.
  - Add a test for this scenario.

- [x] **Missing error middleware** (done: [`ErrorMiddleware.php`](backend/src/Http/Middleware/ErrorMiddleware.php) answers every error as RFC 9457 problem details, see `backend/docs/problems.md`)
  When ChurchTools is unreachable or the settings are malformed, callers get Slim's default HTML 500 page instead of a JSON error response.

- [ ] **Backend: be ready for required CSRF tokens**
  ChurchTools currently accepts REST write requests without a CSRF token, but the instance configuration has a `csrf_enabled` flag. If ChurchTools starts requiring them, our KV writes could fail.
  - Done in the extension: client `1.7.3` with `setLoadCSRFForAPI()` on, so every REST write sends a `CSRF-Token` (now in `ct-utils`, `src/client.ts`, tested there).
  - Open, backend: decide whether our own ChurchTools client (D1 in [`specs/backend-spec.md`](specs/backend-spec.md)) needs to fetch `GET /api/csrftoken` for writes made with the service user's login token.

- [ ] **Backend: settings/access cache trusts a stored expiry after a backward clock jump** (pre-existing, MINOR, from the tuning branch's security reviews)
  [`SignedFileCache`](backend/src/Infrastructure/Store/SignedFileCache.php) stores an absolute expiry. If the server clock goes back (NTP correction, VM restore), a cached `access` record can live longer than `SETTINGS_CACHE_SECONDS` (at most 300 s), so removing a machine client or key can take longer than the 5-minute promise (backend spec 4.4a).
  - Fix: don't trust an expiry later than `now + cacheSeconds` on read in `KvSettingsRepository`, as [`CachedPersonDirectory`](backend/src/Infrastructure/ChurchTools/CachedPersonDirectory.php) already does; test with a record written at a later clock value.

## Performance

- [ ] **Every request loads every user's password entry** (low priority: measured fast enough up to 500 entries)
  Reads and writes fetch the whole `passwordStore` category and filter it in PHP, because the ChurchTools KV store has no read of a single value and no filter. Measured from a hosted server (see [`specs/backend-load-test-2026-11-13.md`](specs/backend-load-test-2026-11-13.md), "Follow-up"), a read at 500 entries takes about 0.13 s cached and 0.19 s uncached, so this matters only for stores far beyond 500 entries.
  - If needed: split `passwordStore` into a fixed number of categories (e.g. by `personId mod 16`), so a read lists only one small category. This changes the backend and the extension.
  - Re-check when ChurchTools' reworked KV store arrives; it may offer reads by key.

- [x] **Timing issues caused by the many backend calls to ChurchTools** (done: backend tokens replace the per-request `whoami` and permission calls; settings, `access` and the public key are cached for 5 minutes, module and category IDs for 1 hour, active persons for 10 minutes, spec 6.1)
  A single request made about 5–7 round trips to ChurchTools (whoami, permissions, module ID, categories, settings, data), none of them cached. This caused noticeable latency and could run into timeouts.

- [ ] **Backend tuning file: revise design and plan before building it**
  [`specs/backend-tuning-design.md`](specs/backend-tuning-design.md) (Draft) and [`specs/backend-tuning-implementation-plan.md`](specs/backend-tuning-implementation-plan.md) (approved 2026-11-13, needs revision) let `SETTINGS_CACHE_SECONDS` go up to 3600 s. That cache also holds `access`, so revoking a machine client or key, or changing the admin group, could take up to an hour instead of 5 minutes.
  - Either cap `SETTINGS_CACHE_SECONDS` at 300 s, or give `access` its own fixed cache time of at most 300 s.
  - Not built; there is no installation asking for it.

## Security

- [ ] **ChurchTools connections time out under parallel load**
  With 10 parallel PUTs through the local backend (plan 2.7, `LiveEntriesTest`), several `whoami` calls failed with a
  connect timeout after 5 s (cURL error 28) and the backend answered `502 upstream-unavailable`. With 5 parallel PUTs
  it happens in roughly one of five runs, sometimes on a sequential request right after the burst. The backend fails
  closed and no data was damaged.
  - Checked: the instance has three IPv4 addresses and no IPv6; each answers in ~40 ms on its own.
  - Unclear: connection limiting at the ChurchTools edge, or the local DNS resolver (cURL counts DNS toward the connect
    timeout). Check from the production web host; the log now names the cURL error number.
  - Relevant for bursts (e.g. ct-radius) and another reason for the cache in plan 4.1.

- [ ] **Security store on shared hosting: check `flock` and keep an eye on the replay file**
  The `jti` replay cache and the primary-password counters (`backend/src/Infrastructure/Store/SignedFileStore.php`)
  rely on `flock`, which is reliable between PHP workers on one server but may not be on web space mounted over NFS.
  Check this on the production host. Also, every machine request rewrites its client's whole `jti` list under an
  exclusive lock; the list holds about requests per second × 330 s entries. That's fine for a parish, but at many
  RADIUS logins per second the file becomes a bottleneck; then split it by a `jti` prefix.

- [x] **Harden the primary-password check** (done: limited to 5 wrong passwords per caller in 15 minutes, spec 6.3; two-factor users covered by unit, API and contract tests, spec 5.5.3 and Q13)
  [`ChurchToolsPasswordVerifier.php`](backend/src/Infrastructure/ChurchTools/ChurchToolsPasswordVerifier.php) (formerly `ChurchtoolsAuthVerifier.php`) checks the primary password by calling the real `POST /api/login`.
  - Every check opens a new ChurchTools session; its cookie is discarded (spec 5.5.3). Accepted.
  - The per-caller limit keeps the backend from being used to guess primary passwords, and from getting its IP locked out by ChurchTools' own login lockout.

- [x] **Switch backend authentication from login tokens to JWTs** (done in backend and extension, machine clients sign Ed25519 JWTs; the setup-wizard step below is done with part A of [`specs/wizard-spec.md`](specs/wizard-spec.md))
  Right now clients send their ChurchTools login token (`Authorization: Login <token>`) to the backend, which uses it to call ChurchTools. So the backend sees long-lived credentials with full access to the user's ChurchTools account. If the backend is compromised, those tokens are exposed too.
  - **Decided (D4 in [`specs/backend-spec.md`](specs/backend-spec.md)):** users log in via ChurchTools OAuth (authorization code with PKCE, `scope=api`). The backend exchanges the code, checks identity and the `view` permission once, and issues its own short-lived JWT. Verified on the test instance on 2026-11-01.
  - Backend: implement `POST /auth/token` and bearer-token validation (spec 4.3, 4.4); add `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` and `JWT_SECRET` to `credentials.php`.
  - Extension: start the OAuth flow, keep `state`/PKCE in `sessionStorage`, call `POST /auth/token`, and log in again silently on `401 token-expired`. Stop fetching `/persons/{id}/logintoken`.
  - Setup wizard: create the OAuth application (`POST /api/oauthclients`) and grant users the right "Bei Drittsystem via ChurchTools-Benutzerkonto einloggen" for it. Done: the wizard creates it and hands the secret to the backend's `POST /v1/setup` itself (wizard spec 5, steps 7 and 8).
  - Machine clients (ct-radius): authentication still open (spec Q19).
  - Update the API docs in [`backend/README.md`](backend/README.md) and the E2E tests to match.

- [ ] **Backend: warn when the service user has too many rights**
  On the test instance, the service token in `credentials.php` belongs to an admin (person 1) with `administer settings`, `administer persons` and `administer custom modules`. The backend only needs read access to its categories and write access to `passwordStore`. If its token leaks, an attacker gets full admin access.
  - New installations get a minimal service user from the setup wizard (wizard spec 5 step 6, W5). An old installation's over-privileged API user is replaced by the migration, which offers to delete it (wizard spec 7, W10, part B).
  - Extend the `/test` self-check: fail if the service user has administrative rights or write access beyond `passwordStore` (see section 4.7 of [`specs/backend-spec.md`](specs/backend-spec.md)).
  - Use a dedicated, minimal service user on the test instance as well.

- [ ] **Permission setup is not verified**
  The security model relies on the admin assigning rights exactly as described in the setup wizard. In particular, normal users must not be able to write to `passwordStore`. Nothing checks this afterwards.
  - Mostly done with part A of [`specs/wizard-spec.md`](specs/wizard-spec.md): the wizard provisions the groups and rights itself and reads them back, and „Zugriff“ shows the rights check (extension spec 16.4) to operators. Open: the group-internal rights below.
  - Add a permission self-check to the setup wizard and/or the `/test` endpoint.
  - Better: assign the permissions ourselves. ChurchTools now lets us create groups and set role permissions through the API, so the setup wizard can provision the groups and rights automatically instead of relying on the admin to do it by hand. It should then re-check them and warn if a group has more rights than intended.
  - Measure the group-internal rights (`+edit basic group memberships`, `+remove from group`-style rights of leader roles) and how to find their auth IDs over REST (they aren't in `GET /api/permissions/definitions?scope=global`). Until then the rights check reports rule 6 (a) of extension spec 16.4 ("a role of the admin group can edit its memberships") as "couldn't verify" (`extension/src/setup/check-rights.ts`).

- [x] **Extension: keep the test instance URL out of the release build**
  [`extension/src/main.ts`](extension/src/main.ts) uses `window.settings?.base_url ?? import.meta.env.VITE_BASE_URL` (a pattern taken from the boilerplate). Vite inlines the `VITE_` value, so the URL of the development instance ends up in `dist/` and in the release ZIP. The dev password isn't in the bundle, but only because the code that reads it is removed as dead code.
  - Use the fallback only in development (`import.meta.env.DEV`), or replace it with a dev proxy that holds URL and credentials in non-`VITE_` variables.
  - Add a post-build check (like `check-dist.js` in the infoscreen project) that fails when `*.church.tools` or the dev username appears in `dist/`.
  - Still open: rebuild the old release ZIP (it holds the test instance URL), and replace it wherever it was published.

- [x] **Keep local credential files private** (all at mode `600`; `backend/docs/testing.md` and `extension/docs/development.md` say so, and the extension's contract recordings are written with `600`)
  The ignored files with credentials were readable by other users on the development machine (mode `664`):
  - `backend/config/credentials.php`
  - `backend/phpunit.xml`
  - `extension/.env`
  - the end-to-end fixtures with test users' passwords in `backend/tests/Contract/fixtures/`

  Set them to `600`, and mention that in the testing docs.

- [x] **Backend: set and check file permissions on the server** (done: `setup.sh` sets files `640`, folders `750`, `config/`, `cache/` and `logs/` `700`, and reminds the admin to check them after uploading; [`backend/docs/setup.md`](backend/docs/setup.md) step 5 has the target values for both cases; `/v1/test` accepts `0600` or `0640` for `credentials.php`, checks that `cache/` is closed to other users and that PHP can write `logs/`; spec 3.1)
  Local permissions don't survive deployment. FTP/SFTP uploads get the server's defaults (usually `644`/`755`), and [`backend/setup/setup.sh`](backend/setup/setup.sh) copied files without setting any permissions. The right values depend on which user PHP runs as:
  - **PHP runs as the hosting user** (PHP-FPM, suPHP; most shared hosts): `credentials.php` → `600`.
  - **PHP runs as the web server user** (e.g. `www-data` with `mod_php`): `600` owned by the hosting user would make the file unreadable for PHP and break the backend. Use e.g. `640` with the web server's group instead.

  To do:
  - Document the target permissions for both cases in [`backend/docs/setup.md`](backend/docs/setup.md):
    - `config/credentials.php` not readable by others
    - `logs/` writable by PHP but not readable by others
    - code and directories not writable by the web server where possible
  - Let `setup.sh` set sensible defaults in the deploy folder, and remind the admin to check them again after uploading.
  - Fix the `/test` self-check. It currently requires `0600` or stricter, which can never pass on hosts of the second kind. It should instead check that `credentials.php` is readable by PHP but not by others, and that `logs/` is writable.
  - Update section 4.7 of [`specs/backend-spec.md`](specs/backend-spec.md) accordingly.

- [ ] **No key-rotation story**
  Stored passwords can't be re-encrypted under a new key, because nobody holds the plaintext. Rotating the key (or recovering from a leaked private key) means every user has to reset their password.
  - Document the procedure and support it in the UI (e.g. a "key rotated, please reset your password" state).
  - Build a wizard for replacing the key pair, as a separate, explicit operator action with a warning that every stored password is lost. Not part of the setup wizard: setup, re-arm, migration and restore keep an existing key (decided 2026-11-15).

- [ ] **Migration rights cleanup: also find grants nobody holds right now**
  Step 7 finds module-right assignments only through their current holders (accepted risk #69 in [`docs/threat-model.md`](docs/threat-model.md)). Read `domainPermissions('status', id)` for every status (cheap); group roles of empty groups have no cheap enumeration (look for an API).

- [ ] **Mail all admins when the backend address (`backendUrl`) changes**
  A changed address redirects users' passwords to another server, so every admin should notice at once.

## Data Management

- [x] **Clean up entries of deleted users**
  Done in the backend: `bin/cleanup.php` (server cron) and `POST /v1/cleanup` (web cron) delete the entries of deleted and archived persons; `GET` and `PUT` refuse such persons (spec 4.11, 4.12). Admins are members of a ChurchTools group (D9), so the cleanup reads no admin list.

- [ ] **Optional: waiting period before the cleanup deletes entries of gone persons**
  Protects against human mistakes in ChurchTools such as a mass archive by accident; reads already refuse gone persons, so waiting costs no security. Decided 2026-11-15 not to build it for now.

- [x] **Backup & restore of the extension data**
  Updating the extension (a new ZIP uploaded to the existing module) keeps its data (measured 2026-11-14, [`specs/ct-extension-info.md`](specs/ct-extension-info.md) section 2). Deleting and reinstalling it removes all of it: settings, encryption settings and every stored password. A backup also protects against mistakes and lost values.
  - Add a feature to export the whole extension data (all categories and their entries) to a backup file.
  - Add a matching import so the data can be restored. Planned as „Sicherung“, part C of [`specs/wizard-spec.md`](specs/wizard-spec.md) (section 8).
  - Done 2026-11-16: „Sicherung“ (part C) on `/settings/backup`; the migration takes a backup before any write (part B).

## Testing & Tooling

- [x] **Add unit tests** (done: PHPUnit unit and API layers in `backend/tests/`, Vitest in `extension/`, both in CI)
  Back then there were only end-to-end tests, and they need a live ChurchTools instance.
  - Add PHPUnit unit tests for `PasswordValidator`, `EncryptionService` (encrypt/decrypt round trip with the test keys) and the store logic against a mocked client.
  - Add frontend tests.

- [x] **Set up CI and static analysis**
  - Done: `.github/workflows/backend.yml` (PHPUnit, PHPStan, PHP-CS-Fixer, `composer audit`) and
    `.github/workflows/extension.yml` (ESLint, `vue-tsc`, Vitest, build check, `npm audit`, gitleaks); release
    workflows on the tags `backend-v*` and `extension-v*`.
  - Open: the first tagged releases (the setup and migration assistant they waited for is built since 2026-11-16).

- [ ] **Make the extension tests less tied to markup and wording (later refactor)**
  The tests pin behaviour well, but many find elements by styling class (373 uses of 103 `.cps-…` classes) and 91
  expectations repeat German sentences verbatim. Moving pages around or renaming classes then means many test edits.
  - Find elements by role, label or a dedicated `data-test` attribute instead of styling classes.
  - Compare texts through their translation keys, except where the spec fixes the exact wording.
  - Not urgent; do it before a larger UI restructuring.

- [ ] **Re-review the privacy check's Task M6 follow-up tests**
  Open: the Task M6 follow-up tests of scripts/check-private.mjs (round-4 findings I4, I5 and MINORs) were not re-reviewed by the test reviewer (maintainer decision 2026-11-15); include them in the next review round.

## Dependencies & Shared Code

The subtree copies of `lub90/ct-utils` and `lub90/ct-extension-utils` were removed from the extension in its rework (extension spec 5.2). Since 2026-11-16 (`feature/shared-libraries`, extension spec E2) the extension uses both libraries by Git tag (`#v0.1.0`) instead; its former `src/ui/` is `ct-extension-utils`, its former `src/ct/` and KV store are `ct-utils`.

- [ ] **Clean up the subtree leftovers (ct-pass-store, ct-radius)**
  - [x] ct-pass-store: the subtree directories and the git remotes `ct-utils` and `ct-extension-utils` are gone (2026-11-16).
  - ct-radius: replace the subtree copies in `extension/src/ct-utils/`, `extension/src/ct-extension-utils/` and `typescript/src/ct-utils/` with the tagged packages (part of the ct-radius rework), then remove the copies and their remotes.

- [x] **Bring the shared libraries out of prototype state** (done 2026-11-16, v0.1.0: real READMEs and `.gitignore` files; the `ExtensionData` rewrite is resolved by the new KV store, design section 1)

- [x] **Define the boundary between `ct-utils` and `ct-extension-utils`** (done 2026-11-16: the "Boundary" section in both READMEs; design: [`specs/shared-libraries-design.md`](specs/shared-libraries-design.md))

- [ ] **Shared libraries v0.1.1 (final review of feature/shared-libraries, deferred by the maintainer 2026-11-16)**
  - ct-utils: comments still point to ct-pass-store specs and name ct-radius (`src/api.ts`, `src/client.ts`, `src/types.ts`, the W24 test title in `src/testing/ct-contract.ts`); state the facts inline.
  - ct-utils: `ct-utils/fake` should also export the types `FakeControls`, `FakePerson`, `FakeGroup` (as `./testing` does).
  - ct-utils README: in Node a process stays alive until the client's abort timer runs out (default 15 s; churchtools-client never clears it).
  - ct-extension-utils: `files` ships the `*.test.ts` files; add `"!src/**/*.test.ts"`.
  - Smaller items from the task reviews (empty `baseUrl`/`loginToken` not rejected, guard regex details): see the branch's review notes.

- [ ] **How ct-radius gets the contract sandbox (decided 2026-11-22: it stays in `backend/tests/Sandbox/`)**
  The sandbox is a thin wrapper around the backend's code. In its own repository it would need ct-pass-store while ct-pass-store's contract tests needed it, a dependency ring. ct-radius would also be the wrong home, because the extension uses it as well. Today ct-radius pins a commit in `typescript/tests/contract/ct-pass-store.lock`, exports `backend/` with `git archive` and runs `composer install` itself (ct-radius has a matching TODO). Only the way it is handed out should change:
  - **Option 1 (preferred): pin a backend tag instead of a commit.** Once the backend gets version tags (e.g. `backend-v1.0.0`), ct-radius pins the tag. The CHANGELOG entry of that version says what changed in the sandbox interface (`backend/docs/testing.md`, "Contract sandbox (interface for ct-radius)").
  - **Option 2 (only if the composer step in ct-radius becomes a burden): a sandbox artifact per release.** CI builds a second zip next to the release zip, with `backend/`, `tests/Sandbox/` and a ready `--no-dev` vendor. Optionally it also includes the classes of ct-radius's parity run. ct-radius then only downloads it and needs neither composer nor a ct-pass-store checkout. The release zip itself stays without `tests/`.

- [ ] **Consider publishing the shared libraries to a package registry**
  The libraries are consumed as Git-tag dependencies (`github:lub90/<lib>#vX.Y.Z`), which is enough for our own projects. A registry is only worth it if other people's extensions use them.

- [x] **Replace `churchtools/php-client` with our own thin ChurchTools client** (done: [`GuzzleChurchToolsClient.php`](backend/src/Infrastructure/ChurchTools/GuzzleChurchToolsClient.php); the library and the fork are gone from `composer.json`)
  [`backend/composer.json`](backend/composer.json) requires `churchtools/php-client` from the fork `lub90/ct-php-client` as `dev-version/3.126.2`, which is a branch. The library is 59 MB and about 3,800 files, but the backend uses only `SimpleClient`, `GeneralApi::getWhoami()`, `Configuration`, `ApiException` and one model.
  - Decided in [`specs/backend-spec.md`](specs/backend-spec.md) (D1); the client's behavior is specified in section 5.6.
  - Write a small client on top of Guzzle behind an interface: `whoami`, global permissions, login check and the KV store calls. It gets central timeouts, `429` handling and one exception type per error case.
  - Do this before writing the unit tests for authentication and the store.
  - Afterwards, remove the library and the fork repository from `composer.json`.

## Code Cleanup

- [x] Controllers extend `BaseService`. `PasswordController` has an unused `json()` method and unused imports. (Plan 2.7: no base classes; thin `EntriesController`.)
- [x] `PasswordValidator::generateRandom()` shuffles with `str_shuffle`, which isn't cryptographically secure. The characters themselves come from `random_int`, so this is minor, but a CSPRNG-based shuffle would be better. (Plan 2.4: `Random\Randomizer` with the secure engine, now in `PasswordPolicy`.)
- [x] The class name is spelled two ways: `ChurchtoolsAuthVerifier` and `ChurchToolsAuthVerifier`. (Now `ChurchToolsPasswordVerifier`.)
- [ ] Translate the remaining German code comments to English.
- [x] Extension `package.json`: remove the unused `angular-route` dependency and move the Vite plugins to `devDependencies`.
- [x] Reconsider committing the generated 33k-line `ct-types.d.ts`. (Removed in the extension rework; `ct-utils`'s `src/types.ts` (formerly `extension/src/ct/types.ts`) declares only the fields the extension reads, extension spec 5.2.)

- [ ] **Leftover minor review findings of the migration and the backup (wizard parts B and C, 2026-11-16)**
  None affects security; collected from the task reviews so they don't get lost. Fix them when the code is touched next.
  - Code: `machineClientsOf` yields nothing when the old settings don't parse (callers must check `convertSettings` first); `loadMigrationFacts` reads categories and `encryptionSettings` twice; the rights cleanup's `FLAGS` list is hard-coded, `applyCleanup` trusts its input (pass only `cleanupCandidates` items), its chunked path is unreachable and `orFallback` swallows every error; also exclude `rights.categoryId` by ID (defence in depth); `ensureCategories` re-reads before creating; the category read-back exists twice (`collect.ts`, `restore.ts`); `collect.ts` uses the literal `'ctpassstore'` instead of `EXTENSION_KEY`; `plan.ts` imports `VALUE_LIMIT` from the store (move to a constants module); `crypto/fingerprint.ts` imports `sha256` from `admin/` (layering).
  - Behaviour and texts: step 6 merges by ID only, so a key clash gives a generic error; the rights step hides all operator items on the marker (its comment overstates) and keeps a stale list after a failed reload; `adminCandidates` errors offer no retry; the `keyLost` heading shows the wrong step number; a backup without a `v2` category omits it without a note; `BackupView` hides a 403 behind a generic error; a restore file without `backendUrl` only warns and offers no reconnect; the restore's `run()` doesn't re-check `ready` after the `backendUrl` dialog; `restoredAccess` has no fallback to the current `access`; a prepare error names the first write's category; a missing category in the unreadable stop's grant shows the generic error; the unreadable stop shows nothing when its operator check fails.
  - Tests: no test pins that `AccessSchema` drops `groups.service` on restore; the „no secret fields“ test in `format.test.ts` is hollow; weak `r.ok && …` assertions in `convert.test.ts`; gaps for an invalid and a valid client with the same ID, for `settingsIsV2` with `keyLost`, the key step, a failed operator check before migration writes, a resume after the rights or service-user step, the creator cap and a failed creator lookup, the `setupCompleted` read-back getting stuck and the 999 ms boundary, `OperatorRightsNotEffectiveError` on the unreadable stop, and an older `settings` value already in layout 2; the over-limit test asserts only a generic throw; hard-coded `authId` 2054 in tests; a cwd-relative `readFileSync`; `layout.test.ts` became an integration test.
  - Demo and browser tests: the demo backup has an empty `encryptionSettings`/`passwordStore` (no valid RSA demo key), so the browser restore covers only `settings` and `access`; the migration browser test doesn't assert the end state and selects options by index; the restore browser test changes rather than deletes a value and hard-codes German texts and the seed; its secret regex guesses.
  - Contract cases: `expect(read.ok)` without a reason and no non-empty check; the undo comment of a right without selection; `TEMP_CATEGORY` shared by two cases; a comment says „up to 30 s“ where it is 6 s; the follow-up text in the status case's report describes the old flow.
  - Docs: misplaced JSDoc in `fake-churchtools.ts`; long lines in the user guide, `specs/extension-spec.md` §12 and the README status line; the user guide says „instance's name“ where it means the host.
- [ ] **KeyPage: 44 px touch target for the confirm checkbox**
  The label of the key step's confirm checkbox (`KeyPage.vue`) has no 44 px minimum height like the one on the migration's backup step (`src/migration/pages/BackupStep.vue`). Check on a phone; no route test covers it.

## Documentation

- [ ] Add a README for contributors that explains the architecture, the reasoning behind it and how to run the tests.
- [ ] Document the procedures for key rotation and for offboarding users.
- [ ] Restructure README.md: lean and well structured for users; contributor and developer material moved to their own documents (CONTRIBUTING.md, docs/), README links to them. Requested 2026-11-15.

## ct-radius (after the backend changes)

These items belong to the separate repository [lub90/ct-radius](https://github.com/lub90/ct-radius). Most of them have to be done once the backend's API changes (new error format, status codes, authentication) are in place. Paths are relative to that repository.

- [ ] **Adapt to the new backend API**
  The only backend call is in `typescript/src/core/modules/ct-groups/CtPasswordService.ts` (`getEncryptedPwd`).
  - Today every `404` counts as "user has no password", so a wrong backend URL or route silently rejects every login. With the new error format, check the problem `type` and treat everything except "no entry" as an error.
  - Log `title`/`detail` of problem responses instead of the raw body.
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
  ct-radius rejects passwords with characters outside `[A-Za-z0-9!@$%&*-_+=?.]` (`typescript/src/types/isAllowedString.ts`). The backend's password policy must use the same set. Treat it as a shared contract and document it in both projects.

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
