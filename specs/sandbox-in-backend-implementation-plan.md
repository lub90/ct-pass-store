# Contract sandbox moves into the backend's tests — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the contract sandbox to `backend/tests/Sandbox/`, start it through `Kernel::bootstrap()`, split off a forwarding base class, and replace the Vitest/PHP-string tests with PHPUnit.

**Architecture:** Test code only; production code paths unchanged (only a comment in `Kernel.php`). The router passes a wrapped client into the existing `bootstrap()` parameter.

**Tech Stack:** PHP 8.3+, PHPUnit, PHPStan level 6, php-cs-fixer (backend); Vitest (extension harness).

**Spec:** `specs/sandbox-in-backend-design.md`

Worktree `../ct-pass-store-sandbox-backend` (next to the main checkout) (branch `feature/sandbox-in-backend`). Backend checks:
`cd backend && composer check` (cs, stan, `--testsuite Unit,Api`). Extension checks: `cd extension && npm test && npm run lint && npm run typecheck`.

## Global Constraints

- Nothing in `backend/src` or `backend/public` changes except the comment at `Kernel.php` ~305.
- Sandbox behaviour unchanged: same overrides, same refusals, same 404/500/503 answers, malformed override → `error_log` (message only, never a value) + 500.
- Every case of `extension/tests/contract/sandbox-overrides.unit.test.ts` is ported; none is dropped.
- No forwarder at `extension/tests/contract/sandbox/`.
- Interface variables after the move: `CPS_SANDBOX_CACHE_DIR`, `CPS_SANDBOX_CT_API_URL`, `CPS_SANDBOX_CT_API_TOKEN`, `CPS_SANDBOX_CORS_ORIGIN`, `CPS_SANDBOX_OAUTH_CLIENT_ID`, `CPS_SANDBOX_OAUTH_CLIENT_SECRET`, `CPS_SANDBOX_JWT_SECRET`, `CPS_SANDBOX_SETTINGS`, `CPS_SANDBOX_SETTINGS_CATEGORY_ID`, `CPS_SANDBOX_ADMIN_GROUP_ID`, `CPS_SANDBOX_MACHINE_CLIENTS` (`CPS_SANDBOX_BACKEND_DIR` dropped; `CPS_SANDBOX_SETUP_MODE`, `CPS_SANDBOX_CONFIG_DIR` stay extension-only).
- No real hostnames in committed files.

## Review Focus

- Router misconfigured path: with valid overrides but a broken config (e.g. empty `CPS_SANDBOX_CT_API_URL`), the answer must still be the kernel's misconfigured 500, not a PHP fatal → router test in Task 2.
- An empty or malformed `CPS_SANDBOX_CT_API_TOKEN` must not surface the token in the log → router test in Task 2 asserts stderr doesn't contain the dummy token.
- Release zip still excludes tests → Task 2 verification step (`bash setup/setup.sh <tmp>` and assert no `tests/` in it).
- Without any override the router still serves the unwrapped real client (404 on unknown route) → Task 2.
- The extension contract harness still finds the router → Task 2 (`npm test` green; path resolves).

---

### Task 1: `ForwardingChurchToolsClient` and `SandboxChurchTools` in `backend/tests/Sandbox/`, with PHPUnit tests [security-critical]

**Files:**
- Create: `backend/tests/Sandbox/ForwardingChurchToolsClient.php`, `backend/tests/Sandbox/SandboxChurchTools.php` (moved with `git mv` from `extension/tests/contract/sandbox/SandboxChurchTools.php`, namespace `CtPassStore\Tests\Sandbox`)
- Create: `backend/tests/Unit/Sandbox/SandboxChurchToolsTest.php` (and a fake inner client in `backend/tests/Unit/Sandbox/` or `tests/Support/`, following existing patterns)
- Modify (temporarily, until Task 2): `extension/tests/contract/sandbox/router.php` `require_once` path and class name so the old router still works between tasks; `extension/tests/contract/sandbox-overrides.unit.test.ts`: drop its wrapper describe blocks (ported), keep the router blocks until Task 2.

**Interfaces:**
- Produces: `abstract class CtPassStore\Tests\Sandbox\ForwardingChurchToolsClient implements ChurchToolsClient` with `protected function __construct(protected readonly ChurchToolsClient $inner)` (or equivalent) forwarding every interface method; `final class CtPassStore\Tests\Sandbox\SandboxChurchTools extends ForwardingChurchToolsClient` with `public static function wrap(ChurchToolsClient $inner, array $env): ChurchToolsClient` and `ACCESS_CATEGORY_ID = -1`, unchanged semantics.

- [ ] **Step 1: Write the failing PHPUnit tests**: port every `it(...)` of the two wrapper `describe` blocks of `sandbox-overrides.unit.test.ts` (overrides, machine clients) as PHPUnit test methods with the same inputs and expected values (data providers for the refused-value lists, including `[1e400]` and the 512-deep list with their comment; the `getPrevious()` JsonException check; parse with the real `AccessParser`). Plus: `ForwardingChurchToolsClient` forwards every interface method (one test that calls each method through a minimal subclass and checks the fake's call log — enumerate the interface's methods via reflection so a new method without forwarding fails the test).
- [ ] **Step 2: Run** `cd backend && vendor/bin/phpunit -c phpunit.xml.dist --filter Sandbox` → fail (classes missing).
- [ ] **Step 3: Implement**: `git mv` the class, change namespace, extract forwarding into the base class, `SandboxChurchTools` overrides only the five KV methods. Update the class doc comment's paths.
- [ ] **Step 4: Run** the filter → pass; `composer check` → clean; the extension's router describe blocks (`npx vitest run tests/contract/sandbox-overrides.unit.test.ts`) still pass via the adjusted old router.
- [ ] **Step 5: Commit** `Backend tests: contract sandbox's ChurchTools override moves to tests/Sandbox, with PHPUnit tests`.

### Task 2: Router in `backend/tests/Sandbox/` through `Kernel::bootstrap()`, PHPUnit router tests, harness and CI [security-critical]

**Files:**
- Move: `extension/tests/contract/sandbox/router.php`, `credentials.php` → `backend/tests/Sandbox/` (`git mv`); delete `extension/tests/contract/sandbox/` and `extension/tests/contract/sandbox-overrides.unit.test.ts`.
- Create: `backend/tests/Unit/Sandbox/RouterTest.php`
- Modify: `extension/tests/contract/backend-sandbox.ts` (router path via `BACKEND_DIR`, no `CPS_SANDBOX_BACKEND_DIR`), `.github/workflows/backend.yml` (remove the Node setup, `npm ci` and "Contract sandbox override guard" steps; path triggers → `backend/tests/Sandbox/**`), `.github/workflows/extension.yml` path triggers if they name the old files.

**Interfaces:**
- Consumes: `SandboxChurchTools::wrap()` from Task 1; `Kernel::bootstrap(string, string, string, ?ChurchToolsClient)`.

- [ ] **Step 1: Write the failing router tests** (`RouterTest`): port both router `describe` blocks (well-formed overrides → 404; each malformed one → 500 and stderr names the variable; machine clients with one bad entry → 404; `{}` → 500; setup mode: unknown route 503, `/v1/setup` 200, empty `CPS_SANDBOX_CONFIG_DIR` → 500). Start `php -S 127.0.0.1:0 backend/tests/Sandbox/router.php` with `proc_open`, cwd `backend/public`, read the port from the start line on stderr, dummy values (`https://ct.invalid/api`, …), generous timeouts, kill in `finally`, temp dirs removed. Add the Review Focus cases: empty `CPS_SANDBOX_CT_API_URL` → 500 (kernel misconfigured), stderr never contains the dummy token; no override → 404.
- [ ] **Step 2: Run** `vendor/bin/phpunit -c phpunit.xml.dist --filter RouterTest` → fail (router not there).
- [ ] **Step 3: Implement**: `git mv` router and credentials; router derives the backend dir from `__DIR__`, keeps `HTTPS=on`, `display_errors` 0, cache-dir check, setup-mode branch; normal mode: build `new GuzzleChurchToolsClient($env url, Credential::loginToken($env token))`, `SandboxChurchTools::wrap()`, `Kernel::bootstrap(__DIR__ . '/credentials.php', $cache, dirname($cache) . '/logs/app.log', $client)->run()`; `InvalidArgumentException` → `error_log(message)` + 500. Header comment: short pointer to `backend/docs/testing.md` for the interface (Task 3 writes it). Update the harness and CI.
- [ ] **Step 4: Verify**: `composer check` clean; RouterTest passes 3× in a row; `cd extension && npm test && npm run lint && npm run typecheck` green; `bash backend/setup/setup.sh "$(mktemp -d)/b"` then `find` shows no `tests` dir and no `Sandbox` file in the build.
- [ ] **Step 5: Commit** `Backend tests: contract sandbox router starts through Kernel::bootstrap(); PHPUnit replaces the Vitest guard`.

### Task 3: Docs, CHANGELOGs, threat model, Kernel comment

**Files:** `backend/docs/testing.md` (new section "Contract sandbox (interface for ct-radius)"), `extension/docs/development.md` (contract-tests section: paths, link to the new section, the removed test file and CI step at ~155 and ~353), `backend/CHANGELOG.md` and `extension/CHANGELOG.md` (one line each: moved to `backend/tests/Sandbox/router.php`, `CPS_SANDBOX_BACKEND_DIR` dropped), `docs/threat-model.md` (rows naming `extension/tests/contract/sandbox` or `sandbox-overrides.unit.test.ts`: add a dated "Since <commit>:" note with the new paths and the release-zip fact, don't rewrite history), `backend/src/Kernel.php` ~305 comment only.

- [ ] **Step 1**: Write the testing.md section: router path, `credentials.php`, the variable list from Global Constraints in that order, the test-instance-only rule, the caller duties (key pair per run in memory, only `entries:read`, fresh cache dir and JWT secret per run, with reasons), and the note: "ct-radius's contract tests start this sandbox; renaming or removing any of these breaks them. Mention such a change in the CHANGELOG." followed by "That CHANGELOG is `backend/CHANGELOG.md`."
- [ ] **Step 2**: The other files as listed. Kernel comment: name `backend/tests/Sandbox/router.php` and that it builds the normal-mode client the same way.
- [ ] **Step 3: Verify**: `git grep -n "extension/tests/contract/sandbox\|sandbox-overrides\|CPS_SANDBOX_BACKEND_DIR"` shows only history notes in the threat model, specs and CHANGELOG lines; `composer cs` clean.
- [ ] **Step 4: Commit** `Docs: contract sandbox interface lives in backend/docs/testing.md`.

---

## Tasks from review point B (2026-11-16)

### Task 4: Prove the router hands the wrapped client to the kernel [security-critical]

From test-reviewer F1 (IMPORTANT): with `Kernel::bootstrap(..., null)` in the router every test stays green.

**Files:**
- Create: `backend/tests/Sandbox/SandboxApp.php` — `final class SandboxApp` with
  `public static function create(string $sandboxDir, array $env, ?ChurchToolsClient $inner = null): App`
  (builds the normal-mode client from `credentials.php` unless `$inner` is given, wraps it with
  `SandboxChurchTools::wrap($inner, $env)`, returns `Kernel::bootstrap($sandboxDir . '/credentials.php', $cache, $log, $wrapped)`;
  `$cache`/`$log` from `$env['CPS_SANDBOX_CACHE_DIR']` as today). `router.php` keeps HTTPS=on, display_errors,
  the cache-dir check, setup mode and the 500 handling, and calls `SandboxApp::create(__DIR__, getenv())->run()`.
  Note: `credentials.php` reads `getenv()` itself; `create()` gets `$env` for the overrides and the cache dir.
- Create: `backend/tests/Unit/Sandbox/SandboxAppTest.php`

- [ ] **Step 1: Failing test** — in-process (`->handle($request)`, as the Api tests do), with a
  `RecordingChurchToolsClient` as `$inner` whose settings value has a `backendUrl` and whose categories/module answer
  as the backend needs: a request authenticated as a machine client whose public key is given **only** in
  `CPS_SANDBOX_MACHINE_CLIENTS` (sign an EdDSA token with a fresh libsodium key; reuse the Api tests' helpers for
  machine tokens if any) succeeds (`GET /v1/entries/{id}` answers something other than 401/403), and the same token
  without the override is refused (401). Also: the inner client saw no write to the access category (−1), and the
  token is absent from `<dir>/logs/app.log`, which this request does create (closes F2 — assert the file exists).
  Mutation check in the report: `create()` passing `null` (or `$inner` unwrapped) must fail the test.
- [ ] **Step 2–4:** RED, implement, GREEN; `composer check` clean; RouterTest still green; extension `npm test` green.
- [ ] **Step 5: Commit** `Backend tests: SandboxApp builds the sandbox app; a test proves the kernel gets the wrapped client`.

### Task 5: Test hardening and PHP 8.5

- **IMPORTANT (code review):** `RouterTest` uses `$http_response_header` (deprecated in PHP 8.5; CI runs 8.5 with
  `failOnDeprecation`). Use `fopen($url, 'r', false, $context)` + `stream_get_meta_data($fp)['wrapper_data'][0]`
  (or `get_headers`-free equivalent) for the status line.
- RouterTest: remove the vacuous `is_file(app.log)` branch if Task 4 covers app.log, or assert presence per case (F2);
  case without `CPS_SANDBOX_CACHE_DIR` → 500 (F3); for every 500 the body contains no dummy token and, for the
  router's own 500s, is empty (F4); every case's stderr has no `PHP (Warning|Deprecated|Notice|Fatal)` (F5); split the
  setup-mode test and add: setup mode with a malformed `CPS_SANDBOX_MACHINE_CLIENTS` still answers 503/200 (F10).
- SandboxChurchToolsTest: a 19-digit ID is refused, an 18-digit one accepted, for both ID variables (F6).
- ProductionCodeStaysCleanTest: data-provider test of the pattern against samples that must match
  (`CtPassStore\Tests\Sandbox\X`, `CtPassStore\\Tests\\Sandbox`, `use CtPassStore\{Tests\Sandbox\X}`,
  `use CtPassStore\Tests\{Sandbox\X}`, `Tests\Sandbox\X` relative, `cps_sandbox_x`) and must not
  (`tests/Sandbox/router.php`, `backend/tests/Sandbox`); widen the pattern for the brace-after-Tests group use;
  fix the docblock scope (src, public, bin, config) (F7, F8, code-review MINOR 3).
- RecordingChurchToolsClient records every argument (sensitive ones as a short hash) and
  ForwardingChurchToolsClientTest asserts them (F9).
- Wording: `credentials.php` comment names ct-radius's contract tests too; `SandboxChurchTools` doc says "never part
  of the release"; `tests/Support/PhpProcess.php:9` sentence about who may start processes; comment lines > 120
  chars in `extension/tests/contract/backend.contract.test.ts:27` and `backend-sandbox.ts`.
- Verify: `composer check`; RouterTest 3×; extension `npm test`, lint, typecheck. Commit
  `Backend tests: sandbox tests hardened (PHP 8.5, mutation gaps from review)`.

### Task 6: Docs and threat model from review point B

- `backend/docs/testing.md` interface section: a start contract (`php -S 127.0.0.1:<port> backend/tests/Sandbox/router.php`,
  cwd `backend/public`, ready = 404 on an unknown route, refused = 500 with the reason on stderr); one sentence that
  `tests/Sandbox/` is not the backend's own contract-test server (`tests/Contract/Helpers/BackendSandboxManager`);
  install advice: run `composer install` (with dev packages, the sandbox is autoload-dev) in a step **without**
  `CT_API_TOKEN` in the environment, or with `--no-plugins --no-scripts`.
- `backend/tests/Sandbox/router.php` header keeps one line: "Only ever against a dedicated ChurchTools TEST instance;
  machine-client keys fresh per run, in memory, entries:read only. Details: backend/docs/testing.md." (security B2).
- `docs/threat-model.md`: rows ~639 and ~657 point to `backend/docs/testing.md` (dated notes); new row (security B3):
  "**New 2026-11-16 (feature/sandbox-in-backend, point B).** The sandbox classes are autoloaded via autoload-dev, so
  every caller installs the backend's dev packages in an environment that later holds the test instance's
  CT_API_TOKEN; a compromised dev package could read it. | Test instance only, never production; install advice in
  backend/docs/testing.md (install before the token is present, or --no-plugins --no-scripts). **Proposed accepted
  risk** otherwise, under the dependency risk (#43)."
- CHANGELOGs: `backend/CHANGELOG.md` developer bullet moves below the breaking entries (end of "Changed");
  `extension/CHANGELOG.md` points at `backend/docs/testing.md` and drops the dev-packages clause.
- Verify: `composer check`, `npm run lint`. Commit `Docs: sandbox start contract, install advice, threat model from review point B`.
