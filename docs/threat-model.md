# CtPassStore – Threat Model

What can go wrong, by component: the assets, the attackers, the scenarios with their mitigation, residual risk and the
tests that pin them, and the accepted risks. The backend's full security rules are in
[`docs/specs/backend-spec.md`](specs/backend-spec.md) (section 6); the reasons behind the design are in
[`docs/architecture.md`](architecture.md). Accepted risks carry a number, newer ones a name (`<component>/<slug>`), that other documents cite; the
[index](#accepted-risk-index) at the end lists them all. "Approved" means the maintainer accepted the risk,
"proposed" means it waits for the maintainer.

## Whole system: attack paths

Login → token bound to backend and person → set, replace or delete a secondary password (self, as admin) → settings,
access and backend changes → machine-client reads.

| Attacker | Most promising path | Gain | Defence |
| --- | --- | --- | --- |
| Outsider (no account) | Make a settings editor's browser write the KV store cross-site (CSRF) | Every user's ChurchTools password (the `backendUrl` path without the rights) | ChurchTools refuses cookie-only cross-site writes; a planted second value is never used (fail closed). See "ChurchTools layer and KV store". |
| Outsider | Login CSRF or code theft via the callback, open redirect | Account confusion | `state`, origin checks, `safeReturnPath` ("Login, token and session") |
| Plain user | Fake `admin` in `cps-token`, open `/manage`, call the backend directly | Nothing | Display only; the backend checks the signed claim |
| Plain user | Put bidi controls into their ChurchTools name | Misleading admin dialogs | IDs shown; names isolated, controls inside replaced ("Passwörter verwalten") |
| Settings editor (the operator, or someone the church granted write on `settings`/`access` by hand) or admin (malicious or leaving) | The editor changes `backendUrl` or plants a machine client; an admin replaces someone's secondary password (admins only read `settings` and `access`) | Editor: ChurchTools passwords and every secondary password (new ones through `backendUrl`, stored ones through a machine client). Admin: WiFi as the person whose secondary password they set (they choose or see the new one), or that person locked out by a delete; reading an entry gives an admin only whether it exists and its ciphertext, which they can't decrypt | Accepted (#74, #34, #27); detection through the backend log: `notice` for changed machine clients, admin group and `backendUrl`, `info` for every set/delete with actor and target, hourly machine-client usage summaries |
| Stolen admin token (15 min) | Replace or delete entries | WiFi identity of others | Bounded by the lifetime; attributable in the log |
| ChurchTools system admin or module uploader | Replace the extension bundle, read `passwordStore` | Everything | Accepted (#3, #42) |
| Stolen backup of `config/` | Forge admin tokens with `JWT_SECRET`; use the service user's login token (`CT_API_TOKEN`) directly at ChurchTools | Admin role; every person's data and write on `passwordStore`, outside the backend's log | Accepted (#4); rotate every secret in the file, the service user's password first ("Backend: authentication, admin role and audit log") |
| Someone who runs code on the backend's web host (a hijacked hosting account, a stolen upload password, a vulnerable host, a malicious hoster) | Keep what the backend receives instead of discarding it: each logging-in user's ChurchTools OAuth token response (scope `api`, with a `refresh_token`), the ChurchTools password (`primaryPwd`) with every change, every new secondary password in plaintext; answer machine clients with a ciphertext of a password of its choice (the public key is public); use `credentials.php` | Every logging-in user's ChurchTools account for as long as it keeps refreshing, so **all of ChurchTools once a super admin logs in**; the ChurchTools accounts of everyone who changes their secondary password; WiFi as those people, and as anyone through forged answers to ct-radius; the service user, who writes `passwordStore`: planted or deleted entries that outlast the cleanup of the host and the rotation of `CT_API_TOKEN`; forged backend tokens including admin; the new secrets of a reconnect it forces by deleting `credentials.php` (`POST /v1/setup` receives them in plaintext); lasting changes in ChurchTools through a super admin's token (`settings`, `access`, `encryptionSettings`, rights, OAuth clients). Not the stored secondary passwords (the private key is never on the backend; only the machine clients and the operator, from the setup download, hold it) | Accepted (#78); hosting hygiene, operator account only for operator tasks (see the [operator guide](operator-guide.md)) |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 42 | Whoever can upload the extension module (`administer custom modules`) replaces its code, and with it every user's session and typed passwords | Same trust as ChurchTools system admins | approved |

## Backend: authentication, admin role and audit log

Backend spec 3.2, 4.3, 4.4, D9; extension spec 16.

### Assets

- The secondary passwords in `passwordStore` (RSA ciphertext; the private key isn't on the backend). Whoever may
  **change** an entry can replace a person's secondary password and use it (WiFi/RADIUS as that person).
- The admin role: read every entry's ciphertext (useless without the private key), set or delete every person's
  secondary password, run `/v1/test`.
- Machine-client registrations (`access.machineClients`): an `entries:read` client reads every entry, with no person
  behind it and no expiry.
- `JWT_SECRET` (signs user tokens including the `admin` claim, and the caches), `OAUTH_CLIENT_SECRET`, the service
  user's login token, `CLEANUP_TOKEN` (all in `config/credentials.php`).
- The audit lines in the log, and the personal data in it (person IDs, IP addresses; 14 days).

### Attackers

| Attacker | Can do |
| --- | --- |
| Anonymous internet user | Call `POST /v1/auth/token`, send forged tokens; no ChurchTools account |
| Logged-in user (`ctpassstore.view`) | Hold a valid user token; read `settings`; read their own groups |
| Person who controls the admin group's membership | Group leaders (roles allowed to edit members), holders of `edit group memberships` (`of grouptype`), `administer groups`, `administer persons`; anyone who can change the fields a dynamic group selects on; anyone who can join an open group whose sign-up is accepted automatically |
| Person with write on `access` or `settings` | Change the admin group, register machine clients, change `backendUrl` |
| Former admin | Kept a token (up to 15 min) or something they created while admin (a machine client, a key) |
| ChurchTools system admin or service-user holder | Everything the service user can do; not defensible in code |
| Holder of a stolen backup of `config/` or the cache folder | `JWT_SECRET` → forge user tokens with `admin: true` |
| Operator of the backend | Choose `LOG_LEVEL`; read and empty `cache/` |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A user forges or edits their token to set `admin: true` | HS256 with `JWT_SECRET`, algorithm pinned; `admin` required and a JSON boolean; tokens without the claim are invalid | Stolen `JWT_SECRET` (#4) | `UserTokensTest`, `AuthorizationApiTest` |
| A user claims a membership they don't have, or a pending one | Membership is read from ChurchTools with the user's own OAuth token for the `sub` that `whoami` confirmed; only `active` memberships in exactly the configured group count; `"012"`, `"1e1"` never match | – | `GroupIdTest`, `LoginApiTest::testAdminOnlyWithAnActiveMembershipInTheAdminGroup`, `AdminGroupContractTest` |
| A ChurchTools error or partial answer makes someone admin | 404/403 on groups → not admin; 5xx, timeout or malformed → no token (502); missing or invalid `access` → no admins and no machine clients (fail closed); leftover `settings.adminUsers` and `settings.machineClients` are ignored | An access-only outage blocks logins (#6) | `LoginApiTest` (`testUnreadableGroupsMeanNoAdminAndAWarning`, `testFailingGroupsIssueNoToken`, `testWithoutAValidAdminGroupNobodyIsAdminAndGroupsArentAsked`, `testWithoutAnAccessValueNobodyIsAdminAndMachineClientsAreRefused`) |
| Someone who controls the admin group's membership (leader, group-type or group administrator, dynamic-group criteria, auto-accepted sign-up) adds themselves and becomes admin | Controlling the membership is the admin role (backend spec D9, extension spec 16.1 rule 4). The rights check (extension spec 16.4 rule 6) warns about group roles that may edit members, open/auto-accepting/dynamic groups and holders of membership-editing rights, and says when it can't determine them; `backend/docs/configuration.md` says how to pick the group. Every admin login is logged: `User <id> logged in as admin.` | Leader-role rights are reported as "couldn't verify" until measured (`TODO.md`); every role in the group counts (#5) | `check-rights.test.ts`, `LoginApiTest::testTheLoginLogLineNamesTheAdminRoleWithoutSecrets` |
| Someone who loses their role (a former operator, a hand-granted writer of `access`, a former admin) keeps access through a machine client or key added while they held it (admins only read `access`; only the operator or a hand-granted writer adds clients) | „Zugriff“ shows every enabled client with `createdBy`, `createdAt` and key fingerprints; the user guide ("When an admin leaves") says to review „Zugriff“; the backend logs changes of the enabled clients and their use (row below) | Clients survive the admin's removal by design (#34) | `AccessView.test.ts` |
| Someone with write on `access` changes the admin group to one they control | Only the operator writes `access` (wizard spec W2); the rights check warns about other writers (16.4 rule 4). Takes effect after up to 5 minutes (cache) and a new login. The backend logs `Admin group, first seen: …` / `The admin group changed from … to ….` at `notice` (integer IDs only) | Up to 20 minutes until effective (#2) | `SettingsChangeLogTest`, `AuditLogApiTest` |
| A removed admin keeps acting until their token expires | Token lifetime 15 minutes; emergency: rotate `JWT_SECRET` | #1 | `UserTokensTest` |
| An anonymous caller makes every login request read `settings`/`access` from ChurchTools | The address limit runs first; `settings` and `access` are cached for 5 minutes, a missing or unreadable `access` too; outages are remembered for 10 s or more | – | `AddressLimitApiTest`, `CacheApiTest` |
| A user in very many groups makes the login page through `persons/{id}/groups` | At most 100 pages of 100; more → no token (502) for that user only | #7 | `LoginApiTest` |
| Another webspace user plants an `access` cache record with their own group or machine client | Cache records are MAC'd with a key derived from `JWT_SECRET` and bound to their name; files `600`, folder `700` | – | `SignedFileCacheTest`, `RecordSignerTest` |
| A copy of `credentials.php` leaks (a backup, a hosting restore, a file-read bug) and its holder uses `CT_API_TOKEN` directly at ChurchTools. A login token is a complete bearer credential (CSRF doesn't apply, valid until the service user's password changes) with every right of the service user: read on all four categories (S2), set, replace and delete any `passwordStore` entry (S3, bypassing the backend's policy, its primary-password check and its audit log), read every person including archived and hidden ones, and its own record up to level 2 (S4) | `credentials.php` is written with mode `600` and lies outside `public/`; the root `.htaccess` denies `config/`. The self-check `ServiceUserRightsCheck` fails when the service user has write, export or admin rights in `churchdb` or a `security level person` above 1, so the token can't change other persons. `backend/docs/configuration.md` („Rotating secrets“) says to change the service user's password at once if the token may have leaked (that invalidates it) and how to rotate every other secret in the file; rotating `JWT_SECRET` alone doesn't revoke the login token. A reconnect ends the old login token only when it reuses the same service user; for a new one the guide says to change the old one's password or delete that person | Writes made directly with the token appear only in ChurchTools, not in the backend log; the file holds `JWT_SECRET` too (#4) | `FileInstallerTest` (mode `600`), `ServiceUserRightsCheckTest` |
| A machine client (planted, or with a leaked key) reads every entry and nobody can tell | `SettingsChangeLog` logs the enabled set (ID, sorted permissions, 16-character key fingerprints, never keys or names) as first seen / added / removed at `notice` on every load from ChurchTools; machine clients authenticate only against loaded data, so a planted reader is logged before its first read. `FileMachineClientUsage` logs a client's first request, then at most one summary per client and hour (count, up to 10 addresses, then "more than 10"), recorded only after authentication, under the record's lock, fail open. A failed write discards the pending notices, so nothing is reported as changed that wasn't stored. Tampering with the record logs `error` + a `warning` naming the record on each load; a reset (deleted record, other key ID) gives "first seen" lines | Emptying `cache/` or rotating `JWT_SECRET` relabels the current set "first seen" (needs server write; documented in `backend/docs/configuration.md`, „Logs and personal data“); concurrent loads around a change can log it more than once (never zero times); all clients share one usage record and lock | `SettingsChangeLogTest`, `FileMachineClientUsageTest`, `AuditLogApiTest` |
| Usage records in `cache/` keep machine-client addresses longer than the 14-day log rule | One record `usage` with an entry per client; every write drops entries whose hour began 14 days ago or more, and each load of settings/access keeps only the configured clients (`prune()`, same lock, never creates the record); the pending summary is logged before an entry is dropped | A stale `prune()` racing a just-added client restarts that client's entry (an extra "first request" line) | `FileMachineClientUsageTest` |
| An admin's change of someone else's password can't be attributed afterwards | `SetPassword` and `DeletePassword` log `User <admin> set/deleted the password of person <target>.` at `info` after the write, IDs only | "deleted" is logged even when no entry existed | `LoggingApiTest` |
| An operator sets `LOG_LEVEL` to `notice` or higher, so the set/delete attribution and the usage summaries are gone and a stolen admin token or leaked client key goes unnoticed | `backend/docs/configuration.md` (`LOG_LEVEL` row and „Logs and personal data“) says `notice` or higher hides them and recommends `info` (the default) | Operator's choice | – |
| A logged value (a stored `backendUrl`, a client name) with control, bidi or line-separator characters makes a log line show something else in a Unicode-aware viewer | The log processor escapes ASCII controls, `\p{Cc}`, `\p{Cf}`, U+2028 and U+2029 as `\u{XXXX}` in messages and context; for a string with invalid UTF-8 the fallback escapes C1, bidi, isolate, LS/PS and U+FEFF byte-wise; `ext-mbstring` and `ext-sodium` are required in `composer.json` | The byte-wise fallback leaves rarer format characters such as U+00AD | `LoggerTest`, `ComposerRequirementsTest` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 1 | A person removed from the admin group (or from `view`) stays admin until their token expires (15 minutes) | No revocation list; emergency revocation is rotating `JWT_SECRET` | approved |
| 2 | Changing the admin group takes up to 20 minutes (5 minutes cache plus 15 minutes token) | Same as above, plus the settings/access cache | approved |
| 3 | ChurchTools system admins and the service user are trusted | They can grant themselves any right, join the admin group or read `passwordStore` directly; the backend can't defend against them | approved |
| 4 | A stolen `JWT_SECRET` forges admin tokens | The secret forges any user's token anyway; mitigation is file permissions and rotation; see #78 for a backend host taken over | approved |
| 5 | Every role in the admin group counts (extension spec 16.1) | A church that adds observers in another role makes them admins; documented, not enforced | approved |
| 6 | An access-only outage of ChurchTools blocks logins for its duration (502/503), as a settings outage does | The alternative would silently demote admins | approved |
| 7 | Up to 100 sequential group pages per login | Only members of very many groups are affected, and only their own logins slow down | approved |

## Backend tuning file (`config/tuning.php`)

Reasons: [architecture, „Tuning file with locked security values“](architecture.md#tuning-file-with-locked-security-values); behaviour: backend spec 3.1.

### Assets

- The spec's security promises that depend on timing values:
  - A deleted or archived person's secondary password stops working within 10 minutes (person cache).
  - A stolen `CLEANUP_TOKEN` starts a cleanup at most once per 10 minutes, and each web run is time-bounded.
  - Removing a machine client or one of its keys takes effect within 5 minutes (settings/access cache, at most 300 s).
  - Brute-force, per-address and token-lifetime limits.
- The availability of the backend and the ChurchTools API budget.

### Attackers

| Attacker | Can do |
| --- | --- |
| Anonymous internet user | Send requests to the backend; can't read or write `config/` |
| Holder of a stolen `CLEANUP_TOKEN` | Call `POST /v1/cleanup` |
| Operator with write access to `config/` | Edit `tuning.php` and `credentials.php` |
| Other webspace user on shared hosting | Depends on file permissions (spec 3.1); can't write `config/` |
| PHP code in the backend or its tests | Construct the classes directly, bypassing `Tuning` |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| An operator unknowingly weakens a security promise through tuning | Security values are locked; values that back a promise (settings/access cache, person cache, cleanup cooldown and deadline) can only move in the stricter direction; the settings/access cache is capped at 300 s | – | `TuningTest`, `TuningExampleTest` |
| A typo or wrong type makes the operator believe a value is active | Unknown keys, non-integers and out-of-range values stop the backend with `500 misconfigured` (web) or exit 2 (CLI), naming key and range; the Kernel passes the values to every instance on the web and the CLI path and never catches the classes' `InvalidArgumentException` into a fallback | – | `TuningTest`, `TuningApiTest`, `KernelTest`, `KernelRunCleanupTest` |
| `500 misconfigured` tells any visitor that `tuning.php` is broken and which key | Same pattern as `credentials.php` (spec 3.1): key names and ranges are public anyway (`tuning-example.php`); no value is shown; a key that isn't `[A-Z_]{1,64}` isn't echoed | – | `TuningApiTest` |
| A stolen cleanup token is used to load ChurchTools | Cooldown ≥ 600 s, web deadline ≤ 20 s, ChurchTools timeout ≤ 15 s | – | `CleanupCooldownTest`, `CleanupControllerTest` |
| A slow or hanging ChurchTools ties up PHP workers | ChurchTools timeout ≤ 15 s; the failure memory (≥ 10 s) shortens the following requests; the "Worst case" in `backend/docs/configuration.md` („Tuning (optional)“) covers ordinary requests too | A cold-cache request makes several ChurchTools calls in a row, so one request can hold a worker for several times the timeout (network waits don't count towards `max_execution_time` on Linux) (#72) | `GuzzleChurchToolsClientTest` |
| A broken `tuning.php` blocks a fresh installation | Setup mode returns before `tuning.php` is read; the wizard always runs with the defaults; the setup self-check has no tuning | – | `SetupApiTest` |
| Code constructs a class or the ChurchTools client with an unsafe value, bypassing `Tuning` (also `new Tuning(...)` with a zero timeout, or `INF`) | Each class guards its own bound: `KvSettingsRepository` 1–300, `CachedPersonDirectory` 1–600, `CleanupController` deadline 1–20, `CleanupCooldown` ≥ 600 (a lower guard than `Tuning` is only stricter). The `Tuning` constructor is private (`defaults()` goes through `fromArray()`). `GuzzleChurchToolsClient::guzzleOptions()`, which the constructor always calls, rejects a timeout that isn't `> 0` or isn't finite (`NAN`, `INF`) | – | `TuningTest::testRangesMatchTheGuardsOfTheClasses`, `KvSettingsRepositoryTest`, `CachedPersonDirectoryTest`, `CleanupControllerTest`, `CleanupCooldownTest`, `GuzzleChurchToolsClientTest` |
| The server clock goes back, or `SETTINGS_CACHE_SECONDS` is lowered, while a settings/access record is cached | Lowering takes effect once the old record expires (≤ 300 s, within the promise) | `SignedFileCache` stores an absolute expiry and `KvSettingsRepository` doesn't bound it by the TTL on read (the person cache does), so a backward clock jump can keep a removed machine client usable for longer than 5 minutes (MINOR, open in `TODO.md`) | – |
| A `tuning.php` opens an output buffer that can't be removed | The loader (`is_file`, unwinding to the caller's buffer level, stopping at an unremovable buffer) leaves its own buffer open, which lets later output of that request through; it neither hangs nor throws | Covered by #71 | `TuningTest` |
| Whoever can create files in `config/` gets code run on every request through `tuning.php` (a future file-write bug, another site under the same PHP user) | Same as replacing `credentials.php`. `backend/docs/configuration.md` („Upload and set permissions“, linked from „Check the installation“ in `docs/setup.md`) advises taking write permission on `config/` away from PHP after the setup (`chmod 500 config`, `400` on the files where PHP runs as the hosting user; under `mod_php` `750` and `credentials.php` written by hand with `640`, hosting user as owner), and to grant write permission before uploading a changed `tuning.php` or an update and take it away again ("Tuning (optional)", operations guide update step 4). The "`chmod 700 config`" hint applies only where PHP runs as the hosting user | Operators are trusted (#71) | – |
| A test-only seam reaches production: the test-only inputs of `Kernel::bootstrap`/`runCleanup`/`churchToolsClient()` (a replacement ChurchTools client, a Guzzle handler swapping the transport, a clock, output streams) | They exist only as the `KernelSeams` parameter, which only code under `backend/tests/` constructs (`KernelSeamsGuardTest` scans every other PHP file of `backend/`, including the entry scripts, and checks they pass no seams); `public/index.php` and `bin/cleanup.php` don't, and no request value reaches it. The handler is merged as `guzzleOptions(...) + ['handler' => $handler]`, so it can't override `verify`, `allow_redirects`, `cookies`, the timeouts or the pin's `curl`/`proxy`/`progress` options; ignored when `$http` is given | Dynamic class names and reflection aren't detected by the guard (a token scan against mistakes, not against deliberate code). The other test-only parameters of `Kernel` stay plain parameters outside `KernelSeams`: the clock of `create`/`selfCheck`/`cleanupServices` and the `$resolve`/`$fetchers`/`$clients` closures of `installer()` (a `$resolve` passed in production would skip the setup mode's public-IP check); `testProductionPassesNoOtherTestOnlyParameters` pins that `bootstrap` and the rest of `Kernel.php` pass none of them (it recognizes calls spelled `self::method(` in their declared case; `Kernel::`/`static::` inside `Kernel.php`, other letter cases and first-class callables `self::create(...)` aren't checked), and `testNoFileOutsideTestsCallsTheKernelsTestOnlyEntryPoints` that no other file outside `tests/` calls them (a `use ... Kernel as K` alias isn't followed) | `KernelSeamsGuardTest` (`testNoFileOutsideTestsConstructsKernelSeams`, `testProductionPassesNoOtherTestOnlyParameters`, `testNoFileOutsideTestsCallsTheKernelsTestOnlyEntryPoints`), `EntryScriptsTest`, `GuzzleChurchToolsClientTest` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 71 | Operators are trusted: anyone who can write `config/` can also change `credentials.php` or the code | The tuning file's ranges protect against mistakes, not against malice | approved |
| 72 | Stricter values can hurt availability: a short person or settings cache means more ChurchTools calls, a short timeout more `502` answers, a long timeout lets a request hold a PHP worker longer while ChurchTools hangs | Within the documented ranges and the operator's choice | approved |

## Backend hosting and deploy configuration

The release folder on the web server: `public/` as web root, the optional OPcache `php.ini` template
(`config/php.ini-example`), the web-server rules (`backend/.htaccess`, `public/.htaccess`).

### Assets

- `config/credentials.php` and the ability to rotate its secrets after an incident (the emergency answer of several
  accepted risks is "rotate `JWT_SECRET`").
- The PHP configuration the backend runs with (error display, OPcache).
- Everything in `public/`: it can be served.

### Attackers

| Attacker | Can do |
| --- | --- |
| Anonymous internet user | Request any path of the deployed folder; read whatever the web server serves as a file |
| Other webspace user on shared hosting | Share the PHP master or OPcache memory on some hosts; read world-readable files and `/tmp` |
| Someone with upload access to the webspace (a careless admin, a compromised hosting account or upload password) | Put files into the deployed folder |
| Someone who runs code on the web host (upload access as above, a vulnerable host, a malicious hoster) | Replace or extend the backend's code, read `config/credentials.php`, keep everything the backend receives (#78) |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| `public/php.ini` (OPcache template), `.user.ini`, `.htaccess` or another hidden file is downloaded | `public/.htaccess` has its own `<FilesMatch "^\.">` and `<FilesMatch "^(?i:php\.ini)$">` deny blocks (Apache 2.4 `Require all denied`, 2.2 `Deny from all`), independent of the rewrite rules and of `../.htaccess`, so they hold when `public/` is the web root; the template holds no secret | – | `PhpIniTemplateTest` (denied: `.user.ini`, `.htaccess`, `.env`, `php.ini`, `PHP.INI`; not denied: `index.php`, `php.ini-example`; no `RewriteCond` before the rewrite deny) |
| A host that *replaces* its PHP configuration with a folder `php.ini` falls back to PHP's defaults (`display_startup_errors=1`, `expose_php=1`, no host `open_basedir`) | `index.php` sets `display_errors=0` first; the template sets `display_errors=Off`, `display_startup_errors=Off`, `log_errors=On`, `expose_php=Off` | Host limits such as `open_basedir`/`disable_functions` that a replacing folder `php.ini` drops stay the host's (#49) | `PhpIniTemplateTest` |
| A `phpinfo()` probe used to check OPcache is left in `public/` and leaks PHP/host configuration and request headers | The template has no `phpinfo()` step; the admin-only `GET /v1/test` check "OPcache" (`OpcacheCheck`) reports only on/off and `validate_timestamps` on/off/unknown in fixed sentences (no paths, memory, statistics or versions) and never fails; users, `admin: false` tokens and machine clients get `403` | – | `OpcacheCheckTest`, `SelfCheckApiTest` |
| After an incident the operator rotates secrets in `credentials.php`, but an OPcache with `validate_timestamps=0` keeps serving the old compiled file | The template sets `validate_timestamps=1`, `revalidate_freq=2`; the self-check "OPcache" says when `validate_timestamps` is off and that a changed `credentials.php` then needs a reset; `backend/docs/configuration.md` („Rotating secrets“, also linked from the operations guide's update step 5) says to restart PHP or reset OPcache after every change, re-check `GET /v1/test` and verify that the old secret answers `401 invalid-token` | Control-panel OPcache settings are the host's (#49) | `PhpIniTemplateTest`, `OpcacheCheckTest` |
| Another tenant reads or poisons compiled scripts through a shared OPcache | The template sets `opcache.validate_permission` and `opcache.validate_root` | They take effect only where the folder `php.ini` is honoured for `PHP_INI_SYSTEM` settings (#49) | `PhpIniTemplateTest` |
| The operator edits `credentials.php` by hand (rotating a secret) and the opening `<?php` gets lost, or text ends up before it: PHP then prints the file instead of running it, and any anonymous request to the API gets it as the response body | `PhpFile::load` loads the file for the web app and the cleanup command (and `tuning.php`) inside an output buffer whose callback drops everything, also when the file calls `exit`, flushes the buffer or throws. Without the tag the backend answers `500 misconfigured` (cleanup: exit 2) and shows nothing of the file; text before the tag is dropped and the values load. The setup wizard writes the file itself, with the tag | Code in the file that deliberately removes the loader's buffer or opens an unremovable one can still print; the operator is trusted (#71) | `PhpOutputApiTest`, `CleanupScriptTest`, `TuningTest` |
| The operator writes a secret containing `$` in double quotes into `credentials.php`: PHP replaces `$name` by nothing, so the backend runs with a shortened secret, and the warning `Undefined variable $name` puts that part of the secret into the PHP error log on every load (for the cleanup without an `error_log`, STDERR and so possibly a cron mail) | The template and the setup wizard use single quotes, and `backend/docs/configuration.md` („Rotating secrets“) asks for them; the generators in the template give hex values; `JWT_SECRET` and `CLEANUP_TOKEN` keep their minimum lengths after the replacement | Only a part of one secret, only in the operator's own log; nothing detects it | – |
| Anonymous requests without a token or with a garbage one fill the disk through the log: each writes one or two `warning` lines (about 140 to 210 bytes), also after the address is blocked; the log rotates daily and has no size limit | The lines hold no attacker-controlled text except the address; 14 files are kept | A sustained flood can use up the webspace quota, and then the security stores fail closed (#79) | – |
| The admin or a developer adds a file to `public/` on the server after the build (a probe, a backup, a local `php.ini`) | The build ships only the tracked `public/` (see "Backend build"); `docs/setup.md` („Upload the backend“) and `backend/docs/configuration.md` („Upload and set permissions“) say to put no other files into `public/`, because everything there can be served, with the template `php.ini` as the only exception | Nothing checks `public/` after the upload | – |
| A `credentials.php` from an older version keeps a `CORS` list naming more origins than the instance (a dev origin such as `http://localhost:5173`, a second host, `*`), which would let pages on those origins read the backend's answers with a token they hold | The `CORS` key is never read: the only allowed origin is `BackendConfig::instanceOrigin()`, derived from `CT_API_URL`; any value of a leftover key is ignored, never makes the backend `misconfigured`, and the self-check "Credentials file" notes it can be deleted | – | `HttpHeadersApiTest` (HT-11), `BackendConfigTest`, `MisconfiguredApiTest`, `FolderAndFileModeChecksTest` (CF-07) |
| Someone with upload access puts a `.user.ini` or extra `php.ini` into `public/` that loosens PHP (`display_errors=On`, `auto_prepend_file`, no `open_basedir`) | Not servable (`FilesMatch` deny); `index.php` sets `display_errors=0` itself. Upload access already allows replacing `index.php`, so this adds no capability | Nothing at runtime detects it (#49) | `PhpIniTemplateTest` |
| An anonymous client sends a malformed `Host` (`a@b`, a space, a stray bracket, a port above 65535) to crash the backend, read an error or grow the logs | slim/psr7 refuses such a host while Slim builds the request, before any middleware; `IncomingRequest` then builds it again with a placeholder host. The backend never uses the client's `Host`, so the request gets its usual answer (Problem Details, security headers, no PHP error) | Code that starts to use the request's host must treat it as untrusted. Any other header slim/psr7 refuses (a control character in its value) still ends in a bare `500` without a body and a stack trace in PHP's error log, unless the web server rejects the request first. Over plain HTTP, `public/.htaccess` redirects to `https://` plus the client's `Host`, before PHP runs | `RouterTest`, `EntryScriptsTest` (malformed hosts) |
| Someone runs hostile code on the backend's web host (a hijacked hosting account, a stolen upload password, a vulnerable host, a malicious hoster). It keeps what today's code discards: at every login the ChurchTools OAuth token response with scope `api` ("all data and functions you're permitted to") and its `refresh_token` (the backend reads only `access_token`, `GuzzleChurchToolsClient`), so it acts as that user in ChurchTools for as long as it keeps refreshing, as all of ChurchTools once a super admin logs in; the ChurchTools password `primaryPwd` sent with every change while `requirePasswordForPasswordChange` is on (the default); every new secondary password in plaintext (generated by the backend or sent by the user). It answers machine clients with a ciphertext of a password of its choice, encrypted with the public key, so it logs into WiFi as anyone. With `credentials.php` it acts as the service user (`CT_API_TOKEN`), holds the OAuth client secret and forges backend tokens, admin tokens included (`JWT_SECRET`), and starts cleanups (`CLEANUP_TOKEN`). As the service user, the only account that writes `passwordStore` (backend spec 2), it writes ciphertexts of passwords it chose for anyone or deletes every entry, directly in ChurchTools. It can delete `config/credentials.php` to force setup mode; a reconnect on the still hostile host then hands it the new service-user password and OAuth client secret in plaintext (`servicePassword`, `oauthClientSecret` in `POST /v1/setup`), and the operator, a super admin, logs in for the binding check. With a super admin's token it changes `settings` (`backendUrl`, #74), `access` (machine clients, admin group), `encryptionSettings`, ChurchTools rights and OAuth clients. It can't decrypt stored secondary passwords: the private key lives only with the machine clients and the operator (the setup download), never on the backend | Code can't defend against hostile code. Documented, not enforced ([operator guide](operator-guide.md)): upload only over an encrypted connection (SFTP, or FTPS if the hoster offers nothing else; never plain FTP) with a dedicated account and two-factor login at the hoster where offered, no shared accounts, a short list of people with access; a super admin doesn't log into the extension for daily use (the operator account only for setup, migration, backup/restore and reconnecting; a separate normal account for „Mein Passwort“ and „Passwörter verwalten“); compare the deployed files with the release by hand (a checksum list in the release ZIP is planned); `requirePasswordForPasswordChange` stays on despite passing ChurchTools passwords through the backend, because a host takeover is severe anyway through the OAuth tokens, while switching it off opens #21 without any compromise. After an incident: the steps in the row below | No runtime detection (compare #49); the users who logged in or changed a password while the host was taken over are exposed, and what the attacker changed stays (row below) (#78) | `oauth-revocation.contract.test.ts` (what the incident steps rely on) |
| After a backend host takeover the attacker stays in: entries it wrote into `passwordStore` as the service user (ciphertexts of passwords it chose, or deletions) survive the cleanup of the host and the rotation of `CT_API_TOKEN`; with a super admin's token it changed `settings` (`backendUrl`), `access` (machine clients, admin group), `encryptionSettings` or ChurchTools rights and OAuth clients; or it deleted `config/credentials.php` so the operator reconnects on the still hostile host and sends the new service-user password (`servicePassword` in the setup request) and OAuth client secret to it | Documented, not enforced: a backend that unexpectedly waits for its setup, or says it is already set up when nobody ran the wizard, is treated as a suspected takeover before reconnecting; the incident steps of the [operator guide](operator-guide.md#if-you-suspect-that-someone-took-over-the-host), in this order: (1) lock the hosting account (new password, two-factor login, check who else has access); (2) remove the deployed backend completely, `credentials.php` included, check the whole hosting account for unknown files and scheduled jobs (moving to another host if the hoster itself is suspected), upload a clean release and don't reconnect yet; (3) before the reconnect, write down every OAuth client of the instance, or at least the `oauthClientId` that `settings` name; then restore a backup made before the takeover if there is one (it writes `passwordStore`, `access`, `settings` and, after its own confirmation, the backup's public key; its `settings` name the old OAuth client, so a restore after a reconnect needs another reconnect), otherwise check `settings` and `access` by hand; either way check the admin group's members, ChurchTools rights and OAuth clients, and compare the stored public key's fingerprint (shown on the restore page) with the backup's or the setup download's; a replaced key without a backup holding the original has no supported way back (W7, `TODO.md` „No key-rotation story“); (4) reconnect and rotate every secret: the reconnect sets a new service-user password and replaces the OAuth client, but deletes only the client `settings` name at that point, after a restore the backup's (`staleOAuthClient` in `DonePage.vue`; a `404` is ignored); so afterwards the operator deletes in ChurchTools („Administration → OAuth-Clients“) every OAuth client of the backend except the one the reconnect just created (listed by the wizard, and `OAUTH_CLIENT_ID` in the new `credentials.php`; not necessarily the one `settings` name if saving them failed), and any client nobody knows, but no client of another integration, those written down in step 3 included; deleting a client revokes at once every OAuth access and refresh token issued for it (measured, and kept true by a contract case), which cuts off the kept logins; a password reset by an admin does not revoke them (measured), but the users who logged in still change their ChurchTools password, because the attacker may hold it (`primaryPwd`); (5) all users set new secondary passwords, unless `passwordStore` was restored from a pre-takeover backup; (6) treat it as a personal-data breach and assess whether it must be reported under the applicable data-protection law (e.g. GDPR Art. 33, 72 hours) | All entries written during the takeover are untrustworthy and indistinguishable in the backend's own log, which the attacker controls; kept OAuth tokens stay valid until the OAuth client they were issued for is deleted: a password reset by an admin revokes neither the access nor the refresh token (measured; a user's own password change and logging out are not measured), so a client left behind leaves the attacker in. The reconnect deletes only the client `settings` name after step 3, so the client that was live during the takeover survives whenever the two differ (a reconnect between the backup and the takeover, or one the attacker forced, followed by a restore); and a done page left while the settings are being saved deletes no old client and shows no banner (`DonePage.vue`). The manual deletion in step 4 covers both cases; it is documented, not enforced (#78) | `oauth-revocation.contract.test.ts` (refresh rotates; deleting the client revokes the access and the refresh token) |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 49 | Host PHP configuration is outside the backend's control: whether a folder `php.ini` merges or replaces, and the host's OPcache settings | The host decides; the template and `backend/docs/configuration.md` („OPcache“, „Test the backend“) document the checks | approved |
| 78 | Someone who runs code on the backend's web host gets the ChurchTools accounts of everyone who logs in while it lasts (OAuth `refresh_token`, scope `api`; all of ChurchTools once a super admin logs in), the ChurchTools passwords and new secondary passwords sent to the backend, WiFi as anyone (forged answers to machine clients), every secret in `credentials.php`, and with them planted or deleted `passwordStore` entries that outlast the cleanup, the new secrets of a reconnect it forces (`POST /v1/setup`), and lasting changes in ChurchTools through a super admin's token (`settings`, `access`, `encryptionSettings`, rights, OAuth clients); not the stored secondary passwords | Code can't defend against hostile code on its own host; no runtime detection (compare #49). Mitigations are documented, not enforced: hosting hygiene, the super admin account only for operator tasks, comparing the deployed files with the release, `requirePasswordForPasswordChange` kept on (the OAuth tokens make a takeover severe anyway; off opens #21); incident steps in the operator guide | approved |
| 79 | Anonymous requests can grow the log without a size limit (one or two lines each), up to the webspace quota | The web server's access log grows with every request as well; the hoster's flood protection applies before PHP. Possible cheap mitigation: log a blocked address once per window | approved |

## Backend build (`bin/build.sh`)

Reasons: [architecture, „The backend is built from the commit“](architecture.md#the-backend-is-built-from-the-commit); behaviour: backend spec 6.5, 6.6.

### Assets

- The release zip and any developer-built upload folder: everything in it reaches the web server, and everything in
  `public/` can be served.
- What must never be in it: `config/credentials.php`, `phpunit.xml`, fixtures, `tests/` (including the contract
  sandbox), dev tools in `vendor/`, an instance URL or a login token, stray files in `public/` (a `phpinfo` probe, a
  local `php.ini`).

### Attackers

| Attacker | Can do |
| --- | --- |
| Anonymous internet user | Request any path of the deployed folder; read whatever the web server serves |
| Mistaken developer | Leave untracked or ignored files (credentials, probes, logs) in the working folder and build from it; set a local tag |
| Contributor with write access to the repo | Commit a file or a symlink into a shipped path, or change the list of shipped paths in `build.sh` |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| An untracked or ignored file (a real `credentials.php`, a `phpinfo` probe or local `php.ini` in `public/`, a log) ends up in the build | The build takes files only from `git archive HEAD`, limited to a fixed list of paths (`public/`, `src/`, `bin/cleanup.php`, the config examples); untracked and ignored files can't be in the archive | – | `BuildScriptTest::testUntrackedIgnoredAndUncommittedChangesDoNotShip`, `testAnUntrackedFileAloneWarns` |
| An uncommitted edit ships in a build that claims to be a commit | `git archive HEAD` ignores the working folder; `version.txt` names the commit; the script warns that uncommitted changes are left out | – | `BuildScriptTest::testUntrackedIgnoredAndUncommittedChangesDoNotShip`, `testAnUncommittedVersionEditDoesNotDecideTheVersion`, `testACleanTreePrintsNoWarning` |
| A committed extra file under a shipped path (a probe or debug script in `public/`, a new file in `src/`) ships unnoticed, also in a release | It passes the pre-commit check (if installed), CI's gitleaks and private-terms scans and code review; `backend/public/` and `backend/bin/build.sh` are code-owned. The `Build` suite fails on anything in `public/` besides `index.php` and `.htaccess`, and `backend-release.yml` runs `composer test:build` on the tagged checkout before the zip is built | – | `BuildScriptTest::testTheTargetHasExactlyTheShippedLayout` |
| A change to the shipped-paths list in `build.sh` adds `tests/` or `bin/` scripts | `backend/bin/build.sh` is code-owned; the test pins the exact top-level layout | – | `BuildScriptTest::testTheTargetHasExactlyTheShippedLayout` |
| A secret or instance URL is committed into a shipped path | gitleaks (CI, full history; hook if installed) and `scripts/check-private.mjs` scan tracked content | No second scan of the built folder (#73) | `check-private.test.mjs` |
| Dev tools (PHPUnit, PHPStan) ship in `vendor/` | `composer install --no-dev`; `build.sh` fails when `vendor/phpunit`, `vendor/phpstan` or `vendor/friendsofphp` exists or `vendor/autoload.php` is missing | – | `BuildScriptTest::testVendorHasNoDevTools`, `testAPostBuildCheckFailureFailsTheBuild` |
| A tracked symlink under a shipped path (`src/`, `public/`, a top-level file such as `.htaccess`, `composer.json` or `VERSION`) ships pointing anywhere on the web server, or makes `cp`/`zip -r` pack the content of a runner file | `build.sh` runs `find "$BUILD_DIR" -type l` (links not followed) right after `tar -x`, before anything reads the archived files (`VERSION`, Composer) or copies them, and fails naming the paths; the target is still empty then. A git tree can't hold a link and files below the same path, so `tar -x` can't write through a link. The fixture keeps links as links | – | `BuildScriptTest::testASymlinkInAShippedPathFailsTheBuild`, `testASymlinkedTopLevelFileFailsTheBuild` |
| A symlink created by Composer in `vendor/` (a `path` repository with `symlink: true`, a bin link) | A second check runs on the assembled target before the zip step and fails naming the link | `composer.json` has no `path` repository and Composer 2 writes bin proxies, so nothing triggers it today | `BuildScriptTest::testAPostBuildCheckFailureFailsTheBuild` (`vendor link` case) |
| A build that fails a check after assembly leaves a populated target folder that a developer uploads anyway | The script exits non-zero with `Error: ...` on stderr and every failure after the target is assembled ends with „Do not upload <target>.“; the release workflow stops | – | `BuildScriptTest::testAPostBuildCheckFailureFailsTheBuild` (`vendor/phpunit`, `vendor/phpstan`, `vendor/friendsofphp`, missing `vendor/autoload.php`, `vendor link`) |
| A developer build is labelled with a bare release version (a local, also lightweight, tag `backend-v<VERSION>` on `HEAD`) | `version.txt` is information only (the `/v1/test` answer, log context, the extension's `MAJOR.MINOR` comparison) and grants nothing; only the exact tag name on `HEAD` counts; published releases are bound by `release-check.php` and the attested zip | A local tag makes a developer build look like a release | `BuildScriptTest::testTaggedCommitGivesTheBareVersion`, `testAnExtensionTagDoesNotCount`, `testATagOnAnOlderCommitDoesNotCount`, `testOnlyTheExactTagNameCounts`, `testUntaggedVersionHasTheSha` |
| The release job's own `Build` test run changes what the following `build.sh` step packs, or leaks a credential | It runs in the read-only `build` job (`contents: read`, `persist-credentials: false`, no secrets); the test passes an explicit environment (temporary `HOME` and `TMPDIR`, no tokens) to git and the nested `composer install`, works only in a temporary folder and only reads the checkout | – | `BuildScriptTest::testTheBuildLeavesNoTraces` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 73 | No content scan of the built folder: a secret committed into a shipped path is caught only by the scans of tracked content (gitleaks in CI, the private-terms check where configured) | The build ships only tracked content, which those scans cover | approved |

## Gone-persons cleanup (`bin/cleanup.php`, `POST /v1/cleanup`)

Code: `Application/Cleanup/CleanupOrphans.php`, `Application/GonePersons.php`,
`GuzzleChurchToolsClient::personStatus()` and `activePersonIds()`, `KvPasswordRepository::deleteEntriesOf()`,
`Http/Controller/CleanupController.php`, `bin/cleanup.php`, `Infrastructure/SelfCheck/ServiceUserRightsCheck.php`;
behaviour: backend spec 4.8.

### Assets

- Every person's `passwordStore` entries: a cleanup deletes them for good (no undo; the person must set a new
  secondary password, RADIUS/WiFi stops working for them until then).
- The promise that a deleted or archived person's secondary password stops working within 10 minutes (read check
  with the positive person cache, 600 s) and that their entry is eventually removed (data minimisation).
- `CLEANUP_TOKEN` (in `credentials.php`; opens only `POST /v1/cleanup`).
- The ChurchTools API budget shared with logins and RADIUS reads.
- Person IDs of deleted persons in the logs (personal data, 14 daily files).

### Attackers

| Attacker | Can do |
| --- | --- |
| Anonymous internet user | Call `POST /v1/cleanup` with guessed tokens; the route exists only when `CLEANUP_TOKEN` is set (else `404`) |
| Holder of a stolen `CLEANUP_TOKEN` (web-cron service, its logs, a leaked `credentials.php`) | Start a dry run or an `apply=1` run |
| ChurchTools (bug, maintenance, restore) or something between backend and ChurchTools (proxy, WAF, captive page) | Answer a person lookup wrongly |
| Admin who changes the service user's rights | Make persons invisible to the service user |
| Shell user on the host | Run `php bin/cleanup.php --apply` (same trust as the operator; can read `credentials.php` anyway) |
| Concurrent writers | A person (or admin) setting a password while a cleanup runs; a second cleanup |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| ChurchTools (or a proxy or maintenance page) misreports existing persons as gone → bulk deletion | Only the single lookup can make a person gone (`GonePersons`); the batch call can only confirm "active" and fails closed on a wrong `total` or an unrequested ID. A `404` counts as gone only with `application/json` and `message` exactly `Person [<id>] not found.` for this ID; any other `404` is an `InvalidResponseException`. A `200` must name the same ID and carry a boolean `isArchived`. Every run first checks that the service user can read **all** persons (`view`, `view alldata` for every department, `view archive`, `view hidden persons`) and that `settings` are valid; a lookup failure before the first delete aborts the run. Dry run is the default (CLI without `--apply`, web without `apply=1`) | No cap on how many entries one run deletes: a ChurchTools defect returning its genuine "not found" for existing persons, or a mass archive by mistake, removes them all in one run, as would a visibility rule the rights check doesn't know (#51; optional waiting period in `TODO.md`). Cooldown and deadline bound the rate, not this outcome; the CLI has neither | `GonePersonsTest`, `CleanupOrphansTest`, `GuzzleChurchToolsClientTest`, `CleanupApiTest` |
| A deleted or archived person keeps reading their secondary password beyond 600 s because later lookups of other persons keep renewing the shared `persons-active` record | Each person entry carries its own expiry; `CachedPersonDirectory::liveEntries()` trusts an entry only while `now < expiry <= now + 600` and drops expired ones on every write | – | `CachedPersonDirectoryTest::testAnEntryExpiresInsideARecordThatALaterWriteKeptAlive` |
| The `churchdb` deny-list is mistaken for a deletion guard | It isn't one: `ServiceUserRightsCheck` (self-check only) fails when the service user has write, export or admin rights in `churchdb` or a `security level person` above 1 (its level for its own data is granted on purpose, S4), which keeps a stolen service-user token read-only for persons; it doesn't run in the cleanup | – | `ServiceUserRightsCheckTest` |
| Stolen or guessed `CLEANUP_TOKEN` | Minimum 43 characters (`BackendConfig::MIN_CLEANUP_TOKEN_LENGTH`), shorter → route not registered; exactly one `Authorization: Bearer` header, compared with `hash_equals`; a `token` query parameter is rejected; rejected tokens count against the address (60 per 60 s, then `429`) and are logged at `warning` with the IP; the token opens nothing else. A thief gets at most one run per 600 s (cooldown taken after authentication, before the lock, also for runs that fail), each bounded by the 20 s deadline, doing only what the honest cron does; the response holds counts only. Rotation: change `CLEANUP_TOKEN` in `credentials.php` and the cron service | – | `CleanupApiTest`, `CleanupControllerTest`, `CleanupCooldownTest`, `BackendConfigTest` |
| Unauthorised CLI or web caller | `bin/cleanup.php` answers `404` outside the CLI SAPI; `bin/` is denied by the root `.htaccess` and outside `public/`; the web route needs the token. CLI runs ignore the cooldown and the deadline (operator trust) | – | `CleanupScriptTest`, `CleanupCommandTest` |
| Two cleanups at once (cron + web, two web calls) | Exclusive non-blocking `flock` (`CleanupLock`, file `600`), released by the OS on crash; the second gets `cleanup-running` | – | `CleanupApiTest` |
| Partial run (deadline, timeout, crash) | No delete starts after the deadline; persons not started go to `unchecked` and the next run continues; failed deletes are reported and logged at `warning`; a `404` on delete counts as done (concurrent delete). A crash leaves some persons deleted and others not, which is safe | – | `CleanupOrphansTest` |
| Race with a concurrent write | `deleteEntriesOf` deletes only the value IDs of one listing taken after the lookups; entries written after that listing survive; GET/PUT refuse gone persons independently, so a gone person can't re-create an entry | A person restored between their lookup and that listing who sets a new password in the same seconds loses it | `KvPasswordRepositoryTest` |
| Logs keep the IDs of deleted persons | Per-entry and per-person `info` lines name person and value IDs only (no names, no ciphertext); daily rotation, 14 files, `600`/folder `700` | A deleted person's ID stays up to 14 days (#52) | `CleanupOrphansTest` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 51 | No cap on the number of entries one cleanup deletes; a ChurchTools defect or a human mass-archive removes all those entries on the next `apply` run, and the persons must set new secondary passwords | ChurchTools is trusted (#3); the cleanup deletes only on ChurchTools' explicit per-person answer, never on an error, a batch answer or a missing person; a fixed limit would block legitimate bulk cleanups by the office, so the maintainer decided against a deletion cap. Optional, not built: a waiting period before deleting (`TODO.md`) | approved |
| 52 | Deleted persons' IDs stay in the logs for up to 14 days | Audit trail of the cleanup (data minimisation vs. traceability) | approved |

## Extension: ChurchTools layer and KV store

Code in `src/store/`, `src/model/` and the shared library `ct-utils` (ChurchTools client, KV store); extension spec 5, 6, 8.3, 16.

### Assets

- The user's ChurchTools session: the extension's code acts with every right the user has, not only module rights.
- The integrity of `settings` (above all `backendUrl`, `oauthClientId`, the password policy and `texts`, which every
  user's browser trusts) and of `access` (admin group, machine clients).
- The confidentiality of `access` (who is admin, which machine clients exist): readable only by the admin group.
- The names and IDs of the users group's members, visible to admins through "view group".

### Attackers

| Attacker | Can do |
| --- | --- |
| Logged-in user | Read `settings` through the API directly, bypassing the UI; call any ChurchTools endpoint their rights allow |
| Settings editor (write on `settings` and/or `access`; normally only the operator) | Store any JSON the KV accepts, including values the extension's schemas reject, duplicates and unknown fields |
| Someone who can create a value in a category (or a working cross-site create) | Plant a second value in `settings` or `access` |
| Someone with `create custom category` or `edit custom category` on the module (ChurchTools admins) | Create or rename a category |
| Script on the ChurchTools page (another extension, a compromised ChurchTools asset) | Everything the user's session can do; read the extension's memory and `sessionStorage` (extension spec E8) |
| Malicious or compromised npm package in the bundle | Same as a script on the page |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A settings editor stores a malformed or hostile `settings`/`access` value (wrong types, huge numbers, `__proto__` keys, broken JSON, keys that make the decoder throw) to crash the app or smuggle a value past the checks | Every value is parsed with valibot; broken JSON, wrong types and malformed keys read as `invalid`, never throw; object schemas skip `__proto__`/`constructor`/`prototype`; unknown fields are copied with data-property semantics | – | `repository.test.ts`, `schemas.test.ts` |
| A settings editor sets `backendUrl` to `http://…`, or to a URL with credentials, a query or a fragment | Rejected on save and read as `invalid` (`setup-needed`), mirroring backend spec 3.2 | Another `https://` host: see "Backend channel" | `schemas.test.ts`, `backend-url.test.ts` |
| A settings editor registers two machine clients with the same `id` or the same key (also base64 vs base64url) | The extension refuses to save it (the backend would disable both) | – | `machine-clients.test.ts` |
| A settings editor writes a `schema` > 2 to force `update-needed` for everyone | Same rights as changing `settings` at all; reported to admins with the version. A newer value among several is row 4a (duplicates, below) | – | `app-state.test.ts` |
| Two admins save at the same time and one silently overwrites the other (one removes a machine client, the other's save brings it back) | `revision` compared right before writing (`ConflictError`) | The KV has no compare-and-set, so a short race remains (#9) | `repository.test.ts` |
| Fields of the old layout (`adminUsers`, `readAccessUsers`, `machineClients`) stay in `settings`, readable by every user, and become active again if an old backend is deployed | `RETIRED_KEYS`: left out of every read and removed on every save, also when the caller passes them | – | `repository.test.ts` |
| An expired session (fixed 24 h) makes ChurchTools answer reads anonymously, so `settings` look missing and setup-capable people are offered the setup wizard | Every request sends `X-OnlyAuthenticated: 1`, so an expired session is a `401` → `NotAuthenticatedError` | – | ct-utils' `src/api.test.ts` |
| A value from an unvalidated source (a string `personId`) is put into a request path and redirects the call to another ChurchTools endpoint with the user's session | `assertId` rejects anything but a positive safe integer before every request (`CtInvalidIdError`) | – | ct-utils' `src/api.test.ts`, `src/errors.test.ts` |
| Someone with write on `access` (an admin about to leave) stores a machine client that the backend enables but the extension hides, or that no save can remove | Both sides read clients by the same rules (`name` and `createdAt` required, canonical keys only, the same reason codes), pinned by the shared fixture `shared/access-client-cases.json`. The extension lists every enabled client in `value.machineClients` and every other stored entry in `unusable` (index, raw id, reasons); saves keep unusable entries unless `saveAccess(…, dropUnusable)` names them; „Zugriff“ shows them | – | `AccessParserTest`, `machine-clients.test.ts` |
| A write without a CSRF token once ChurchTools starts requiring it | `setLoadCSRFForAPI()` sends `CSRF-Token` on every REST write | – | ct-utils' `src/client.test.ts`, `src/api.test.ts` |
| A write that gets no answer (dropped connection, timeout) rejects with an error that still holds the request body (encrypted `passwordStore` values on restore, settings) and the `CSRF-Token` header, or the original error as `cause`. `RestoreError` keeps that error as its own `cause`, so `JSON.stringify`, `util.inspect` or `console.error` show both | ct-utils ≥ 0.1.1: `createClient` strips the body, `Authorization`, `CSRF-Token`, `Cookie`, `request`, `cause` and `event` from every rejected request and keeps status, response and message. Answered failures reach the extension only as mapped errors (`CtHttpError`, `CtForbiddenError`, …) with status and message; `setPersonPassword` keeps only the status of its legacy `oldApi` call. The extension builds exactly one client (`app/services.ts`) and turns on neither the client's logging nor `onUnauthenticated`, both of which see the error before the scrub; every wrapper that keeps a ChurchTools error as `cause` (`RestoreError`, `GroupChangeError`, `HoldersForbiddenError`) therefore holds the scrubbed one. The single-client rule is pinned by the boundary guard | The leak guard drives only the restore write and the settings save; other writes rely on going through the same client. The `cause` removal of a timeout error is exercised here only once `@churchtools/churchtools-client` ≥ 1.7.4 is installed (1.7.3 today); until then ct-utils' own tests cover it. `Cookie` stripping is covered by ct-utils' `src/client.test.ts` (browser cookies never sit in axios' config) | ct-utils' `src/client.test.ts`; the extension's leak guard `src/guards/leak-sweep.test.ts` (real restore and settings write against a failing local server) and the boundary test in `src/guards/dev-boundary.test.ts` („one ChurchTools client“) |
| The extension shows people who can't use it (waiting or archived members) as users or admins | Only `active`, non-archived members are listed and counted | – | ct-utils' `src/api.test.ts`, `ct.contract.test.ts` |
| A foreign page visited by a settings editor sends a cross-site `POST …/customdatacategories/{settings}/datavalues` (form or `no-cors` fetch, `text/plain` JSON) that **creates** a second `settings` (or `access`) value with the attacker's `backendUrl` (or a reader client); a later save would keep it and delete the original | ChurchTools refuses cookie-only cross-site writes (form → `401` „CSRF-Token is invalid“, `no-cors` sends no cookie; measured in Chromium, `docs/reference/churchtools-platform.md`). Independently, several values in `settings`/`access` read as `duplicates`: at startup that is row 4a (`backend-error`: no `configure`, no login, no backend call, even with a stored token); `reloadSettings` never takes over an address; the self-test cache and popup renewal use the startup address. `save`, `saveAccess` and `removeClients` refuse while duplicates exist. `resolveDuplicates` deletes only if the stored values are exactly the ones shown (ids and full texts), writes the kept value first and raises its revision above every shown one, so stale pages get a conflict. Every settings page and „Zugriff“ show the values (plain text, cut, `<bdi>`, real host, invisible-character and "differs" marks). A login token (`Authorization: Login`) is a complete bearer credential for which CSRF doesn't apply | Firefox not measured. Whoever can create a value can stop the service until an editor resolves it (availability) | `duplicates.test.ts`, `Duplicates.test.ts`, `DuplicatesChooser.test.ts`, `app.test.ts`, `repository.test.ts` |
| A planted duplicate copies the real value but changes `backendUrl` to a look-alike, hoping an editor keeps the wrong one | Every field is shown with a "differs" mark (full values compared, client sets in any order), the real host (`URL.host`: IDN as `xn--`, percent escapes decoded, userinfo stripped, port included; in full up to 253 characters, longer ones cut from the left) and an invisible-character note; a warning says a value may have been planted; the oldest value comes first and the newest is labelled „zuletzt angelegt“; the confirm names the differing fields of the kept value (address; groups and enabled clients with fingerprints, isolated) | – | `DuplicatesChooser.test.ts`, `duplicates.test.ts` |
| A planted duplicate with `schema: 3` puts everyone into `update-needed` | A newer value among several is row 4a; editors get the chooser and the newer value can't be kept | A single newer value is still row 4 | `app-state.test.ts`, `DuplicatesChooser.test.ts` |
| A planted duplicate with `revision` = `MAX_REVISION` (or one below) makes every choice fail or the next save fail | Only keepable values count for the raise; the error names the blocking value | A keepable planted value with `revision` = `MAX_REVISION` blocks every choice; it has to be deleted through the ChurchTools REST API (user guide) (#45) | `duplicates.test.ts` |
| Keeping a planted value takes over a stored `backendUrl` that a save would refuse (IDN or `%` in the host, invisible characters) | Such a value isn't keepable (the chooser says why, and the store refuses it too) | – | `duplicates.test.ts`, `DuplicatesChooser.test.ts` |
| The planted value is the only keepable one (the real value is unkeepable for its own reasons: a legacy IDN host, a newer schema after a downgrade, broken JSON) | The card and the confirm say so and advise deleting it; a banner says when no value can be kept; the user guide gives the REST `DELETE …/customdatavalues/<valueId>` with the needed right | No guarded delete button in the chooser (maintainer decision, availability only) | `DuplicatesChooser.test.ts` |
| A hostile `publicKey` (a `BEGIN` line without `END`, long whitespace runs, nested BIT STRINGs) hangs the tab through node-forge's PEM/ASN.1 parsing when the key is read (schema check, fingerprint): from `encryptionSettings`, or from a crafted backup file the operator opens (`readBackup` checks it with `EncryptionSettingsSchema`, the restore plan shows its fingerprint) | node-forge ≥ 1.4.4 (linear PEM scanner, BIT STRINGs decoded one level only) | Other parser bugs in forge; in the KV store the value can only be written by holders of `edit custom data` on `encryptionSettings` (normally only the operator; the setup and the restore write it); a backup file can come from anyone who can hand one to the operator | `forge-upgrade.test.ts` (whitespace-run ReDoS and a 5000-level nested BIT STRING, each through the schema check and the fingerprint, under 500 ms; version guard ≥ 1.4.4) |
| Someone with `create custom category` or `edit custom category` on the module (never granted by the rights table; ChurchTools admins have it) creates or renames a category to `settings`/`access`; both sides take the first category with that name | ChurchTools admins are trusted | The rights check doesn't warn about a category name that appears twice (#41) | – |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 8 | The extension has the user's full ChurchTools session: any script on the page, including a compromised dependency or another extension, can act as the user | It can't defend against the page it runs in; it keeps its dependencies few and audited | approved |
| 9 | Concurrent saves can still overwrite each other in the short window between the read and the write | The ChurchTools KV has no version or compare-and-set | approved |
| 10 | Settings editors are trusted for content: `backendUrl`, `texts` and the policy within the schema | The extension enforces the form, not the intent | approved |
| 11 | Not used: both sides read duplicates fail-closed | The fail-closed rule (rows above) leaves no risk to accept | withdrawn |
| 41 | Category names are trusted: both sides find `settings`, `access`, `passwordStore` by name, first match | Only whoever may create or rename categories (ChurchTools admins) can shadow one | approved |
| 45 | A keepable planted duplicate with `revision` = `MAX_REVISION` blocks resolving in the extension; it has to be deleted through the ChurchTools REST API (user guide) | Availability only; whoever can plant a value can stop the service anyway | approved |

## Extension: backend channel

The client for the backend (`src/backend/http.ts`, `api.ts`, `problems.ts`), the fake backend (`src/dev/fake-backend.ts`)
and the shared contract cases; extension spec 7.3, 8.2; backend spec 4.1–4.9.

### Assets

- The user's **ChurchTools password** (`primaryPwd`), sent in the body of `PUT`/`DELETE /v1/entries/{id}` whenever
  `requirePasswordForPasswordChange` is on (the default). Whoever receives it can log in to ChurchTools as that user,
  with every right they have.
- The backend token (15 minutes, bearer): sets or deletes the user's entry, and every entry for an admin.
- New secondary passwords (custom ones in the request, a generated one once in the response).
- The OAuth code, PKCE verifier and redirect URI sent to `POST /v1/auth/token`.

### Attackers

| Attacker | Can do |
| --- | --- |
| Settings editor (write on `settings`; normally the operator, and everyone who can grant that right or controls a group holding it) | Decide `backendUrl`, i.e. where every user's browser sends the items above |
| Network attacker | Only with a non-HTTPS `backendUrl` or a broken TLS setup |
| Operator of a server the backend URL points to (by mistake: typo, expired domain, old host) | Receive and answer every request |
| Script on the ChurchTools page | Read the token and the typed passwords anyway (#8) |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A settings editor points `backendUrl` to their own HTTPS server, which answers like the backend, and collects the ChurchTools passwords, new secondary passwords and tokens of every user who changes a password (a ChurchTools system admin among them gives full control) | Only the ChurchTools write right on `settings` (normally only the operator, wizard spec W2; the rights check warns about other writers, extension spec 16.4 rule 4). „Backend & Status“ warns when the address is changed; the backend logs every change (row "changed without the page"). The OAuth code is useless without the client secret | Accepted (#74); "mail all admins when `backendUrl` changes" is in `TODO.md` | `BackendView.test.ts` |
| A wrong or malicious backend answers with crafted Problem Details or success bodies to inject text, fake states or crash the app | A problem only with `application/problem+json` and a `#slug`; unknown members dropped; `violations` strings only; `retryAfter` finite and ≥ 0; success shapes checked per endpoint (`login`, `selfTest`, `putEntry`); anything else is `UnexpectedResponse`. `detail` and self-test messages are never shown to users, and to admins only as plain text (no `v-html` in `src/`) | The backend is trusted for content within the contract (#13) | `http.test.ts`, `problems.test.ts` |
| The bearer token goes to another host through a redirect, or ambient cookies go along | `redirect: 'error'` (a redirect is `BackendUnreachable`), `credentials: 'omit'`, `cache: 'no-store'` | Redirects are failures (#14) | `http.test.ts` |
| The token is sent with the login request | Login sends no `Authorization` header | – | `http.test.ts` |
| The client gets a non-HTTPS base URL or one with credentials and sends the token and passwords over it | `createBackendApi` refuses anything but `https:` without userinfo (`BackendConfigError`, which doesn't echo the URL), in every mode | – | `http.test.ts`, `dev-boundary.test.ts` |
| A token, password or `detail` ends up in an error message, the console or an error's `cause` | Errors carry slug and status only; fetch errors are rethrown without cause; programming-error problems log slug and status only | – | `http.test.ts` |
| A person id from an unvalidated source changes the request path (`/entries/1/../test`) | `personPath` accepts only positive safe integers before any request | – | `http.test.ts` |
| A hanging backend keeps a form busy forever | 15 s per request including the body | – | `http.test.ts` |
| "No password" is shown for any `404` (wrong URL, gone person), so a user sets a new one or an admin misreads the state | Only the slug `entry-not-found` is "none"; other `404`s reject | – | `http.test.ts` |
| A settings editor collects OAuth codes by pointing `backendUrl` elsewhere and exchanges them at ChurchTools | The backend's OAuth client is confidential: without the secret ChurchTools answers `400 invalid_request`, with a wrong one `401 invalid_client` (measured by the contract harness) | – | `backend.contract.test.ts` |
| A `backendUrl` change is written through „Backend & Status“ without the warning and danger dialog (Enter in the field, a second Save while the dialog is open, edits or a reload while it is open) | `useSettingsForm` `beforeSave`: what is asked about is a copy of what is written; a second save while asking is ignored; a reload during the question drops the save; Enter submits only a valid form; the save is revision-guarded. A stored trailing slash is no change (no false warning) | – | `useSettingsForm.test.ts` („beforeSave“), `BackendView.test.ts`, `backend-url-confirm.test.ts` |
| The backend address changes during a session (a typed address, one saved but not reloaded, a settings reload after `custom-password-not-allowed`, a reconnect in the setup wizard), and the old backend's token, a request or a ChurchTools password goes to the new address | No pre-save reachability check; the self-test uses the startup address only; `reloadSettings()` keeps `backendUrl`/`oauthClientId` from startup, and without settings at startup never adopts them from a later read; every backend client is built by `backendFor(auth)` with `auth.tokenFor(baseUrl)`, which gives the token only when `backendBase(baseUrl)` equals the configured base (none before `configure()`). After step 10 of a setup or reconnect, `releaseLogin(written)` puts the written `backendUrl` and `oauthClientId` into the app's settings at once (also when the wizard was left during the save), so the other pages of the tab talk to the new address | A `backendUrl` saved on „Backend & Status“ or in another tab takes effect only on the next page load; until then requests go to the old server, the church's own, which rejects them with `401` before reading the body | `BackendView.test.ts` („the address the app talks to“), `PasswordView.test.ts`, `auth.test.ts`, `services.test.ts`, `app.test.ts`, `SetupView.test.ts`, `DonePage.test.ts` |
| The address shown in the warning, the dialog or „Geprüft wird …“ is not the host the browser connects to, so an admin approves or overlooks a foreign server | A new or changed address is refused (`host-encoding`, field and store) when its host part has invisible or format characters (`\p{Cf}`), isn't printable ASCII, contains `%`, or differs from `URL.host` (case aside; `:443` allowed): this covers percent escapes, IDN look-alikes (enter the `xn--` form), fullwidth letters and dots, numeric or short IPv4 forms, non-canonical IPv6 and odd ports. Addresses are shown in `<bdi>`; a stored address the browser rewrites is read (backend parity) and shown with its real host (`connectedHost`) | Read-parity gap for stored addresses with bidi controls (#12) | `backend-url.test.ts`, `BackendView.test.ts` |
| `backendUrl` is changed without the page: directly in the KV store through the API by anyone with write on `settings`, or by a restore | No warning possible for a direct write (E15); the setup, reconnect and restore reuse the warning and dialog. `SettingsChangeLog` logs `The backend address changed from <old> to <new>.` at `notice` on the first load from ChurchTools after a change (within one settings-cache TTL, before any machine client can use the new value), state in the signed security store under its lock; a changed address also breaks every machine client (`aud` check) | Detection only after the fact; mailing all admins is in `TODO.md` | `SettingsChangeLogTest`, `AuditLogApiTest`, `BackupView.test.ts` |
| The self-test is run by a non-admin, or the write test runs unasked | Backend: `GET /v1/test` checks the token's admin claim before anything runs; only `write=1` exactly runs the write checks. Extension: offered only to logged-in admins; the write test only on its own button, and only to those who may edit `settings` (display only); renewal via `ensureFresh()` inside the click; names, messages and `detail` are plain text | Any admin can run the write test by calling the backend directly: it only creates, reads and deletes a test value under the reserved `personId` 0, never a real entry | `SelfCheckApiTest`, `BackendView.test.ts` |
| „Über“ links become an open redirect or allow tab-nabbing | Built only from the repository constant and a version matching `x.y.z` (else `main`); `target=_blank` with `rel="noopener noreferrer"` | – | `links.test.ts`, `AboutView.test.ts` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 74 | The settings editors (normally only the operator, a ChurchTools super admin) are trusted with `backendUrl`: whoever can change it (and whoever can grant that right or controls a group holding it) can make users' browsers send their ChurchTools password (when `requirePasswordForPasswordChange` is on), new secondary passwords and backend tokens to another server, so they must be as trustworthy as ChurchTools administrators. Normal users get no prompt (they can't judge it) | Extension spec E15; mitigated by the change warning on „Backend & Status“ and the backend's `notice` log line | approved |
| 12 | Read-parity gap for odd stored addresses: a stored `backendUrl` with bidi controls in the host passes PHP `parse_url` (machine clients keep working) but fails the browser URL parser, so the extension fails closed (no login, no requests) | New addresses with such characters can't be saved through the extension | approved |
| 13 | The backend is trusted for content within the contract: a malicious backend can lie about stored entries, rules or self-test results | The extension checks shapes only; see #78 for a backend host taken over | approved |
| 14 | Redirects are failures: a backend URL that redirects (`http` → `https`, a moved host) shows "unreachable" | The token and passwords are never re-sent elsewhere | approved |

## Extension: login, token and session

OAuth login with PKCE, the callback route and the backend token in the browser (`src/backend/pkce.ts`, `auth.ts`,
`src/app/useSession.ts`); extension spec E7, E8, 7.1, 7.2; backend spec 4.4, D4.

### Assets

- The backend token (HS256 bearer, 15 minutes, claims `sub`, `username`, `admin`) in memory and in
  `sessionStorage['cps-token']`, bound to the backend base and the person it came from.
- The login data of a running page login (`state`, PKCE verifier, return path, backend address) in
  `sessionStorage['cps-login']`; a popup login keeps `state` and verifier in memory only.
- The OAuth authorization code in the callback URL and in the popup's `postMessage`.
- The integrity of "who is logged in": the token must belong to the person whose ChurchTools session the page shows.
- The availability of the login for a whole parish (login loops count against the backend's per-address limit).

### Attackers

| Attacker | Can do |
| --- | --- |
| Foreign website the user visits | Open or link to the callback URL with any query and return path, open the extension in a window it controls, post messages to it |
| Next person at a shared computer (church office) | Use the same browser tab after the previous user logged out of ChurchTools |
| Script on the ChurchTools page | Read `sessionStorage` and the extension's memory (#8) |
| Wrong or misconfigured backend | Answer the login with tokens it then rejects |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| Login CSRF: a foreign site sends the user's tab to the callback with the attacker's code, so the user works in the attacker's account | Page login: `state` (256 bits, `getRandomValues`) must equal the stored one exactly; the stored login data is removed before any check (single use). Popup: only a message whose `source` is the popup, whose `origin` is our own and whose `state` is the in-memory one is taken | A bogus callback during a running page login aborts it (#17) | `auth.test.ts` |
| A foreign page opens the callback URL itself (popup state `p.…`) to receive a code through `postMessage` | The callback posts only with its own origin as target (never `*`) | – | `auth.test.ts` (`forwardPopupCallback`) |
| A foreign window or a replayed message hands the opener a code | `source`/`origin`/`state` checks; the listener is removed after the first match; a 5-minute deadline closes the popup and ignores later messages | – | `auth.test.ts` |
| Open redirect through the remembered return path or a crafted callback link | `safeReturnPath` on store and on read: only app-relative printable-ASCII paths, no `//`, backslashes, `%2F`/`%5C`, broken encoding, overlong paths or the callback itself (case-insensitive); `router.replace` stays inside the app | – | `auth.test.ts`, `app.test.ts` |
| The code leaks from the address bar, history or `Referer`, also after a failed callback | Startup copies the query and replaces the address with the bare `/auth/callback` before any ChurchTools read and before the popup forwards; the URL is replaced (not pushed) on every exit; a malformed popup state posts nothing; the callback fails closed if the login data can't be removed; errors carry no code, state, verifier or token and nothing is logged. A stolen code is useless without the client secret | The initial page load itself carries the code | `app.test.ts` (whoami sees `/auth/callback` only), `auth.test.ts` |
| A token issued by one backend is sent to another after `backendUrl` changes | The token record carries its backend base; `bound()` drops it on a mismatch; `tokenFor()` withholds it from any other base | – | `auth.test.ts` |
| **Shared tab:** user A logs out of ChurchTools, user B logs in in the same tab within 15 minutes and the extension reuses A's token (A's role and username; with `requirePasswordForPasswordChange` off, an admin A's token lets B change everyone's secondary password) | The stored token carries the person from its `sub`; `token()`/`info()`/`expiresInMs()` give nothing until `configure()` and `bindPerson(whoamiId)` ran; a token of another person is dropped; a popup renewal for another person is refused (`PersonMismatch`), the old token dropped and a page login started without resending; startup calls `configure()` and `bindPerson(whoami.id)` before any login decision and before `completePageLogin`; the backend's contract case checks `sub` = caller | Whether ChurchTools' logout clears `sessionStorage` is unchecked (not needed for the defence) | `auth.test.ts`, `useSession.test.ts`, `app.test.ts` (call order) |
| A backend that rejects its own fresh tokens (`invalid-token`, differing `JWT_SECRET` across instances) or answers `oauth-code-invalid` makes the page log in again and again; every loop counts against the per-address login limit (30/min) and locks out a parish NAT | `cps-login-done` records a completed page login; a token problem (or a renewal for another person) within 60 s doesn't log in again but sets `loginLoop` → `backend-error`; startup without a usable token and with a recent page login shows `backend-error` without redirecting; `oauth-code-invalid` retries once per 60 s per tab (`claimLoginRetry`, false when storage can't hold the marker); every other callback failure is `backend-error`; „Erneut anmelden“ is a click | – | `useSession.test.ts`, `app.test.ts` (60 s boundary), `auth.test.ts` |
| ChurchTools sends `Cross-Origin-Opener-Policy` on its OAuth pages, cutting the popup's opener | Fails closed: the opener sees the popup as closed → „Sitzung erneuern“; the callback without opener shows the error and posts nothing. ChurchTools sends no COOP/COEP/CORP on `/oauth/authorize` (measured) | – | `auth.test.ts` |
| A popup renewal or a retry runs twice at once and mixes states | Overlapping renewals share one promise; each popup uses a fresh state and verifier | – | `useSession.test.ts`, `renewal.spec.ts` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 15 | The backend token isn't revoked on ChurchTools logout; it stays valid until it expires (15 minutes) | No backend logout; emergency: rotate `JWT_SECRET`. Same-tab reuse is prevented (row above) | approved |
| 16 | Login data of an abandoned page login stays in `sessionStorage` until the next callback or the tab closes | The verifier is useless without a code and the client secret | approved |
| 17 | Any page that loads the callback with a bogus query during a running page login aborts that login | The login data is single-use; the user reloads, no access is gained | approved |
| 77 | vue-router keeps route paths (with query) and scroll offsets in `sessionStorage['vue-router:scroll']`, readable by a script on the ChurchTools page | That script could already read the page (#8); the value holds no secrets, and the wizard leak tests scan it for every secret (`views/settings/storage-spy.ts`; they run on memory history, so they see only what the wizard itself causes). Without a `scrollBehavior` the app leaves `history.scrollRestoration` alone and vue-router stores paths only if something else on the page sets it to `manual`; then a `pagehide` on the callback route (closing the renewal popup) can store the callback's `code` and `state`, which are single-use, already handed to the opener for the exchange, and useless without the verifier and the client secret. Adding a router `scrollBehavior` makes that the normal case, so it means looking at #77 again | approved |

## Extension: app state, startup and routing

The startup flow and app state (extension spec 3.2; `src/app/useAppState.ts`, `app-state.ts`), the routes (spec 4.1,
`src/router.ts`), the frame by role (`App.vue`, E3) and the state texts (`views/StateView.vue`).

### Assets

- The OAuth code and `state` in the callback URL while startup runs (see "Login, token and session").
- The decision which frame, navigation and pages are drawn (display only: the backend authorizes every request from
  its signed token, ChurchTools every KV write from its rights).
- Problem details of the backend (`detail`), shown to settings editors and admins only.

### Attackers

| Attacker | Can do |
| --- | --- |
| Foreign website the user visits | Link the user to any app path, including `/auth/callback` with any query |
| Logged-in plain user | Type any app path (`/manage`, `/settings/*`), edit `sessionStorage`, read the app's JavaScript |
| Wrong or misconfigured backend | Answer the login with errors, odd versions or `detail` texts containing markup |
| ChurchTools outage or rate limit | Make whoami, rights or KV reads fail or hang during startup |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A page or the admin frame renders before the state is known (flash of a role, of data or of the admin navigation) | `computeAppState` returns `loading` until startup ends, also while a page login leaves; the login error is set before `loading` ends; `App.vue` draws `RouterView` only when `showsRoute` allows it (`user`/`admin`, or settings pages for editors in `backend-error`) | – | `app.test.ts`, `app-state.test.ts` |
| A ChurchTools outage makes the app look "not set up" or grants a role without known rights | Any failed ChurchTools read is `backend-error`; unknown `view` without a recorded failure is `no-access` (fail closed); a login without a version or with a malformed one is `version-mismatch`, never a role | – | `app-state.test.ts` (precedence pairs) |
| A plain user sets `admin: true` in `cps-token` or opens `/manage` to get the admin frame | Display only (`Session.admin`, reset when backend or person change); the backend checks the signed `admin` claim on every request (backend spec 4.3). Routes carry `meta.requires` (`admin`: `/manage`, `/manage/:personId`, `/settings/backup`, `/settings/setup`; `editor`: the other settings pages); `routeView` draws the missing-rights banner instead of the page, also in `backend-error`; every page checks its own rights and loads nothing without them | The frame follows the stored flag without a round-trip (#25) | `app.test.ts`, `app-state.test.ts`, `router.test.ts` |
| Startup uses the previous person's token or decides on a login before the person is known | `configure()` + `bindPerson(whoami.id)` before any login decision and before `completePageLogin`; no `Auth` call before ChurchTools and the settings are read | – | `app.test.ts` (call order) |
| A backend `detail`, version or problem text injects markup or script | Rendered with `{{ }}` only (no `v-html` in `src/`); `detail` only for settings editors and admins; problem slugs map to a fixed key table; minutes clamped 1..60 | – | `app.test.ts` (`<b>` shown as text), `problem-coverage.test.ts` |
| The code of a page login started against backend A is exchanged after `settings.backendUrl` changed to B | `completePageLogin` throws `LoginStateError` before the exchange when the stored backend base differs from the configured one; the token is dropped by `bound()` anyway | Without `configure()` it uses the stored backend; the app always configures first, so this path is unused | `auth.test.ts`, `app.test.ts` |
| Once a migration's folder (`src/migrations/<version>/`) is deleted, an outdated installation looks "not set up" and the setup wizard (or a login with the old `backendUrl`) runs over the old data | The detection (`isOutdatedLayout`, `model/layout.ts`) and the stripping of `RETIRED_KEYS` stay in the core; `computeAppState` puts row 3 (`outdated-installation`) before `newer schema`, duplicates and `setup-needed`, and startup configures no login in it; `App.vue` opens the setup wizard only in `setup-needed`; without the migration's hooks `StateView` shows the fixed notice with no link or button, for the operator too. Only marked hook lines (`migration v0.0.0 hook`) and the allowlisted hook files may name the folder, so deleting it can't leave a branch that routes the state elsewhere | The installation can't be used until the last version with the migration is installed (intended) | `app-state.test.ts` („an old layout beats a missing backendUrl“), `StateView.test.ts` („outdated-installation (core fallback)“), `migrations/v0.0.0/app.test.ts` (row 3 while the folder exists, no login), `guards/migration-hooks.test.ts` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 25 | Frame and navigation follow the stored token's `admin` flag without a backend round-trip at startup; a user who edits it sees the admin frame with empty pages | The backend refuses every admin request | approved |
| 26 | Settings editors get the settings pages in `backend-error` (spec 3.1.2) | So a broken backend can be fixed; the pages use ChurchTools KV under ChurchTools' own rights | approved |

## Password policy and secondary passwords

The policy (backend `PasswordPolicy`, backend spec 5.1), its client mirror (`src/password/rules.ts`), the password flow
(`src/password/flow.ts`, „Mein Passwort“, extension spec 4.2), the shared fixture
`shared/password-policy-cases.json` and the fake backend. The backend enforces; the extension gives feedback.

### Assets

- The secondary passwords: used for WiFi/RADIUS (ct-radius decrypts them with its private key), so whoever knows or
  guesses one gets network access as that person.
- The character-set contract with ct-radius (spec 5.1 rule 1): a password the backend stores but ct-radius rejects
  locks the person out; a character ct-radius mishandles could break its parsing or configuration.
- The person's ChurchTools password, typed in the same form (`primaryPwd`) when `requirePasswordForPasswordChange` is on.
- A generated password while it's on screen (the result state, the copy button, the clipboard).

### Attackers

| Attacker | Can do |
| --- | --- |
| Logged-in user | Bypass the extension and send any `secondaryPwd` straight to `PUT /v1/entries/{own}` |
| Developer or maintainer changing one side only | Change the symbol set, the length rule or the order of codes in the backend or the extension |
| Someone in WiFi range or on the RADIUS path | Try passwords online, or capture an exchange to crack offline (depends on ct-radius' EAP method) |
| Person at the user's screen, clipboard manager or clipboard-reading app | See or read a generated password after it's shown or copied |
| Browser password manager | Offer to save or update credentials from the form |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A user skips the extension's checks and stores a password that breaks the policy (too short, forbidden characters, over 128 bytes so encryption fails) | The backend checks every `secondaryPwd` itself (spec 4.6 step 3, 5.1), length first, so huge input costs nothing; the request body has a size limit (4.1); the client check is feedback only | – | `PasswordPolicyTest`, `InputApiTest`, `JsonBodyTest` |
| Client/server drift: the mirror accepts what the backend rejects, or rejects what it accepts | Both sides run the same cases from `shared/password-policy-cases.json` (all 128 ASCII characters, length boundaries at 12/14/20/64/128/129 bytes, UTF-8 byte counting, the code order); the fake backend uses `checkPassword`; both sides also test every ASCII/byte value against their own literal set | – | `PasswordPolicyTest::testSharedCases`, `rules.test.ts` |
| The backend's allowed set is widened (`#`, `'`, a space) without changing ct-radius, so stored passwords fail at RADIUS or reach ct-radius mishandled | Spec 5.1 rule 1 names the set a contract with ct-radius; the literal is pinned on both sides of this repo | ct-radius runs a copy of the shared fixture; a stale copy after a change here (#19; `TODO.md`) | `PasswordPolicyTest`, `rules.test.ts` |
| Unicode tricks (normalization forms, look-alike Cyrillic letters, zero-width or no-break spaces, lone surrogates, NUL) make the two sides count or classify differently | Only ASCII is allowed, so normalization never matters; length counts UTF-8 bytes on both sides; zero-width space, NBSP, Cyrillic `а`, emoji and NUL are in the fixture; a lone surrogate is `invalid-character` on the client and invalid JSON for PHP; nothing is trimmed | – | `PasswordPolicyTest::testSharedCases`, `rules.test.ts` |
| A user picks a weak custom password that passes the policy (`Password2024!`) and it's guessed or cracked from a captured WiFi exchange | Minimum 12 characters (configurable up to 64) with three classes; generation is the default; admins can switch `allowCustomPassword` off | No blocklist or strength estimate (#18); online guessing at RADIUS is ct-radius' concern | `PasswordPolicyTest` |
| A user reuses their **ChurchTools password** as the secondary password, so ct-radius (and anyone who can decrypt `passwordStore`) holds it in plaintext | Not prevented | Open feature decision for the maintainer (`TODO.md`): reject equal `primaryPwd` and `secondaryPwd` in the backend, warn in the extension | – |
| A generated password lingers: in flow state after the user leaves, in storage, the address or the console, or in a browser password manager under the wrong site | The plaintext lives only in `PasswordFlow` refs, dropped on „Fertig“, „Abbrechen“, after saving and on unmount; a generated password that arrives after the unmount is not kept; nothing reaches storage, the address or the console; `autocomplete="new-password"` on the secondary-password fields, `current-password` on the ChurchTools-password field, `off` on the read-only result field | The clipboard can't be cleared reliably (#20) | `PasswordView.test.ts` |
| The custom form (a `current-password` and a `new-password` field) looks like a change-password form, so a password manager offers to update the saved ChurchTools login with the secondary password | Autocomplete attributes as above (verified in Chromium); the user can decline the prompt | The real password-manager prompt is on the manual check list (`extension/docs/development.md`, „Manual checks on the test instance“), not automated; accepting breaks ChurchTools autofill and stores the WiFi password under the ChurchTools origin | `PasswordView.test.ts`, `password.spec.ts` |
| The one-click „generate now“ path (no custom passwords, no primary password required) lets someone at an unlocked screen replace the user's secondary password without confirmation | By design (spec 4.2); only possible with `requirePasswordForPasswordChange` switched off by an admin; it locks the user out rather than revealing the old password | The new one is shown to whoever is at the screen (#21) | `PasswordView.test.ts` |
| Shoulder surfing: the generated password is shown in clear; while typing a custom password the list of disallowed characters could echo parts of it | Generated passwords are shown once, to be noted (the eye hides them); in the masked custom field disallowed characters are named by kind only (space, control, non-ASCII, other symbol), actual characters only while revealed | Shown in clear by default (#22) | `PasswordView.test.ts` |
| A write lands after the person left the form, or its answer is lost (timeout, 502): the stored password changed but nobody saw the new one, and the page shows a stale status | Every write bumps a per-person change counter and every mounted entry of that person re-reads its status; a timeout or off-contract answer after sending says the outcome is unknown; „Abbrechen“ is disabled while a request runs | The person sets a new one (#24) | `PasswordView.test.ts`, `usePasswordEntry.test.ts` |
| „Mein Passwort“ acts for a person taken from the address, or for someone else after a ChurchTools login change | `personId` only from startup's whoami (`app.personId`), never a route param; nothing is requested unless the state is `user`/`admin` with a known person; the backend authorizes from the signed `sub`; a renewal for another person is `PersonMismatch` → page login | – | `PasswordView.test.ts` („checks its own rights“), `useSession.test.ts` |
| The typed ChurchTools password stays in memory while the form is open | Kept after a failed attempt, an unknown outcome or a pending „Sitzung erneuern“, so it needn't be typed again; dropped on „Abbrechen“, success and leaving the page | A script on the page can read it (#8, #23) | `PasswordView.test.ts` |
| A settings editor stores a hostile `publicKey` (deeply nested DER, a huge modulus) in `encryptionSettings`, so the backend runs out of memory or time each time it reads the key (the extension's counterpart is in "Extension: ChurchTools layer and KV store") | `RsaPublicKey` checks the PEM type first and turns every parser exception into `misconfigured`; phpseclib (3.0.60 or newer) limits the nesting depth and refuses moduli above 16384 bits. An older phpseclib exhausts PHP's memory on a 43 KB nested key, which no `catch` sees | An unusable key still blocks setting passwords until it is repaired; a settings editor can do that anyway | `RsaPublicKeyTest` (garbage, wrong type, size and exponent, deeply nested DER, 32768-bit modulus) |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 18 | No blocklist or strength meter for custom secondary passwords; a common pattern passes | Churches that need more switch `allowCustomPassword` off (generated passwords: about 6.2 bits per character, 74+ bits at 12 characters) | approved |
| 19 | The ct-radius character-set contract rests on a copied fixture: ct-radius (branch `feature/backend-cleanup`, not yet released or merged to its `main`) runs a copy of `shared/password-policy-cases.json` in `typescript/tests/parity/passwordPolicy.test.ts`, with source path and sha256 recorded in `tests/parity/SOURCES.json`. A copy, not a live read: after a change here ct-radius tests the old cases until someone copies the file again | A change of the fixture needs a manual re-copy in ct-radius (`TODO.md`); a stale copy is caught only if someone compares the hash | approved |
| 20 | A copied generated password stays in the system clipboard (and clipboard managers) after „Fertig“ | The extension can't clear it reliably | approved |
| 21 | Switching off `requirePasswordForPasswordChange` lets anyone at an unlocked, logged-in screen replace the user's secondary password in one click and see the new one | An admin's explicit choice | approved |
| 22 | The generated password is shown in clear by default (the eye hides it) | It is meant to be noted once | approved |
| 23 | The typed ChurchTools password stays in memory while the form is open, also after a failed attempt or an unknown outcome | So the person needn't type it again; a script on the page can read it anyway (#8) | approved |
| 24 | A write that lands after the person left the page replaces the secondary password without anyone seeing the new one | The status is re-read; the person generates another | approved |

## Extension: „Passwörter verwalten“ (an admin acting for another person)

Extension spec 4.3: `src/views/ManageView.vue`, `src/admin/manage.ts` (`searchUsers`, `parsePersonId`), the
`forName`/`hasEntry` part of `src/password/PasswordFlow.vue`, the route `/manage/:personId?` (`requires: 'admin'`).

### Assets

- Every other person's secondary password: an admin can replace it (and receives a generated one in clear) or delete
  it. Replacing it locks the person out until they get the new one; whoever learns it can log in as them.
- The admin's own ChurchTools password, typed in the flow or the delete dialog when `requirePasswordForPasswordChange`
  is on (backend spec 4.6/4.7: always the caller's own).
- The member list of the users group (names and person IDs), read with the admin's ChurchTools session.

### Attackers

| Attacker | Can do |
| --- | --- |
| Foreign website or mail | Send the admin a link to `/manage/<any id>` or `/manage/<garbage>` |
| Plain user | Open `/manage` directly, edit the stored token's `admin` flag, call the backend with any person ID |
| Person with a crafted ChurchTools name | Put markup, bidi controls or vue-i18n message syntax (`{x}`, `@:`, `\|`) into their name or title |
| Admin in a hurry | Pick the wrong person, answer a stale dialog, double-click, navigate while a dialog is open |
| Admin (malicious) or holder of a stolen admin token (15 min) | Everything the backend allows the `admin` claim; not defensible in the UI |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A plain user opens `/manage` or fakes the admin flag to act for others | The route is `requires: 'admin'`; the page loads nothing (no `access`, no members, no entry) unless the state is `admin`. The real check is the backend's: another person's entry only with the signed `admin` claim (4.3); the primary password checked is the caller's and counts against the caller (4.6, 6.3); existence check before PUT (D7) | The users-group restriction is a UI convenience (#27) | `ManageView.test.ts` („the page checks its own right“, „a plain user loads nothing“), `AuthorizationApiTest`, `PrimaryPasswordApiTest` |
| A crafted link `/manage/<id>` makes the page act on someone outside the users group or on a malformed ID | `parsePersonId` accepts only plain decimal positive safe integers; the person must be in the loaded member list, else a notice and no request; a link only selects, every change needs a click and, for others with an entry and for deleting, a confirm dialog. ChurchTools sends `X-Frame-Options: SAMEORIGIN` (clickjacking) | The ID lands in the browser history (#30) | `manage.test.ts`, `ManageView.test.ts` |
| A confirm dialog fails open (replace or delete without a yes) | Only `confirmed: true` proceeds; Escape, backdrop and „Abbrechen“ give `false`; an unanswered dialog never resolves. The replace question is asked unless the status was known to be `none` when the flow opened, and once a status read becomes `loading`/`error`/`set` it stays asked. Delete is a danger dialog with focus on „Abbrechen“ | Replace without a question after a concurrent change (#28) | `ManageView.test.ts` |
| A stale dialog (opened for person A) is answered after switching to person B | The flow is keyed by person and unmounts on a switch, so its `alive` guard drops the send; the delete re-checks `alive` and that the selected person is the one named in the dialog | The stale dialog stays visible but sends nothing | `ManageView.test.ts` |
| A double click sends two changes or opens two dialogs | `pending` set synchronously before the first `await` on both buttons; `busy` in the flow | – | `ManageView.test.ts` |
| Plaintext of person A survives a switch to person B | Picker hidden while the flow is open; a switch via the address closes the flow; the flow clears typed and generated values on unmount and drops a generated password that arrives later | – | `ManageView.test.ts` („switching to another person … drops what was typed“) |
| The admin's ChurchTools password in the delete dialog persists | Kept only in the dialog's ref, cleared on confirm, cancel, close and unmount; `autocomplete="current-password"`; sent only in the DELETE body via `backendFor` | – | `ManageView.test.ts` |
| A ChurchTools name injects markup or message syntax into the banner or dialogs | Names are passed only as named parameters, `{{ }}` or an `I18nT` slot, never as part of a message; no `v-html` | – | `ManageView.test.ts` („ChurchTools names are plain text“) |
| A ChurchTools name with bidi controls (U+202E …) reorders the text around it, so an admin misreads whom they act on | Names in `<bdi>` in the picker (name and detail), the selected card and the „für …“ banner; the replace and delete sentences wrap the name with `isolate()` (`src/ui/text.ts`), which replaces U+202A–202E and U+2066–2069 inside the text with U+FFFD before wrapping in U+2068/U+2069 (also for ManageView, AccessView, DuplicatesChooser); no name reaches a live region or aria label; avatar initials skip `\p{Cf}`; „ID {id}“ is shown separately | – | `ManageView.test.ts`, `AccessView.test.ts` |
| Backend `detail` leaks internals to the wrong reader | `detail` only for admins/settings editors, as plain text under „Details“ | – | `ManageView.test.ts` |
| The admin picks the wrong one of two members with the same name | „ID {id}“ under every name in the picker, on the card and in both dialogs (`ConfirmDialog` `subject: {name, detail}`, plain text); the dialog's person is the one acted on; the search matches a digit word against the ID only within the users-group list | The member list is read once per visit (#29) | `ManageView.test.ts`, `manage.test.ts` |
| An admin's change of someone else's password can't be attributed afterwards | The backend logs actor and target (see "Backend: authentication, admin role and audit log") | – | `LoggingApiTest` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 27 | The users-group restriction is a UI convenience: the `admin` claim (or a stolen admin token) can set or delete the entry of **any** existing ChurchTools person, and read it. Reading gives only whether the entry exists and its ciphertext, which the admin can't decrypt without the private key. The gain is setting it: the admin chooses or sees the new secondary password and can log into WiFi as that person; deleting it locks the person out | By design an admin may read, set and delete any entry (backend spec, „Admin user“ and D9); whoever controls the admin group's membership holds that role and is trusted with it (extension spec 16.1 rule 4); whether consumers such as ct-radius check the users group is their contract | approved |
| 28 | Replace without a question after a concurrent change: if the status was `none` when the flow opened and someone sets a password meanwhile, the admin's write replaces it without the dialog | The backend has no conditional write | approved |
| 29 | The member list is read once per visit; a person removed from the users group stays selectable until the page is opened again | The backend would accept the change anyway (#27) | approved |
| 30 | The target's person ID ends up in the browser history (`/manage/<id>`) | IDs only, no names | approved |

## Extension: settings overview, „Passwortregeln“ and „Texte“

Extension spec 4.4–4.6: `src/admin/useSettingsForm.ts`, `src/views/settings/{SettingsView,SettingsFormPage,RulesView,
TextsView}.vue`, the `repair {kept, broken}` part of invalid `settings` reads (`src/store/repository.ts`), the routes
`/settings`, `/settings/rules`, `/settings/texts` (`requires: 'editor'`).

### Assets

- The password policy every user's flow and the backend follow (`requirePasswordForPasswordChange`,
  `allowCustomPassword`, `passwordLength`).
- `backendUrl` and `oauthClientId` in the same stored value: these pages must carry them through unchanged (E15).
- `texts`: shown to every user on „Mein Passwort“.
- Unknown and old-layout data in `settings` that a save might drop, and the conflict detection (`revision`).
- The self-test result (`GET /v1/test`, admin only) and the admin token it is sent with.

### Attackers

| Attacker | Can do |
| --- | --- |
| Plain user | Open `/settings/*` directly, fake the stored token's `admin` flag |
| Settings editor of `settings` | Everything ChurchTools allows on the category: any JSON through the API, bypassing these pages |
| Two editors at once (or one in two tabs) | Save stale copies over each other |
| Someone who stores a broken value (bug, manual edit, partial old tool) | Make `settings` `invalid` mid-visit, with or without a usable `revision` |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A plain user or a forged admin flag opens the rules or texts page to change the policy | Route `requires: 'editor'`; each page reads nothing unless `settingsEditor.settings` (from the ChurchTools rights at startup) or `settingsReader` (admins, read-only: a disabled `<fieldset>`, no save, repair or choice between values); the real gate is ChurchTools' `edit custom data` on every KV write. A forged flag shows the read-only pages: `settings`, which every user can read anyway (U2), an `access` read ChurchTools refuses and a self-test the backend refuses | – | `RulesView.test.ts`, `TextsView.test.ts` („neither admin nor editor … nothing read“, „sees the stored … nothing to change“), `SettingsView.test.ts` |
| In `backend-error` a plain user is taken for an admin and sees the settings pages or the backend's `detail` | Without a login answer `view custom data` on `access` decides, read from ChurchTools at startup: the admin group has it (A2), as do the operator (O1) and the service user (S2); the users group doesn't. Rights that can't be read count as none; once the login works, only its answer counts. Display only: ChurchTools checks every KV read, and `detail` is part of the answer the person's own browser got | Someone given that right by hand counts as an admin for this display only; they can read `access` in ChurchTools anyway | `app-state.test.ts` („settingsReaderIn“), `app.test.ts` („in backend-error …“) |
| Saving rules or texts changes, drops or reverts `backendUrl`/`oauthClientId` | Both pages save the whole value of their own fresh read, so the two fields go back exactly as stored (only the trailing-slash normalization both sides apply); a change in between bumps `revision` and is a conflict; `reloadSettings()` after a save keeps the startup address | – | `RulesView.test.ts`, `TextsView.test.ts` (keep backendUrl/oauthClientId and unknown fields) |
| The repair of an invalid stored value invents, drops or weakens something | Repair only for `schema` 2 with an integer `revision`, only on „Passwortregeln“, only as an explicit save the editor sees first; refused when `backendUrl` or `oauthClientId` is present but invalid; valid fields kept, missing or broken rules get `true`/`false`/16 (a stored length above 64 → 64); unknown fields survive; old-layout values get no repair | Repair is reachable only when `settings` break during a visit (#31) | `repository.test.ts` („invalid reads say what a repair keeps“), `settings-repair.test.ts` |
| A stale copy overwrites a newer value | `revision` compared right before writing; on a mismatch nothing is written and the page says so. `revision` must be a safe integer 0..`MAX_SAFE_INTEGER`−1; one outside reads `invalid` without a revision and every save is refused (`InvalidValueError`); a non-integer stored revision counts as 0, and such a read is `invalid` without a form | Race without revision change (#9) | `repository.test.ts` (−1, 2^53−1, 2^60, top usable value), `RulesView.test.ts`, `TextsView.test.ts` |
| A save silently removes data the editor never saw (invalid `texts`, retired fields) | Read issues are listed in a banner before any save; retired fields are removed by design (KV section) | – | `RulesView.test.ts` („shows dropped parts … before saving“) |
| Custom texts inject markup, vue-i18n syntax or bidi controls into every user's page, or phishing wording („type your ChurchTools password here“) | Bound as input values and shown with `{{ }}` only, never through `$t`, no `v-html`; title ≤ 60 and intro ≤ 300 checked in the page and by the store schema; bidi embedding/override/isolate controls (U+202A–202E, U+2066–2069) refused at the field and by the schema (stored ones drop `texts` with an issue); a text of only whitespace and format characters counts as empty, so the default shows (`isBlankText`) | Phishing wording: settings editors are trusted for content (#10) | `TextsView.test.ts` („custom texts are plain text …“), `custom-texts.test.ts`, `PasswordView.test.ts` |
| The self-test sends the admin token to another host, or its messages leak details | Sent through `services.backend(url)`, which attaches the token only to the configured backend (`tokenFor`), with `write` explicitly false; shown as counts only; not run for non-admins | – | `SettingsView.test.ts` („never the messages“) |
| Admins revisiting the overview make the backend's self-test run again and again, using ChurchTools rate limits shared with ct-radius and the cleanup | A successful result is kept in app state for 5 minutes per backend address (failures aren't cached); admin only, read-only | The pill may lag a fresh problem by up to 5 minutes (display only) | `SettingsView.test.ts` |
| Unsaved changes are lost, or a half-edited policy is left behind unnoticed | Leave guard (router confirm and `beforeunload`) while dirty; nothing is written before Save | – | `useSettingsForm.test.ts` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 31 | Repair is reachable only when `settings` break during a visit; with a broken value at startup the app is `setup-needed` | Only the setup wizard or a manual fix helps then | approved |

## Extension: „Zugriff“ and machine clients

Extension spec 4.7: `src/views/settings/{AccessView,ClientFormView}.vue`, `src/admin/machine-clients.ts`, the
`unusable` list and `saveAccess(…, dropUnusable)` of `src/store/repository.ts`. The backend's `AccessParser` decides
what is enabled; the shared reading rules are in "ChurchTools layer and KV store".

### Assets

- The set of machine clients the backend enables with `entries:read`: each one can read every secondary password.
- The match between what admins see on „Zugriff“ and what the backend enables (no hidden or look-alike reader).
- The ChurchTools person ID in `createdBy`, readable by the admin group and the service user.

### Attackers

| Attacker | Can do |
| --- | --- |
| Someone with write on `access` who is about to leave (or a compromised account) | Store any JSON in `access` through the API, bypassing the form; wants a reader that survives their removal |
| Remaining admin | Acts on what „Zugriff“ shows; can be misled by look-alike entries |
| Settings editor without write on `access` | Open the pages directly |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A new client gets read access the editor didn't intend | `permissions: []` for a new client until the toggle is on; the toggle writes only `entries:read`; unknown permissions are dropped on read with an issue and grant nothing in the backend | – | `ClientFormView.test.ts`, `AccessParserTest` |
| Two clients share a key (also base64 vs base64url), or a new client takes the id or key of a stored entry the backend disables | Keys compared as bytes on the spot and over the whole list (`validateClients`, same rules as `AccessParser`); the store refuses a collision with a preserved unusable entry (`InvalidValueError`) | – | `machine-clients.test.ts`, `ClientFormView.test.ts` |
| A removal drops another entry than the one confirmed (stale index, concurrent save) | A client is removed by id with the read's revision; an unusable entry by index **and** raw id, and the store refuses if either changed (`ConflictError`) | Race without revision change (#9) | `repository.test.ts`, `AccessView.test.ts` |
| A stored `id`, `name`, `createdAt` or group id reaches markup or a link | Plain-text interpolation only; the group link is built from the ChurchTools base URL and a positive integer group id (`groupPageUrl`); client, creator and group names in `<bdi>`, dialog strings isolated; bidi controls refused in new or changed names (form and store), stored ones kept (backend parity); raw ids of unusable entries isolated and cut to 40, a disabled entry's name cut to 60, its `createdAt` shown as a date only if it is a real calendar date, else isolated and cut to 60 | – | `AccessView.test.ts`, `ClientFormView.test.ts` |
| A departing admin makes `access` invalid in a part the backend ignores (`groups.service.createdBySetup: "x"`) and plants a reader: the backend enables it, but „Zugriff“ would show only the invalid banner | `ok` and `invalid` reads carry `clientEntries` (every stored entry: raw value, reasons, parsed client if enabled); „Zugriff“ lists the active ones also on an invalid value and says the backend still uses them; `removeClients(revision, refs)` removes entries from any value with a usable revision (a non-integer stored one counts as 0, an out-of-range integer is refused), changes only `machineClients` and `revision`, and refuses on a revision, index, raw-id or entry-JSON mismatch and on fractional or out-of-range indices | – | `repository.test.ts`, `AccessView.test.ts` |
| A departing admin adds a second entry with the id of a legitimate client (own key, `entries:read`): both are disabled, and the remaining admin removes the legitimate one, enabling the planted reader | Every row (active and disabled) shows name, permission, `createdAt`/`createdBy` and a fingerprint per key (first 16 characters, 96 bits, of base64url(SHA-256(key bytes)); display only, equality is checked on the bytes); the confirm names every entry the removal would enable (`newlyEnabled`) and, for a duplicate id, suggests removing all | – | `AccessView.test.ts`, `fingerprint.test.ts`, `machine-clients.test.ts` |
| A settings editor without write on `access` opens „Zugriff“ or the client form | Nothing is read unless `settingsEditor.access` or, on „Zugriff“ only, `settingsReader` (admins read `access`, A2); ChurchTools enforces `edit custom data` on every KV write | – | `AccessView.test.ts`, `ClientFormView.test.ts` |
| „Zugriff“ pages through every member of the users and admin groups to count the active ones on every visit (`CtApi.group()` in ct-utils, `activeMembers`) | Admin-only page with the admin's own ChurchTools session; ChurchTools rate limits apply to that admin | Availability only (#47) | – |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 32 | Not used: key fingerprints use node-forge's SHA-256 (`forge.md.sha256`), no self-written hash | Tested against `node:crypto` at the padding boundaries, on all byte values, a subarray view and 200 000 bytes, plus the shared vectors; display only, no security decision depends on it | withdrawn |
| 33 | `createdBy` keeps the creator's person ID as long as the client exists | An audit note visible to the admin group and the service user only; removing the client removes it | approved |
| 34 | Whoever writes `access` is trusted to manage machine clients and can add a reader that survives their own removal. Normally only the operator writes `access` (wizard spec W2; admins only read it), plus anyone the church grants the right to by hand (the rights check warns, 16.4 rule 4) | The extension makes every enabled client visible and removable; detection relies on admins reviewing „Zugriff“ and on the backend's `notice` lines for every change of the enabled clients | approved |
| 47 | „Zugriff“ reads every member of the users and admin groups to show their active counts (one paged read per group and visit) | Availability only, admin session | approved |

## Setup, migration, backup and restore

[`docs/specs/wizard-spec.md`](specs/wizard-spec.md); backend side: backend spec 4.10 and D6. The setup wizard,
reconnecting the backend, the migration from the old CtPassStore, and backup and restore.

### Assets

- The private RSA key and its password: they decrypt every secondary password.
- `credentials.php` of a freshly uploaded backend, and while the setup runs the OAuth secret, the service-user password
  and the `CLEANUP_TOKEN`.
- The rights model: who is admin, settings editor or operator, and who may read or write which category.
- `backendUrl`: it decides where users' passwords are sent (E15).
- The backup file, and the existing data during a restore.

### Attackers

| Attacker | Can do |
| --- | --- |
| Anonymous internet user | Call `/v1/setup` on a freshly uploaded backend before the operator does; run a fake ChurchTools |
| Extension admin (admin group) | Use the extension with admin rights; may know the backend address |
| Someone with write on `settings` or `access` (a right the church granted by hand) | Plant values the wizard reads (a service user, flags, a value in the layout of v0.1.0) |
| ChurchTools user who isn't an operator | Open `/settings/setup` or `/settings/backup` directly |
| Holder of a backup file or of the key download | Read their contents |
| Someone who can modify or swap a stored backup file | Hand the operator a crafted or other-instance file to restore |
| Malicious script on the ChurchTools origin (another extension) | Run in the same origin while a wizard is open |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A stranger configures the backend before the operator | The pre-check reports `409`; the binding check compares `instanceUrl` and `oauthClientId` and needs one successful OAuth login; `backendUrl` is written only after it (wizard spec 5, steps 8–10) | Setup mode is open to the first caller (#53) | `SetupView.test.ts`, `SetupApiTest`, `setup.spec.ts` |
| A stranger configures the operator's freshly uploaded backend against a **fake ChurchTools** they run, so only the binding login decides; the fake instance could mint a token for the operator's ID with `admin: true` | `credentials.php` gets `CT_API_URL = Origin/api`, and the only allowed CORS origin is derived from it, so a backend bound to another instance never allows the real instance's origin and the binding login's preflight fails; the wizard never passes step 9. The equality holds by construction (there is no `CORS` key; a leftover one is ignored) | – | `CorsMiddlewareTest`, `HttpHeadersApiTest` (HT-11), `FileInstallerTest` (the written `CT_API_URL` yields exactly the `Origin` as `instanceOrigin()`, also with a port) |
| `credentials.php` disappears on a live installation (an upload tool's sync, a deploy without `config/`, a hosting restore): the backend reopens setup mode while `backendUrl` still points to it | A stranger without the real service user passes no setup (the write-rights check on `passwordStore` needs rights only the service user holds); a backend set up for another instance gets that instance's CORS origin (outage, no data flow). Detection: the `Backend set up for <origin> from <ip>` log line and failed logins; the operations guide names it | – | `SetupApiTest`, `ServiceUserWriteRightsCheckTest` |
| The operator types the address of a hostile server (typo, look-alike, compromised host) that answers like a backend in setup mode and passes the binding check; it receives the service-user password, the OAuth secret and the operator's OAuth code with verifier, then becomes `backendUrl` | Steps 8–10 of setup and reconnect show the typed host (`URL.host`, IDN as `xn--`) before anything is sent there; https only and `newBackendUrlProblem` | Operator-held E15 trust (#64) | `SetupView.test.ts` |
| After a failed binding check (someone else's backend), a later login or token renewal sends the operator's OAuth code or token to that backend | When the binding check fails, the operator starts over, or the wizard is left before step 10, the wizard drops its token and gives `Auth` back the startup configuration (or none on a fresh instance) | A closed tab leaves the client and the password the stranger received (#63) | `SetupView.test.ts` („starting over …“, „closing the wizard before step 10 …“, reconnect „leaving the wizard …“) |
| The backend URL entered in the wizard points to an internal target, or setup calls go through a proxy that resolves the name again (DNS rebinding around the public-IP check) | https only and `newBackendUrlProblem` in the extension; the backend's SSRF guards (backend spec 4.10 rules 5, 6): `isPublic` with `FILTER_FLAG_GLOBAL_RANGE`, NAT64 (`64:ff9b::/32`) and 6to4 refused; pinned calls (`CURLOPT_RESOLVE`) set `RequestOptions::PROXY => ''` and `CURLOPT_NOPROXY => '*'`, no decompression, 1 MiB limit; TLS verification against the typed host name; `composer.json` requires `ext-curl` (as the setup pre-check `PhpRuntimeCheck` does), because Guzzle's stream-handler fallback would ignore the cURL pin options | `InstanceAddress` refuses hosts of digits and dots, but accepts an IPv4 address with a hexadecimal part (`0x7f000001`, `0x7f.1`); cURL reads it as an IPv4 address and connects there, past the pin. It passes the DNS check only on a host whose resolver has a search domain with a wildcard record; TLS verification then fails before any HTTP is sent, so a caller of the setup mode can only probe internal ports blindly (`InstanceAddressTest` has no such case). The real-transport tests need `pcntl` and `posix`: without them they are skipped locally but fail when `CI` is set (`ForkRequirement`; `backend.yml` and `backend-release.yml` install both), so only a local run without the extensions leaves them unproven | `InstanceAddressTest`, `SetupApiTest` (`PinnedClientAssertions` on the production factories of `Kernel::installer`), `GuzzleServiceTokenFetcherTest`, `GuzzleChurchToolsClientTest` (CC-22: pin, 1 MiB cap and ignored proxy environment over the real cURL transport), `ComposerRequirementsTest` (DP-08) |
| Anyone calls `GET /v1/setup` (probe files and a hard link in `config/` and the cache folder) and `POST /v1/setup` (up to about eight outgoing calls with 5 s timeouts and 1 MiB bodies to a host of the caller's choice) in setup mode, without a rate limit | Setup mode is short-lived and open to the first caller anyway; outgoing calls are limited as in the row above | No rate limit (#53) | `SetupApiTest`, `PrechecksTest` |
| An extension admin redirects passwords by changing `backendUrl` | Admins get no write right on any category (W2; extension spec 16.2 A3 unused); only the operator writes `settings` and `access` | – | `rights.test.ts`, `rights-doc.test.ts` |
| A non-operator starts setup, migration or restore | Every page checks the operator (W3) before it starts and before each write; ChurchTools enforces the rights; routes are display only | – | `SetupView.test.ts`, `migrations/v0.0.0/MigrationView.test.ts`, `BackupView.test.ts` („writes nothing when the operator check fails …“) |
| ChurchTools hides the service user's or a user's own login name (`cmsUserId`), because their right `security level view own data` is missing or lower than the field's level: the setup or the login fails, and an operator guessing at the cause grants too much | S4 grants the service user level 2, read back by the rights check; no token is issued and nothing is written without a login name; the backend's message names the right (and a missing login name as the other cause) without naming a person, the ID is only in the log; the guides say to raise the level only as far as needed | A field level above 2 needs a grant by hand; users' levels aren't checked in advance, only documented | `AnswersTest`, `LoginApiTest`, `FileInstallerTest`, `check-rights.test.ts`, contract case „without „security level view own data“ …“ |
| The server at the typed backend address, not yet verified (typo, look-alike), puts markup or misleading instructions into check names, check messages or a problem's `detail`, which „Backend“ and „Verbinden“ show to a ChurchTools super admin | Vue text interpolation only (no `v-html`, no links); names and messages in `<bdi>` in a list the page introduces as the backend's checks, `detail` in its own paragraph under „Details“, both next to the wizard's own error text; nothing is acted on: the page stays where it is and offers only a retry; these texts never reach the console | The text's content and length aren't limited, so it can still try to talk the operator into something (operator-held trust in the typed address, #64) | `SetupView.test.ts` („a failed pre-check: named, with the backend’s message as plain text“, „another problem shows the backend’s own text under „Details“ …“) |
| The setup grants too many rights | Rights come only from `rights.ts`, granted atomically with `permissions/bulk`; the rights check verifies them afterwards | – | `rights.test.ts`, `check-rights.test.ts` |
| „Gruppe ändern“ removes rights the church granted on the same right for its own purposes | The revoke uses `replace` with each role's current selection minus the table's IDs, never a whole-right `delete` (wizard spec 3.2) | – | `group-change.test.ts`, contract case „the group change’s revoke (wizard spec 3.2: replace with the rest) keeps the other selection of an assignment“ |
| `access.groups.*.createdBySetup` (writable by whoever writes `access`) makes „Gruppe ändern“ offer to delete one of the church's own groups | The offer is opt-in by checkbox, names the group and shows its active member count (or that it couldn't be read); the operator decides | – | `group-change.test.ts`, `AccessView.test.ts` |
| A group change stops after `access` holds the new group: members of the old group keep the rights the login needs, and nobody notices | `access.pendingGroupChange` is written together with the new group and the group change removes it only after the revoke (and the delete); „Zugriff“ names the old group in every session and blocks another change until an operator finishes it; the restore confirmation says when a restore drops it | A stop before the `access` write can leave rights on a new group that is then given up (`setup/new-group-rights`). An operator who restores anyway loses the record | `group-change.test.ts` („an interrupted change of the … group“), `AccessView.test.ts` („an open group change“), `BackupView.test.ts` („says that a restore drops the open group change …“) |
| `access.pendingGroupChange` (writable by whoever writes `access`, or from an old or other-instance backup) names one of the church's own groups, so that an operator who finishes it deletes that group or takes its rights | The group loses only the table's rights; a group that either role uses is never deleted; a delete runs only after a danger confirm with the group's name, ID and member count (or that they couldn't be read), also when `access` changed since the page was read; „Abschließen, Gruppe behalten“ skips it; the operator check runs before each step; the restore confirmation names it | The operator decides, as for `createdBySetup` above. For the users role the admins also lose „view group“ on the named group (`setup/planted-view-group`) | `group-change.test.ts` („a planted open change …“), `AccessView.test.ts` („asks before deleting …“, „a group whose members can’t be read …“, „no delete without the question …“) |
| Someone with write on `access` plants `access.serviceUser.personId` = another person (or themselves), possibly with one of the wizard's logins (`ctpassstore-api`, `-2` … `-9`); a resume or reconnect would grant S1–S4 to them and reset their ChurchTools password with the operator's super-admin session | Step 6 shows a stored person whose login isn't ours with name, login and ID and reuses it only after an explicit „Diese Person verwenden“ (default: a new service user), stored with `createdBySetup: false`; one with our login is reused without asking (setting a login name needs person-admin rights). `grantServiceUser` checks the effective rights for `excess` **before** any grant, so an administrator gets neither S1–S4 nor a new password. The migration (W10, `ServiceUserPage` with `reuseOnlyOwn`) never offers that choice: a stored person whose login isn't ours is named, but a new service user is always created, whatever `storedChoice` holds (the computed `reuse` refuses it as a second barrier) | A non-admin person given one of our logins gets S1–S4 (with level 2 for their own record) and a new password, like the service user would | `SetupView.test.ts` („page 6: a stored service user the wizard didn’t create“), `ServiceUserPage.test.ts` („with reuseOnlyOwn a foreign person is never reused …“), `service-user.test.ts` |
| A confirmed foreign person passes the pre-grant check, gets S1–S4, and then a later check fails (rights not effective after retries, or `excess` appearing between the reads) | The step stops before the password; the error (`ServiceUserRightsNotEffectiveError` with `granted`) names the person and says the rights just given stay on them and must be removed in ChurchTools; nothing is revoked automatically | Accepted with notice (#75); S4 includes level 2 for the person's own record, so they may keep seeing fields of it the church hides from them | `SetupView.test.ts` („refused rights appear after the grant“) |
| Making room for a duplicate OAuth client name deletes another installation's (or the church's) client named `CtPassStore …` | Each client gets `CtPassStore <date> <time>` with ` (2)` … ` (9)` on a `400`; nothing looks up or deletes a client by name, only by the identifier the wizard stored; the contract tests do no name sweep either | An orphaned client after a reload or closed tab (#62) | `oauth-client.test.ts` |
| The key is replaced unnoticed and all entries become unreadable | Setup, reconnect, migration and restore keep an existing key (W7); a different key in a restore needs its own confirmation naming the entries that become unreadable | – | `BackupView.test.ts` („a different public key needs its own confirmation …“), `keypair.test.ts` |
| Secrets leak from the wizard | OAuth secret, service-user password and cron token live only in memory, never in KV, `sessionStorage`, `localStorage` or logs; the cron token is shown once | Key and password pass through the operator's browser and computer (#54) | `SetupView.test.ts` and `migrations/v0.0.0/MigrationView.test.ts` („a full run writes no browser storage and logs no secret“, and the resume tests; `views/settings/storage-spy.ts`) |
| The wrong person is deleted as the old API user (migration step 11) | Refused for the operator, the new service user and members of the users/admins group, evaluated again right before the delete, and refused when the group members can't be read; the dialog shows name, login and ID and needs the typed last name; only after a successful connection; skippable, with a hint to remove its rights | – | `migrations/v0.0.0/old-user.test.ts`, `migrations/v0.0.0/MigrationView.test.ts` |
| A crafted backup file (wrong types, extra keys, `personId` 0, `__proto__` keys, a 19 MB value, `formatVersion` as a string, a `publicKey` below RSA 4096 or with an exponent other than 65537, a value over 10,000 characters) plants or corrupts data | The file is refused above 20 MB on `File.size` before it is read and again on the text length; `readBackup` checks the header and every value against its schema (a file of the old installation (v0.0.0) only against the schemas the migration's support `OUTDATED_BACKUP` supplies, `migrations/v0.0.0/backup.ts`; without that support an old file is `unsupported-format` right after the header check, before any value is read) before any write and names the first problem (category and value number, never the value); unknown category names are refused, keys read with `Object.hasOwn`; unknown fields inside a value are kept and written, as on a normal save (`v.looseObject`) | A schema-valid file plants whatever the operator confirms (#55), and unknown fields the operator isn't told about; no code reads those today | `format.test.ts`, `migrations/v0.0.0/backup.test.ts`, `outdated-fallback.test.ts`, `plan.test.ts`, `BackupView.test.ts`, `backup.spec.ts` („a crafted file is refused before anything is written“) |
| A restored `settings`/`access` value bypasses the store's new-value rules (a look-alike or rewritten host in `backendUrl`, bidi controls in a new client name, retired keys, trailing slashes), or a changed `backendUrl` is written without the warning | Restored values go through `asNewValue` (`store/new-value.ts`), the same rules as a normal save; a refused value stops the restore before any write and names the category; a changed `backendUrl` goes through the warning dialog of „Backend & Status“ | – | `new-value.test.ts`, `BackupView.test.ts` |
| A swapped or other-instance backup file names another group in `access.groups`, a different service user, or adds a machine client with read rights, while the confirmation shows only counts | The confirmation shows what changes in `access`: both groups now and from the file (ID, name, active member count; „unbekannte Gruppe“ on 404), the service user (name, login), and the machine clients added, removed or changed (name, ID, permission, creator, key fingerprints); a backup of another instance is warned about with both hosts and needs the typed host; „Zurückspielen“ stays disabled until every lookup is loaded or unknown; a restored foreign service user gets S1–S4 only after the named confirmation | – | `BackupView.test.ts` („restore shows what changes in access“) |
| Backup reading is inconsistent: startup and migration decide the layout by different rules; a migration backup is one the restore refuses; a key with exponent ≠ 65537 (e = 1 makes new ciphertexts readable); several values in a one-value category; restored values keep the file's revision, so a stale page's save passes | One shared layout predicate (`model/layout.ts`); every backup is checked with `readBackup` before it is offered (`BackupUnreadableError`), its layout taken from the highest-ID `settings` value; extension and backend require exponent 65537 (another exponent fails closed); differing values in a one-value category are refused, identical ones collapse; the restored revision is the current one plus one | – | `model/layout.test.ts`, `migrations/v0.0.0/layout.test.ts` (the call sites agree), `BackupView.test.ts`, `RsaPublicKeyTest`, `model/schemas.test.ts`, `migrations/v0.0.0/schemas.test.ts`, `restore.test.ts` |
| A restore in the layout of v0.1.0 leaves the `setupCompleted` category; several old `settings` values stop or confuse the migration; the backup page hands out a backup the restore refuses; the rights read-back ignores a grant on all categories (`-1`); the rights step hides its error after reloading | The restore deletes the marker category after `settings` (only with the migration's support, which makes the marker part of the current state; once the folder is deleted the marker is neither read nor deleted, so the instance stays outdated and shows the fixed notice, fail-closed); the marker's name, the old write order, its data-rights grant and its deletion reach `planRestore` and `executeRestore` only through the support's `marker`, `order`, `grantMarker` and `deleteMarker` (`migrations/v0.0.0/marker.ts`); without the support an old file is never planned, and a step on the marker, on any category outside the four, or a `deleteCategory` step on anything but the support's marker is refused as `RestoreError(-1, prepare)` before any ChurchTools call; identical old duplicates are converted together, differing ones stop the migration before any write; backups are self-checked; read-back uses the operator's own grants including `-1`; the error stays visible | – | `migrations/v0.0.0/backup.test.ts` (marker planning and restore with `V000_BACKUP`), `migrations/v0.0.0/marker.test.ts`, `plan.test.ts` and `restore.test.ts` (without the support), `outdated-fallback.test.ts` (v2 restore onto a leftover marker without the support), `BackupView.test.ts`, `migrations/v0.0.0/MigrationView.test.ts` |
| The restore or the migration is interrupted (tab closed, network error, rate limit) after a category was written in part | Write order `encryptionSettings` + `passwordStore`, `access`, `settings` with `backendUrl` last; each category deletes its existing values, then writes the file's, so a second run from the same file ends with exactly its values; the error names the category and the count written and offers the same file again; at most 9 requests per second. Migration: `backendUrl` first, `setupCompleted` deleted after, `outdated-installation` until then; the step-2 backup (download plus checkbox, required before any write) restores the old installation | Not atomic (#57) | `restore.test.ts` („a second run after an interruption …“), `throttle.test.ts`, `migrations/v0.0.0/MigrationView.test.ts` |
| In an old installation, someone with a hand-granted write right on `settings` plants a value in the layout of v0.1.0 (with or without `backendUrl`) while `setupCompleted` exists, so the migration skips backup and rights cleanup, or makes a planted address live; or step 9 was interrupted before deleting older duplicates and a planted newest value survives | A value in the layout of v0.1.0 counts as the migration's own only with what steps 5, 8 and 9 wrote (`access` with both groups and the service user, plus `oauthClientId`), the older values identical, of the old installation (v0.0.0) and convertible, and the newest equal to `convertSettings(older)` plus a non-empty `oauthClientId` (canonical JSON); otherwise the wizard stops (`settingsTampered`) and points to the restore. Only this session marks the rights step done; without this session's binding check step 10 asks to confirm the stored address | Whoever writes both values fully passes | `migrations/v0.0.0/plan.test.ts`, `migrations/v0.0.0/MigrationView.test.ts`, `migrations/v0.0.0/convert.test.ts`, `migrations/v0.0.0/bound.test.ts` |
| `access` exists but the operator's rights on it aren't effective yet (a second operator resuming after step 9, a planted `access`): the migration loops or treats it as tampered | Unreadable is a retry, not the tampered stop; the stop also offers to grant the operator's own rights on the four categories (step 4's add-only `grantOperator`, after the operator check, read back, never creating a category) and links to the restore; it never falls through to a write on what can't be read. A planted `access` category made readable this way is then checked by the same `settingsTampered` rule | The grant makes readable only what the operator could grant themselves (#61, #68) | `migrations/v0.0.0/MigrationView.test.ts`, `categories.test.ts` |
| A category outside the four (the old marker `setupCompleted`) is created by a second path that skips the see-all grant or the list-again-before-create, so it is created twice; or an extra name equal to one of the four (or given twice) makes the four's IDs or `created` point at the wrong category, so marker rights or writes land on `settings`, `encryptionSettings` or `passwordStore` | One creation path, `ensureCategories(ct, moduleId, extra)`, for the four and the extra ones (same see-all grant first, list again before each create, existing reused by name); extra ones never appear in `created` and their IDs come back separately (`extraIds`); an extra name equal to one of the four or given twice throws before any ChurchTools call; the only extra passed is the constant `SETUP_COMPLETED` (`migrations/v0.0.0/marker.ts`), by migration step 4 (as the `finish` it passes to the shared categories page `wizard/steps/CategoriesPage.vue`, run only after the operator check and the O1 grant; the setup passes none) and by the restore only as the support's `marker` (`OUTDATED_BACKUP`), never a name from a backup file | A same-named category created by a ChurchTools admin is reused (#41) | `categories.test.ts` („ensureCategories with extra categories“), `migrations/v0.0.0/marker.test.ts`, `migrations/v0.0.0/backup.test.ts` (`V000_BACKUP.marker` is `SETUP_COMPLETED`) |
| In an old installation **without** the `setupCompleted` marker, a complete `settings` value in the layout of v0.1.0 planted by someone who can write it pre-empts the migration | Operators get an error banner when settings in the layout of v0.1.0 run without an `access` naming an admins group; the migration guide and the wizard's backend-step text say to stop and check `settings` and who can write it when „Datenumstellung“ isn't offered | #67 | `access-warning.test.ts`, `migrations/v0.0.0/hooks.test.ts` (the backend-step text) |
| A settings editor plants machine clients through a fake value of the old installation (v0.0.0), which step 6 of the migration moves into `access` | Step 6 shows each client's name, ID, permission and key fingerprints (plain text in `<bdi>`), as the restore page does | Settings editors are trusted for content (#10) | `migrations/v0.0.0/MigrationView.test.ts` |
| The rights cleanup (migration step 7) leaves an old write right or a right on the key or the stored passwords, or removes rights the new installation needs | Every assignment found through the holders of the module's rights is listed; write rights and rights on `encryptionSettings`/`passwordStore` are preselected, view rights are not; never listed: the operator's O1 and W3, the service user's S1–S4, the table rows of the two groups' roles, the operator's temporary rights on `setupCompleted`; removal is `replace` with current minus removed, read back (`CleanupNotEffectiveError`); the status domain was measured on the test instance (contract case); skippable **only on 403** for the holders listing, any other error offers a retry, and the done page then says to remove old rights by hand | Grants nobody holds right now are missed (#69) | `migrations/v0.0.0/rights-cleanup.test.ts`, `migrations/v0.0.0/MigrationView.test.ts` |
| A backup of the old installation is restored by mistake | The state goes back to `outdated-installation`; the migration offers itself; nothing is decrypted or lost. Once the migration's folder is deleted, an old file is refused („Dateiformat wird nicht mehr unterstützt“) before any value is read, compared or written | – | `migrations/v0.0.0/hooks.test.ts` („an old-layout backup ends with outdated-installation …“), `outdated-fallback.test.ts` |
| A file of the old installation (v0.0.0) is read with the current schemas, or a current-layout file with the old ones (an old `settings` value with `adminUsers`/`readAccessUsers` accepted as current, `setupCompleted` planted into a v2 installation) | The layout picks the schema set: v2 files only against `V2_SCHEMAS`, old files only against the support's schemas; `setupCompleted` is unknown in v2 with and without the support; `access` is unknown in an old file; the layout must be exactly `v2` or `old` | – | `format.test.ts` („checks an old file with the given support's schemas only …“), `migrations/v0.0.0/backup.test.ts` |
| Once the migration's folder is deleted, „Sicherung“ on an outdated installation hands out a file of the old installation (v0.0.0) nothing can restore any more, or reads (and grants the operator rights on) the old marker category | `collectBackup` decides the layout with `isOutdatedLayout` on the newest `settings` value and every category name of the module, and without the support (`OUTDATED_BACKUP` undefined) throws `OutdatedInstallationError` before any file is built, shown as the fixed notice; the marker is granted and read only with the support (`readStoredTexts`). The add-only view grants on the four categories still happen first, because the layout can't be decided without reading `settings` | The operator keeps the view rights granted before the refusal (they can grant themselves any right, #61) | `collect.test.ts` („an outdated installation without the support is refused …“, „without the support the marker category is neither made readable nor read“), `outdated-fallback.test.ts`, `migrations/v0.0.0/backup.test.ts` |
| A restore plants or overwrites data | Operator only; schema check of the whole file before any write; comparison and typed confirmation; `backendUrl` behind the warning dialog | #55, #60 | `BackupView.test.ts` |
| Someone swaps the stored backup file; the operator restores it, and it turns off `requirePasswordForPasswordChange`, allows custom passwords, lowers `passwordLength`, or replaces `oauthClientId` or the texts on the password page | Operator only; every value must match its schema, so the limits of the policy still hold; a changed `backendUrl` needs its own confirmation, and changed groups, service user, machine clients and key are shown | For the other `settings` fields the page shows only the number of values, not that they change (#80) | – |
| A migration folder's texts replace core texts (a warning, a confirmation or the outdated notice) by bringing a namespace the core already has, or core code keeps naming a migration text that is gone after the folder is deleted | `mergeMessages` (`i18n/index.ts`) adds each migration's namespaces next to the core's and throws at startup on one that exists (core or another migration); no file outside the folder names a key of the `migration` namespace; core pages get the support's texts only as i18n keys from `OUTDATED_BACKUP.texts` or as props and slots the migration fills | – | `i18n/index.test.ts`, `guards/migration-hooks.test.ts` („no file outside the folder names a key of the migration's texts“), `migrations/v0.0.0/i18n/keys.test.ts` |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 53 | Setup mode is open to the first caller until the binding check, on a freshly uploaded backend (backend spec 6.3) | Short-lived; the binding check guards the result | approved |
| 54 | The private key and its password pass through the operator's browser and computer; the key file may land in a synced Downloads folder | The operator is a ChurchTools super admin and trusted with it; the wizard warns about synced folders and asks to store the password separately | approved |
| 55 | The operator can plant `passwordStore` entries through a restore and so bypass the backend's policy | A ChurchTools super admin can already set passwords and simulate persons | approved |
| 56 | The backup file is unencrypted (ciphertexts, public key, person IDs, machine-client configuration) | It holds no secret that decrypts anything | approved |
| 57 | Restore and migration aren't atomic | The KV has no transactions; the write order and resuming limit the damage | approved |
| 58 | After a migration the brute-force counters and the replay cache start empty (new `JWT_SECRET`) | As on a fresh install | approved |
| 59 | `setPersonPassword` is legacy AJAX; the wizard depends on it until ChurchTools switches it off | The manual step is the fallback (W8) | approved |
| 60 | A restore during a backend cleanup run can conflict with it | The page tells the operator to avoid the web-cron window | approved |
| 61 | The operator keeps an unrestricted `view custom category` (`dataId` `-1`) on the module after the setup | Granted before listing the categories so an interrupted run's category is reused instead of created twice; the operator can grant themselves any right anyway | approved |
| 62 | An OAuth client created in step 7 is orphaned if the tab is reloaded or closed before `settings` (setup) or step 10 (reconnect) names it | It grants nothing by itself: its login right is on the extension's groups, its secret existed only in that tab and the backend it was sent to | approved |
| 63 | A tab closed on the „someone else configured this backend“ page leaves the new OAuth client and a service-user password the stranger's backend received, until the next step 6 sets a new password (the client until it is deleted by hand, #62). With them the stranger's backend can log in as the service user (read rights S1–S4, write on `passwordStore`) and complete OAuth logins of users who are sent to it | No extension points to that backend (`backendUrl` was never written); the page tells the operator to start over, which replaces both | approved |
| 64 | A hostile server at the address the operator types in the wizard passes the binding check and becomes `backendUrl` | The binding check guards the operator's backend against a stranger, not the operator's choice of address (operator-held E15 trust); the typed host is shown before anything is sent | approved |
| 67 | In an old installation without `setupCompleted`, a planted complete layout-2 `settings` value pre-empts the migration | Writing `settings` needs a right the church granted by hand; the error banner and the migration guide | approved |
| 68 | Backup and restore grant the operator `view custom data` on every module category and never take it back | Like #61; add-only and read back | approved |
| 69 | The migration's rights cleanup finds module-right assignments only through current holders; grants to a status nobody has or to a role of an empty group stay | No cheap enumeration; follow-up in `TODO.md` | approved |
| 75 | A foreign person the operator confirmed on step 6 („Diese Person verwenden“) keeps S1–S4 when a check after the grant fails (rights not effective after the retries, or `excess` appearing between the reads); nothing is revoked automatically | Needs the operator's explicit confirmation of a named person who held no refused rights before the grant; the error names the person and says the rights must be removed in ChurchTools | approved (since #7 this includes the level for the person's own record in S4) |
| 80 | A restore doesn't show changed `settings` fields other than `backendUrl` (password rules, `oauthClientId`, texts), so a swapped backup file can change them unnoticed | Needs write access to the operator's stored backup and an operator who restores it; the schema limits still apply, `backendUrl` and `access` changes are shown, and the settings pages show the values afterwards | approved |
| `setup/new-group-rights` | A group change that stops before the `access` write can leave rights on the new group; if the operator then gives that group up, only the open panel said so | The old group stays the assigned one; repeating the change with the same group completes it | approved |
| `setup/planted-view-group` | Finishing a change of the users group takes the admins' „view group“ on the old group; with a planted `access.pendingGroupChange` that can be a right the church granted itself | Needs write on `access` and an operator who finishes the change, with the group named on the page; the right is easy to grant again | approved |

## Extension: build/dev boundary and secrets in the dev setup

Extension spec 13.5/13.6: demo mode (`src/dev/` and a migration folder's demo scenario in
`src/migrations/<version>/dev/`), real mode through the Vite dev proxy (`scripts/dev-proxy.ts`,
`vite.config.ts`), `envPrefix`, `scripts/check-dist.js` and the credential files of the development setup (`.env`,
`phpunit.xml`, `credentials.php`, recorded fixtures).

### Assets

- `CT_LOGIN_TOKEN`: a ChurchTools login token, effectively a permanent password of its account (valid until that
  account's password changes), with every right of that account on the instance in `CT_BASE_URL`.
- Old `.env` values (`VITE_USERNAME`, `VITE_PASSWORD`) and the backend's dev credential files.
- The integrity of the production bundle: no fake backend or fake ChurchTools (they would "store" passwords that never
  reach the backend), no demo data, no dev credentials, the backend login on, `https://` only.

### Attackers

| Attacker | Can do |
| --- | --- |
| Website the developer visits while `npm run dev -- --mode real` runs | Send cross-site requests to `http://localhost:5173` |
| Other user or process on the developer's machine or LAN | Reach the dev server port; read world-readable files |
| Anyone with read access to the repository or a release | Find a committed `.env*` file or credentials inlined into `dist/` |
| Mistaken developer or CI job | Build with a non-production mode or `NODE_ENV`, or deploy without `check-dist` |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| Demo code, fakes (fake backend, fake ChurchTools) or demo data ship in the production bundle | Dev code is every file below a `dev/` folder (`src/dev/`, `src/migrations/<version>/dev/`). `main.ts` is the only production importer of `src/dev/` and starts the demo only under `import.meta.env.DEV && MODE !== 'real'`, which a production build replaces with `false`; the guard is not that source line but the build check of the result: `vite.config.ts` refuses every build except mode `production` with `NODE_ENV` production, the app's production build must pass `check-dist`, and a production build whose entry starts the demo unconditionally is proven to fail it (so any change to the condition that keeps the demo in a production build is caught); production code never imports a migration folder's `dev/` (only `src/dev/services.ts` does, through its marked `EXTRA_SCENARIOS` hook, whose scenario list and state schema are computed in functions so nothing stays at the top level of a production bundle); every dev module carries `__DEMO__` in code (also minified), a migration's `dev/demo-strings.ts` is plain data whose strings must survive; `check-dist` fails on the marker, the fake ChurchTools marker and the `DEMO_STRINGS` of `src/dev/demo-data.ts` plus every `src/migrations/*/dev/demo-strings.ts` in every text file, and fails closed (naming the file) when a list is missing, empty or malformed, or a migration `dev/` folder has no `demo-strings.ts`; a development build is proven to be caught, also on the migration scenario's strings | – | `dev-boundary.test.ts`, `markers.test.ts`, `build.test.ts`, `check-dist.test.js`, `demo-data.test.ts`, `migrations/v0.0.0/dev/demo.test.ts` |
| A `VITE_*` value of an old `.env` (a password) is inlined into a build | `envPrefix: 'CPS_PUBLIC_'` (nothing uses it); `CT_*` read only by `vite.config.ts` for `serve` outside preview; `check-dist` fails on the key names | – | `dev-proxy.test.ts`, `check-dist.test.js` |
| The login token reaches the browser, logs, error messages or `vite preview` | Added server-side as a proxy header only; `devProxy` errors never repeat values; no proxy for build or preview; `CT_BASE_URL` must be `https://` without userinfo | – | `dev-proxy.test.ts` |
| A cross-site page makes the dev proxy send writes to the real instance with the login token (confused deputy, CSRF on localhost; CSRF doesn't apply to a login token at ChurchTools) | `proxyRefusal` refuses a non-loopback or malformed `Host` (DNS rebinding; HTTP/2 without `Host` fails closed), a `Sec-Fetch-Site` other than `same-origin` (also `same-site` and `none`), and an `Origin` other than the dev server; the rule's `bypass` answers 404 and forwards nothing; the `proxyReq` handler re-checks before adding the token and destroys refused requests; `Cookie` and `Origin` are dropped; no `ws`, so upgrades are never proxied | Very old browsers without fetch metadata can send cross-site GETs (no side effects expected; responses aren't readable) | `dev-proxy.test.ts` |
| Real mode with `--host`, or on a shared machine, lets others use the token through the proxy | `realModeGuard` stops the dev server in mode `real` unless `server.host` is unset, `localhost`, `127.0.0.1` or `::1`; docs warn | Other users and processes on the same machine can forge every header (#37) | `dev-proxy.test.ts` |
| The token is put into `.env.real` and committed | `.env.*` ignored (`.env-example` stays tracked); secret scanning in CI | – | – |
| A production bundle without backend login or with `http://localhost` backends | `http://` removed from the backend client entirely; `backendLogin` is `!DEV`, so `true` in a normal build (the production bundle is checked for `{backendLogin:!0}`) | A build with `NODE_ENV=development --mode real` has no backend login and passes `check-dist` (fails closed: no login); `vite.config.ts` refuses such a build unless `CPS_ALLOW_NON_PRODUCTION_BUILD=1` | `http.test.ts`, `dev-boundary.test.ts`, `build.test.ts` |
| Credential files readable by other local users | `extension/docs/development.md`: `install -m 600` before filling in, `chmod 600` for existing files, migrate and delete old `VITE_*` lines | – | – |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 35 | The demo state lives in `localStorage` of the dev origin (`cps-demo-state`, plain text), including anything typed in demo mode | Development only; don't type real passwords into the demo | approved |
| 36 | Real mode covers the ChurchTools side only: no backend login on the dev server (no `/oauth` proxy, which would authorize as the token's user without asking) | Backend flows are tested on the hosted test build and in the contract and browser checks | approved |
| 37 | Local processes and users can use the real-mode proxy (they can send any `Host`, `Origin` and `Sec-Fetch-Site`) | A process of the developer's own account could read `.env` anyway; real mode belongs on a single-user machine | approved |
| 38 | A login token is a long-lived credential | Use a dedicated test account on a test instance with only the rights needed; changing its password revokes it | approved |

## Shared libraries (`ct-utils`, `ct-extension-utils`)

Reasons: [architecture, „Shared libraries by Git tag“](architecture.md#shared-libraries-by-git-tag). The extension's
ChurchTools layer, KV store, fake and design system live in `lub90/ct-utils` and `lub90/ct-extension-utils`,
consumed by Git tag; ct-radius uses them too. The scenarios of "ChurchTools layer and KV store" apply to that code;
this section covers what the split adds.

### Assets

- Everything the shared code protects: the user's ChurchTools session, `settings`/`access` integrity, the wizard's
  privileged calls (OAuth clients, `setPersonPassword`, persons, groups, permissions).
- ct-radius' ChurchTools **login token** (Node server), passed into `ct-utils`' client.
- The integrity of the code in ct-pass-store's release bundle and in ct-radius.
- The guarantee that the fake and demo code never reach a production bundle.

### Attackers

| Attacker | Can do |
| --- | --- |
| Someone with push access to a library repository (stolen GitHub credentials, a compromised maintainer machine) | Move or re-create a tag, push code that the next update or a fresh install pulls into both projects |
| Malicious or compromised npm dependency of a library | Runs at install (`prepare` builds `ct-utils`) and in both consumers |
| A careless change made for ct-radius | Changes behaviour ct-pass-store's security checks rely on (drops `assertId`, `X-OnlyAuthenticated`, CSRF) |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A tag is moved or re-created to point at hostile code, and the next `npm ci` pulls it | `package-lock.json` records the resolved commit, so `npm ci` installs that commit or fails; tags are never moved; an update is a reviewed lockfile diff | #65 | – |
| A hand-edited `package-lock.json` entry (needed because `npm install` rewrites `git+https` to `git+ssh` and drops optional `@emnapi/*` entries) points at a different commit or tarball than its version or tag claims | `npm ci` checks every registry tarball against the recorded sha512; the review checks `resolved`/`integrity` against `npm view <pkg>@<ver> dist.integrity` and git SHAs against `git ls-remote <repo> refs/tags/<tag>^{}` (`extension/docs/development.md`, „Lockfile“) | No automated check that a git dependency's SHA equals its tag; the values are only as good as the review (#65) | – |
| A ct-radius-driven change weakens a security property of the shared code (id checks, `X-OnlyAuthenticated`, CSRF, fail-closed reads, the KV contract) | The tests that pin these properties live with the code and run in the library's CI; ct-pass-store runs the contract cases against the real instance and its own suite on every update; a behaviour change for existing inputs is breaking (version bump and CHANGELOG entry) | #66 | ct-utils' `src/api.test.ts`, `src/client.test.ts`; `ct.contract.test.ts` |
| The fake ChurchTools from `ct-utils/testing` ends up in ct-pass-store's production bundle | `.` never imports `./testing` or `./fake`; the fake carries a marker; `check-dist.js` fails on it; the fake has its own entry `ct-utils/fake` for dev and demo code (no vitest) | – | ct-utils' `tests/package.test.ts` (`./fake` loads without vitest), `check-dist.test.js` (fake marker), `dev-boundary.test.ts` |
| ct-radius' login token leaks through the library (logs, error messages, returned objects) | The library never logs, stores or returns the token; error objects carry status and problem details, not request headers | – | ct-utils' `src/client.node.test.ts`, `src/api.node.test.ts` |
| In Node, a missing `baseUrl` falls back to some default and sends the login token elsewhere | A missing `baseUrl` outside a browser is an error | – | ct-utils' `src/client.node.test.ts` |
| The `prepare` build runs a compromised dev dependency on install, also in ct-pass-store's release pipeline | Same trust as the release build's other dependencies; the libraries keep few dependencies; `npm audit --audit-level=high` in their CI | #43 | – |
| Private terms (instance names, people) leak into the public library repositories | The libraries run the same private-terms check as ct-pass-store | – | – |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 65 | Whoever can push to a library repository can get code into both projects at their next update | Mitigated by commit pinning and reviewing lockfile diffs; the same holds for ct-pass-store's own repository | approved |
| 66 | The wizard's privileged calls are shared with ct-radius; a change made for ct-radius can reach the setup wizard's OAuth-client and password calls | Covered by the tests living with the code and the non-breaking rule, not by a separate review in the library repository | approved |

## Repository, CI, release pipeline and review gates

The workflows in `.github/workflows/` (`repository.yml` for the repository-wide scans, `backend.yml`, `extension.yml`,
the two release workflows), `.github/CODEOWNERS`, `.gitleaks.toml`/`.gitleaksignore`, the pre-commit check
(`.githooks/pre-commit`, `scripts/check-private.mjs`), and the Claude Code review setup (`CLAUDE.md` and the coding-rules plugin).

### Assets

- The integrity of the release ZIPs and what a church can verify about them.
- The repository's history (no secrets, no private terms).
- The review gates themselves (`CLAUDE.md`, the coding-rules plugin, `docs/threat-model.md`, CODEOWNERS).
- The developer's real credentials (`backend/config/credentials.php`, `backend/phpunit.xml`, `extension/.env`, fixtures).

### Attackers

| Attacker | Can do |
| --- | --- |
| Compromised GitHub Action or tool fetched at run time | Run in a CI or release job |
| Malicious or compromised npm or Composer package | Run in the jobs that install it |
| Whoever can push to the coding-rules plugin's repository | Change the reviewers and the workflow, or run code on the maintainer's machine through the plugin's hooks, from the next plugin update on |
| Contributor or tool with write access to the repo | Change workflows, `CLAUDE.md`, the threat model or the scan config, or add `.claude/` agents or hooks, in a PR |
| Mistaken developer | `git add -A` an untracked log or `.env`, commit a private value, merge with a conflict resolution |
| A reviewer subagent | Write files despite its role |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A compromised GitHub Action tag in a release or CI job tampers with the release ZIP, and a church can't check the ZIP it uploads | Every `uses:` is pinned by a full commit SHA (checked against the official repository); top-level `permissions: {}`; each release workflow is split into `build` (`contents: read`, runs npm/Composer code, computes the `.sha256`), `attest` (`id-token`/`attestations: write`, only `download-artifact` + `actions/attest`, SLSA provenance) and `release` (`contents: write`, `sha256sum --check --strict`, `gh release create --verify-tag`); `download-artifact` fails on a digest mismatch; the release `build` sets `package-manager-cache: false`; the docs give `gh attestation verify … --source-ref refs/tags/<tag>`; no workflow interpolates `${{ }}` from untrusted input into `run:` (tag names via `$GITHUB_REF_NAME`) | – | – |
| The extension's release ZIP ships sourcemaps, `.DS_Store` files, files left from an earlier ZIP of the same version, or a `dist/` other than the one the build check passed; or developers upload a ZIP made differently from the release | One packaging script, `extension/scripts/package.js`, for `npm run deploy` and `extension-release.yml`: it zips only `dist/` without `*.map` and `.DS_Store`, deletes an existing ZIP of the version first (`zip` would add to it), runs `zip` with `execFileSync` and fixed arguments, and refuses without `dist/`; in the release job it runs right after `npm run check` (whose `npm run build` ends with `check-dist`) and the `dist/version.txt` and `+<sha>` checks, and the following `mv` fails the job when the package.json version and the tag differ | – | `package.test.js` |
| A malicious or compromised npm/Composer package in a release `build` job changes the ZIP (or the notes) before the checksum is computed | `npm ci`/`composer install` from lock files, `npm audit`/`composer audit` in CI and release, few dependencies | The attestation then truthfully says the workflow built it (#43) | – |
| A compromised dev dependency runs in a CI job | Jobs have `contents: read`, `persist-credentials: false`, no secrets, and trigger on `push`/`pull_request` (never `pull_request_target`); nothing is published from them. `extension.yml` also installs the backend's runtime Composer packages (`composer install --no-dev`, no Composer cache) for the PHP cross-check: the lock file has no `composer-plugin` package, the root `composer.json` has no install-event scripts and no `allow-plugins`, so the install itself runs no package code; their `autoload.files` entries (and phpseclib) run when the cross-check loads `vendor/autoload.php`, in that same read-only job | Code running in `extension.yml` could write to the npm cache that `setup-node` saves for later CI runs (not for releases, which use no cache); `npm ci` checks every tarball against the lock file's integrity hash. #43 | – |
| Unpinned tools in the release build: `ubuntu-latest`, `node-version: '24'`, setup-php's `tools: composer:v2` | Fetched from their vendors over TLS; the actions are SHA-pinned and gitleaks is pinned by sha256 | #44 | – |
| A vulnerable dependency (a bundled HTTP library, dev tooling) or a newly published advisory | CI runs `npm audit --audit-level=high` and `composer audit`; the release workflows audit too (`npm audit --audit-level=high` in `extension-release.yml`, `composer audit` in `backend-release.yml`), so nothing ships unaudited; `overrides` in `extension/package.json` lift `glob` and `editorconfig` below `js-beautify` (through `@vue/test-utils`) to fixed majors | Moderate advisories in dev-only tooling are tolerated (#48); a new moderate runtime advisory doesn't fail CI (the gate is `high`), so it shows only in the audit output; `backend.yml` and `extension.yml` also run weekly (`schedule:`), so an advisory against an unchanged lock file is seen within a week despite the path filters. GitHub disables scheduled workflows of a public repository after 60 days without activity, and a red scheduled run only notifies the maintainer (no Dependabot alerts) | – |
| The advisory CI run of a new PHP version (`continue-on-error`) lets a failure of a supported version, or of `composer audit`, pass unnoticed, or a renamed job no longer matches a required status check | In `backend.yml`, `continue-on-error` is `${{ matrix.advisory }}`, which only the `include` entry of the new version sets to `true`; the supported versions get `advisory: false`, so their failures (audit included) fail the workflow, and their job names (`check (PHP 8.3)` …) are unchanged; `composer audit` checks the same lock file on every version, so the advisory run's audit adds nothing that a required run lacks (a failing „Platform requirements“ step, `composer check-platform-reqs --lock` against the running PHP, skips the later steps only of its own job, and fails the workflow on a supported version); the release workflow doesn't depend on `backend.yml` and audits on its own | The required check is the closing job `backend ok`, which covers every version that isn't advisory; a red advisory job sends no failure mail, so it is seen only in the Actions tab | – |
| A path filter skips a scan that must always run: a commit outside `extension/` adds a secret or a private term | gitleaks (full history) and the `private-check` job are in `repository.yml`, which has no path filter and `contents: read`, `persist-credentials: false`, SHAs only via `env`; the job names (`secret scan (gitleaks)`, `pre-commit privacy check`) keep required status checks matching | – | – |
| A cross-part guard is skipped by the extension path filter: `problem-coverage.test.ts` reads `backend/docs/problems.md`, so a backend change that documents a new problem type passes CI without the extension's mapping | `backend/docs/problems.md` and `backend/docs/operations.md` (its web-cron heading is checked by `keys.test.ts`) are in the `extension.yml` path filter (one list, used for pushes and pull requests), next to `extension/**` and `shared/**`; an unmapped type would fall back to a generic message anyway (no confidentiality issue). The PHP cross-check in `keypair.test.ts` (the backend's `RsaPublicKey` accepts the extension's generated key) runs in the extension CI: `extension.yml` sets up PHP 8.3 (the backend's floor) and installs the backend's runtime dependencies (`composer install --no-dev`), and `backend/src/Infrastructure/Crypto/**`, `backend/src/Application/Exception/ConfigurationException.php`, `backend/composer.json` and `backend/composer.lock` are in its path filter; the case is an explicit opt-in (`CPS_PHP_CROSS_CHECK=1`, set only on the test step of `extension.yml`), so there a missing PHP or `backend/vendor` fails the job instead of skipping the case | A future extension test that reads another file outside these paths needs the filter extended. The cross-check runs on PHP 8.3 only; the other versions are covered by `RsaPublicKeyTest` in the backend CI's matrix | `problem-coverage.test.ts`, `keys.test.ts`, `keypair.test.ts` (PHP cross-check, in CI and locally with PHP and `backend/vendor`) |
| A required check reports green although the backend or extension checks failed, were cancelled or were wrongly skipped, so a broken change is merged | The closing jobs (`backend ok`, `extension ok`) run with `if: always()` and are green only for "needed and passed" or "not needed and skipped"; `scripts/ci-needed.mjs` takes the list from the workflow's own `push:` filter, accepts only literal paths and folders ending in `/**`, and fails on anything else (no list, another pattern, an unreadable line, no merge commit, git error) instead of answering "not needed"; the workflows also run when a pull request's base branch changes (`edited`), so a "not needed" never outlives the base it was decided for | A list that lacks a path skips the checks for it, as any path filter does. The ruleset doesn't require a branch to be up to date, so two pull requests that are green on their own can break the base branch together; the runs after the merge show it | `ci-needed.test.mjs` (also runs the closing jobs' script from both workflows with every result) |
| The extension release build (`extension-release.yml`, `npm run check`) runs `keypair.test.ts` without PHP and `backend/vendor`, and installing the backend's Composer packages there would run Composer runtime code in the job that produces the extension ZIP | The PHP cross-check is an explicit opt-in: only `extension.yml` sets `CPS_PHP_CROSS_CHECK=1`; the release build sets nothing, installs no backend and skips the case, so it runs no Composer code and #43 isn't widened | A release of a commit that never ran `extension.yml` (outside its path filter, or with a failed or bypassed run) isn't cross-checked | `php-cross-check.test.ts` (the decision), `keypair.test.ts` |
| The docs check (`scripts/check-docs.mjs`, `repository.yml`) is made to read or run something it shouldn't through a crafted tracked Markdown file (a symlinked `.md`, a link target outside the repository, a huge line) | It reads only `git ls-files` output, skips anything that isn't a regular file (`lstat`), resolves link targets only against the tracked-path set (never the file system, `..` outside the root is reported), runs `git` with `execFileSync` and fixed arguments, and prints only path, line and the link target; it runs in a `contents: read` job without secrets | A pathological line can slow the regexes down; that only fails the contributor's own CI run | `check-docs.test.mjs` (untracked target counts as missing, untracked files not scanned, tracked symlinked `.md` skipped, link escaping the root reported, non-git `--root` exits 2) |
| A credential in git history | The full-history scan in CI finds none. The root `.env` of commit `78b4913`, on `origin`, holds only placeholders (checked by hand): its `VITE_USERNAME` and `VITE_PASSWORD` are the same generic word, and the next change renamed the file unchanged to `.env-example`, so there is nothing to rotate. For a real one `extension/docs/development.md` („Secret scan“) gives the order: rotate first, then add the fingerprint with a reason. Every allowlist in `.gitleaks.toml` names the one rule it applies to (`targetRules`): the source-file allowlists are `condition = "AND"` (exact path and anchored exact value), so any other secret in those files is reported, and every other rule scans them; only the two PEM key files are path-only, for the `private-key` rule. Without `targetRules`, gitleaks 8.30 skips a file whose path a global allowlist matches whatever its `condition` (every value in those files would be hidden), so no block may omit it; the self-check (`scripts/check-gitleaks-exceptions.sh`) catches such a block for every path of every allowlist, and a gitleaks update that changes the allowlist semantics; its probe value is first shown to be reported in an uncovered file, so it can't pass or fail by chance, and a path that isn't an anchored literal of an existing file, or a config without paths, fails it. Reviewed findings in deleted files (history only) are fingerprints in `.gitleaksignore` (bound to commit, file, rule and line), each with a comment | The scan can miss short, word-like passwords; the pre-commit check for local credential values is opt-in. A different private key committed at one of the two PEM test-key paths is not reported by the `private-key` rule (path-only block; `backend/tests/keys/` is in `CODEOWNERS`, but the change shows only as a modified test key in review). The self-check refuses what it can't probe: every block needs exactly one `targetRules` and one `paths` line, and `commits`, `stopwords`, quoted keys and other tables fail it. | `repository.yml` step „Check that the exceptions hide only their listed values“ (`scripts/check-gitleaks-exceptions.sh`: a generated value added to each allowlisted file must be its one finding) |
| A pull request edits `.gitleaks.toml` or `.gitleaksignore` to hide a secret it adds, or weakens the review gates, the threat model or the deploy rules | `.github/CODEOWNERS` names the maintainer for `.github/workflows/`, `CODEOWNERS`, `.gitleaks.toml`, `.gitleaksignore`, `CLAUDE.md` and `.claude/` in any folder, `.mcp.json`, `SECURITY.md`, `docs/threat-model.md`, `backend/.htaccess`, `backend/public/`, `backend/bin/build.sh`, `backend/config/php.ini-example`, `.githooks/`, `scripts/check-private.mjs`, `scripts/install-hooks.sh`, `scripts/check-gitleaks-exceptions.sh`, `scripts/ci-needed.mjs`, `backend/tests/keys/` | A ruleset on `develop` and `main` requires a pull request and refuses force pushes and deletion, without bypass actors. It requires green checks (secret scan, privacy check, `backend ok`, `extension ok`), but no approval and no code-owner review, so `CODEOWNERS` is only a reviewer hint, and whoever has write access can merge their own pull request, also one that changes the checks | – |
| Someone with write access, or a mistaken developer, pushes a release tag on a commit that isn't on `main`, or moves or deletes a release tag; the release workflow then builds and attests a commit that no pull request brought in | The development guides and `CLAUDE.md` put the tag on the merge commit on `main`; the release check requires tag, version and dated CHANGELOG section to agree; `docs/specs/versioning.md` forbids moving tags, and a ruleset on `backend-v*` and `extension-v*` refuses deleting and force-pushing them | The workflows accept a matching new tag on any commit, and the ruleset doesn't stop moving a tag forward to a descendant commit; the attestation proves the tag and the workflow, not that the commit is on `main` | – |
| A secret file at the repository root is committed (`.env` from an old layout, an untracked browser log) | Root `.gitignore` ignores `/.env`, `/.env.*`, `/*.log`, `/log-*.txt`; the opt-in pre-commit hook blocks staged lines matching `.private-terms` or local credential values (never printed) and runs gitleaks when present; CI runs its tests and a range check | The hook is opt-in | `check-private.test.mjs` |
| The privacy check leaks what it guards (prints a matched value, an error quoting a credential file, a JSON parse error with fixture content) | Hits print only `<file>:<line>: matches <source> entry #<n>`; paths matching a term are withheld; internal errors print only `internal error (<Name>)`; invalid fixture JSON yields a fixed note; an unreadable `extension/.env` is named without a value and the check goes on; a failing `git` call is named by its subcommand only; patterns are escaped literals joined by `[\s._-]*` (no ReDoS) | – | `check-private.test.mjs` |
| Argument injection into `git` through `check-private.mjs --range=<value>` (`--range=--output=<file>`) | Both forms refuse a leading `-` | – | `check-private.test.mjs` („--range=<value> starting with "-" is a usage error“) |
| A protected value reaches the repository through a merge commit (an evil merge or a conflict resolution) | `--range` runs `git log --cc`; `checkDiff` parses combined hunks (`@@@`, also octopus) and checks the lines added against every parent and the paths of files the merge changes. Lines a merge takes from a parent are checked in the commit that added them, or lie in history before the range start, which the range treats as checked (the intended ranges start at `main` or the PR base) | A developer who picks an arbitrary range start accepts the history before it | `check-private.test.mjs` („--range checks a merge commit's own changes“) |
| A protected value is committed inside a binary file (NUL byte in the content) | The file path is checked in every mode; gitleaks (CI always, hook if installed) is the only scan of such content; `CONTRIBUTING.md` („Pre-commit check“ > „Known gaps“) names it | Documented gap, no code fix | `check-private.test.mjs` |
| A term reaches the repository in the **path** of an empty file, a binary file, a mode-only change or a rename of either (no `+++` line) | `checkDiff` takes each path from the `diff --git a/<p> b/<p>` header (with `--no-renames` split at its exact middle, so paths with ` b/`, spaces, tabs, quotes, backslashes and non-ASCII come out right) or from `diff --cc <p>`, once per file and commit; a `deleted file mode` line drops it; the `+++` path is used only when the header can't be split | – | `check-private.test.mjs` (empty file with a quoted non-ASCII path and with ` b/` inside, quoted paths with a tab, binary, rename of an empty file, delete, `--range` binary once per commit, binary and empty file added by a merge) |
| In a linked worktree, credential values in the main checkout are not checked, or a worktree's own file of a kind (an `extension/.env.local`, one copied fixture) hides the main checkout's | The credential files (`extension/.env*`, `backend/phpunit.xml`, `backend/tests/Contract/fixtures/`) of the worktree and of the main checkout are both read, the worktree's first; the tracked `extension/.env-example` doesn't count; the worktree's own block list wins | – | `check-private.test.mjs` (the „linked worktree: …“ cases) |
| A reviewer subagent changes files despite its role | The coding-rules plugin's `security-reviewer` and `test-reviewer` have no `Write` or `Edit` tool; the main agent compares `git status` and `HEAD` of the worktree and the main checkout before and after each run | `Bash` is unguarded; the agent instructions forbid changing files with it (process guard). The comparison is a workflow step too, and only detects: it doesn't show ignored files (such as `extension/.env`) or files outside the two checkouts | – |
| A changed coding-rules plugin weakens the review gates, or its `SessionStart` hook runs code on the maintainer's machine, next to the real credentials | The plugin comes from the maintainer's own repository; it isn't part of the build or the release ZIPs, and CI doesn't use it | Neither this repository's CI nor its `CODEOWNERS` covers the plugin, and no file here pins its version (accepted risk `repository/plugin-trust`) | – |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 43 | Dependencies in the release build are trusted: npm and Composer packages run in the read-only `build` job that produces the ZIP; a compromised one can change it, and the attestation then vouches for it | Lock files, audits and few dependencies are the mitigation | approved |
| 44 | Runner image, Node 24 and Composer v2 float; only actions (by SHA) and gitleaks (by sha256) are pinned | Fetched over TLS from their vendors | approved |
| 48 | Moderate advisories in dev-only npm dependencies (such as `glob`, `minimatch` through the lint toolchain) are tolerated | CI gates on `high`; they act on the developer's own file patterns and aren't in the bundle | approved |
| `repository/plugin-trust` | Whoever can push to the coding-rules plugin's repository can weaken the review gates and run code on the maintainer's machine at the next plugin update | The maintainer's own repository, as with the shared libraries (#65); the plugin isn't part of the build or the release | approved |

## Test harnesses and the shared test instance

The extension's contract harness (`extension/tests/contract/`: setup, ChurchTools session, OAuth code fetcher,
instance helpers, recording), the backend sandbox it starts (`backend/tests/Sandbox/`, also used by ct-radius),
`scripts/sanitize-fixture.js`, and the backend's destructive runs against a live instance (the load suite and the
cleanup contract case, `CleanupContractTest`) with their HTTPS router. Facts measured by the harness are in
`docs/reference/churchtools-platform.md`.

### Assets

- `CT_API_TOKEN` (the service user's login token) and the admin and normal test users' passwords from the backend's
  gitignored fixtures.
- The temporary OAuth client's secret, the sandbox's per-run `JWT_SECRET`, OAuth codes and backend tokens.
- The shared test instance's state: the installed extension's `settings`/`passwordStore`, the test users' rights,
  groups and OAuth clients.
- The production instance's persons and `passwordStore` (the load test and the cleanup contract case write, archive
  and delete).

### Attackers

| Attacker | Can do |
| --- | --- |
| Reader of test output (terminal, CI log, agent transcript) | Read anything printed in assertion messages, errors or unhandled rejections |
| Other local user or process on the developer's machine | Reach the sandbox's loopback port; read world-readable temp files; see process arguments in `ps` |
| A crashed or interrupted run | Leave temporary objects, grants, probe values or a running sandbox behind |
| A second contract run at the same time (the backend's contract suite, another developer or agent) | Delete or change the other run's objects |
| A compromised dev package | Run inside the sandbox process, which holds `CT_API_TOKEN` |
| Mistaken developer | Run the load suite or the cleanup contract case with a production `phpunit.xml` |

### Scenarios and mitigations

| Scenario | Mitigation | Residual risk | Tests |
| --- | --- | --- | --- |
| A credential shows up in test output | Error messages carry method, path, status and `redactBody` only (using the sanitizer's `SECRET_KEY`); OAuth errors name only parameter names; the login error names only the fixture id; `ctApiFor`'s last response interceptor passes errors through `scrubAxiosError`, so `config`/`request` with `Authorization: Login <CT_API_TOKEN>` never reach an unhandled rejection | – | `helpers.unit.test.ts` |
| Credentials visible in `ps`, files or git | The sandbox gets everything through its environment (`/proc/<pid>/environ` is owner-only); its arguments are the port and `backend/tests/Sandbox/router.php`; `backend/tests/Sandbox/credentials.php` holds no values; cache and log folders under a `0700` `mkdtemp`, deleted on stop; recorded fixtures `0600` in a `0700`, gitignored folder | – | – |
| Another local user talks to the sandbox (127.0.0.1) | Only `POST /v1/auth/token` works without a token, and it needs a fresh ChurchTools code; the JWT secret is 256 random bits per run; no `CLEANUP_TOKEN`, so no cleanup route | – | – |
| The `https→http` mapping or `HTTPS=on` leaks into production | `vi.stubGlobal` in test code only, for `https://backend.contract.invalid` (never resolves); `HTTPS=on` only in `backend/tests/Sandbox/router.php`; `backend/public` and `src/backend/http.ts` don't have it | – | – |
| The run changes real data on the test instance, or leaves a normal test user with "login to external system" or an OAuth client | The backend half refuses to start if a touched fixture person has a `passwordStore` entry; temporary groups and clients carry one name and are removed (also stale ones at start); the login right is granted for the temporary client only and removed with a grant comparison, also in `tearDownAfterClass` and on setup failure; the real subject writes only to `passwordStore` (found by name) and a missing category fails the case; `CtSession` checks every absolute URL (any scheme) against the instance origin | Only the shared test instance, never production | `helpers.unit.test.ts`, `AdminGroupContractTest` |
| A crashed run leaves things behind | The next start removes stale groups and clients by name (and first the normal user's login right for a stale client); the PHP child is killed on `exit`, `SIGINT` and `SIGTERM`; stale `cps-backend-sandbox-*` folders of the own uid are removed at start (others ignored); `passwordStore` probe leftovers make the next run refuse to start (fail closed, documented) | Not on `SIGKILL` of the test process | `helpers.unit.test.ts` (`sweepStaleDirs`) |
| Two contract runs at the same time on one instance | Not prevented; `extension/docs/development.md` says one run per instance at a time | The runs delete each other's objects and fail loudly | – |
| Recorded fixtures keep personal data | `sanitize-fixture.js` blanks secret keys, names, contact keys, the host, JWTs, e-mails and long opaque runs, and replaces `comment`, `memo`, `country`, `dateOfBirth`, `job`, `sexId`, `imageUrl`/`familyImageUrl`; long runs are kept only when they look like a lower-case URL path | Still a denylist; new ChurchTools fields need adding | `sanitize-fixture.test.js` |
| The sandbox's settings/admin/machine-client override (`CPS_SANDBOX_*`, `SandboxChurchTools`) reaches a real deployment, so a host variable could switch off the primary-password check, name an admin group or add a reader | The wrapper lives in `backend/tests/Sandbox/` (namespace `CtPassStore\Tests\Sandbox`, autoload-dev only); only the sandbox router (through `SandboxApp`) creates it; nothing in `backend/src`, `public`, `bin` or `config` reads `CPS_SANDBOX_*` or names `Tests\Sandbox`; the build ships only `public/`, `src/`, `bin/cleanup.php` and the config examples with `composer install --no-dev`, so neither the file nor its autoload entry ships; the router starts the backend through `Kernel::bootstrap()` | A git-checkout install with dev packages can autoload the class, but nothing creates it there | `ProductionCodeStaysCleanTest`, `SandboxAppTest`, `RouterTest`, `BuildScriptTest::testTheTargetHasExactlyTheShippedLayout` |
| The settings variants or the admin subject change the shared instance (settings written, a group created, someone made admin) | The override is read-side only: exactly two booleans replaced in the settings value as read; a made-up `access` category with id `-1`; every write to the overridden categories throws `LogicException`; the admin group is an existing group the normal user is already an active member of, found with a read-only `GET /persons/{id}/groups`; only the normal user holds the temporary client's login right and the JWT secret is per run | – | `SandboxChurchToolsTest` |
| `CPS_SANDBOX_MACHINE_CLIENTS` makes the sandbox accept machine clients not registered on the instance; whoever holds a listed private key reads the whole `passwordStore` of the shared test instance (a key reused or committed in ct-radius, another local user, the variable set where `router.php` runs) | Test code only (row above); read-side only; the backend's `AccessParser` is the only judge of the entries; token verification unchanged; a sandbox token is useless at a real backend as long as the caller uses a fresh key per run; the environment is owner-only. Caller duties (a key per run, kept in memory, only `entries:read`) are in `backend/docs/development.md` | This repo can't enforce the caller duty (accepted, approved) | `SandboxChurchToolsTest` |
| A machine-client list that decodes but can't be re-encoded (`[1e400]`) passes the start check and makes every access read fail | The access value is encoded once in `wrap()`; a failure refuses the start (500) | – | `SandboxChurchToolsTest::testKeepsTheJsonErrorAsTheCauseWhenAListCanNotBeHandedOn` |
| A compromised dev package's autoload file runs inside the sandbox process, which holds `CT_API_TOKEN` | The router loads its classes through `tests/Sandbox/autoload.php`, so it works on a `--no-dev` install; `backend/docs/development.md` advises `composer install --no-dev --no-plugins --no-scripts` without the token in the environment | Callers that still install dev packages (the extension's harness in a developer checkout, ct-radius' parity run) (#70) | `RouterTest::testRouterStartsOnANoDevInstall`, `testTheSandboxAutoloaderLoadsOnlyItsOwnPrefix` |
| The run locks the normal test user out of ChurchTools (failed `POST /login`) | The wrong-password cases run for the strict/user subject only: 3 deliberately failed ChurchTools logins per run, each followed by a successful one; `patientApi` never resends a PUT/DELETE whose primary password differs from the correct one; the harness's own login retries only `429` and never a refused login; the backend login is never retried; `extension/docs/development.md` states the count | ChurchTools' lockout policy for the test instance is unknown (#46) | `patience.unit.test.ts` |
| A hook or case times out while a rate-limit wait runs, `afterAll` cleans up, and the still-running set-up or case creates objects afterwards | `hookTimeout` 900 s (above the 540 s worst case of the set-up's three fixture logins), `testTimeout` 600 s; leftover client and grant are removed at the next start; a leftover entry makes the next run refuse to start; sandbox children die with the test process | A case past its `testTimeout` can still write after cleanup (fails closed at the next start) | – |
| The load suite or the cleanup contract case runs against a production instance (a wrong `phpunit.xml`, a plain `vendor/bin/phpunit`, `composer test:contract`) and creates persons, sets real persons' passwords and runs the cleanup with `apply` | Both share their rails (`LiveRun`). Explicit opt-in `CPS_LOAD_TEST=1` or `CPS_CLEANUP_CONTRACT=1` (exactly `1`), checked first in `setUpBeforeClass` before any prerequisite, `credentials.php` or request; `phpunit.xml.dist` and `phpunit-example.xml` set `defaultTestSuite="Unit,Api"`; `CT_API_URL` of `phpunit.xml` must equal the one in `credentials.php` (only a trailing slash may differ; an empty one is refused); a STDERR reminder; baseline values are checked, never deleted, and teardown verifies them; teardown deletes exactly the persons and values the run created (also after a failed create), archiving or deleting a person the run didn't create is refused before anything is sent; before every cleanup with `apply`, a dry run must have checked everyone and found no gone person the run didn't make gone, or the run stops, so the baseline entry of a person who was already gone before the dry run isn't deleted (one flag per channel, so a CLI dry run never unlocks the web apply and a web dry run never unlocks the CLI apply; fails closed: a web dry run must be `complete` with `gone` at most the run's gone persons, so one that hits the 20-second deadline stops the run; a CLI dry run must exit `0` and its summary must count exactly the persons it names, all of them the run's); after each cleanup the store check stops the run if a baseline value disappeared, and teardown reports it | An explicit opt-in with a production `phpunit.xml` (#50). The web dry run's answer holds counts only, so if one of the run's gone persons isn't reported gone, a baseline person who is gone can take its place unnoticed; and a baseline person who becomes gone between the dry run and the apply (another user of the shared test instance) loses the entry. Both are detected afterwards, not prevented | `OptInTest` (both classes skip without their opt-in), `SameInstanceTest`, `RunEntriesTest`, `TestPersonsTest`, `LiveRunTest`, `DryRunGuardTest` |
| Someone else on the shared test instance writes a `passwordStore` entry, during a load run, for one of the existing persons the load test picked as candidates (persons without an entry at the baseline), and the run deletes it | The load test writes only for persons without a baseline entry and never for fixture users or the service user; the store check stops the run on a value for a person outside the run's own persons and candidates; baseline values are never deleted | A value for a candidate person that appears during the run is adopted as the run's own (`LiveRun::store($alsoOwn)`, `RunEntries::teardown`) and deleted in teardown without a report, since teardown can't tell it from a value the backend created for the run (a `PUT`). Test instance only; `backend/docs/development.md` ("Load test") says that nobody else, including other projects' contract runs such as ct-radius's, may write entries on the instance during a load run | `LiveRunTest`, `RunEntriesTest` |
| Sandbox of the load test or the cleanup contract case, or the load results, leak on a shared machine | Sandbox folder `0700`, `credentials.php` `0600`, removed in teardown; results name person IDs only; `ResultsFile` creates the results with `fopen(…, 'x')` under umask `077` (mode `600`), random default name, refuses a symlink before the open and checks the inode/device afterwards, writes through the handle only, never overwrites | With an attacker-chosen `LOAD_RESULTS_FILE` in a shared folder, a link swapped in between the check and the open can make PHP create an empty `600` file at its target before the run is refused | `ResultsFileTest`, `LiveSandboxTest` |
| A create request of the load test or the cleanup contract case (`POST persons`, `POST` of a value) times out at the client after ChurchTools already did it | `ChurchToolsCalls` never sends a `POST` again after a transport error: the call fails and the run's teardown deletes what it recorded; a `429` (not processed) and the other requests are still repeated. A value that was made twice anyway is adopted by the store check and removed in teardown, and a leftover value fails the baseline verification | A person created by a `POST` whose answer was lost is never recorded, so teardown doesn't delete it and nothing reports it; it stays on the test instance as an active "CtPassStore …" person without an entry | `ChurchToolsCallsTest` |
| The HTTPS router (`BackendSandboxManager`) of the load test and the cleanup contract case is reachable from the network | Binds `localhost`/`127.0.0.1`; test-only, never shipped (the build ships no `tests/`) | – | `BackendSandboxRouterTest`, `BuildScriptTest::testTheTargetHasExactlyTheShippedLayout` |
| A probe script with the service user's token stays on the shared web host used for load measurements | Not in the repository | Whether it was removed is for the maintainer to confirm (rotate the token if it was web-reachable) | – |

### Accepted risks

| # | Risk | Reason | Status |
| --- | --- | --- | --- |
| 39 | The contract run needs the admin fixture's password and a temporary "login to external system" grant for the normal test user | Test instance only | approved |
| 40 | One wire check of the "admin" backend subject uses a token minted with the sandbox's own secret; the admin subjects otherwise log in for real on a sandbox whose made-up `access` names an existing group of the normal user | The test instance has no admin group | approved |
| 46 | A contract run makes 3 deliberately failed ChurchTools logins for the normal test user, never resent | Test instance only; its lockout policy is unknown | approved |
| 76 | A machine client in ct-radius' contract run can read every `passwordStore` entry of the shared test instance through the sandbox, as a real `entries:read` client could | The instance holds only test data; by caller duty (`backend/docs/development.md`) the key is generated per run and kept in memory, which this repo can't enforce | approved |
| 50 | Developer tooling trusts the developer's machine: the load test, the cleanup contract case and the contract suites read the real `credentials.php`/`phpunit.xml` and write to the instance they name | The documented "test instance only" rule, the opt-in and the URL equality check | approved |
| 70 | Callers that still install dev packages (the extension's contract harness from the developer checkout, ct-radius' parity run) run dev-package autoload files next to the test instance's API token | Test instance only; mitigation: the `--no-dev` install in `backend/docs/development.md` | approved |

## Accepted-risk index

Every accepted risk; the sections above give the reason. #74 is the extension spec decision E15.

| # | Section | Risk | Status |
| --- | --- | --- | --- |
| 1 | Backend: authentication | The 15-minute window after removal from the admin group | approved |
| 2 | Backend: authentication | Changing the admin group takes up to 20 minutes | approved |
| 3 | Backend: authentication | ChurchTools system admins and the service user are trusted | approved |
| 4 | Backend: authentication | A stolen `JWT_SECRET` forges admin tokens (see #78) | approved |
| 5 | Backend: authentication | Every role in the admin group counts | approved |
| 6 | Backend: authentication | An access-only outage blocks logins | approved |
| 7 | Backend: authentication | Up to 100 sequential group pages per login | approved |
| 8 | KV store | The extension has the user's full ChurchTools session | approved |
| 9 | KV store | Concurrent saves can still overwrite each other (no compare-and-set) | approved |
| 10 | KV store | Settings editors are trusted for content | approved |
| 11 | KV store | Not used: both sides read duplicates fail-closed | withdrawn |
| 12 | Backend channel | Read-parity gap for stored addresses with bidi controls in the host (extension fails closed) | approved |
| 13 | Backend channel | The backend is trusted for content within the contract (see #78) | approved |
| 14 | Backend channel | Redirects are failures | approved |
| 15 | Login | The backend token isn't revoked on ChurchTools logout | approved |
| 16 | Login | Login data of an abandoned page login stays in `sessionStorage` | approved |
| 17 | Login | A bogus callback during a running page login aborts it | approved |
| 18 | Password policy | No blocklist or strength meter for custom secondary passwords | approved |
| 19 | Password policy | ct-radius runs a copy of the shared fixture; a stale copy after a change here | approved |
| 20 | Password policy | A copied generated password stays in the clipboard | approved |
| 21 | Password policy | Switching off `requirePasswordForPasswordChange` allows one-click replacement at an unlocked screen | approved |
| 22 | Password policy | The generated password is shown in clear by default | approved |
| 23 | Password policy | The typed ChurchTools password stays in memory while the form is open | approved |
| 24 | Password policy | A write that lands after leaving the page replaces the password unseen | approved |
| 25 | App state | Frame follows the stored token's `admin` flag without a round-trip | approved |
| 26 | App state | Settings editors get the settings pages in `backend-error` | approved |
| 27 | Passwörter verwalten | The users-group restriction is a UI convenience | approved |
| 28 | Passwörter verwalten | Replace without a question after a concurrent change | approved |
| 29 | Passwörter verwalten | The member list is read once per visit | approved |
| 30 | Passwörter verwalten | The target's person ID ends up in the browser history | approved |
| 31 | Settings pages | Repair is reachable only when `settings` break during a visit | approved |
| 32 | Zugriff | Not used: fingerprints use node-forge's SHA-256 | withdrawn |
| 33 | Zugriff | `createdBy` keeps the creator's person ID | approved |
| 34 | Zugriff | Whoever writes `access` (normally only the operator) is trusted to manage machine clients (detection: backend `notice` log) | approved |
| 35 | Build/dev | Demo state in `localStorage` of the dev origin | approved |
| 36 | Build/dev | Real mode covers the ChurchTools side only | approved |
| 37 | Build/dev | Local processes and users can use the real-mode proxy | approved |
| 38 | Build/dev | A login token is a long-lived credential | approved |
| 39 | Test harnesses | The contract run needs the admin fixture's password and a temporary login grant | approved |
| 40 | Test harnesses | One wire check of the admin backend subject uses a token minted with the sandbox secret | approved |
| 41 | KV store | Category names are trusted | approved |
| 42 | Whole system | Whoever can upload the extension module replaces its code | approved |
| 43 | Repository, CI, release | Dependencies in the release build are trusted (the attestation vouches for what they build) | approved |
| 44 | Repository, CI, release | Runner image, Node 24 and Composer v2 float (only actions and gitleaks are pinned) | approved |
| 45 | KV store | A keepable planted duplicate with `revision` = `MAX_REVISION` blocks resolving in the extension (availability only) | approved |
| 46 | Test harnesses | A contract run makes 3 deliberately failed ChurchTools logins for the normal test user | approved |
| 47 | Zugriff | „Zugriff“ reads every member of the users and admin groups to count them | approved |
| 48 | Repository, CI, release | Moderate advisories in dev-only npm dependencies tolerated while CI gates on `high` | approved |
| 49 | Backend hosting | Host PHP configuration is outside the backend's control | approved |
| 50 | Test harnesses | Developer tooling trusts the developer's machine and writes to the instance its config names | approved |
| 51 | Gone-persons cleanup | No cap on how many entries one cleanup run deletes | approved |
| 52 | Gone-persons cleanup | Deleted persons' IDs stay in the logs for up to 14 days | approved |
| 53 | Setup, migration, backup | Setup mode open to the first caller until the binding check | approved |
| 54 | Setup, migration, backup | Private key and its password pass through the operator's browser and computer | approved |
| 55 | Setup, migration, backup | The operator can plant `passwordStore` entries through a restore | approved |
| 56 | Setup, migration, backup | The backup file is unencrypted | approved |
| 57 | Setup, migration, backup | Restore and migration aren't atomic | approved |
| 58 | Setup, migration, backup | Brute-force counters and replay cache start empty after a migration | approved |
| 59 | Setup, migration, backup | `setPersonPassword` is legacy AJAX; manual step as fallback | approved |
| 60 | Setup, migration, backup | A restore during a cleanup run can conflict with it | approved |
| 61 | Setup, migration, backup | The operator keeps an unrestricted `view custom category` (`-1`) on the module | approved |
| 62 | Setup, migration, backup | An OAuth client created in step 7 is orphaned by a reload or closed tab | approved |
| 63 | Setup, migration, backup | A tab closed on the „someone else“ page leaves the new client and a password the stranger received | approved |
| 64 | Setup, migration, backup | A hostile server at the address the operator types passes the binding check | approved |
| 65 | Shared libraries | Whoever can push to a library repository reaches both projects at their next update | approved |
| 66 | Shared libraries | The wizard's privileged calls are shared with ct-radius | approved |
| 67 | Setup, migration, backup | A planted complete layout-2 `settings` value pre-empts the migration (no `setupCompleted`) | approved |
| 68 | Setup, migration, backup | Backup and restore grant the operator `view custom data` on every category for good | approved |
| 69 | Setup, migration, backup | The rights cleanup misses grants nobody holds right now | approved |
| 70 | Test harnesses | Callers that still install dev packages run their autoload files next to the test instance's API token | approved |
| 71 | Tuning file | Operators are trusted | approved |
| 72 | Tuning file | Stricter values can hurt availability | approved |
| 73 | Backend build | No content scan of the built folder | approved |
| 74 | Backend channel | The settings editors (normally the operator) are trusted with `backendUrl` (extension spec E15) | approved |
| 75 | Setup, migration, backup | A foreign service user the operator confirmed keeps S1–S4 after a failed check | approved (with the level for own data in S4) |
| 76 | Test harnesses | A machine client in ct-radius' contract run reads the shared test instance's entries | approved |
| 77 | Login | vue-router keeps route paths and scroll offsets in `sessionStorage` | approved |
| 78 | Backend hosting | Someone who runs code on the backend's web host gets the accounts and passwords passing through it and can plant or delete entries and change ChurchTools lastingly; not the stored secondary passwords | approved |
| 79 | Backend hosting | Anonymous requests can grow the log without a size limit | approved |
| 80 | Setup, migration, backup | A restore doesn't show changed `settings` fields other than `backendUrl` | approved |
| `repository/plugin-trust` | Repository, CI, release | The coding-rules plugin's repository is trusted | approved |
| `setup/new-group-rights` | Setup, migration, backup | A group change that stops before the `access` write can leave rights on a new group that is given up | approved |
| `setup/planted-view-group` | Setup, migration, backup | Finishing a planted group change can take the admins' „view group“ on a church group | approved |
