# Changelog

All notable changes to the PHP backend. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The release waits for ct-radius to be adapted to the new backend (see `TODO.md`, "Release 0.1.0"): the `0.1.0` section is still marked `Unreleased`, and
`bin/release-check.php` accepts only a real date (`YYYY-MM-DD`), so it fails until the date is set on release day.

## [0.1.0] - Unreleased

A rewrite of the old backend (spec section 10). The API is not compatible with the old one.

### Changed

- **Breaking for existing installations:** the service user needs the persons right (`churchdb` `view`, `view alldata` for
  every department, `view archive` and `view hidden persons`; see `docs/configuration.md`). Without it `GET /v1/test` fails and
  every read of another person's entry fails with `500 misconfigured`, RADIUS logins included.
- `CORS` is no longer read from `credentials.php`: the backend allows only the ChurchTools instance of `CT_API_URL`
  (`https://host[:port]`). An old `CORS` line is ignored and can be deleted; `GET /v1/test` says so. The setup no longer
  writes it.
- The contract sandbox (`tests/Sandbox/`) no longer reads `CPS_SANDBOX_CORS_ORIGIN`; its origin comes from
  `CPS_SANDBOX_CT_API_URL`. A caller that still sets the variable keeps working (it is unused); ct-radius may drop it from
  its contract tests.
- All routes live under `/v1/`; the old paths `/entries/{id}` and `/test` answer `404 not-found`.
- Users log in once with ChurchTools OAuth (`POST /v1/auth/token`) and get a 15-minute backend token. The backend no
  longer receives the permanent ChurchTools login token and makes no ChurchTools call per request.
- Machine clients (ct-radius) sign an Ed25519 JWT for every request and are registered in the `access` category;
  `readAccessUsers` is removed.
- Admins come from a ChurchTools group: the members of the admin group named in `access` are admins, the backend signs
  the role into the user token (`admin`) when it issues it, and `adminUsers` in `settings` is no longer read.
- The `access` category (`groups.admins.groupId`, `machineClients`) is new; the service user needs `view custom
  category` and `view custom data` on it, and no write right.
- The login answer has `admin` and `version`.
- **Updating from the old version:** machine clients (e.g. ct-radius) and admins work only once the new `access`
  category is written. Writing it is the job of the extension's migration assistant („Datenumstellung“): delete all
  files of the old backend first (including `config/credentials.php`), upload this version and run the assistant right
  away. ct-radius stops working until it is updated and registered as a machine client. Without `access`, nobody
  is an admin and ct-radius logins (machine clients) are refused; the cause is in the backend log (`warning`).
  `GET /v1/test` (admins only) checks a working installation.
- Errors are RFC 9457 problem details; clients switch on `type` (see `docs/problems.md`). A wrong primary password is
  `403 invalid-primary-password`, an invalid custom password `400 password-invalid` with `violations`, a missing entry
  `404 entry-not-found`.
- `GET /v1/test` is for admins only and reports the version; `?write=1` also tests writing to `passwordStore`.
- `credentials.php` needs `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` and `JWT_SECRET`; `LOG_LEVEL` is new.
- PHP needs the extensions `mbstring` and `sodium`; `composer.json` requires them.
- The ChurchTools client is an own small implementation instead of `churchtools/php-client`.
- **The public key must use the exponent 65537** (RSA, at least 4096 bits). An installation whose key in
  `encryptionSettings` has another exponent fails closed after the update: setting a password fails with
  `500 misconfigured` until a new key pair is made. Every key made by the extension's setup assistant and by the old
  setup uses 65537, so this affects only a key made by hand.
- **For ct-radius's contract tests:** the sandbox router moved to `backend/tests/Sandbox/router.php`;
  `CPS_SANDBOX_BACKEND_DIR` is dropped (derived from the router's location). `composer install --no-dev` is enough and
  recommended; the router loads the sandbox classes itself.
  Start contract and install advice: `backend/docs/development.md`.

### Added

- Optional `config/tuning.php` (template `config/tuning-example.php`, guide in `docs/configuration.md`, "Tuning"): the
  ChurchTools timeout, the settings/`access` cache, the cache of the extension's IDs, the person cache, the web-cleanup
  deadline and the cleanup cooldown can be changed within fixed ranges. Values that back a security promise (cache
  times, deadline, cooldown) can only move in the stricter direction. Unknown keys or values out of range answer
  `500 misconfigured`; setup mode ignores the file; `GET /v1/test` lists the changed values in the check `Tuning`.
- Read check: `GET /v1/entries/{id}` of another person's entry answers `404 person-not-found` for a deleted or archived
  person, so their password stops working within 10 minutes. "Exists" is cached for 10 minutes, "gone" is never cached.
- `PUT /v1/entries/{id}` refuses deleted and archived persons with `404 person-not-found`.
- Cleanup of gone persons: `php bin/cleanup.php [--apply]` for server cron (dry run by default, exit codes 0, 1, 2) and the
  web-cron endpoint `POST /v1/cleanup[?apply=1]`, which is off unless `CLEANUP_TOKEN` is set in `credentials.php` and
  runs at most once per 10 minutes.
- `GET /v1/test` checks the persons right, the `access` category (readable, admin group set) and the length of
  `CLEANUP_TOKEN`.
- New problem types `person-not-found`, `cleanup-running` and `cleanup-too-soon`.
- Cache for module and category IDs (1 hour), settings and the public key (5 minutes), with HMAC-protected files.
  Changes to machine clients take up to 5 minutes to apply. Adding an admin takes effect at their next login, removing
  one up to 15 minutes later (token expiry), and a changed `groupId` after up to 5 minutes (cache) plus a new login.
- Limits: 5 wrong primary passwords per person and 15 minutes; per address 30 logins and 60 rejected tokens per minute,
  plus 100 logins per minute overall.
- Security headers, exact CORS matching, the `https-required` problem type and `405` for `HEAD`.
- Audit log: every password change and deletion names who made it and whose password it was, by ID
  (`User 100 set the password of person 10.`), so an admin's change of another person's password is attributable. A
  change of the enabled machine clients (ID, permissions, key fingerprints as the extension shows them), of the admin
  group or of `backendUrl` is logged at `notice` (old and new), the first values once as "first seen"; each machine
  client gets a usage summary at most once per hour (request count and addresses since the last summary, kept at most
  14 days). Unicode control and format characters in log lines are escaped.
- Daily rotated logs (14 files), the version in every error log entry, `bin/build.sh` (builds the upload-ready folder from
  the commit, with permissions) and a release workflow with `bin/release-check.php`.
- Optional OPcache template `config/php.ini-example` for hosts that read a `php.ini` per folder. It also turns
  `display_errors` and `display_startup_errors` off, `log_errors` on and `expose_php` off, and sets
  `opcache.validate_permission` and `opcache.validate_root` for caches shared between hosting accounts.
- `GET /v1/test` reports whether OPcache is on and checks for changed files (check "OPcache", never fails), so no
  `phpinfo()` page is needed.
- `public/.htaccess` denies hidden files (such as `.user.ini`) and `php.ini` itself, also when `public/` is the web
  root, independent of the rewrite rules.

### Fixed

- When ChurchTools hides a person's login name (`cmsUserId`), the setup and the login name the missing right
  („Sicherheitslevel eigene Daten sehen“) instead of a general `502 upstream-invalid`; the setup reports it as a failed
  check (`422`).
- `credentials.php` is never printed when its opening `<?php` is missing or text stands before it, neither in a response
  nor by `bin/cleanup.php`. If a server ran an earlier version with such a file, rotate every secret in it.
- Security updates of the bundled libraries: phpseclib 3.0.60, Slim 4.16.3, slim/psr7 1.9.0, Guzzle 7.19.1 and
  guzzlehttp/psr7 2.13.8. `composer audit` reports nothing.
- A malformed `Host` header no longer ends in a PHP error with a bare `500`; the request gets its usual answer.
- Wrong HTTP methods and unknown routes now answer `405` and `404` instead of crashing.
- `{id}` is validated (`400 invalid-id`) instead of cast to an integer.
- Request bodies that aren't JSON objects, invalid settings and a missing configuration are rejected with clear errors.
- Custom passwords have a maximum length; generated passwords no longer use `str_shuffle`.
- Duplicate or broken entries in `passwordStore` no longer break reading and writing.
- Network errors, timeouts and `5xx` during the primary password check no longer count as a wrong password.
