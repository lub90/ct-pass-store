# Developing the backend

Everything you need to work on the PHP backend (`backend/`): the test layers, the setup for the tests against a real
ChurchTools instance, the contract sandbox that ct-radius uses, building the upload folder, and releasing. Setup for
admins is in [`docs/setup.md`](../../docs/setup.md); the design is in
[`docs/specs/backend-spec.md`](../../docs/specs/backend-spec.md); the contributor workflow is in
[`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## Test layers

The backend has five test layers (see [`docs/specs/backend-spec.md`](../../docs/specs/backend-spec.md), section 6.6):

| Layer | Suite | Needs | Command |
| --- | --- | --- | --- |
| Unit tests | `Unit` | nothing | `composer test` |
| API tests (the whole app with a fake ChurchTools) | `Api` | nothing | `composer test` |
| Build tests (the real `bin/build.sh` on a throwaway git repository) | `Build` | git, Composer (network or cache) | `composer test:build` |
| Contract tests | `Contract` | a ChurchTools test instance, one fixture, local config | `composer test:contract` |
| Cleanup contract case (part of `Contract`) | `Contract` | as the load test, with the opt-in `CPS_CLEANUP_CONTRACT=1` | `CPS_CLEANUP_CONTRACT=1 composer test:contract` |
| Load test | `Load` | a ChurchTools test instance, the fixtures, local config, an admin token, the opt-in `CPS_LOAD_TEST=1` | `CPS_LOAD_TEST=1 composer test:load` |

`composer test` runs the unit and API tests with the shared configuration `phpunit.xml.dist`. They need no network
access and also run in the CI. A plain `vendor/bin/phpunit -c <file>` without a suite or path also runs only `Unit` and
`Api`: both `phpunit.xml.dist` and `phpunit-example.xml` set `defaultTestSuite="Unit,Api"`. `composer check` runs code style, PHPStan and these tests together, like the CI.

The unit tests that talk to a forked local server over the real cURL transport (TLS rejection CC-15, the pinned client
CC-22 and response headers CC-23) need the `pcntl` and `posix` extensions. Without them they are skipped locally, but
they fail when the `CI` environment variable is set (GitHub Actions sets `CI=true`), so the CI can't silently drop them;
the CI's setup-php installs both (`tests/Support/ForkRequirement.php`).

The contract tests run only on demand, before each release, with your local `phpunit.xml`. They check only what a fake
can't prove: that ChurchTools behaves as the backend assumes, and that the backend works against it. If something they
need is missing, they abort with a message that says what's missing.

Other checks:

- `composer cs` / `composer cs:fix`: check or fix the code style (PHP-CS-Fixer)
- `composer stan`: static analysis (PHPStan, level 6, no baseline: every finding is fixed).

## API tests

Tests of the complete Slim app in-process: real HTTP requests and responses, with ChurchTools replaced by
`tests/Support/FakeChurchToolsClient`. No network access. See [`docs/specs/backend-spec.md`](../../docs/specs/backend-spec.md), section 6.6.

- `ApiTestCase` builds the app through `CtPassStore\Kernel::create()` with the fake, a test logger and test
  settings, and offers `request()`, `assertProblem()`, `seedEntry()`, `storedEntries()` and `decrypt()`. Every request
  carries the server params `REMOTE_ADDR` and `HTTPS=on`; a test that builds its own request uses `serverRequest()`
  (which can drop or change `HTTPS`) and `send()`.
- The fake records every call (`calls()`, `writeCount()`), so tests can assert that a request wrote nothing, and can
  make single calls fail (`failNext()`).

## Tests against a real ChurchTools instance (Contract and Load)

> **Only ever run `Contract` and `Load` against a dedicated TEST instance, never against a production instance.** They
> write to the instance: they create and delete entries, and the cleanup contract case and the load test also create,
> archive and delete persons and run the cleanup job with apply.

Neither suite is part of `composer test` or `composer check`; both need your local `phpunit.xml`.

## Contract test setup

You need:

- a **ChurchTools test instance** with the CtPassStore extension
- two **fixtures**: a test user and three test persons
- the backend's **`config/credentials.php`** for that instance
- a local **`phpunit.xml`**

### ChurchTools test instance

**Never use a production instance.** The tests write values with the reserved person ID `0` and the entry of one test
user, and delete them again; they never change settings or keys. The one exception is `AdminGroupContractTest`, which
creates and deletes an OAuth client and temporarily changes one fixture user's permissions (see the table below).

1. Upload the **ctpassstore** extension and run its setup, so the module, its categories, the settings and the public
   key exist. The settings must allow custom passwords without a primary password (for `LiveEntriesTest`).
2. Create the OAuth application for the backend (spec 3.3) and give the test user the right to use it.

### Fixture

`tests/Contract/fixtures/normal_users.json` with at least one user who may see the extension:

```json
[
    {"id": 101, "pwd": "the_password", "username": "the_username"}
]
```

The first user is used for the login contract cases and as the owner of the test entry. `LiveEntriesTest` skips if that
user already has an entry.

`tests/Contract/fixtures/person_status.json` with three test persons on the instance, an active one, an archived one
and a deleted one (their `GET /persons/{id}` answers `200`, `200` and `404`):

```json
{"active": 2849, "archived": 2852, "deleted": 2855}
```

The service user whose token is in `phpunit.xml` needs the persons right: `churchdb` `view`, `view alldata` for every
department, `view archive` and `view hidden persons`. Without it the person cases fail with a `403`.

### Configuration

1. Create `config/credentials.php` as described in the [configuration guide](./configuration.md), including `OAUTH_CLIENT_ID`,
   `OAUTH_CLIENT_SECRET` and `JWT_SECRET`.
2. Copy `phpunit-example.xml` to `phpunit.xml` and fill in `CT_API_URL` and `CT_API_TOKEN`.

Keep these files private: `chmod 600 config/credentials.php phpunit.xml tests/Contract/fixtures/*.json`.

### Running

```bash
composer test:contract
```

| Test | What it checks | Writes |
| --- | --- | --- |
| `ChurchToolsClientContractTest` | The shared client contract against real ChurchTools (the fake passes the same cases in the unit layer). Its OAuth cases send an unknown code and a wrong client secret. | Values with `personId` `0`, deleted again |
| `LiveEntriesTest` | The locally started backend (port 8091, several workers) with the instance's real settings and key: a round trip and parallel PUTs. | The first fixture user's entry, deleted again |
| `AdminGroupContractTest` | The admin-group check against real ChurchTools. Needs `fixtures/admin_users.json` (an account that may manage OAuth clients and person permissions) and `fixtures/normal_users.json`. | Creates the OAuth client "ctpassstore contract test" and deletes it again; temporarily grants the first normal fixture user the churchcore right "login to external system" for that client and removes it again (checked against the previous grants). A consent for that user stays in ChurchTools. |
| `NodeSignedMachineTokenTest` | A machine token signed with Node.js, as ct-radius signs it, passes the verifier. Skipped without `node`. | Nothing |
| `CleanupContractTest` | The real gone-persons cleanup (web cron and CLI), see [Cleanup contract case](#cleanup-contract-case). Skipped without `CPS_CLEANUP_CONTRACT=1`. | 6 persons and their entries, deleted again |

Notes on `LiveEntriesTest`:

- PHP's built-in server sets no `HTTPS` variable, so the backend would answer `400 https-required`.
  `BackendSandboxManager` therefore starts it with a router script that sets `HTTPS=on`, as a TLS front end would.

- Without the matching private key it compares ciphertexts with what ChurchTools stored. To also decrypt, add
  `<env name="CT_TEST_PRIVATE_KEY_FILE" value="/path/to/private.pem"/>` to your local `phpunit.xml`.
- `testParallelPutsHeal` prints how long the parallel PUTs took compared with a single one. A run in which ChurchTools
  couldn't be reached is reported as incomplete, never as passed.

### Tokens without a browser

The real login needs a browser (OAuth). The contract tests therefore mint backend access tokens directly with
`UserTokens` and the `JWT_SECRET` from `config/credentials.php`, with the same claims `POST /v1/auth/token` issues.
Machine tokens are signed with a test key. This only works for test systems whose secrets you have.

## Cleanup contract case

> **Only against a dedicated TEST instance, never production.** It creates 6 persons, gives each an entry in
> `passwordStore`, archives 2 and deletes 2, and runs the cleanup job with apply, which deletes entries.

```bash
CPS_CLEANUP_CONTRACT=1 composer test:contract
```

`CleanupContractTest` (catalog LS-03) checks the real cleanup of spec 4.11 and 4.12 against the test instance. It
asserts; it measures nothing (the load test measures). `CPS_CLEANUP_CONTRACT=1` is its explicit opt-in, exactly like
`CPS_LOAD_TEST=1` for the load test: without it (or with any other value) the class is skipped before it checks its
prerequisites, reads `config/credentials.php` or sends any request, so a plain `composer test:contract` runs the other
contract tests as before. Set it on the command line for each run, never in your local `phpunit.xml`.

It needs what the load test needs (`admin_users.json` and an admin login token in `config/credentials.php`, see
[Load test](#load-test)), but no further persons on the instance. What it does:

1. Records the values in `passwordStore` (the baseline). They're never changed.
2. Creates 6 persons "CtPassStore Cleanup 01…06" and gives each an entry; archives 01–02 and deletes 03–04; 05–06
   stay active. Starts the backend in a sandbox, as the load test does.
3. Web cron: a dry run must report 4 gone persons and change nothing; then `?apply=1` until `complete` must remove
   exactly the entries of 01–04.
4. CLI: gives 01 and 03 an entry again; `bin/cleanup.php` (dry run) must name exactly these two and change nothing;
   `--apply` must remove exactly their entries.
5. Teardown, also after a failure: deletes the values and the 6 persons it created, removes the sandbox and asserts
   that `passwordStore` equals the baseline.

Both destructive runs share their rails (`tests/Support/LiveInstance/LiveRun`): the opt-in, the same-instance check,
the admin token and `admin_users.json`, the baseline, and the teardown of exactly what the run created. Before every
apply, a dry run must have checked every person and found no gone person the run didn't make gone; otherwise the run
stops before anything is deleted. For the CLI, the dry run must end with exit code 0, and its summary must count exactly
the persons it names, each of them one of the run's gone persons. For the web cron, whose answer holds counts only, the
dry run must be `complete` and its `gone` count must not exceed the run's gone persons. A web dry run that hits the
cleanup deadline (`complete: false`) therefore stops the run, which is most likely in a load run at 500 entries. The
sandbox already runs with the longest deadline, 20 seconds (`CLEANUP_DEADLINE_SECONDS` can only lower it, spec 4.12),
so the remedy is a test instance with fewer persons with entries, e.g. after cleaning it up. Each channel needs its
own dry run: a CLI dry run never unlocks the web apply, and a web dry run never unlocks the CLI apply. A `POST` (a new
person, a new value) is never sent again after a transport error (`ChurchToolsCalls`): the run fails and its teardown
deletes what it recorded.

## Load test

> **Only against a dedicated TEST instance, never production.** The load test creates 20 persons, writes up to 500
> entries into `passwordStore`, archives and deletes persons, and runs the cleanup job, which deletes entries.

```bash
CPS_LOAD_TEST=1 composer test:load
```

The environment variable `CPS_LOAD_TEST=1` is the explicit opt-in. Without it (or with any other value) the load test
is skipped with a message, before it checks its prerequisites, reads `config/credentials.php` or sends any request, so
it never runs by accident, e.g. with `vendor/bin/phpunit -c phpunit.xml tests/` or an IDE "run all". Set it on the
command line for each run, never in the `<env>` block of your local `phpunit.xml`: there it would make the opt-in
permanent.

A full run takes about 15 minutes; `composer test:load` turns off Composer's 300-second process timeout for it.

It measures the backend under realistic data sizes and writes the results to STDERR and to a new JSON file with mode
`600`, whose path it prints at the start (`[Load] Results file: …`). By default the file gets a random name in the temp
folder (`ctps-load-results-<random>.json`); `LOAD_RESULTS_FILE` chooses the path instead, which **must not exist yet**:
the run refuses an existing file or a symlink rather than overwrite or follow it. Point it into a folder only you can
write to (not a shared one such as `/tmp` itself). The results name person IDs only. What the
run measured at 50, 200 and 500 entries is in the backend spec, section 6.1 "Store size".

It needs everything the contract tests need, and:

- `tests/Contract/fixtures/admin_users.json` with one admin user (`[{"id": 1, "username": "...", "pwd": "..."}]`)
- `config/credentials.php` whose `CT_API_TOKEN` is an **admin** login token of the same instance as `phpunit.xml`. It
  is used only to create, archive and delete the 20 load persons; the backend under test runs with the minimal
  service user's token from `phpunit.xml`.
- enough persons on the instance: it gives up to 480 existing persons without an entry one entry each
- nobody else writing `passwordStore` entries on the test instance during the run, including other projects'
  contract runs such as ct-radius's: the run stops when a value appears for a person it doesn't use, and a value that
  appears for one of its candidate persons is taken as its own and deleted in teardown

What it does, strictly sequentially and paced below the ChurchTools rate limit (it waits out `429`s and records them):

1. Records the values in `passwordStore` (the baseline). They're never changed.
2. Creates 20 persons "CtPassStore Load 01…20" and gives each an entry, then existing persons (not the fixture users,
   not persons with an entry) entries in stages: 50, 200, 500 in total.
3. At each stage, against a backend in a temporary sandbox (copies of `public/index.php` and `bin/cleanup.php`,
   symlinked `vendor/`, its own `config/`, `cache/`, `logs/`, generated `credentials.php` with a random
   `CLEANUP_TOKEN`): `GET /v1/entries/{id}` as admin for 50 persons with an empty persons cache and again cached,
   `PUT` for 20 entries the run created, and `GET /v1/test`. For comparison, it also times the KV list and one person
   lookup directly, and an unauthenticated request (PHP start-up only).
4. Archives 10 load persons and deletes 10 and times the web cron (`POST /v1/cleanup`, dry run, then `?apply=1` until
   `complete`, removing the sandbox's cooldown record between calls), then `bin/cleanup.php` (dry run, then a few
   gone entries again, dry run and `--apply`). It doesn't check what the cleanup removed (the
   [cleanup contract case](#cleanup-contract-case) does); a failed request still stops the run, and so does a dry
   run that is incomplete or finds gone persons the run didn't make gone (see the rails under
   [Cleanup contract case](#cleanup-contract-case)).
5. Teardown, also after a failure: deletes the values it created, deletes the 20 persons, removes the sandbox and
   checks that `passwordStore` equals the baseline. A failed check is printed loudly.

The run never changes the settings in ChurchTools. The fixture admin needs no entry anywhere: the run signs its token
itself, with `admin: true` (the admin role is a claim of the backend token, from the admin group). The sandbox's own
settings cache gets a copy of the instance's real settings.

## Contract sandbox (interface for ct-radius)

The extension's and ct-radius's contract tests start the backend locally on PHP's built-in server, through
`backend/tests/Sandbox/router.php`. It starts the backend through `Kernel::bootstrap()` as `public/index.php` does and
passes in a ChurchTools client wrapped in `SandboxChurchTools`; the settings variant, admin group and machine clients
of the sandbox replace the instance's values in what the backend reads, never in ChurchTools. Test code only: nothing
in `src/` or `public/` knows it, and the release zip doesn't contain it. The router loads its sandbox classes itself
through `tests/Sandbox/autoload.php`, so the backend needs only `composer install --no-dev`. The sandbox's own
checks are `tests/Unit/Sandbox/` (run by `composer test`). `tests/Sandbox/` is not the backend's own contract-test
server (`tests/Contract/Helpers/BackendSandboxManager`); that one is separate.

**Start contract:** run `php -S 127.0.0.1:<port> backend/tests/Sandbox/router.php` with `backend/public` as the working
directory and the variables below in the environment. The router builds the app in `tests/Sandbox/SandboxApp.php`
(the kernel's normal-mode app with the wrapped client). Ready: an unknown route answers `404`. Refused: the router
answers `500` with an empty body and writes the reason (naming the variable or rule at fault, never a value) to
stderr. Setup mode (`CPS_SANDBOX_SETUP_MODE=1`, extension-only) answers `200` on `/v1/setup` and `503` on every other
route. Poll an unknown route until it answers 404, and treat a 500 as a refused start.

`backend/tests/Sandbox/credentials.php` holds no values; everything comes from the PHP process's environment. The
variables, all read by the router and `credentials.php`:

`CPS_SANDBOX_CACHE_DIR`, `CPS_SANDBOX_CT_API_URL`, `CPS_SANDBOX_CT_API_TOKEN`,
`CPS_SANDBOX_OAUTH_CLIENT_ID`, `CPS_SANDBOX_OAUTH_CLIENT_SECRET`, `CPS_SANDBOX_JWT_SECRET`, `CPS_SANDBOX_SETTINGS`,
`CPS_SANDBOX_SETTINGS_CATEGORY_ID`, `CPS_SANDBOX_ADMIN_GROUP_ID`, `CPS_SANDBOX_MACHINE_CLIENTS`.

The backend's directory is derived from the router's location. `CPS_SANDBOX_SETUP_MODE` and `CPS_SANDBOX_CONFIG_DIR`
are extension-only and not part of the interface.

"ct-radius's contract tests start this sandbox; renaming or removing any of these breaks them. Mention such a change in
the CHANGELOG." That CHANGELOG is `backend/CHANGELOG.md`.

- **Install advice:** run `composer install --no-dev --no-plugins --no-scripts` in a step that has no `CT_API_TOKEN` in
  its environment. The reason: with dev packages installed, `vendor/autoload.php` runs their autoload files on every
  request, inside the process that holds the token.
  `--no-plugins --no-scripts` also means no package code runs during the install itself. The extension's own contract
  harness still runs the sandbox from the developer checkout with dev packages (a residual, see
  `docs/threat-model.md`).
- **Test instance only:** run it only against a dedicated ChurchTools TEST instance, never production. Through the
  sandbox, a listed machine client reads every `passwordStore` entry of the instance.
- **Caller duties for `CPS_SANDBOX_MACHINE_CLIENTS`:** generate the key pair fresh for every run and keep it in memory
  only (never a fixed or committed key), because whoever holds a listed private key and reaches the sandbox's
  loopback port can call `GET /v1/entries/{id}`, and the sandbox reads `passwordStore` with the service user's
  `CT_API_TOKEN`, so that covers every stored entry of the shared test instance. List only the permission
  `entries:read`.
- Use a fresh `CPS_SANDBOX_CACHE_DIR` and `CPS_SANDBOX_JWT_SECRET` per run: the backend caches the access value for
  300 s in the cache dir (signed with the JWT secret), and logs go to `dirname(CACHE_DIR)/logs`; a reused pair would
  show the previous run's machine-client list for up to 5 minutes.
- **Refusals:** an empty or invalid `CPS_SANDBOX_CT_API_TOKEN` makes the router answer 500 itself (message on stderr,
  never the value) before the kernel starts. A malformed override is refused before the kernel's configuration check.

Also used by ct-radius (renaming any of these breaks ct-radius; mention it in `backend/CHANGELOG.md`):

- `PHP_CLI_SERVER_WORKERS` may be set in the sandbox's environment.
- The parity run uses `CtPassStore\Infrastructure\Crypto\RsaPasswordCipher`,
  `CtPassStore\Infrastructure\Kv\KvSettingsRepository`, `CtPassStore\Infrastructure\Kv\ExtensionData`,
  `CtPassStore\Infrastructure\Kv\KvSchema`, `CtPassStore\Tests\Support\FakeChurchToolsClient` and
  `shared/password-policy-cases.json`.
- `FakeChurchToolsClient` is `autoload-dev` only: with `--no-dev`, the caller loads it itself.

## Manual OAuth check before each release

The OAuth flow can't be automated. Check it by hand against the test instance:

1. Open the extension in ChurchTools as the test user. Expect a redirect to `/oauth/authorize` with
   `response_type=code`, `scope=api`, `state` and `code_challenge_method=S256`.
2. On the first login, ChurchTools shows the consent screen; after consenting, it redirects back to the extension page.
   On later logins, the redirect happens without a visible step.
3. The extension calls `POST /v1/auth/token` and gets `200` with `accessToken`, `tokenType: "Bearer"`,
   `expiresIn: 900`, `admin` and `version`. Decode the token (e.g. on jwt.io with a test token only): `iss`
   `ctpassstore-backend`, `aud` `ctpassstore-api`, `sub` the person ID, `username` the ChurchTools username, `admin`
   `true` only for an active member of the admin group.
4. Repeat the request with the same code: `400 oauth-code-invalid`.
5. A user without the extension's `view` permission gets `403 no-service-access`.
6. A user without the right "Bei Drittsystem via ChurchTools-Benutzerkonto einloggen" for the OAuth application sees
   ChurchTools' "Du bist nicht berechtigt …" page and never reaches the backend.
7. `logs/app.log` contains "User <id> logged in." and no token, code or verifier.
8. Catalog CT-02 and CT-03: the ChurchTools token (in the browser's network tab, before it reaches the backend) is an
   RS256 JWT with `aud` = client ID and `scopes` containing `api`; `whoami` and `permissions/global` accept it as
   `Bearer` with `X-OnlyAuthenticated: 1`.

## Building the backend

Admins normally use the release zip. The release workflow and developers build the upload-ready folder with
`backend/bin/build.sh`. You need PHP 8.3 or newer, [Composer](https://getcomposer.org/) and git on your machine, not on
the webserver.

```sh
bash backend/bin/build.sh /path/to/an/empty/folder
```

The script builds the **committed `HEAD` only**. Commit first (or `git stash`); it warns when uncommitted changes in
`backend/` are left out. Untracked and ignored files never ship. What it does:

- It takes a fixed list of tracked paths from `git archive HEAD`: `public/`, `src/`, `bin/cleanup.php`, the three config
  examples, `composer.json`, `composer.lock`, `VERSION` and `.htaccess`.
- It runs `composer install --no-dev --optimize-autoloader` in a temporary folder. Your own `backend/vendor` stays
  untouched.
- It writes `version.txt`: `x.y.z` (from `VERSION`) on a commit tagged `backend-vx.y.z`, else `x.y.z+<7-char sha>`.
- It sets the permissions: files `640`, folders `750`, `config/`, `cache/` and `logs/` `700`.
- It fails if `vendor/autoload.php` or `version.txt` is missing, or if `vendor/phpunit`, `vendor/phpstan` or
  `vendor/friendsofphp` exists.

The `Build` test suite runs the real build on a throwaway git repository and checks the folder it builds:

```sh
cd backend && composer test:build
```

It needs git and Composer (with network or cache). CI runs it on every push (PHP 8.3) and before every release.

## Releasing the backend

A release is a git tag `backend-vX.Y.Z` on a commit of `main` (the convention; the workflow accepts any
`backend-v*.*.*` tag); `.github/workflows/backend-release.yml` does the rest. Ask the maintainer before you push a tag.

Before tagging:

1. Run the [contract tests](#contract-test-setup) and the [manual OAuth check](#manual-oauth-check-before-each-release)
   against the test instance; they don't run in CI.
2. Put the version `X.Y.Z` into `VERSION`. Its `X.Y` must equal that of `extension/package.json` (see
   [`docs/specs/versioning.md`](../../docs/specs/versioning.md)).
3. Head the section of `CHANGELOG.md` exactly `## [X.Y.Z] - YYYY-MM-DD` with the release date (until then it reads
   `Unreleased`, which the release check refuses). The section becomes the release notes.
4. Run `php bin/release-check.php backend-vX.Y.Z` in `backend/`. It checks that the tag equals `backend-v` plus the
   content of `VERSION`, that `MAJOR.MINOR` equals the extension's, and that the CHANGELOG has a section for the version
   with a valid date. It names every problem on stderr (exit 1); on success it prints the section (exit 0).
5. Bring the change to `main` by pull request (first to `develop`, then `develop` to `main`), tag the merge commit on
   `main` `backend-vX.Y.Z` and push the tag.

The workflow runs three jobs, each with only the permissions it needs:

- **build** (read access only; Composer packages run here): the release check, `composer install`, `composer check`,
  `composer audit`, the `Build` test suite and `bin/build.sh`; then it zips the folder as
  `ctpassstore-backend-X.Y.Z.zip` with its SHA-256 file. It refuses a build whose `version.txt` differs from `VERSION`
  (that is, anything but a clean checkout of the tag).
- **attest** (`id-token: write`, `attestations: write`; runs no project code): signs a build provenance attestation for
  the zip.
- **release** (`contents: write`; runs no project code): checks the zip against its checksum and creates the GitHub
  release with the zip, the checksum file and the CHANGELOG section as notes.

How to check a downloaded zip is in [`extension/docs/development.md`](../../extension/docs/development.md#releases)
(use `ctpassstore-backend-X.Y.Z.zip`, `backend-release.yml` and `--source-ref refs/tags/backend-vX.Y.Z`). The
workflow's actions are pinned by commit SHA; how to update one is in
[`extension/docs/development.md`](../../extension/docs/development.md#ci-and-releases).
