# Contract sandbox without dev packages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The contract sandbox (`backend/tests/Sandbox/router.php`) starts on a backend installed with `composer install --no-dev`, so dev package code never has to share a process with `CPS_SANDBOX_CT_API_TOKEN`.

**Architecture:** The router registers its own PSR-4 autoloader for `CtPassStore\Tests\Sandbox\` on `__DIR__`. It also requires `vendor/autoload.php` as today. The docs and the threat model then recommend `--no-dev`.

**Tech Stack:** PHP 8.3–8.5, Composer 2, PHPUnit (failOnDeprecation), PHPStan level 6 with `phpstan-security.neon`.

**Spec:** `specs/sandbox-no-dev-design.md`

## Global Constraints

- No change to `backend/src/`, `backend/public/`, `backend/bin/` or `backend/config/`. `ProductionCodeStaysCleanTest` must stay green.
- No change to the variable list of the interface, nor to what the sandbox overrides.
- The router must work with a `--no-dev` vendor **and** with a dev vendor, because the extension's harness runs from the developer's checkout.
- Tests: no network, never modify the real `backend/vendor`, and clean up temp folders in `tearDown`.
- Messages and logs never contain a token value.
- `composer check` (tests, PHPStan, php-cs-fixer) green; extension `npm test && npm run lint && npm run typecheck` green.
- No private host or username in committed files; the pre-commit hook checks that.

## Review Focus

- A dev vendor (the normal checkout) still starts the router. This is covered by the existing `RouterTest` cases, which run on the dev vendor.
- A class outside `CtPassStore\Tests\Sandbox\` (e.g. `CtPassStore\Tests\Support\…`) must not become loadable through the new autoloader. The autoloader maps only its own prefix. Task 1 has a test for this.
- `__DIR__` resolves symlinks. The no-dev fixture therefore *copies* `tests/Sandbox/` instead of symlinking it, or the router would find the real backend.
- The fixture must really be `--no-dev`: its `vendor/composer/autoload_files.php` names no `phpunit/` or `phpstan/` path. Task 1 asserts this, so the test can't pass on a dev autoloader.

---

### Task 1: Router loads the sandbox classes itself [security-critical]

**Files:**
- Modify: `backend/tests/Sandbox/router.php` (before the `SandboxApp::create` call; it can go right after `require $backend . '/vendor/autoload.php';`)
- Modify: `backend/tests/Unit/Sandbox/RouterTest.php` (new tests plus a no-dev fixture helper; `proc_open` is already allowed for this file in `phpstan-security.neon`)

**Interfaces:**
- Produces: in `router.php`, an `spl_autoload_register` callback that maps the prefix `CtPassStore\Tests\Sandbox\` to `__DIR__ . '/<rest with / for \\>.php'`. It does nothing for any other class.

- [ ] **Step 1: Write a no-dev fixture helper in `RouterTest`:** `private function noDevBackend(): string` returns a temp backend dir. Contents:
  - `src` and `public` symlinked to the real ones;
  - `tests/Sandbox/*.php` copied, not symlinked (see Review Focus);
  - `composer.json` and `composer.lock` copied;
  - `vendor/autoload.php` and `vendor/composer/` copied;
  - every other entry of `vendor/` symlinked;
  - then `composer dump-autoload --no-dev --no-plugins --no-scripts --no-interaction` run in it via `proc_open`, with `COMPOSER_HOME` pointing into the temp dir.

  The dir is removed in `tearDown`, unlinking symlinks without following them.

  Verify by hand once that the real `backend/vendor/composer/*` mtimes are unchanged after a run. Composer must write only into the copy. If it doesn't, copy the vendor tree instead and note the runtime in the commit.
- [ ] **Step 2: Write the failing tests**
  - `testTheNoDevFixtureHasNoDevAutoloadFiles`: read the fixture's `vendor/composer/autoload_files.php` (`require` in an isolated function scope). Assert no path contains `/phpunit/` or `/phpstan/`, and that the list is non-empty.
  - `testRouterStartsOnANoDevInstall`: run `routerAnswer(self::normalEnv($dir))` against the fixture's `tests/Sandbox/router.php`. Assert status `404` and that stderr has no `Class` / `not found` / `Fatal`.
    - Extend `routerAnswer` with an optional `string $routerPath` (default: the real router). Its working directory must be `<that backend>/public`.
  - `testTheSandboxAutoloaderLoadsOnlyItsOwnPrefix`: in the fixture, run `php -r` that requires the fixture router's autoload part. Without serving, the simplest way is: `require` the fixture's `vendor/autoload.php`, then re-register the same callback. Better: move the callback into `tests/Sandbox/autoload.php`, which `router.php` requires; the test then requires that file plus the fixture's `vendor/autoload.php`. Assert:
    - `class_exists('CtPassStore\Tests\Sandbox\SandboxApp')` is true;
    - `class_exists('CtPassStore\Tests\Support\RecordingChurchToolsClient')` is false.

  Decision: use the separate file `backend/tests/Sandbox/autoload.php`, so it is testable without a server.
- [ ] **Step 3: Run them and see them fail**
  - Run: `cd backend && vendor/bin/phpunit --filter 'NoDev|OnlyItsOwnPrefix' tests/Unit/Sandbox/RouterTest.php`
  - Expected: the fixture test passes. The router test fails with 500 (the class `SandboxApp` is not found). The prefix test fails because `autoload.php` is missing.
- [ ] **Step 4: Implement** `backend/tests/Sandbox/autoload.php`, holding the callback from the Interfaces block. `router.php` requires it after `vendor/autoload.php`. Give `autoload.php` a header line: why it exists (the sandbox runs on `--no-dev`; dev package code would otherwise share the process with the token).
- [ ] **Step 5: Run the whole backend check:** `cd backend && composer check`. Expected: all green, also all existing `RouterTest`, `SandboxAppTest` and `ProductionCodeStaysCleanTest` cases. Note the added runtime of `RouterTest`.
- [ ] **Step 6: Run the extension checks:** `cd extension && npm test && npm run lint && npm run typecheck`. Expected: green.
- [ ] **Step 7: Commit:** `git add backend/tests/Sandbox backend/tests/Unit/Sandbox/RouterTest.php`, then `git commit -m "Sandbox: runs on a --no-dev install (own autoloader for its classes)"`.

### Task 2: Docs, CHANGELOG, threat model

**Files:**
- Modify: `backend/docs/testing.md`, section "Contract sandbox (interface for ct-radius)"
- Modify: `backend/CHANGELOG.md` (the unreleased line "The backend needs its dev packages …")
- Modify: `docs/threat-model.md` (row "New 2026-11-16 (feature/sandbox-in-backend, point B)", ~641)
- Check: `extension/docs/development.md` and `extension/CHANGELOG.md` for "dev packages"; change them only if they claim the sandbox needs dev packages.

**Interfaces:**
- Consumes: Task 1's `backend/tests/Sandbox/autoload.php`.

- [ ] **Step 1: `testing.md` intro and install advice:**
  - The backend needs only `composer install --no-dev`. The router loads its classes itself through `tests/Sandbox/autoload.php`.
  - Install advice: `composer install --no-dev --no-plugins --no-scripts` in a step without `CT_API_TOKEN` in its environment.
  - The reason, in one sentence: with dev packages installed, `vendor/autoload.php` runs their autoload files on every request, inside the process that holds the token.
- [ ] **Step 2: In the same section, a short list "Also used by ct-radius":**
  - `PHP_CLI_SERVER_WORKERS` may be set.
  - The parity run uses `CtPassStore\Infrastructure\Crypto\RsaPasswordCipher`, `CtPassStore\Infrastructure\Kv\KvSettingsRepository`, `CtPassStore\Infrastructure\Kv\ExtensionData`, `CtPassStore\Infrastructure\Kv\KvSchema`, `CtPassStore\Tests\Support\FakeChurchToolsClient` and `shared/password-policy-cases.json`.
  - Renaming any of these breaks ct-radius; mention it in `backend/CHANGELOG.md`.
  - `FakeChurchToolsClient` is `autoload-dev` only: with `--no-dev`, the caller loads it itself.
- [ ] **Step 3: `backend/CHANGELOG.md`:** the dev-packages sentence becomes "`composer install --no-dev` is enough and recommended; the router loads the sandbox classes itself."
- [ ] **Step 4: Threat model row:**
  - Correct the description: dev package autoload files run in the sandbox process, which holds the token. That is runtime, not only install.
  - Mitigation: "**Resolved 2026-11-22 (feature/sandbox-no-dev, <sha of Task 1>)** for a `--no-dev` install."
  - Residual: callers that still install dev packages. Today those are the extension's harness (developer checkout) and ct-radius's parity run. Keep it as a **Proposed accepted risk** under #43 until the maintainer confirms.
- [ ] **Step 5: Verify:** `cd backend && composer check` green (docs-only change, as a sanity check), and `git diff --stat` touches only the files above.
- [ ] **Step 6: Commit:** `git commit -m "Docs: the sandbox needs only --no-dev; what else ct-radius uses; threat model row"`.
