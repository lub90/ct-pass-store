# Contract sandbox moves into the backend's tests — design

Date: 2026-11-16. Branch `feature/sandbox-in-backend` (worktree of its own, from `f6b6416` on
`feature/backend-cleanup`; the commits are moved onto that branch once the maintainer says so).

## Intent

The maintainer's review of the sandbox (2026-11-16) named four weak points; three are fixed here, the
maintainer wants production code kept clean of test code:

1. `router.php` copies `Kernel::bootstrap()`'s wiring (config loading, misconfigured handling, logger), so it can
   drift silently.
2. `SandboxChurchTools` hand-forwards every `ChurchToolsClient` method next to the few it overrides.
3. Backend code lives under `extension/tests/contract/sandbox/` although it is backend test code and an interface of
   ct-radius.
4. Its tests are PHP snippets in strings inside a Vitest file (`sandbox-overrides.unit.test.ts`), run by a special
   step in the backend CI.

## Decisions (maintainer, 2026-11-16)

- Point 1, approach **A**: no change to production code paths. `router.php` builds the ChurchTools client itself,
  wraps it with `SandboxChurchTools::wrap()`, and passes it to the existing parameter
  `Kernel::bootstrap(string $credentialsPath, string $cacheDir, string $logFile, ?ChurchToolsClient $churchTools)`
  (already used by `tests/Api/SetupApiTest.php`). Config loading, misconfigured handling and logger are then the
  kernel's own. What stays copied is one line: how the normal-mode client is built
  (`new GuzzleChurchToolsClient($apiUrl, Credential::loginToken($apiToken))`, `Kernel.php` ~338).
  Rejected: **B**, a decorator hook in `bootstrap()` — no copy at all, but a test seam in production code.
- Point 3: hard move, no forwarder at the old path. The maintainer tells ct-radius.
- Points 2 and 4: as below.

## Design

- New home `backend/tests/Sandbox/` (namespace `CtPassStore\Tests\Sandbox`, autoloaded via the existing
  `autoload-dev` PSR-4 root `tests/`):
  - `ForwardingChurchToolsClient` — abstract, implements `ChurchToolsClient`, forwards every method to an inner
    client. A new interface method is added there once.
  - `SandboxChurchTools extends ForwardingChurchToolsClient` — overrides only `getCategories`, `getValues`,
    `createValue`, `updateValue`, `deleteValue`; behaviour unchanged (settings override, admin group, machine
    clients, write refusal, malformed value → `InvalidArgumentException`).
  - `router.php` — `HTTPS=on`, `display_errors` 0, the env checks, the setup-mode branch, then
    `Kernel::bootstrap(__DIR__ . '/credentials.php', $cache, $log, $wrappedClient)->run()`. A malformed override
    (`InvalidArgumentException` from `wrap()`, also from building the client) is `error_log`ged (message only) and
    answered 500, as today.
  - `credentials.php` — unchanged content (all values from the environment).
- My call: the backend directory is derived from `__DIR__` (`dirname(__DIR__, 2)`), so `CPS_SANDBOX_BACKEND_DIR`
  is dropped from the interface — a router inside the backend shouldn't be told where the backend is. This is a
  second break for ct-radius in the same move; it reads the new list anyway.
- Tests become PHPUnit in `backend/tests/Unit/Sandbox/` (suite `Unit`, so `composer test` and the backend CI run
  them; PHPStan and php-cs-fixer cover them as all of `tests/`): every case of today's `sandbox-overrides.unit.test.ts`
  ported 1:1 (fake inner client, the real `AccessParser`, the router on `php -S 127.0.0.1:0` with dummy values and
  no network, setup mode). The Vitest file and the special CI step (`backend.yml`, "Contract sandbox override
  guard" and its Node setup, plus the path triggers) are removed; the path triggers point at `backend/tests/Sandbox/**`.
- The extension's contract harness (`extension/tests/contract/backend-sandbox.ts`) starts
  `backend/tests/Sandbox/router.php` (via `BACKEND_DIR`) and stops setting `CPS_SANDBOX_BACKEND_DIR`.
- Release safety: `backend/setup/setup.sh` copies only `public/`, `src/`, `bin/cleanup.php` and the config examples,
  and runs `composer install --no-dev`, so nothing of `tests/` (nor `autoload-dev`) reaches the release zip.
  The threat-model rows that name the old path are brought up to date.
- Docs: the interface declaration moves to `backend/docs/testing.md` (new section "Contract sandbox (interface
  for ct-radius)"), with the variable list minus `CPS_SANDBOX_BACKEND_DIR`, the router path
  `backend/tests/Sandbox/router.php`, the test-instance-only rule, the caller duties, and the note — now naming
  `backend/CHANGELOG.md`. `extension/docs/development.md` describes the extension's use and links there. Both
  CHANGELOGs get one line about the move (extension's because ct-radius looked there until now). The comment at
  `Kernel.php` ~305 is updated to name the one copied line in `backend/tests/Sandbox/router.php`.

## Non-goals

No change to production behaviour or code paths (only the comment in `Kernel.php`). No change to what the sandbox
overrides. No forwarder at the old path.

## Approaches (point 1)

A (chosen) vs B (decorator hook in `bootstrap()`), see Decisions. A third, building the whole app in the router
(today), is what's being replaced.
