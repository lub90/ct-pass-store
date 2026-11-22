# Backend Build From the Commit – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `backend/setup/setup.sh`, `bin/version.php` and `bin/check-deploy.php` with one short
`backend/bin/build.sh` that builds the upload-ready folder from a fixed list of tracked files of `HEAD`.

**Architecture:** `build.sh` extracts the listed paths of `HEAD` with `git archive` into a temporary folder, runs
`composer install --no-dev` there, assembles the target, writes `version.txt` from `VERSION` plus the tag/sha, sets the
permissions and checks `vendor/`. A new PHPUnit suite `Build` runs the real script on a throwaway git repository.
Everything that existed only to catch stray working-folder files is deleted.

**Tech Stack:** bash, git, Composer 2, PHP `^8.3`, PHPUnit, GitHub Actions.

**Spec:** [`specs/backend-build-from-git-design.md`](backend-build-from-git-design.md) (read it first; section numbers
below refer to its „Design“ list). Threat model: section „Backend build (`bin/build.sh`)“ in `docs/threat-model.md`.

## Global Constraints

- Shipped paths, exactly: `public/`, `src/`, `bin/cleanup.php`, `config/credentials-example.php`,
  `config/tuning-example.php`, `config/php.ini-example`, `composer.json`, `composer.lock`, `VERSION`, `.htaccess`
  (design 2).
- The target receives only `bin/`, `config/`, `public/`, `src/`, `vendor/`, `.htaccess`, `version.txt`, plus empty
  `cache/` and `logs/` (design 3).
- Composer: `composer install --no-dev --optimize-autoloader --no-interaction`, in a temporary folder, never in
  `backend/` (design 3).
- Permissions: files `640`, folders `750`, `config/`, `cache/`, `logs/` `700` (design 3).
- `version.txt`: `<VERSION>` if `HEAD` carries the tag `backend-v<VERSION>`, else `<VERSION>+<7-char sha>`; no
  `-dirty`, no `+unknown`; no git means the build fails (design 4).
- Uncommitted changes: warn on stderr naming the short sha, then go on (design 5).
- Post-build check: fail when `vendor/autoload.php` or `version.txt` is missing or `vendor/phpunit`, `vendor/phpstan`
  or `vendor/friendsofphp` exists (design 6).
- The target argument is required; the target must be empty or missing (created). No prompt (design 1).
- Every process in PHP tests is started with an argument array, never a shell; `proc_open` callers are listed in
  `phpstan-security.neon` `allowIn` with a comment.
- Leave the historical design/plan documents in `specs/` (`backend-plan.md`, `*-design.md` other than the backend spec
  and this design, `*-implementation-plan.md`) unchanged; the docs cleanup project handles them.

## Review Focus

1. **The release workflow on a tag checkout.** `actions/checkout` on a tag push must still give
   `version.txt == VERSION`; the workflow's own check catches a mismatch. Task 1 runs the tagged case in the `Build`
   suite.
2. **`git archive` from a subfolder.** Paths in the archive must come out without the `backend/` prefix, wherever the
   repository root is. The `Build` test's repository has `backend/` as a subfolder, like the real one.
3. **A target path with spaces.** Quoting in `build.sh`. The test's target folder name contains a space.
4. **A non-empty target folder.** Must fail before anything is written to it, with exit code ≠ 0. Tested in Task 1.
5. **Running from another working directory** (`bash backend/bin/build.sh …` from the repo root, as in CI with
   `working-directory: backend`, and from elsewhere). The test runs the script with the repository root as the working
   directory.

---

### Task 1: `bin/build.sh` and the `Build` suite [security-critical: deploy] (point A)

**Files:**
- Create: `backend/bin/build.sh`
- Create: `backend/tests/Build/BuildScriptTest.php`
- Delete: `backend/setup/setup.sh` (and the empty `backend/setup/`)
- Modify: `backend/phpunit.xml.dist` (suite `Build`, directory `tests/Build`, not in `defaultTestSuite`; update the
  header comment's layer list)
- Modify: `backend/composer.json` (`"test:build": ["Composer\\Config::disableProcessTimeout", "phpunit -c phpunit.xml.dist --testsuite Build"]` plus a `scripts-descriptions` line)
- Modify: `backend/phpstan-security.neon` (`allowIn` for `tests/Build/BuildScriptTest.php`, comment „runs bin/build.sh
  and git on a throwaway repository (argument arrays, no shell)“)
- Modify: `.github/workflows/backend-release.yml:54-55` (`bash bin/build.sh "$RUNNER_TEMP/ctpassstore-backend"`)
- Modify: `.github/workflows/backend.yml` (after „Unit and API tests“: step „Build test“, `run: composer test:build`,
  only for the lowest PHP of the matrix, `8.3`)
- Modify: `backend/tests/Unit/Config/TuningExampleTest.php` (drop the `setup.sh` assertion; keep the `.gitignore` one;
  rename the test to `testTheRealFileIsIgnored`)
- Modify: `backend/tests/Unit/Deploy/PhpIniTemplateTest.php:137-146` (delete `testSetupShipsTheTemplate`; shipping is
  now pinned by `BuildScriptTest`; fix the class comment's „ships with setup.sh“)
- Modify: `backend/tests/Unit/Cli/CleanupScriptTest.php:104,107` (drop `'setup/setup.sh'` and `'setupX'` from the
  path lists)
- Modify: `.github/CODEOWNERS` (`/backend/setup/` → `/backend/bin/build.sh`)

**Interfaces:**
- Produces: `bash backend/bin/build.sh <target>`: exit 0 and the folder of the Global Constraints on success; exit ≠ 0
  with a message on stderr on any failure (missing argument, non-empty target, missing git/composer/php, composer
  failure, failed post-build check). Task 2 and 3 rely on that name and behaviour.

- [ ] **Step 1: Write the failing test `tests/Build/BuildScriptTest.php`**

  Fixture (in `setUpBeforeClass`, shared by all tests): a temporary folder `<tmp>/repo` with `git init`, a `backend/`
  subfolder holding a copy of every file `git ls-files` lists under the real `backend/` (working-tree content, so the
  test exercises the uncommitted `build.sh` during TDD), committed with `-c commit.gpgsign=false` and a fixed
  author. Then, uncommitted: an untracked `backend/public/probe.php`, an ignored `backend/config/credentials.php`, and
  the line `// UNCOMMITTED-MARKER` appended to the tracked `backend/src/Kernel.php`. Run every process with an
  explicit environment (`PATH`, `HOME` = a temp folder, `COMPOSER_HOME`/`COMPOSER_CACHE_DIR` from the real environment
  when set, no `GIT_*`), and assert first that `git rev-parse --show-toplevel` in the fixture is the fixture (as
  `VersionScriptTest` does today). Remove everything in `tearDownAfterClass`. One build into `<tmp>/out dir/b` (space
  on purpose) in `setUpBeforeClass`; its exit code, stdout+stderr are kept for the tests.

  Tests and assertions:
  - `testTheBuildSucceeds`: exit `0`.
  - `testTheTargetHasExactlyTheShippedLayout`: sorted top-level entries are exactly
    `['.htaccess', 'bin', 'cache', 'config', 'logs', 'public', 'src', 'vendor', 'version.txt']`; `bin/` holds exactly
    `['cleanup.php']`; `config/` exactly `['credentials-example.php', 'php.ini-example', 'tuning-example.php']`;
    `public/` exactly `['.htaccess', 'index.php']`; `cache/` and `logs/` are empty folders.
  - `testUntrackedIgnoredAndUncommittedChangesDoNotShip`: no `public/probe.php`, no `config/credentials.php`;
    `src/Kernel.php` doesn't contain `UNCOMMITTED-MARKER`; the build output contains `uncommitted` and the fixture's
    7-char sha.
  - `testVendorHasNoDevTools`: `vendor/autoload.php` exists; `vendor/phpunit`, `vendor/phpstan`,
    `vendor/friendsofphp` don't.
  - `testUntaggedVersionHasTheSha`: `version.txt` is `"<VERSION>+<sha7>\n"`, with `VERSION` read from the fixture.
  - `testPermissions`: every file `0640`, every folder `0750` except `config`, `cache`, `logs` (`0700`).
  - `testTaggedCommitGivesTheBareVersion`: tag the fixture's `HEAD` `backend-v<VERSION>`, build into a second target;
    `version.txt` is `"<VERSION>\n"`. Then delete the tag.
  - `testAnExtensionTagDoesNotCount`: tag `extension-v<VERSION>` only, build; `version.txt` is `"<VERSION>+<sha7>\n"`.
  - `testANonEmptyTargetIsRefused`: a target folder holding `keep.txt`; exit ≠ 0; the folder still holds only
    `keep.txt`.
  - `testAMissingTargetArgumentIsRefused`: no argument; exit ≠ 0; output names the usage `bin/build.sh <target>`.

  Run the script as `['bash', '<fixture>/backend/bin/build.sh', <target>]` with the fixture root as working directory.

- [ ] **Step 2: Run it to verify it fails**

  Run: `cd backend && composer test:build`
  Expected: FAIL (`build.sh` doesn't exist in the fixture: non-zero exit in `testTheBuildSucceeds`).

- [ ] **Step 3: Write `backend/bin/build.sh`**

  `set -euo pipefail`; header comment: what it builds, that admins use the release zip, usage
  `bash bin/build.sh <target>`, that it builds `HEAD` only. Resolve `BACKEND_DIR` from the script's location. Check
  `git`, `composer`, `php`. Target handling as in design 1. Archive the shipped paths of `HEAD` into a temporary build
  folder (`trap` removes it) so that the files land without the `backend/` prefix (e.g. `git archive` of the tree
  `HEAD:<prefix>` with `git rev-parse --show-prefix`, or `--prefix`-free extraction with `tar --strip-components`;
  the test decides). Warn when `git status --porcelain -- .` in `BACKEND_DIR` is non-empty. Version per design 4 with
  `git describe --exact-match --tags --match "backend-v$BASE" HEAD` and `git rev-parse --short=7 HEAD`. Composer,
  assembling, `cache/`/`logs/`, permissions and the post-build check per the Global Constraints. End with one line
  `Built <target> (version <v>)`. No admin hints.

- [ ] **Step 4: Run the build suite**

  Run: `cd backend && composer test:build`
  Expected: PASS, all 10 tests.

- [ ] **Step 5: Delete `setup/setup.sh`, update the other files in the list above, run everything**

  Run: `cd backend && composer check && composer test:build`
  Expected: PASS (code style, PHPStan incl. the security rules, Unit+Api, Build).
  Run: `git grep -n "setup/setup.sh\|setup\.sh" -- .github backend/tests backend/phpstan-security.neon`
  Expected: no output.

- [ ] **Step 6: Commit**

  ```bash
  git add -A backend/bin/build.sh backend/tests/Build backend/setup backend/phpunit.xml.dist backend/composer.json \
    backend/phpstan-security.neon backend/tests/Unit .github
  git commit -m "Backend: build.sh builds the release folder from HEAD; Build test suite"
  ```

### Task 2: Delete `version.php`, `Version::format` and `check-deploy.php` [security-critical: deploy]

**Files:**
- Delete: `backend/bin/version.php`, `backend/bin/check-deploy.php`
- Delete: `backend/tests/Unit/Deploy/CheckDeployTest.php`, `backend/tests/Unit/Deploy/VersionScriptTest.php`
- Modify: `backend/src/Infrastructure/Version.php` (delete `format`; class comment: `x.y.z` or `x.y.z+<sha>`, written
  by `bin/build.sh`; `PATTERN` keeps accepting `-dirty` so a version.txt from an older build still reads — design 7,
  builder's call made here)
- Modify: `backend/tests/Unit/Infrastructure/VersionTest.php` (delete `formatCases`, `testFormat`,
  `testBinVersionPrintsAVersion`; the `current`/`base` tests stay; class comment)
- Modify: `backend/tests/Unit/Config/CredentialsExampleTest.php` (delete `testTheExampleStillPassesTheDeployCheck`;
  comment: „what the admin copies“ instead of „what setup.sh tells the admin to copy“)
- Modify: `backend/phpstan-security.neon` (drop the `bin/version.php` and `VersionScriptTest.php` `allowIn` entries
  and their comments)
- Modify: `backend/tests/Support/PhpProcess.php:8-9` (comment: drop „VersionScriptTest's git“, add „BuildScriptTest“)
- Modify: `.github/CODEOWNERS` (drop `/backend/bin/check-deploy.php`)
- Modify: `backend/.gitignore:49` (comment „Written by the build (bin/build.sh)“)

**Interfaces:**
- Consumes: Task 1's `bin/build.sh` (which never calls the deleted scripts).
- Produces: `Version::current(string $backendDir): string` and `Version::base(string $backendDir): string`, unchanged.

- [ ] **Step 1: Delete the files and the `format` code and tests listed above**

  This task removes code; the failing test of TDD is the reference search below, which must fail (find hits) before
  the deletion and pass after.

  Run before: `git grep -n "Version::format\|bin/version.php\|check-deploy" -- backend .github`
  Expected: hits (in the files above).

- [ ] **Step 2: Run the checks and the reference search**

  Run: `cd backend && composer check && composer test:build`
  Expected: PASS.
  Run: `git grep -n "Version::format\|bin/version.php\|check-deploy" -- backend .github`
  Expected: no output.

- [ ] **Step 3: Commit**

  ```bash
  git add -A backend .github/CODEOWNERS
  git commit -m "Backend: remove version.php, Version::format and check-deploy.php"
  ```

### Task 3: Docs, spec, catalog, changelog and threat model [security-critical: deploy]

**Files:**
- Modify: `backend/docs/setup.md` §3 (lines ~110-130): keep the webserver PHP requirements; replace the build
  instructions with one sentence pointing to `CONTRIBUTING.md` „Building the backend“ for people who build the zip
  themselves.
- Modify: `CONTRIBUTING.md`: new section „Building the backend“: requirements (PHP 8.3+, Composer, git), command
  `bash backend/bin/build.sh /path/to/an/empty/folder`, that it builds the committed `HEAD` only (commit first, or
  `git stash`), what it does (shipped list, `--no-dev`, `version.txt`, permissions, `vendor/` check), and
  `composer test:build`.
- Modify: `specs/backend-spec.md`: 4.11 rule (line ~771) „like `bin/release-check.php`“; 4.11 rule 6 (line ~810)
  `bin/build.sh`; 6.5 (lines ~1305-1320): build script `bin/build.sh` from `HEAD`, the version formats `x.y.z` and
  `x.y.z+<sha>` (no `-dirty`); 6.6 (line ~1349): replace the post-build deploy-folder check with the build from a
  fixed list of tracked files plus the `vendor/` check and the `Build` suite (add it to the test-layer table:
  `Build` / `tests/Build`, runs the real build on a throwaway repository, CI every push on PHP 8.3).
- Modify: `specs/backend-test-catalog.md` §15: DP-01 rewritten to the build's guarantees (only the shipped list of
  `HEAD`; untracked, ignored and uncommitted files don't ship; no dev tools in `vendor/`; `public/` holds only
  `index.php` and `.htaccess`) citing `BuildScriptTest`; DP-02: `x.y.z` for `backend-v<VERSION>` on `HEAD`, else
  `x.y.z+<sha>`.
- Modify: `backend/CHANGELOG.md` `[0.1.0] - Unreleased` (lines 76-77, 85): name `bin/build.sh` (builds from the
  commit) instead of `setup/setup.sh` and `bin/check-deploy.php`; drop the `public/` allow-list bullet.
- Modify: `extension/docs/development.md:406`: the code-owned paths list (`backend/bin/build.sh` instead of
  `backend/setup/` and `backend/bin/check-deploy.php`).
- Modify: `TODO.md:101-111`: the done permissions item names `bin/build.sh`.
- Modify: `docs/threat-model.md`:
  - „Backend build“ section status: „built“ with the commit range; nothing else changes there.
  - Hosting section rows that name `setup.sh`/`check-deploy.php` (the `public/php.ini` row's „as `setup.sh`
    recommends“; the forgotten-probe row; the extra-files-in-`public/` row; the sandbox-router row; the CODEOWNERS row)
    and the contract-harness sandbox-override row: append „**Updated 2026-11-22 (build from the commit):**“ with
    the new mitigation (`bin/build.sh` ships only the listed tracked paths of `HEAD`; `BuildScriptTest` pins the
    layout) — the restructuring of the file is the next project, so keep the row format.

**Interfaces:**
- Consumes: the names from Task 1 (`bin/build.sh`, `composer test:build`, suite `Build`, `BuildScriptTest`).

- [ ] **Step 1: Reference search, expected to find the old names**

  Run: `git grep -n "setup/setup\.sh\|check-deploy\|bin/version\.php\|+<sha>-dirty" -- README.md CONTRIBUTING.md TODO.md backend/docs backend/CHANGELOG.md extension/docs specs/backend-spec.md specs/backend-test-catalog.md`
  Expected: hits.

- [ ] **Step 2: Edit the files listed above**

- [ ] **Step 3: Run the reference search again**

  Same command. Expected: no output. Then `git grep -n "setup\.sh\|check-deploy" docs/threat-model.md`: every hit is
  in a row that also carries the „Updated 2026-11-22 (build from the commit)“ note, or in the „Backend build“ section.

- [ ] **Step 4: Run the repo checks that cover docs**

  Run: `cd backend && composer test` (the problem-coverage and example tests read docs) and
  `node scripts/check-private.mjs --staged` from the repo root after staging.
  Expected: PASS, no hits.

- [ ] **Step 5: Commit**

  ```bash
  git add backend/docs backend/CHANGELOG.md CONTRIBUTING.md TODO.md extension/docs specs/backend-spec.md \
    specs/backend-test-catalog.md docs/threat-model.md
  git commit -m "Docs: building the backend with bin/build.sh"
  ```

### Proposed accepted risk to confirm before finishing

- **#73** (threat model, „Backend build“): no content scan of the built folder any more. The maintainer confirms or
  rejects it at review point B.
