# Backend code cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the backend lean and clear: no test seams in production signatures, no `CORS` key, no self-check that
can't fail, a load test split into a behaviour check (Contract) and a timing measurement (Load), content-based tests
instead of wording tests, and no undefined review IDs in code.

**Architecture:** Test-only inputs of `Kernel` move into one value object, `KernelSeams`, guarded so that only
`tests/` constructs it. The allowed CORS origin becomes `BackendConfig::instanceOrigin()`. The live-instance test
helpers move to `tests/Support/LiveInstance/`, shared by a new opt-in Contract case and the timing-only `LoadTest`.

**Tech Stack:** PHP 8.3, Slim 4, PHPUnit, PHPStan, php-cs-fixer; extension contract helpers in TypeScript (Vitest).

**Spec:** `docs/specs/backend-code-cleanup-design.md` (the design). Living specs it touches:
`docs/specs/backend-spec.md`, `docs/specs/backend-test-catalog.md`, `docs/threat-model.md`.

## Global Constraints

- Test-driven development (red, green, refactor). Where a task only replaces or moves an existing test, the
  replacement is written first and must pass against the unchanged code before the old test goes.
- After every task, from `backend/`: `composer check` (code style, PHPStan, Unit and Api) and `composer test:build`
  green; from the repo root: `node scripts/check-docs.mjs` green. A task that touches `extension/` also runs
  `npm run check` in `extension/`.
- The Contract and Load suites write to a real ChurchTools instance. **Subagents never run `composer test:contract`
  or `composer test:load`.** They must still compile (PHPStan covers `tests/`) and skip cleanly without their opt-in.
  The maintainer runs them by hand (Task 12).
- New backend test cases go into `docs/specs/backend-test-catalog.md` first, with a new ID in their section; a
  removed case keeps its ID as `- [-] **ID** (unused: <reason>)`. Spec section, test-catalog and accepted-risk
  numbers stay stable.
- Documents describe the current state; no history in docs (history lives in git).
- All code, comments, test titles, commit messages and docs in English. Commit messages end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and no other co-author line.
- No API change visible to the extension or ct-radius (paths, status codes, problem types, token rules); existing
  `credentials.php` files keep working unchanged (an old `CORS` key is ignored).
- `FileMachineClientUsage` keeps what it records and logs.
- The extension's app code (`extension/src`) is not changed.
- Comments and test titles cite spec sections, decisions D1–D9, Q-numbers, test-catalog IDs or threat-model rows,
  never review IDs ("Review Focus N", "I2", "Security M1", "security review M6", "test review M13",
  "controller ruling", "Point-B", "merged-review fix").

## Review Focus

1. A `credentials.php` that still has `CORS` with any value (a valid list, `'*'`, a string, `[]`) must keep the
   backend running, and the browser must get CORS headers only for the instance origin. → Task 3 tests all four.
2. `CT_API_URL` with an explicit `:443`, an upper-case host or a non-default port: the allowed origin must equal the
   `Origin` header the browser sends (`https://host` or `https://host:8443`, lower case). → Task 3 test.
3. The entry scripts run in a deploy-like copy (no developer `config/`): a broken `config/tuning.php` must stop both
   scripts, a missing one must not. → Task 1.
4. The new destructive Contract case started by a plain `composer test:contract` (no opt-in) must skip before any
   request, and with the opt-in but a `phpunit.xml` pointing at another instance than `config/credentials.php` it must
   stop before writing. → Task 8 unit tests of the shared opt-in and instance check, used by Task 9.
5. A file outside `tests/` that writes `new \CtPassStore\KernelSeams(` with a leading backslash, odd spacing or a
   `use … as` alias must still fail the seam guard. → Task 2 detector self-check.

---

### Task 1: Entry scripts: behaviour test instead of the regex test

**Files:**
- Create: `backend/tests/Unit/Deploy/EntryScriptsTest.php` (replaces the current file of the same name)
- Modify: `docs/specs/backend-test-catalog.md` (section 15: new case `DP-04`)

**Interfaces:**
- Consumes: `CtPassStore\Tests\Support\PhpProcess::run(array $args, array $env, string $cwd)` (exists; returns
  `['exit' => int, 'output' => string]`).
- Produces: nothing for later tasks; this test must stay green through Task 2.

- [ ] **Step 1: Add `DP-04` to the catalog**

  `- [x] **DP-04** (! · U) The real entry scripts (`public/index.php`, `bin/cleanup.php`), run from a deploy-like
  copy, read `config/tuning.php`: an out-of-range value stops each with a configuration error naming the key; without
  the file both run with the defaults — 3.1, 6.1`

- [ ] **Step 2: Write the test**

  The test copies `public/index.php`, `bin/cleanup.php` and `VERSION` into a temp folder, symlinks `vendor/`, writes a
  valid `config/credentials.php` (mode 0600, the same values as `CleanupScriptTest`) and runs the scripts with
  `PhpProcess::run`. The web script runs as CLI with the server variables in the environment
  (`REQUEST_METHOD=GET`, `REQUEST_URI=/v1/test`, `HTTPS=on`).
  - `testTheWebEntryStopsOnAnOutOfRangeTuningValue`: `config/tuning.php` returns `['CT_TIMEOUT_SECONDS' => 99]` →
    output contains `misconfigured` and `CT_TIMEOUT_SECONDS`.
  - `testTheWebEntryRunsWithoutATuningFile`: no `tuning.php` → output does not contain `misconfigured` (an
    unauthenticated `/v1/test` answers `unauthorized`).
  - `testTheCleanupCommandStopsOnAnOutOfRangeTuningValue`: same tuning file, `bin/cleanup.php` with no arguments →
    exit 2, output contains `Configuration error:` and `CT_TIMEOUT_SECONDS`.
  - `testTheCleanupCommandReadsNoTuningFileWhenNoneExists`: no `tuning.php`, an unreachable `CT_API_URL`
    (`https://ct.invalid/api`) → output does not contain `Configuration error:`.

- [ ] **Step 3: Run it against the unchanged code**

  Run: `cd backend && vendor/bin/phpunit -c phpunit.xml.dist tests/Unit/Deploy/EntryScriptsTest.php`
  Expected: PASS (it replaces a test; it must hold before and after Task 2). Then prove it can fail: temporarily drop
  the tuning argument from `public/index.php`, see `testTheWebEntryStopsOnAnOutOfRangeTuningValue` fail, restore.

- [ ] **Step 4: Remove the regex test's data provider and method; the file now holds only the behaviour tests**

- [ ] **Step 5: `composer check`, `composer test:build`, `node scripts/check-docs.mjs`; commit**

  `git commit -m "Backend: entry scripts tested by behaviour (tuning file read), not by regex"`

### Task 2: `KernelSeams` and the seam guard [security-critical: trust boundary] (point A)

**Files:**
- Create: `backend/src/KernelSeams.php`, `backend/tests/Unit/Security/KernelSeamsGuardTest.php`
- Modify: `backend/src/Kernel.php` (`bootstrap`, `runCleanup`, `churchToolsClient`), `backend/public/index.php`,
  `backend/bin/cleanup.php`, every caller in `backend/tests` (`Api/ApiTestCase.php`, `Api/MisconfiguredApiTest.php`,
  `Api/SetupApiTest.php`, `Api/SetupModesApiTest.php`, `Sandbox/router.php`, `Sandbox/SandboxApp.php`,
  `Unit/Cli/CleanupCommandTest.php`, `Unit/Cli/KernelRunCleanupTest.php`, `Unit/KernelTest.php`,
  `Unit/Sandbox/RouterTest.php`), `docs/threat-model.md` (row "A test-only seam reaches production"),
  `docs/specs/backend-test-catalog.md` (section 15: `DP-05`)

**Interfaces:**
- Produces:
  ```php
  namespace CtPassStore;
  /** Test-only inputs of the kernel; constructed only under tests/ (KernelSeamsGuardTest). */
  final class KernelSeams {
      /** @param resource|null $out  @param resource|null $err */
      public function __construct(
          public readonly ?ChurchToolsClient $churchTools = null,
          public readonly ?\Closure $httpHandler = null,
          public readonly ?Clock $clock = null,
          public readonly mixed $out = null,
          public readonly mixed $err = null,
      ) {}
  }
  Kernel::bootstrap(string $credentialsPath, string $cacheDir, string $logFile, string $tuningPath, ?KernelSeams $seams = null): App
  Kernel::runCleanup(string $credentialsPath, string $cacheDir, string $logFile, string $tuningPath, array $arguments, ?KernelSeams $seams = null): int
  Kernel::churchToolsClient(BackendConfig $config, Tuning $tuning, ?KernelSeams $seams = null): GuzzleChurchToolsClient
  ```
  `$tuningPath` is required: a path whose file doesn't exist gives the defaults (`Tuning::load`). Test callers that
  had no tuning pass a path in their temp folder. Guzzle handlers in tests are wrapped with `\Closure::fromCallable`.

- [ ] **Step 1: Catalog `DP-05`**

  `- [x] **DP-05** (! · U) No PHP file outside `backend/tests/` constructs `KernelSeams` (any spelling: leading
  backslash, full name, alias, spacing); the detector's own patterns are checked against examples — threat model
  "A test-only seam reaches production"`

- [ ] **Step 2: Write `KernelSeamsGuardTest` (red: the class doesn't exist yet, so the detector self-check fails)**
  - `testNoFileOutsideTestsConstructsKernelSeams`: scans every `*.php` under `backend/` except `tests/`, `vendor/`
    and `src/KernelSeams.php`; the list of hits must be `[]`. A hit is a `new` expression whose class name resolves to
    `KernelSeams` (`new KernelSeams`, `new \CtPassStore\KernelSeams`, `new CtPassStore\KernelSeams`, or `new X` where
    the file has `use CtPassStore\KernelSeams as X`), and any `KernelSeams::` call. Use `token_get_all`, not a line
    regex, so comments and strings don't count and spacing doesn't hide a hit.
  - `testTheDetectorFindsEverySpelling`: the detector function reports each of the spellings above in small source
    strings, and reports nothing for `// new KernelSeams(` in a comment and for `'new KernelSeams'` in a string.
  - `testTheEntryScriptsPassNoSeams`: the calls in `public/index.php` and `bin/cleanup.php` have exactly four and five
    arguments (token count of the argument list at depth 1), so nothing beyond the production inputs is passed.
- [ ] **Step 3: Run: `vendor/bin/phpunit -c phpunit.xml.dist tests/Unit/Security/KernelSeamsGuardTest.php`** → FAIL
- [ ] **Step 4: Create `KernelSeams`, change the three signatures, update the entry scripts and all test callers**

  `public/index.php`: `Kernel::bootstrap(credentials, cache, log, tuning)->run()`. `bin/cleanup.php`:
  `Kernel::runCleanup(credentials, cache, log, tuning, array_slice($argv, 1))`. `runCleanup` takes `$out`, `$err`,
  `$clock` and `$churchTools` from `$seams` (defaults STDOUT, STDERR, system clock, real client); `bootstrap` takes
  `$churchTools` and passes `$seams` to `churchToolsClient`, which uses `$seams?->httpHandler`. Doc comments say the
  seams are for tests only and cite the guard.
- [ ] **Step 5: Run the guard and `EntryScriptsTest`** → PASS
- [ ] **Step 6: Threat-model row:** the "Tests" cell names `KernelSeamsGuardTest`, `EntryScriptsTest` and
  `GuzzleChurchToolsClientTest`; the mitigation says the seams exist only as `KernelSeams`, which only `tests/`
  constructs.
- [ ] **Step 7: `composer check`, `composer test:build`, docs check; commit**

  `git commit -m "Backend: test seams of the kernel in KernelSeams, guarded to tests/"`

### Task 3: CORS from `CT_API_URL`, no `CORS` key [security-critical: trust boundary] (point A)

**Files:**
- Modify: `backend/src/Config/BackendConfig.php`, `backend/src/Http/Middleware/CorsMiddleware.php`,
  `backend/src/Kernel.php`, `backend/src/Infrastructure/SelfCheck/CredentialsFileCheck.php`,
  `backend/src/Infrastructure/Setup/FileInstaller.php`, `backend/config/credentials-example.php`
- Test: `tests/Unit/Config/BackendConfigTest.php`, `tests/Unit/Config/CredentialsExampleTest.php`,
  `tests/Unit/Http/…/CorsMiddlewareTest.php` (where it is today), `tests/Unit/Infrastructure/SelfCheck/CredentialsFileCheckTest.php`,
  `tests/Unit/Infrastructure/Setup/FileInstallerTest.php`, `tests/Unit/Infrastructure/Setup/CredentialsWriterTest.php`,
  `tests/Api/MisconfiguredApiTest.php`, `tests/Api/HttpHeadersApiTest.php`, `tests/Api/SelfCheckApiTest.php`, and
  every test fixture array with a `'CORS'` key (drop the key; `ApiTestCase` builds `BackendConfig` without the list)
- Docs: `backend/docs/configuration.md` (example and key table), `docs/specs/backend-spec.md` (3.1 table and formats,
  4.2, 4.10 step that writes `CORS`, the binding paragraph near "`CORS = [<Origin>]`", D6), `docs/architecture.md`
  (line on CORS), `docs/specs/backend-test-catalog.md`, `docs/threat-model.md`, `backend/CHANGELOG.md` (0.1.0 section)

**Interfaces:**
- Produces: `BackendConfig` loses `corsOrigins`; gains `public readonly bool $corsKeyLeftover` (true when the array
  has the key `CORS`, whatever its value; constructor parameter with default `false`, placed last).
  `CorsMiddleware::__construct(string $allowedOrigin)`. `CredentialsFileCheck::__construct(string $path, bool $corsKeyLeftover = false)`.

- [ ] **Step 1: Catalog.** CF-02: drop `CORS` from the required keys. CF-04: drop the `CORS` formats. CF-05 →
  `- [-] **CF-05** (unused: there is no `CORS` key; the origin comes from `CT_API_URL`)`. New:
  - `**CF-07** (S · U, A) A leftover `CORS` key with any value (a valid list, `'*'`, a string, `[]`) is ignored: the
    configuration loads, and "Credentials file" stays `ok` with the note that `CORS` is no longer used and can be
    deleted — 3.1`
  - `**HT-11** (! · A) The only allowed origin is `CT_API_URL`'s `https://host[:port]` (lower-case host, no `:443`):
    it gets CORS headers, also with a leftover `CORS` list naming other origins, which get none — 4.2`
  The setup case at line ~809: `CORS` is no longer written.
- [ ] **Step 2: Failing tests**
  - `BackendConfigTest`: `testALeftoverCorsKeyIsIgnored` (data provider: `['https://a.example']`, `'*'`,
    `'https://x'`, `[]`) → loads, `corsKeyLeftover === true`; without the key → `false`. The `CORS` rows of the
    invalid-values provider and the required-key loop go.
  - `CorsMiddlewareTest`: constructed with `'https://example.church.tools'`; that origin gets the headers, a
    lookalike, `null` and another listed-before origin don't. Existing cases keep their assertions.
  - `HttpHeadersApiTest` (HT-11): with `CT_API_URL` `https://Example.church.tools:443/api` the origin
    `https://example.church.tools` gets `Access-Control-Allow-Origin`; with `https://example.church.tools:8443/api`
    only `https://example.church.tools:8443` does; a credentials file with `'CORS' => ['https://other.example']` gives
    `https://other.example` no headers.
  - `CredentialsFileCheckTest`: with `corsKeyLeftover` the `ok` message ends with
    `The key CORS is no longer used and can be deleted.`; without it the message is unchanged; a failing file never
    mentions it.
  - `FileInstallerTest`: the written keys are `['CT_API_URL', 'CT_API_TOKEN', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'JWT_SECRET', 'CLEANUP_TOKEN']`.
  - `MisconfiguredApiTest`: the cases that expect `CORS` in `detail` go; a file with `'CORS' => '*'` and otherwise
    valid values is not misconfigured.
- [ ] **Step 3: Run the changed tests** → FAIL for the new expectations
- [ ] **Step 4: Implement.** `Kernel::create` adds `new CorsMiddleware($config->instanceOrigin())`; `selfCheck`
  passes `$config->corsKeyLeftover` to `CredentialsFileCheck`; `FileInstaller` stops writing `CORS`;
  `credentials-example.php` loses the key and its comment. `CorsMiddleware`'s doc comment: the one allowed origin is
  the instance (spec 4.2).
- [ ] **Step 5: Run the changed tests** → PASS
- [ ] **Step 6: Docs.** `configuration.md`: no `CORS` in the example or the table; one sentence that the backend
  answers only the instance in `CT_API_URL` and that an old `CORS` line can be deleted. Spec 3.1/4.2/4.10/D6 and the
  binding paragraph: the origin is derived, so the binding holds by construction. Threat model: the row that asks to
  keep CORS equal to `CT_API_URL` says it holds by construction and cites `CorsMiddlewareTest` and
  `HttpHeadersApiTest` (HT-11). CHANGELOG 0.1.0 "Changed": `CORS` is no longer read; the backend allows only the
  ChurchTools instance of `CT_API_URL`; an old `CORS` line is ignored and can be deleted.
- [ ] **Step 7: `composer check`, `composer test:build`, docs check; commit**

  `git commit -m "Backend: CORS allows exactly the instance of CT_API_URL; the CORS key is ignored"`

### Task 4: Sandbox and contract helpers without `CPS_SANDBOX_CORS_ORIGIN`

**Files:**
- Modify: `backend/tests/Sandbox/credentials.php`, `backend/tests/Unit/Sandbox/RouterTest.php`,
  `backend/tests/Unit/Sandbox/SandboxAppTest.php`, `backend/docs/development.md` (sandbox interface list),
  `extension/tests/contract/backend-sandbox.ts`, `extension/tests/contract/helpers.unit.test.ts`,
  `backend/CHANGELOG.md`

**Interfaces:**
- Consumes: Task 3 (the key is ignored).
- Produces: the sandbox's environment interface without `CPS_SANDBOX_CORS_ORIGIN`. A caller that still sets it
  (ct-radius) keeps working; the variable is simply unused.

- [ ] **Step 1: Failing tests.** `RouterTest` and `SandboxAppTest` no longer set or expect the variable/key; a new
  `RouterTest::testTheSandboxAllowsTheOriginOfItsChurchToolsUrl`: with `CPS_SANDBOX_CT_API_URL=https://ct.invalid/api`
  a request with `Origin: https://ct.invalid` gets `Access-Control-Allow-Origin`. `helpers.unit.test.ts`: the
  sandbox environment no longer contains `CPS_SANDBOX_CORS_ORIGIN`.
- [ ] **Step 2: Run** (`vendor/bin/phpunit … tests/Unit/Sandbox`, `cd extension && npx vitest run tests/contract/helpers.unit.test.ts`) → FAIL
- [ ] **Step 3: Remove the `CORS` line and the variable** in both sandboxes.
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Docs.** `development.md` sandbox list without the variable. CHANGELOG 0.1.0: ct-radius may drop
  `CPS_SANDBOX_CORS_ORIGIN` from its contract tests.
- [ ] **Step 6: `composer check`, `composer test:build`, docs check, `npm run check` in `extension/`; commit**

  `git commit -m "Backend/extension: contract sandbox without CPS_SANDBOX_CORS_ORIGIN"`

### Task 5: Remove `OAuthConfigurationCheck` [security-critical: self-test response]

**Files:**
- Delete: `backend/src/Infrastructure/SelfCheck/OAuthConfigurationCheck.php` (and its unit test if one exists)
- Modify: `backend/src/Kernel.php` (`selfCheck` list), `backend/tests/Api/SelfCheckApiTest.php`,
  `docs/specs/backend-spec.md` (4.8 check list), `docs/specs/backend-test-catalog.md` (TS-02)

- [ ] **Step 1: Catalog TS-02:** drop "`OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` or `JWT_SECRET` missing or
  `JWT_SECRET` too short" (CF-02/CF-03 cover them at load time).
- [ ] **Step 2: Failing test.** `SelfCheckApiTest`: the list of check names of a full `GET /v1/test` equals the
  expected list without `OAuth and token configuration` (assert the whole ordered list of names); the cases that made
  that check fail go.
- [ ] **Step 3: Run** → FAIL; **Step 4:** remove the class and its line in `Kernel::selfCheck`; **Step 5: Run** → PASS
- [ ] **Step 6:** `grep -rn "OAuth and token configuration\|OAuthConfigurationCheck" extension/src backend docs`
  finds nothing outside git history; spec 4.8 lists the remaining checks.
- [ ] **Step 7: `composer check`, `composer test:build`, docs check; commit**

  `git commit -m "Backend: self-check without the OAuth configuration check (refused at load time already)"`

### Task 6: One `FileMachineClientUsage`, used through its port

**Files:**
- Modify: `backend/src/Application/Port/MachineClientUsage.php` (add `prune`), `backend/src/Infrastructure/Kv/SettingsChangeLog.php`,
  `backend/src/Kernel.php`, `TODO.md` (remove the `FileMachineClientUsage` cost item)
- Test: `backend/tests/Unit/Infrastructure/Kv/SettingsChangeLogTest.php`

**Interfaces:**
- Produces: `MachineClientUsage::prune(list<string> $clientIds): void` (doc: drops the entries of clients that are no
  longer configured; never creates the record; failures are a warning, never an exception).
  `SettingsChangeLog::__construct(..., ?MachineClientUsage $usage = null)`. `Kernel::cleanupServices` returns an
  extra key `'usage' => MachineClientUsage`, which `create` passes to `AuthMiddleware`.

- [ ] **Step 1: Failing test.** `SettingsChangeLogTest::testItPrunesThroughThePort`: a recording fake of
  `MachineClientUsage` (a test double of the interface, not of the concrete class) receives
  `prune(['client-a', 'client-b'])` after a load with those two clients. (Sharing one instance doesn't change
  behaviour, since both instances already share the record and its lock; `FileMachineClientUsageTest` and
  `AuditLogApiTest` stay green unchanged and are the guard for that part.)
- [ ] **Step 2: Run** → FAIL; **Step 3:** implement (`cleanupServices` builds the one instance, `create` passes
  `$shared['usage']` to `AuthMiddleware`); **Step 4: Run** → PASS
- [ ] **Step 5:** remove the `FileMachineClientUsage` item from `TODO.md` ("Code Cleanup → Backend code cleanup").
- [ ] **Step 6: `composer check`, `composer test:build`, docs check; commit**

  `git commit -m "Backend: one machine-client usage recorder, used through its port"`

### Task 7: Tuning example tested by content

**Files:**
- Modify: `backend/tests/Unit/Config/TuningExampleTest.php`

- [ ] **Step 1: Rewrite the test** (the example file doesn't change, so the new test is green at once; prove it can
  fail by changing a default in a copy, see below):
  - `testTheExampleReturnsAnEmptyArray`: `require` gives `[]`.
  - `testEveryKeyAppearsOnceWithItsDefaultAndRange`: for each key of `Tuning::RANGES`, exactly one commented line
    `// 'KEY' => <n>,` with `<n>` = default, and in the comment block above it the numbers default, min and max are
    found by parsing (`default (\d+)`, `(\d+)\s*[–-]\s*(\d+)`); no other `'KEY'` lines exist.
  - `testTheRealTuningFileIsGitignored`: `git check-ignore backend/config/tuning.php` exits 0 (as today).
- [ ] **Step 2:** run against a temp copy with `default 6` instead of `default 5` for `CT_TIMEOUT_SECONDS` (the test
  reads its file path from a private constant; the check function takes the path) → FAIL; on the real file → PASS.
- [ ] **Step 3: `composer check`, `composer test:build`; commit**

  `git commit -m "Backend: tuning example test checks keys, defaults and ranges, not wording"`

### Task 8: Shared live-instance helpers [security-critical: destructive tests against a live instance]

**Files:**
- Create: `backend/tests/Support/LiveInstance/OptIn.php`, `…/LiveSandbox.php` (from `tests/Load/Helpers/LoadSandbox.php`),
  `…/ChurchToolsCalls.php` (moved), `…/TestPersons.php` (create, archive, delete, teardown of the run's persons and
  entries, baseline check; extracted from `LoadTest`)
- Delete: `backend/tests/Load/Helpers/LoadOptIn.php`, `LoadSandbox.php`, `ChurchToolsCalls.php` (moved)
- Modify: `backend/tests/Load/LoadTest.php` (uses the shared helpers, behaviour unchanged),
  `backend/tests/Unit/Load/*Test.php` → `backend/tests/Unit/LiveInstance/*Test.php` for the moved helpers,
  `docs/threat-model.md` (rows citing `LoadOptIn`/`LoadSandbox`), `docs/specs/backend-test-catalog.md` (IDs of the
  moved unit tests unchanged, names updated)

**Interfaces:**
- Produces:
  ```php
  OptIn::skipReason(string $variable, string|false $value): ?string   // null only for exactly '1'
  OptIn::requireOrSkip(TestCase $test, string $variable): void          // marks skipped before anything is read or sent
  final class LiveSandbox { __construct(array $credentials, string $jwtSecret, Clock $clock = new SystemClock()); start(); baseUrl(); plantSettings(array); clearPersonsCache(); clearCleanupCooldown(): bool; runCleanupScript(list<string>): array; stopAndRemove(); }
  final class TestPersons { __construct(ChurchToolsCalls $ct, string $adminLoginToken, string $namePrefix); create(int $count): list<int>; archive(list<int>); delete(list<int>); teardown(): void; }
  ```
  The sandbox folder prefix becomes `ctps-live-`; mode 0700 and `credentials.php` 0600 stay. `LiveSandbox` passes the
  tuning path to the copied entry scripts (Task 2 signature).
- [ ] **Step 1: Move the unit tests first** (`LoadOptInTest` → `OptInTest` with the variable as a parameter: `'1'` →
  null, `'0'`, `''`, `'true'`, `' 1'`, `false` → a reason naming the variable; `LoadSandboxTest` → `LiveSandboxTest`)
  and add `TestPersonsTest` with a fake `ChurchToolsCalls` (teardown deletes exactly the persons it created, also
  after a failed create; never touches IDs it didn't create). Run → FAIL (classes missing).
- [ ] **Step 2: Create the helpers by moving code; `LoadTest` uses them.** Its opt-in stays `CPS_LOAD_TEST`.
- [ ] **Step 3: Run the moved unit tests** → PASS; PHPStan covers `LoadTest`.
- [ ] **Step 4: Threat-model rows** name the new classes; no row is dropped.
- [ ] **Step 5: `composer check`, `composer test:build`, docs check; commit**

  `git commit -m "Backend tests: live-instance helpers shared under tests/Support/LiveInstance"`

### Task 9: Cleanup contract case; `LoadTest` measures only [security-critical: destructive tests against a live instance]

**Files:**
- Create: `backend/tests/Contract/CleanupContractTest.php`
- Modify: `backend/tests/Load/LoadTest.php` (timing only, cut into steps: a `LoadRun` per stage or private methods of
  at most ~40 lines each; the class under ~350 lines), `backend/phpunit.xml.dist` and `backend/phpunit-example.xml`
  (comments), `backend/docs/development.md` ("Tests against a real ChurchTools instance", "Load test", new "Cleanup
  contract case"), `CONTRIBUTING.md` (test table), `docs/specs/backend-spec.md` (6.1 measured numbers stay; 6.6 suite
  table), `docs/specs/backend-test-catalog.md` (section 14: `LS-03`), `docs/threat-model.md` (rows of the load suite
  and the new case)

**Interfaces:**
- Consumes: Task 8 helpers. Opt-in variable of the new case: `CPS_CLEANUP_CONTRACT` (exactly `1`).

- [ ] **Step 1: Catalog `LS-03`:** `(! · C) With `CPS_CLEANUP_CONTRACT=1`, against the test instance: 4 persons
  with entries, 2 archived and 2 deleted, plus 2 active persons with entries; the web cron (dry run, then apply until
  `complete`) and then the CLI (`--apply`, after re-creating one archived and one deleted person's entry) remove
  exactly the gone persons' entries; the active ones and the baseline are untouched; teardown leaves the instance as
  before. Without the variable the class is skipped before anything is read or sent — 4.11, 4.12, 5.8`
- [ ] **Step 2: Write `CleanupContractTest`** with the same rails as `LoadTest`: `OptIn::requireOrSkip` first, then
  `ContractPrerequisites::assertMet()`, the same-instance check of `config/credentials.php` against `phpunit.xml`, the
  admin token and `admin_users.json` prerequisites, a baseline snapshot of `passwordStore` before and an equality
  assertion after teardown. Methods: `testTheWebCronRemovesExactlyTheGonePersonsEntries`,
  `testTheCliRemovesExactlyTheGonePersonsEntries` (sharing one class-level setup and teardown).
- [ ] **Step 3: Verify the skip:** `cd backend && vendor/bin/phpunit -c phpunit.xml.dist tests/Contract/CleanupContractTest.php`
  without the variable → 1 skipped, 0 requests (no `phpunit.xml` needed for the skip). Do not run it with the variable.
- [ ] **Step 4: `LoadTest`:** remove the cleanup assertions (`compare`, `removedGone`/`removedOther` checks); keep
  the cleanup duration measurements (web dry run, web apply calls, CLI dry run and apply, as `ms` in the results);
  a failed request still stops the run; `Stats` and `ResultsFile` stay. Cut the class into steps as above.
- [ ] **Step 5: Docs and threat model.** development.md: the two runs, their variables, what each writes;
  CONTRIBUTING table: a row `Cleanup contract case | CPS_CLEANUP_CONTRACT=1 composer test:contract`. Threat model:
  the load-suite rows (production instance, sandbox leak, router reachable, #50) also name the cleanup case; none
  dropped.
- [ ] **Step 6: `composer check`, `composer test:build`, docs check; commit**

  `git commit -m "Backend tests: cleanup behaviour as an opt-in contract case; load test measures only"`

### Task 10: Spec references instead of review IDs, and a guard

**Files:**
- Create: `backend/tests/Unit/Guards/ProcessIdsTest.php`
- Modify: every hit of the pattern below in `backend/src` and `backend/tests` (about 26 today: `HttpsOnlyMiddleware`,
  `OpcacheCheckTest`, `PhpIniTemplateTest`, `SettingsChangeLogTest`, `FileMachineClientUsageTest`, `CacheApiTest`,
  `AuditLogApiTest`, `HttpHeadersApiTest`, `ApiTestCase`, `SelfCheckApiTest`, `BackendSandboxRouterTest`, the
  live-instance helpers and their tests), `docs/specs/backend-test-catalog.md` (TS-13: "merged-review fix M2" → the
  spec reference only)

- [ ] **Step 1: Write the guard** (red: today's hits). Pattern, applied to comment and test-title lines of every
  `*.php` under `backend/src` and `backend/tests` except the guard itself:
  `/Review Focus \d|\bI[0-9]\b:|Security M\d|security review M\d|test review M\d|controller ruling|Point-B|merged-review fix/i`.
  Output: `"<file>:<line>: <text>"` list, expected `[]`. Plus `testThePatternFindsEachForm` on sample lines and not on
  `CA-08`, `HT-05`, `D7`, `Q20`, `spec 4.8`.
- [ ] **Step 2: Run** → FAIL listing the hits
- [ ] **Step 3: Replace each hit** by what it means: a spec section (e.g. "Review Focus 4" in `HttpsOnlyMiddleware`
  → spec 4.1), a catalog ID (TS-13 for "Security M3"), a threat-model row name ("Point-B audit trail" → "Audit trail
  (spec 6.4)"), or plain words ("controller ruling" → "so a fix shows at once"). Where no document defines the rule,
  write the rule itself.
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: `composer check`, `composer test:build`, docs check; commit**

  `git commit -m "Backend: comments cite specs, not review IDs; guard test"`

### Task 11: Small leftovers

**Files:**
- Modify: `backend/src/Domain/PasswordPolicy.php` (remove `isValid`), `backend/tests/Unit/Domain/PasswordPolicyTest.php`,
  `backend/src/Infrastructure/ChurchTools/ServiceUserPersonsRight.php` (remove `isGrantedIn`),
  `backend/tests/Unit/Infrastructure/ChurchTools/ServiceUserPersonsRightTest.php`, `backend/tests/Support/FakeChurchToolsClient.php`,
  `backend/phpstan.dist.neon` (drop the include and the two baseline comment lines)
- Delete: `backend/phpstan-baseline.neon`

- [ ] **Step 1: Tests first:** replace `isValid($p, $n)` with `violations($p, $n) === []` (assert `[]` with
  `assertSame` so a failure shows the violations) and `isGrantedIn(...)` with `missingIn(...) === []` in the tests and
  the fake. Run → PASS (the methods still exist).
- [ ] **Step 2: Remove both methods and the baseline.** Run `composer check` → PASS (PHPStan finds no caller left).
- [ ] **Step 3: `composer test:build`, docs check; commit**

  `git commit -m "Backend: remove methods without production callers and the empty PHPStan baseline"`

### Task 12: Live runs by the maintainer, then living docs (after review point B)

Not for a subagent. After review point B and `/security-review`:

- [ ] **Step 1:** Ask the maintainer to run, against the test instance: `CPS_CLEANUP_CONTRACT=1 composer test:contract`
  and `CPS_LOAD_TEST=1 composer test:load`. Fix any failure as a new task (TDD) before going on.
- [ ] **Step 2 (CLAUDE.md step 6):** check that every lasting decision of the design is in `docs/specs/`,
  `docs/architecture.md` and `docs/threat-model.md` (KernelSeams and its guard, derived CORS, the two live runs),
  then delete `docs/specs/backend-code-cleanup-design.md` and this plan in the same branch; docs check; commit
  `Docs: backend code cleanup design and plan removed (decisions live in the specs, architecture and threat model)`.

## Review point B, round 1: fix tasks

Findings of the point B test review (IMPORTANT I1, I2), the final whole-branch review and the MINOR findings that are
fixed rather than justified. Task 12 (live runs, living docs) still comes last, after these.

### Task 13: Entry scripts: pin the cache and log paths (point B I1)

**Files:** Modify `backend/tests/Unit/Deploy/EntryScriptsTest.php`; `docs/specs/backend-test-catalog.md` (DP-04 text).

- [ ] **Step 1: Failing tests.** `testTheCleanupCommandReadsNoTuningFileWhenNoneExists` additionally asserts exit 2,
  the "ChurchTools is unreachable" line (the defaults reached the network step), and that the copy now has
  `cache/cleanup.lock` and a `logs/app-*.log`. A new web test asserts that a request through the copied
  `public/index.php` writes to the copy's `cache/` and/or `logs/` (pick a request that does, e.g. one that logs), so a
  wrong cache or log path in either script fails a test. Prove each against a mutant (swap cache and log in
  `bin/cleanup.php`; another log file in `public/index.php`; `runCleanup` throwing on a missing tuning file) → red;
  restore → green.
- [ ] **Step 2:** DP-04 says the scripts' cache and log paths are checked too.
- [ ] **Step 3: `composer check`, `composer test:build`, docs check; commit**
  `Backend: entry-script tests pin the cache and log paths`

### Task 14: Live runs: the rails are tested as wired (point B I2) [security-critical: destructive tests against a live instance]

**Files:** Modify `backend/tests/Support/LiveInstance/LiveRun.php`, `RunEntries.php`, `TestPersons.php` (testability
only), `backend/tests/Load/LoadTest.php`; Test `backend/tests/Unit/LiveInstance/LiveRunTest.php`, `RunEntriesTest.php`,
`TestPersonsTest.php`.

- [ ] **Step 1: Make the wiring testable without a live instance:** the sandbox becomes injectable (a `LiveSandbox`
  double or a factory passed to where it is started) and `open()` gets a pure part that takes the credentials, the
  phpunit URL and the `ChurchToolsCalls`. No behaviour change for the real runs.
- [ ] **Step 2: Failing tests (each proven against its mutant):** a mismatched instance stops `open` before any call;
  a web dry run answering `complete:false` or `gone > max`, then an apply → refused, nothing sent; a CLI dry run naming
  a foreign person, then `--apply` → refused; after one guarded dry run a second apply is refused; a failed dry run
  doesn't unlock the apply.
- [ ] **Step 3: Also (minors):** `TestPersons::archive()` refusal and `create()` with a 201 without ID are tested;
  `LiveRun::createEntry()` refusing a baseline ID is tested; the teardown test with a real sandbox double proves
  `sandboxRemoved`; `RunEntries::current()` treats a non-200 as an error (test: 503 at verify time is not
  `verified: true`); `LoadTest` records a CLI apply with exit ≠ 0 or a web apply still incomplete after the last call
  as an anomaly (the run fails), so its timings are never silently meaningless.
- [ ] **Step 4: `composer check`, `composer test:build`; commit**
  `Backend tests: the live runs' safety rails are tested as wired`

### Task 15: Point B and final-review minors

**Files:** as listed per item.

- [ ] `OptIn.php` and `OptInTest.php` docblocks name both variables (`CPS_LOAD_TEST`, `CPS_CLEANUP_CONTRACT`).
- [ ] `CredentialsWriterTest.php:47`: `@return array<string, string>`.
- [ ] `KernelSeamsGuardTest`: `$clock` is allowed only in methods where it is a parameter (or: assert no `$clock =`
  assignment in `Kernel.php`); test for the rejected form.
- [ ] `ProcessIdsTest`: the pattern also finds `I2/I3` and `I2 and I3` (example cases added).
- [ ] `TuningExampleTest`: the set of quoted keys equals `array_keys(Tuning::RANGES)` (an extra key fails).
- [ ] Remove the redundant `assertNotSame([], …)` in `PasswordPolicyTest.php:155` and `ServiceUserPersonsRightTest.php:60`.
- [ ] `CorsMiddlewareTest`: Allow-Methods and Max-Age for the allowed origin; an `OPTIONS` from a foreign origin gets
  204 without CORS headers and never reaches the handler.
- [ ] `HttpHeadersApiTest` (HT-11) and `MisconfiguredApiTest` (CF-07): a fresh temp folder as cache instead of
  `sys_get_temp_dir()`.
- [ ] `ChurchToolsCalls`: a `POST` is not re-sent after a transport error (it fails, teardown runs); test with a fake
  transport; the threat-model row about re-sent creates is updated to the current state.
- [ ] `tests/Sandbox/router.php` and `SandboxApp.php` pass the same (non-existent) tuning path form.
- [ ] Re-wrap the overlong docblock lines (`BackendConfig.php:49`, `TestPersons.php:36`, `ChurchToolsCalls.php:13`,
  `LiveSandboxTest.php:21`) and use `use` imports instead of inline fully qualified names in the new tests of
  `HttpHeadersApiTest` and `SelfCheckApiTest`.
- [ ] `LiveRun::createEntry`: the baseline-ID assertion gets the message "ChurchTools answered the ID of a baseline
  value."; `testAnEntryWriteAnsweringTheIdOfABaselineValueStopsTheRun` checks it with `expectExceptionMessage` and
  that the ID is not remembered for teardown.
- [ ] `LiveRun`: one guarded-dry-run flag per channel (web, CLI): a guarded CLI dry run does not unlock `webApply()`
  and a guarded web dry run does not unlock `cliCleanup(apply)`; tests for both directions; docblocks match.
- [ ] `LoadTest` anomaly message: correct singular/plural ("after 1 call").
- [ ] `composer check`, `composer test:build`, docs check; commit `Backend: point B review minors`

### Task 16: Point B round 2 test minors

**Files:** `backend/tests/Unit/LiveInstance/LiveRunTest.php`, `FakeLiveSandbox.php`, `TestPersonsTest.php`,
`backend/tests/Unit/KernelRunCleanupTest.php` (or wherever `Kernel::runCleanup` is tested); production code only if a
test shows a defect.

- [ ] `LiveRun::sandboxRemoved`: a case where the sandbox folder survives teardown reports `false`.
- [ ] `FakeLiveSandbox` can script a status per request; `webDryRun()` and `webApply()` stop the run on a non-200
  answer (one test each).
- [ ] The cleanup token differs between two runs (not only its 64-hex format).
- [ ] `webDryRun()`/`webApply()` plant the settings and clear the cooldown before the request (the fake sandbox's
  real folder shows both); `cooldownRecordFound` is reported.
- [ ] `teardown()` also removes the `$alsoOwn` persons' values passed to it (a test at the `LiveRun` level).
- [ ] `Kernel::runCleanup` writes its dry-run summary to the `KernelSeams` output stream (asserted on that stream).
- [ ] `TestPersonsTest.php:59`: the expected date is taken before the call and the assertion accepts the date before or
  after it, so a run across midnight cannot fail.
- [ ] `composer check`, `composer test:build`, docs check; commit `Backend tests: point B round 2 minors`

### Task 17: Unit tests leave no temp folders behind

**Files:** `backend/tests/Unit/Infrastructure/Kv/SettingsChangeLogTest.php`,
`backend/tests/Unit/Infrastructure/Setup/CredentialsWriterTest.php`; `backend/tests/Support/TempDir.php` if it fits.

Both test classes leave one `ctps-changelog-*` / `ctps-writer-*` folder in `sys_get_temp_dir()` per run (their
`tearDown` misses something: find out what before changing it).

- [ ] A check that fails today: after running each class, no folder of its prefix is left (e.g. `tearDown` asserts
  the folder is gone, or a guard over the class's own folder).
- [ ] `tearDown` removes the whole folder, whatever a test left in it (permissions, dotfiles, subfolders); reuse
  `TempDir::remove` where it fits.
- [ ] Run each class and confirm the count of `/tmp/ctps-changelog-*` and `/tmp/ctps-writer-*` is unchanged.
- [ ] `composer check`, `composer test:build`, docs check; commit `Backend tests: no temp folders left behind`
