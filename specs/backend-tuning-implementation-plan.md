# Backend Tuning File Implementation Plan

> **Status: rewritten 2026-11-22** against `feature/backend-cleanup` at `bc4f984` (admin group, extension rework,
> wizards and sandbox merged) and the revised design (settings cache capped at 300 s). Replaces the plan of
> 2026-11-13.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an installation override six timing values in an optional `config/tuning.php`, validated against fixed ranges, without being able to loosen any security promise.

**Architecture:** A new immutable `CtPassStore\Config\Tuning` holds defaults, ranges and validation. `Kernel` loads `config/tuning.php` after `credentials.php` and passes each value into the constructor of the class that uses it. Classes whose value backs a security promise also guard it themselves. Broken tuning behaves like broken credentials: misconfigured app (web) or exit code 2 (CLI). Setup mode ignores the file. A new self-check lists overrides.

**Tech Stack:** PHP 8.x, Slim 4, Guzzle, PHPUnit, PHPStan, php-cs-fixer (all existing).

**Spec:** [`specs/backend-tuning-design.md`](backend-tuning-design.md) (approved 2026-11-13, revised 2026-11-22). Threat model: [`docs/threat-model.md`](../docs/threat-model.md), section "Backend tuning file". Backend spec: [`specs/backend-spec.md`](backend-spec.md).

All paths below are relative to `backend/` unless they start with `specs/`, `docs/threat-model.md` or `../`.

## Global Constraints

- Keys, defaults and inclusive ranges (seconds, `int` only):

  | Key | Default | Min | Max | Direction |
  | --- | --- | --- | --- | --- |
  | `CT_TIMEOUT_SECONDS` | 5 | 2 | 15 | both |
  | `SETTINGS_CACHE_SECONDS` | 300 | 30 | 300 | lower only |
  | `KV_IDS_CACHE_SECONDS` | 3600 | 300 | 86400 | both |
  | `PERSON_CACHE_SECONDS` | 600 | 60 | 600 | lower only |
  | `CLEANUP_DEADLINE_SECONDS` | 20 | 5 | 20 | lower only |
  | `CLEANUP_COOLDOWN_SECONDS` | 600 | 600 | 3600 | raise only |

- Without `config/tuning.php` the backend behaves exactly as today. No default value changes.
- Locked values (design 4.2) stay constants in their classes. `KvSettingsRepository::FAILURE_MIN_SECONDS` and `GuzzleChurchToolsClient::MIN_RETRY_AFTER_SECONDS` stay as they are.
- Layers (`tests/Unit/Security/ArchitectureTest.php`): Domain, Application and Cli must not use `Config`; Http must not use `Infrastructure`. Application and Http classes receive plain `int`s; their guard constants are their own.
- Error messages name the key and the range; they never echo a value, a parser message or other file content.
- Setup mode (no `credentials.php`) never reads `tuning.php`.
- `composer check` (cs, stan, Unit+Api tests) passes at the end of every task. Run it from `backend/`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Task markers and review point A

Tasks are marked `[security-critical: <area>]` per `.claude/CLAUDE.md`. Under the review-strategy experiment for this feature (maintainer decision 2026-11-15), review point A runs **only the security-reviewer**, and only for tasks touching auth, tokens, crypto or a trust boundary. Those are marked **(point A)**. The test-reviewer runs only at review point B. This applies once `.claude/CLAUDE.md` is updated accordingly; until then, the file's current rule applies.

## Review Focus

1. **`tuning.php` with a PHP syntax error or a thrown exception.** `require` raises `ParseError`/`Error`; expected: `500 misconfigured` / exit 2, naming `tuning.php`, nothing of the parser's message. Tests in Task 1 (`testAFileThatFailsToLoadIsAConfigurationError`) and Task 4.
2. **`tuning.php` that prints something** (BOM or blank line before `<?php`). Expected: output is discarded and never reaches a response. Test in Task 1 (`testOutputOfTheFileIsDiscarded`).
3. **A broken `tuning.php` on a fresh installation** (no `credentials.php` yet). Expected: setup mode starts as usual, `GET /v1/setup` is not `500`. Test in Task 4 (`testABrokenTuningFileDoesNotBlockSetupMode`).
4. **Keys in the wrong case, with junk, or a list instead of a map** (`ct_timeout_seconds`, a trailing space, a control character, `return [5];`). Expected: unknown-key error; a key that isn't `^[A-Z_]{1,64}$` is not echoed. Test in Task 1 (`unknownKeys` provider).
5. **A class constructed with an unsafe value directly**, bypassing `Tuning` (a future caller or test helper). Expected: `KvSettingsRepository` rejects > 300, `CachedPersonDirectory` > 600, `CleanupController` > 20, `CleanupCooldown` < 600. Tests in Task 3.

---

### Task 1: `Tuning` value object, loader and template [security-critical: untrusted input]

**Files:**
- Create: `src/Config/Tuning.php`
- Create: `config/tuning-example.php`
- Modify: `.gitignore:6` (add `/config/tuning.php` after `/config/credentials.php`)
- Modify: `setup/setup.sh:59` (also copy `tuning-example.php`)
- Test: `tests/Unit/Config/TuningTest.php`, `tests/Unit/Config/TuningExampleTest.php`

**Interfaces:**
- Produces:
  - `final class Tuning` with `public readonly int` properties `ctTimeoutSeconds`, `settingsCacheSeconds`, `kvIdsCacheSeconds`, `personCacheSeconds`, `cleanupDeadlineSeconds`, `cleanupCooldownSeconds`.
  - `public const RANGES` : `array<string, array{default: int, min: int, max: int}>` keyed by the file keys, in the order of the Global Constraints table.
  - `public static function defaults(): self`
  - `public static function fromArray(mixed $values): self` — throws `ConfigurationException`
  - `public static function load(string $path): self` — throws `ConfigurationException`
  - `public function overrides(): array` — `array<string, array{value: int, default: int}>`, only keys whose value differs from the default, in `RANGES` order.

- [ ] **Step 1: Write the failing tests** in `TuningTest`:
  - `testDefaultsMatchTheTable`: `Tuning::defaults()` has 5, 300, 3600, 600, 20, 600; `overrides()` is `[]`.
  - `testRangesMatchTheTable`: `Tuning::RANGES` equals the Global Constraints table exactly (keys in order, default/min/max).
  - `testEmptyArrayGivesDefaults`: `fromArray([])` equals `defaults()` property by property.
  - `testBoundsAreAccepted` (provider: every key × {min, max}): `fromArray([$key => $bound])` sets the matching property.
  - `testOutOfRangeIsRejected` (provider: every key × {min − 1, max + 1}): `ConfigurationException`, message exactly `"$key in config/tuning.php must be between $min and $max (default $default)."`
  - `testNonIntegersAreRejected` (provider: `'300'`, `300.0`, `true`, `null`, `[]`): message `"$key in config/tuning.php must be a whole number of seconds."`
  - `testNonArrayIsRejected` (`1`, `'x'`, `null`): message `'config/tuning.php must return an array.'`
  - `unknownKeys` provider → `testUnknownKeysAreRejected`: `'FOO'` → `'Unknown key FOO in config/tuning.php.'`. Keys that don't match `^[A-Z_]{1,64}$` → `'Unknown key in config/tuning.php (not shown: it isn\'t an upper-case name).'`: `'ct_timeout_seconds'`, `"CT_TIMEOUT_SECONDS "`, `"A\nB"` and `0` (from `[5]`).
  - `testTheFirstProblemWins`: `['FOO' => 1, 'CT_TIMEOUT_SECONDS' => 99]` → the unknown-key message (unknown keys are checked before types and ranges).
  - `testOverridesListsChangedValues`: `fromArray(['PERSON_CACHE_SECONDS' => 300, 'CT_TIMEOUT_SECONDS' => 5])->overrides()` is `['PERSON_CACHE_SECONDS' => ['value' => 300, 'default' => 600]]` (a key set to its default isn't an override).
  - `testMissingFileGivesDefaults`: `load('/nonexistent/tuning.php')` equals defaults.
  - `testUnreadableFileIsRejected` (skipped when `posix_geteuid() === 0`): chmod 000 temp file → `'config/tuning.php is not readable by PHP.'`
  - `testAFileThatFailsToLoadIsAConfigurationError` (provider: `<?php return [` and `<?php throw new RuntimeException('secret-value');`) → message exactly `'config/tuning.php can\'t be loaded (a syntax or runtime error in the file).'`; does not contain `secret-value`.
  - `testOutputOfTheFileIsDiscarded`: temp file `"\xEF\xBB\xBF\n<?php echo 'noise'; return [];"` → `load` returns defaults; `expectOutputString('')`; `ob_get_level()` is the same before and after.
  - `TuningExampleTest::testTheExampleReturnsAnEmptyArrayAndNamesEveryKey`: `require 'config/tuning-example.php'` is `[]`; its source contains every key of `Tuning::RANGES` and, per key, `"default {$default}, allowed {$min}–{$max}"`.
  - `TuningExampleTest::testTheExampleIsShippedAndTheRealFileIgnored`: `setup/setup.sh` contains `tuning-example.php`; `.gitignore` contains the line `/config/tuning.php`.

- [ ] **Step 2: Run them to see them fail**

Run: `vendor/bin/phpunit -c phpunit.xml.dist --filter 'TuningTest|TuningExampleTest'`
Expected: FAIL, class `CtPassStore\Config\Tuning` not found.

- [ ] **Step 3: Implement `Tuning`** in `src/Config/Tuning.php`. `load`: `file_exists` false → defaults; `is_readable` false → exception; `ob_start()`, then `require` inside `try`/`catch (\Throwable)` → the can't-be-loaded exception, `ob_end_clean()` in `finally`; then `fromArray`. Load the file in a static closure scope so it can't see or set the loader's variables (as `SandboxApp` does for `credentials.php`). The class docblock lists the locked values of design 4.2 with `{@see}` links to their classes.

- [ ] **Step 4: Write `config/tuning-example.php`** as in design 4.3: every key commented out, one comment line per key with `default N, allowed MIN–MAX` and its trade-off from design 4.1. Add the `.gitignore` line and the `setup.sh` copy.

- [ ] **Step 5: Run the tests**

Run: `vendor/bin/phpunit -c phpunit.xml.dist --filter 'TuningTest|TuningExampleTest'`, then `composer check`.
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/Config/Tuning.php config/tuning-example.php tests/Unit/Config .gitignore setup/setup.sh
git commit -m "Backend: Tuning value object and tuning-example.php"
```

---

### Task 2: ChurchTools timeout and ID cache as constructor parameters

**Files:**
- Modify: `src/Infrastructure/ChurchTools/GuzzleChurchToolsClient.php:35,58,74` (remove `DEFAULT_TIMEOUT_SECONDS`)
- Modify: `src/Infrastructure/Kv/ExtensionData.php:17,26,38-42,204` (remove `IDS_TTL`)
- Test: `tests/Unit/Infrastructure/ChurchTools/GuzzleChurchToolsClientTest.php`, `tests/Unit/Infrastructure/Kv/ExtensionDataTest.php`

**Interfaces:**
- Consumes: `Tuning::RANGES` (Task 1) for default parameter values (Infrastructure may use Config).
- Produces:
  - `GuzzleChurchToolsClient::__construct(string $apiUrl, Credential $serviceUser, float $timeoutSeconds = Tuning::RANGES['CT_TIMEOUT_SECONDS']['default'], ?ClientInterface $http = null, ?\Closure $now = null, ?InstanceAddress $pin = null)`; `guzzleOptions(string $apiUrl, float $timeoutSeconds = <same>, ?InstanceAddress $pin = null)`. `GuzzleServiceTokenFetcher` keeps calling it with `pin:` only (setup mode uses the default).
  - `ExtensionData::__construct(ChurchToolsClient $client, string $extensionKey = KvSchema::EXTENSION_KEY, ?SignedFileCache $cache = null, int $idsCacheSeconds = Tuning::RANGES['KV_IDS_CACHE_SECONDS']['default'])`

- [ ] **Step 1: Write the failing tests**
  - `GuzzleChurchToolsClientTest::testGuzzleOptionsUseTheGivenTimeout`: `guzzleOptions($url, 12.0)` has `RequestOptions::TIMEOUT` and `CONNECT_TIMEOUT` both `12.0`; without the argument both `5.0`. Replace any `DEFAULT_TIMEOUT_SECONDS` reference.
  - `ExtensionDataTest::testAConfiguredIdsCacheTimeIsUsed`: `idsCacheSeconds: 400`; after resolving, `clock->advance(399)` → no new ChurchTools call; `advance(2)` → the IDs are resolved again. Replace the `ExtensionData::IDS_TTL` references with `Tuning::RANGES['KV_IDS_CACHE_SECONDS']['default']`.

- [ ] **Step 2: Run them to see them fail**

Run: `vendor/bin/phpunit -c phpunit.xml.dist --filter 'GuzzleChurchToolsClientTest|ExtensionDataTest'`
Expected: FAIL (unknown named parameter / undefined constant).

- [ ] **Step 3: Add the parameters, remove the two constants**, update the docblocks that name them.

- [ ] **Step 4: Run the tests**

Run: same filter, then `composer check`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/Infrastructure tests/Unit/Infrastructure
git commit -m "Backend: ChurchTools timeout and KV ID cache time as parameters"
```

---

### Task 3: Security-bound values as guarded parameters [security-critical: auth] (point A)

Settings/access cache (machine-client revocation, admin group), person cache (gone-person lockout), cleanup deadline and cooldown (what a stolen `CLEANUP_TOKEN` can do).

**Files:**
- Modify: `src/Infrastructure/Kv/KvSettingsRepository.php:24,37,68-74,88,94,131,215,232` (replace `SETTINGS_TTL`)
- Modify: `src/Infrastructure/ChurchTools/CachedPersonDirectory.php:15,21,26-30,44,48,64,73` (replace `TTL_SECONDS`)
- Modify: `src/Application/Cleanup/CleanupCooldown.php:11,17,22,25,29,31` (replace `SECONDS`)
- Modify: `src/Http/Controller/CleanupController.php:33,35-44,48` (replace `DEADLINE_SECONDS`)
- Test: `tests/Unit/Infrastructure/Kv/KvSettingsRepositoryTest.php`, `tests/Unit/Infrastructure/ChurchTools/CachedPersonDirectoryTest.php`, `tests/Api/CleanupApiTest.php`, a new `tests/Unit/Application/Cleanup/CleanupCooldownTest.php` if none exists; update `tests/Api/CacheApiTest.php:73,233,249` and `tests/Api/AuditLogApiTest.php:122`.

**Interfaces:**
- Produces:
  - `KvSettingsRepository::__construct(ExtensionData $extension, LoggerInterface $logger, ?SignedFileCache $cache = null, Clock $clock = new SystemClock(), ?SettingsChangeLog $changeLog = null, int $cacheSeconds = self::MAX_CACHE_SECONDS)`; `public const MAX_CACHE_SECONDS = 300`; throws `\InvalidArgumentException` if `$cacheSeconds < 1 || > MAX_CACHE_SECONDS`. `$cacheSeconds` replaces `SETTINGS_TTL` in **every** `put` (settings, access, access-missing, public key) and in the docblocks.
  - `CachedPersonDirectory::__construct(PersonDirectory $inner, SignedFileCache $cache, Clock $clock, int $ttlSeconds = self::MAX_TTL_SECONDS)`; `public const MAX_TTL_SECONDS = 600`; throws `\InvalidArgumentException` if `< 1 || > MAX_TTL_SECONDS`. The "only an expiry within the next TTL is trusted" check (line 73) uses `$ttlSeconds`.
  - `CleanupCooldown::__construct(CooldownStore $store, int $seconds = self::MIN_SECONDS)`; `public const MIN_SECONDS = 600`; throws `\InvalidArgumentException` if `< MIN_SECONDS`. `NAME` stays.
  - `CleanupController::__construct(string $token, CleanupOrphans $cleanup, CleanupLock $lock, CleanupCooldown $cooldown, AddressLimiter $limiter, Clock $clock, LoggerInterface $logger, int $deadlineSeconds = self::MAX_DEADLINE_SECONDS)`; `public const MAX_DEADLINE_SECONDS = 20`; throws `\InvalidArgumentException` if `< 1 || > MAX_DEADLINE_SECONDS`.

- [ ] **Step 1: Write the failing tests**
  - `KvSettingsRepositoryTest::testAConfiguredCacheTimeIsUsedForSettingsAndAccess`: `cacheSeconds: 60`; read settings and access once; `advance(59)` → no ChurchTools call for either; `advance(2)` → both are read again. Same for the public key.
  - `KvSettingsRepositoryTest::testACacheTimeAboveTheRevocationPromiseIsRejected`: `301` and `0` → `\InvalidArgumentException`. Replace existing `SETTINGS_TTL` references (incl. any `assertSame(300, …)`) with `MAX_CACHE_SECONDS`; same in `CacheApiTest` and `AuditLogApiTest`.
  - `CachedPersonDirectoryTest::testAConfiguredTtlIsUsed`: `ttlSeconds: 120`; exists → `advance(119)` cached, `advance(2)` asks the inner directory again. `testARecordBeyondTheConfiguredTtlIsIgnored`: with `ttlSeconds: 120`, a stored expiry of `now + 121` is not trusted. `testTtlAboveTheSpecPromiseIsRejected`: `601` and `0` → `\InvalidArgumentException`.
  - `CleanupCooldownTest::testAConfiguredCooldownIsPassedToTheStore`: a fake `CooldownStore` records `startIfDue(CleanupCooldown::NAME, 900)` for `seconds: 900`; when the store returns 120, the exception message is `'A cleanup started less than 900 seconds ago. Try again in 120 seconds.'` `testCooldownBelowTheSpecPromiseIsRejected`: `599` → `\InvalidArgumentException`.
  - `CleanupApiTest` (or a unit test next to the existing deadline test): `testAConfiguredDeadlineIsUsed` mirrors the existing 20-second deadline test with `deadlineSeconds: 5`. `testDeadlineAboveTwentyIsRejected`: `21` and `0` → `\InvalidArgumentException` from the constructor.
  - `TuningTest::testRangesMatchTheGuardsOfTheClasses`: `SETTINGS_CACHE_SECONDS.max === KvSettingsRepository::MAX_CACHE_SECONDS`, `PERSON_CACHE_SECONDS.max === CachedPersonDirectory::MAX_TTL_SECONDS`, `CLEANUP_COOLDOWN_SECONDS.min === CleanupCooldown::MIN_SECONDS`, `CLEANUP_DEADLINE_SECONDS.max === CleanupController::MAX_DEADLINE_SECONDS`; and each of these defaults equals that bound.

- [ ] **Step 2: Run them to see them fail**

Run: `vendor/bin/phpunit -c phpunit.xml.dist --filter 'KvSettingsRepositoryTest|CachedPersonDirectoryTest|CleanupCooldownTest|CleanupApiTest|CacheApiTest|AuditLogApiTest|TuningTest'`
Expected: FAIL.

- [ ] **Step 3: Implement** the parameters and guards; update the docblocks (`CachedPersonDirectory` line 15, `KvSettingsRepository` line 24, `CleanupCooldown` line 11) to name the parameter and its bound.

- [ ] **Step 4: Run the tests**

Run: same filter, then `composer check`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "Backend: settings/access cache, person cache, cleanup deadline and cooldown as guarded parameters"
```

---

### Task 4: Load `tuning.php` in `Kernel` and wire the values [security-critical: untrusted input]

**Files:**
- Modify: `src/Kernel.php` (`create` line 113, `cleanupServices` line 239, `runCleanup` line 269, `bootstrap` line 311)
- Modify: `public/index.php`, `bin/cleanup.php` (pass `__DIR__ . '/../config/tuning.php'`)
- Modify: `tests/Api/ApiTestCase.php:436` (add `protected ?Tuning $tuning = null;`, passed to `Kernel::create`)
- Test: `tests/Api/MisconfiguredApiTest.php`, `tests/Unit/Cli/KernelRunCleanupTest.php`, new `tests/Api/TuningApiTest.php`

**Interfaces:**
- Consumes: `Tuning::load`, `Tuning::defaults` (Task 1); the constructor parameters of Tasks 2 and 3.
- Produces:
  - `Kernel::create(BackendConfig $config, ChurchToolsClient $churchTools, LoggerInterface $logger, ?Clock $clock = null, ?string $version = null, ?Tuning $tuning = null): App` (null → defaults)
  - `Kernel::cleanupServices(BackendConfig $config, ChurchToolsClient $churchTools, LoggerInterface $logger, ?Clock $clock = null, ?Tuning $tuning = null): array` (same array shape as today)
  - `Kernel::bootstrap(string $credentialsPath, string $cacheDir, string $logFile, ?ChurchToolsClient $churchTools = null, ?string $tuningPath = null): App` (null → defaults, no file read; `SandboxApp` keeps calling it with four arguments)
  - `Kernel::runCleanup(string $credentialsPath, string $cacheDir, string $logFile, array $arguments, ?ChurchToolsClient $churchTools = null, $out = null, $err = null, ?string $tuningPath = null): int`

- [ ] **Step 1: Write the failing tests**
  - `MisconfiguredApiTest::testABrokenTuningFileIsMisconfigured` (provider: `['PERSON_CACHE_SECONDS' => 601]`, `['FOO' => 1]`, a parse error): valid temp `credentials.php` (as in `KernelRunCleanupTest::setUp`), broken temp tuning file → every request in `requests()` is `500 misconfigured`, `detail` contains `tuning.php`, no `Access-Control-Allow-Origin`.
  - `MisconfiguredApiTest::testAMissingTuningFileIsFine`: valid credentials, tuning path to a nonexistent file → `GET /nothing` is `404`.
  - `MisconfiguredApiTest::testABrokenTuningFileDoesNotBlockSetupMode`: no `credentials.php`, broken tuning file → `GET /v1/setup` is not `500` (same status as `testAMissingCredentialsFileStartsTheSetupModeNotMisconfigured` expects).
  - `KernelRunCleanupTest::testABrokenTuningFileExitsTwo`: tuning file `['CLEANUP_COOLDOWN_SECONDS' => 60]` → exit `2`; stderr exactly `"Configuration error: CLEANUP_COOLDOWN_SECONDS in config/tuning.php must be between 600 and 3600 (default 600).\n"`; the fake ChurchTools saw no call.
  - `KernelRunCleanupTest::testAParseErrorInTheTuningFileExitsTwo`: `<?php return [` → exit 2, stderr names `tuning.php`.
  - `TuningApiTest` (extends `ApiTestCase`):
    - `testTheConfiguredSettingsCacheTimeApplies`: `SETTINGS_CACHE_SECONDS` 60; a settings change in the fake is not seen after 59 s and is seen after 61 s.
    - `testTheConfiguredCooldownApplies`: `CLEANUP_COOLDOWN_SECONDS` 900 and a cleanup token; the second `POST /v1/cleanup` after 601 s is still `429 cleanup-too-soon` with `Retry-After: 299`.
    - `testTheConfiguredPersonCacheApplies`: `PERSON_CACHE_SECONDS` 60; a machine client reads an entry, the person is deleted in the fake, the next read after 61 s is `404 person-not-found`.

- [ ] **Step 2: Run them to see them fail**

Run: `vendor/bin/phpunit -c phpunit.xml.dist --filter 'MisconfiguredApiTest|KernelRunCleanupTest|TuningApiTest'`
Expected: FAIL.

- [ ] **Step 3: Implement.** `bootstrap`: keep the setup-mode return before anything else; load tuning inside the existing `try` right after `BackendConfig::fromArray`, so errors take the existing misconfigured path. `runCleanup`: load it inside the existing configuration `try`. Pass `(float) $tuning->ctTimeoutSeconds` to both `GuzzleChurchToolsClient` constructions, `idsCacheSeconds` and `cacheSeconds` in `cleanupServices`, `ttlSeconds` in `create`, cooldown and deadline in `create`. Update `public/index.php` and `bin/cleanup.php`.

- [ ] **Step 4: Run the tests**

Run: same filter, then `composer check`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/Kernel.php public/index.php bin/cleanup.php tests
git commit -m "Backend: load config/tuning.php in web and CLI; setup mode ignores it"
```

---

### Task 5: Self-check lists overrides

**Files:**
- Create: `src/Infrastructure/SelfCheck/TuningCheck.php`
- Modify: `src/Kernel.php` (`selfCheck`, and its call in `create`)
- Test: `tests/Api/SelfCheckApiTest.php:66` and new tests there; the setup self-check test that asserts check names (find with `grep -rn "'OPcache'" tests`)

**Interfaces:**
- Consumes: `Tuning::overrides()` (Task 1); `Kernel::create(..., ?Tuning $tuning)` and `ApiTestCase::$tuning` (Task 4).
- Produces:
  - `TuningCheck implements Check`, `__construct(Tuning $tuning)`, `name()` = `'Tuning'`, `run()` always `CheckOutcome::ok`.
  - `Kernel::selfCheck(BackendConfig $config, ChurchToolsClient $churchTools, LoggerInterface $logger, ?Clock $clock = null, ?array $shared = null, ?Tuning $tuning = null): SelfCheck`. With a `Tuning` the check is appended after `OpcacheCheck`; with null (the setup wizard's call, line 401) it is left out.

- [ ] **Step 1: Write the failing tests**
  - `SelfCheckApiTest` line 66: the list gets `'Tuning'` appended after `'OPcache'`.
  - `testTuningCheckSaysAllDefaults`: message `'All values are defaults.'`
  - `testTuningCheckListsOverrides`: `PERSON_CACHE_SECONDS` 300 and `CT_TIMEOUT_SECONDS` 10 → message `'Changed in config/tuning.php: CT_TIMEOUT_SECONDS=10 (default 5), PERSON_CACHE_SECONDS=300 (default 600).'` (RANGES order).
  - The setup wizard's self-check run lists no `'Tuning'` check (assert in the existing setup test that lists check names, or add `testTheSetupSelfCheckHasNoTuningCheck` there).

- [ ] **Step 2: Run them to see them fail**

Run: `vendor/bin/phpunit -c phpunit.xml.dist --filter 'SelfCheckApiTest|Setup'`
Expected: FAIL.

- [ ] **Step 3: Implement `TuningCheck`** and wire it.

- [ ] **Step 4: Run the tests**

Run: same filter, then `composer check`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "Backend: self-check lists tuning overrides"
```

---

### Task 6: Documentation

**Files:**
- Modify: `docs/setup.md`: new section "Tuning (optional)" after the `credentials.php` section: how to copy the example; the table of design 4.1 with trade-offs and directions; the worst case of design 4.1.1 with the hint on `max_execution_time` and the web-cron service's timeout; that setup mode ignores the file; then a "Fixed values" table from design 4.2.
- Modify: `../specs/backend-spec.md`: 3.1 (optional `config/tuning.php`, errors like `credentials.php` errors, ignored in setup mode); 4.4a "Revocation" (line 448: "within the settings cache TTL (6.1), so within at most 5 minutes"); 4.8 (new check `Tuning`); the `cleanup-too-soon` row ("the configured cooldown (default and minimum 600 seconds)"); each place stating the 300 s settings cache, 3600 s ID cache, 600 s person cache, 20 s deadline or 5 s timeout as a fixed number → "default N s, see `config/tuning.php`" (keep "at most" wherever the value can only be lowered). 4.12 item 9 stays unchanged.
- Modify: `CHANGELOG.md` (Unreleased, "Added: optional `config/tuning.php` …").
- Modify: `../specs/backend-tuning-design.md` status line → "Implemented"; `../docs/threat-model.md` tuning section status → "built".

- [ ] **Step 1: Update the docs.** Find the numbers with `grep -nE '\b(300|3600|600|20|5) ?(s\b|seconds|minutes)' ../specs/backend-spec.md docs/setup.md`.
- [ ] **Step 2: Verify:** `grep -n "tuning" docs/setup.md ../specs/backend-spec.md CHANGELOG.md` shows the new text, and `composer check` passes (some tests read docs and examples).
- [ ] **Step 3: Commit**

```bash
git add docs/setup.md ../specs/backend-spec.md CHANGELOG.md ../specs/backend-tuning-design.md ../docs/threat-model.md
git commit -m "Docs: tuning file in setup guide, spec, changelog and threat model"
```

---

## Point B fix tasks (added 2026-11-22)

From review point B round 1 (test-reviewer CHANGES_REQUIRED, 2 IMPORTANT; security-reviewer APPROVED) and the Superpowers final review (With fixes). Findings: `.superpowers/sdd/backend-tuning-implementation-plan/final-review-findings.md` (local).

### Task 7: The tuning file reaches the running app (wiring tests) [security-critical: untrusted input]

Closes test-review I1 and final-review F-I1: each value is proven to take effect from a real file through `bootstrap` (web) or `runCleanup` (CLI), so the operator can't believe a value is active when it isn't (design anti-goal 3).

**Files:**
- Modify: `src/Kernel.php` (one seam for the normal-mode ChurchTools client)
- Modify: `tests/Api/ApiTestCase.php` (optional way to build the app through `Kernel::bootstrap` with a real temp `credentials.php` and `tuning.php` and the fake ChurchTools)
- Test: `tests/Api/TuningApiTest.php`, `tests/Unit/Cli/KernelRunCleanupTest.php`, `tests/Api/MisconfiguredApiTest.php`, new `tests/Unit/Deploy/EntryScriptsTest.php`

**Interfaces:**
- Produces: `Kernel::churchToolsClient(BackendConfig $config, Tuning $tuning, ?ClientInterface $http = null): GuzzleChurchToolsClient`, used by both `bootstrap` and `runCleanup` (they keep their signatures).

- [ ] **Step 1: Write the failing tests**
  - `TuningApiTest::testAValidFileThroughBootstrapIsActive`: app built through `Kernel::bootstrap($credentials, $cacheDir, $log, $fake, $tuningFile)` with `['PERSON_CACHE_SECONDS' => 60]`; admin `GET /v1/test` → check `Tuning` message `'Changed in config/tuning.php: PERSON_CACHE_SECONDS=60 (default 600).'`
  - `TuningApiTest::testTheConfiguredIdsCacheTimeApplies`: `KV_IDS_CACHE_SECONDS` 300; one request; `advance(299)` → no new module lookup in the fake; `advance(2)` → one more.
  - `TuningApiTest::testTheConfiguredDeadlineApplies`: `CLEANUP_DEADLINE_SECONDS` 5, cleanup token, two orphan entries, the clock advances 3 s before each person-status lookup → response `complete: false` (with the default 20 it is `true`; assert both in two tests or a provider).
  - `KernelRunCleanupTest::testAValidTuningFileIsUsed`: valid file `['KV_IDS_CACHE_SECONDS' => 300]` → exit 0; and the value reaches `cleanupServices` (observable through the IDs cache as above, or through an injected clock seam if `runCleanup` needs one; add the seam as an optional trailing parameter).
  - `KernelTest::testTheChurchToolsClientUsesTheConfiguredTimeout` (new, `tests/Unit/KernelTest.php` or next to the Guzzle client test): `Kernel::churchToolsClient($config, Tuning::fromArray(['CT_TIMEOUT_SECONDS' => 9]), $mockHttp)` → a request carries `RequestOptions::TIMEOUT === 9.0` and `CONNECT_TIMEOUT === 9.0` (same technique as `GuzzleChurchToolsClientTest::testTimeoutReachesTheRequest`).
  - `EntryScriptsTest`: `public/index.php` and `bin/cleanup.php` pass `__DIR__ . '/../config/tuning.php'` (source assertion, style of `PhpIniTemplateTest`).
  - `MisconfiguredApiTest::testABrokenTuningFileDoesNotBlockSetupMode`: assert the real setup-mode answer of `GET /v1/setup` (status and body keys as the existing setup-mode test expects), not only `!== 500`.
  - `MisconfiguredApiTest` and `KernelRunCleanupTest` parse-error cases: assert the exact can't-be-loaded message (`'config/tuning.php can\'t be loaded (a syntax or runtime error in the file).'`) and that the output has no `syntax error` / `unexpected`.
- [ ] **Step 2: Run them; the wiring tests fail only where wiring is missing** (most will pass on today's code — that is expected; verify each would fail under its mutant: `bootstrap` passing `null` tuning, `runCleanup` passing `null`, dropped timeout, hard-coded IDs TTL, dropped deadline, deleted entry-script argument; record each mutant result in the report).
- [ ] **Step 3: Add `Kernel::churchToolsClient`** and use it in `bootstrap` and `runCleanup`.
- [ ] **Step 4: Run** the focused tests, then `composer check`.
- [ ] **Step 5: Commit** `Backend: tests prove tuning values reach the running app`.

### Task 8: Loader and constructor hardening [security-critical: untrusted input]

Closes test-review I2 and the loader MINORs (M-a, M-b/T1-m1/T1-m2, M-g, M-h, T1-m4), security S-m1 / final F-m2 and F-m4.

**Files:**
- Modify: `src/Config/Tuning.php`, `src/Infrastructure/ChurchTools/GuzzleChurchToolsClient.php`
- Modify: test helpers that call `new Tuning(...)` (`tests/Api/TuningApiTest.php`, `tests/Api/SelfCheckApiTest.php`) → `Tuning::fromArray([...])`
- Test: `tests/Unit/Config/TuningTest.php`, `tests/Unit/Config/TuningExampleTest.php`, `tests/Unit/Infrastructure/ChurchTools/GuzzleChurchToolsClientTest.php`

**Interfaces:**
- Produces: `Tuning`'s constructor is `private`; `defaults()` and `fromArray()` are the only ways to get one. `GuzzleChurchToolsClient::__construct` and `guzzleOptions` throw `\InvalidArgumentException` for `$timeoutSeconds <= 0`.

- [ ] **Step 1: Write the failing tests**
  - `unknownKeys` provider: add `"FOO\n"`, `"CT_TIMEOUT_SECONDS\n"` and `''` → the not-shown message; for every not-shown case also `assertStringNotContainsString("\n", $message)`.
  - `testTheFileCannotSeeTheLoadersScope`: file `<?php return isset($path) || isset($this) ? ['CT_TIMEOUT_SECONDS' => 3] : ['CT_TIMEOUT_SECONDS' => 7];` → `ctTimeoutSeconds === 7` (replaces the test that can't fail).
  - `testOutputIsDiscardedEvenIfTheFileOpensOrClosesBuffers` (provider: `<?php echo 'a'; ob_start(); echo 'b'; return [];` and `<?php ob_end_clean(); echo 'c'; return [];`): `expectOutputString('')`, `ob_get_level()` unchanged. The failing-file test also asserts the level is unchanged.
  - `testADirectoryAtThePathIsAConfigurationError`: a directory → `ConfigurationException` `'config/tuning.php is not a regular file.'`, no PHP warning (convert warnings in the test or assert none was emitted).
  - `testAFileWithoutReturnIsRejected`: `<?php $x = 1;` → `'config/tuning.php must return an array.'`
  - `testTheConstructorIsPrivate`: reflection asserts `Tuning::__construct` is private.
  - `TuningExampleTest`: for each key the source contains `"// '{$key}' => {$default},"`.
  - `GuzzleChurchToolsClientTest::testANonPositiveTimeoutIsRejected` (provider `0.0`, `-1.0`) for both the constructor and `guzzleOptions`.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement:** `is_file` check before `is_readable`; record `ob_get_level()` before `ob_start()` and in `finally` close buffers down to that level (if the file closed ours, don't close the caller's: only `ob_end_clean()` while `ob_get_level() > $level`, and start the loader's buffer so the caller's level is restored); private constructor; Guzzle timeout guard. Switch the test helpers to `fromArray`.
- [ ] **Step 4: Run** the focused tests, then `composer check`.
- [ ] **Step 5: Commit** `Backend: tuning loader and timeout hardening`.

### Task 9: Documentation fixes

Closes final-review F-m1, F-m3, T3-m3, T3-s2, T6-m1, T6-m2, T6-m4, T6-m5 and security S-m2, S-m3, S-m4.

**Files:** `backend/docs/setup.md`, `backend/docs/problems.md`, `specs/backend-spec.md` (4.8), `docs/threat-model.md` (tuning status block line ~17), `backend/src/Http/Controller/CleanupController.php` (docblock), `backend/tests/Unit/Infrastructure/Kv/KvSettingsRepositoryTest.php` (comment).

- [ ] **Step 1: Edit**
  - setup.md "Worst case": lookups start only in the first half of the deadline, deletes run until the deadline (as `CleanupOrphans` does); "plus overhead" for the preparatory ChurchTools calls; one sentence that an ordinary request with a cold cache makes several ChurchTools calls in a row, each up to `CT_TIMEOUT_SECONDS`.
  - setup.md: after setup, advise removing the PHP user's write permission on `config/` (where the wizard's permissions are described, ~line 441); `tuning.php` and `credentials.php` are code that runs on every request.
  - setup.md:335 schedule row and problems.md:217-220: "every 600 seconds / 10 minutes" → "the cooldown (600 seconds by default, or your `CLEANUP_COOLDOWN_SECONDS`)".
  - setup.md Fixed values: request body "16 KB / depth 32".
  - backend-spec 4.8: move the `Tuning` check to the end of the list and say it is absent from the wizard's self-check run.
  - threat-model tuning status block: replace "Task 4 must pass …" with the built state.
  - `CleanupController` docblock: `{@see CleanupOrphans::run()}` for the halving.
  - `KvSettingsRepositoryTest` comment above `testTheCacheTimeIsAtMostFiveMinutes`: a parameter bounded by `MAX_CACHE_SECONDS`.
- [ ] **Step 2: Verify** `composer check` passes.
- [ ] **Step 3: Commit** `Docs: tuning fixes from review point B`.

## Point B round 2 fix tasks (added 2026-11-22)

From review point B round 2 (test-reviewer CHANGES_REQUIRED, 1 IMPORTANT; security-reviewer APPROVED) and the final-review re-review (all addressed, doc MINORs).

### Task 10: One construction path for the ChurchTools client's timeout

Closes test-review round 2 IMPORTANT-1 (the production construction `new Client(self::guzzleOptions($apiUrl, $timeoutSeconds, $pin))` and `Kernel::churchToolsClient`'s timeout hand-off run under no test, because every timeout test passes a handler and the seam then builds a separate client) and MINOR-1..3.

**Files:** `src/Infrastructure/ChurchTools/GuzzleChurchToolsClient.php`, `src/Kernel.php`; tests `tests/Unit/Infrastructure/ChurchTools/GuzzleChurchToolsClientTest.php`, `tests/Unit/KernelTest.php`, `tests/Api/MisconfiguredApiTest.php`.

**Interfaces:**
- Produces: `GuzzleChurchToolsClient::__construct(string $apiUrl, Credential $serviceUser, float $timeoutSeconds = …, ?ClientInterface $http = null, ?\Closure $now = null, ?InstanceAddress $pin = null, ?callable $handler = null)`: without `$http`, it builds its client from `self::guzzleOptions($apiUrl, $timeoutSeconds, $pin)`, plus `['handler' => $handler]` when a handler is given (test-only). `Kernel::churchToolsClient(BackendConfig $config, Tuning $tuning, ?callable $handler = null)` passes the handler through and never builds its own Guzzle `Client`.
- Timeout guard: one place only, `guzzleOptions`, written `!($timeoutSeconds > 0)` (rejects NAN too); remove the constructor's duplicate guard if `$http`-injected clients don't use `$timeoutSeconds` (they don't); test the rejection via both entry points without `$http`.

- [ ] **Step 1: Write the failing tests**
  - `GuzzleChurchToolsClientTest::testTheConstructorBuildsItsClientWithTheGivenTimeout`: `new GuzzleChurchToolsClient($url, $credential, 9.0, handler: $mockHandlerWithHistory)`; one request → history shows `TIMEOUT === 9.0` and `CONNECT_TIMEOUT === 9.0`; and the same without a handler argument but with a request → default is 5.0 (via handler only — the point is the constructor's own `new Client(...)` line runs).
  - `KernelTest`: the existing handler test keeps working through the constructor path (no separate client in the seam).
  - Split the mixed try/catch + `expectException` timeout-guard test into one test per entry point; add `NAN`.
  - `MisconfiguredApiTest::testAParseErrorInTuningDoesNotLeakTheParserMessage`: own test, unconditional assertions (exact can't-be-loaded message, no `syntax error` / `unexpected`) — remove the `if` inside the provider loop.
  - `MisconfiguredApiTest::testATuningLoadFailureIsLoggedWithoutTheParserMessage`: point `error_log` at a temp file; assert it contains the can't-be-loaded message and neither `syntax error` nor `unexpected`.
- [ ] **Step 2: Prove the mutants:** N1 (`churchToolsClient` passes `5.0` instead of the tuned timeout) and N2 (the constructor builds `guzzleOptions($apiUrl, 5.0, $pin)`) must each fail a test; record results.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the focused tests, then `composer check`.
- [ ] **Step 5: Commit** `Backend: one construction path for the ChurchTools client timeout`.

### Task 11: Documentation, round 2

Closes R2-f1..f3 and S2-m1, S2-m2.

- [ ] **Step 1: Edit**
  - `specs/backend-spec.md` 4.8: "Tuning (last in the list)" → last of the read checks (the `?write=1` checks run after it).
  - `docs/threat-model.md`: the "`new Tuning(...)` directly" row resolved (13b943c) if not already; every "2026-11-23" → "2026-11-22".
  - `backend/docs/setup.md` step 5 (~228-237): under mod_php the wizard writes `credentials.php` as the web-server user with mode 600, so it stays writable by PHP after `config/` goes back to 750; recommend writing `credentials.php` by hand there (640, hosting user as owner), or state the residual.
  - `backend/docs/setup.md` "Tuning (optional)" and `backend/docs/operations.md` update step 4: with the post-setup hardening, give yourself write permission on `config/` first before uploading a changed `tuning.php` or new example files.
- [ ] **Step 2: Verify** `composer check` passes.
- [ ] **Step 3: Commit** `Docs: tuning round 2 fixes`.

### Task 12: Final minors from point B round 3

Closes S3-m1 and S3-m2 (both MINOR; point B is approved).

- [ ] **Step 1: Failing test:** add `INF` to the non-positive-timeout data provider used by `testGuzzleOptionsRejectANonPositiveTimeout` and `testTheConstructorRejectsANonPositiveTimeout` (`tests/Unit/Infrastructure/ChurchTools/GuzzleChurchToolsClientTest.php`); run it, see it fail.
- [ ] **Step 2: Implement:** the guard in `GuzzleChurchToolsClient::guzzleOptions` also rejects non-finite values (`!($timeoutSeconds > 0) || !is_finite($timeoutSeconds)`); adjust its message if it says "positive" only.
- [ ] **Step 3: Docs:** every generic "give yourself write permission on `config/` first (e.g. `chmod 700 config`)" hint (`backend/docs/setup.md`, `backend/docs/operations.md`, `backend/docs/problems.md`) says it applies where PHP runs as the hosting user; with mod_php (`config/` 750, web-server group) the hosting user can already write and must not run `chmod 700`, which removes the group's read access and gives `500 misconfigured`.
- [ ] **Step 4: Verify** `composer check`.
- [ ] **Step 5: Commit** `Backend: timeout guard rejects INF; mod_php note on config/ write hints`.
