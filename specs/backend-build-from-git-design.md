# CtPassStore Backend – Build From the Commit (Design)

> **Status: approved 2026-11-22.** Short design. Threat model: section „Backend build (`bin/build.sh`)“ in
> [`docs/threat-model.md`](../docs/threat-model.md).

## Intent

`backend/setup/setup.sh` builds the upload-ready backend folder. It copies the working folder (`cp -r public src`),
so untracked and ignored files can end up in the build. `bin/check-deploy.php` (128 lines, 263 lines of tests) exists
mainly to catch them afterwards, and `bin/version.php` exists for a `+<sha>-dirty` version that only an uncommitted
build needs. Building from the commit removes the cause, so most of that machinery can go. The name „setup“ also
clashes with the setup wizard: this is a build script, not a step of setting up a server.

## Goals

- A build contains only tracked files of `HEAD`, from a fixed list.
- Smaller: one short bash script; `version.php`, `Version::format` and `check-deploy.php` deleted.
- The release zip has the same layout and content as today.

## Non-goals

- Restructuring the threat model or the other docs (separate, next cleanup project). This change only updates the
  passages that name the old scripts.
- `bin/release-check.php` and the release workflow's zip, checksum, attestation and release jobs stay as they are.
- Building from uncommitted changes. Decided by the maintainer: not needed.

## Approaches

| Approach | Trade-off | Decision |
| --- | --- | --- |
| **Build from the commit** (`git archive HEAD`) | Every build is exactly one commit; `-dirty` and most of `version.php` go away. Trying a change on a server needs a commit first (a throwaway commit or `git stash create`). | **Picked by the maintainer** |
| Copy the tracked files of the working folder (`git ls-files`) | Uncommitted edits still ship, labelled `-dirty`; untracked and ignored files can't. A bit more script; `version.php` stays. | Not picked: nobody builds from uncommitted changes |
| Keep copying the working folder, harden the check | No change to how developers work; the check keeps growing with every new kind of stray file. | Not picked: treats the symptom |

## Design

1. **`backend/setup/setup.sh` becomes `backend/bin/build.sh <target>`.** The target folder is required. It must be
   empty or missing (created if missing), as today. The interactive prompt, the `~` expansion and the admin
   „Next steps“ text go away. `backend/setup/` is deleted.
2. **Only a fixed list of tracked files of `HEAD` ships**, taken with `git archive HEAD` (pathspec limited to the list):
   `public/`, `src/`, `bin/cleanup.php`, `config/credentials-example.php`, `config/tuning-example.php`,
   `config/php.ini-example`, `composer.json`, `composer.lock`, `VERSION`, `.htaccess`. *Builder's note (designer's
   call): a list of what ships, not `.gitattributes` exclusions, so a new file never ships by accident.*
3. **Unchanged build steps:** `composer install --no-dev --optimize-autoloader --no-interaction` in a temporary
   folder (the developer's `backend/vendor` stays untouched); empty `cache/` and `logs/`; permissions (files `640`,
   folders `750`, `config/`, `cache/`, `logs/` `700`). Only `bin/`, `config/`, `public/`, `src/`, `vendor/`,
   `.htaccess` and `version.txt` reach the target, as today.
4. **Version:** if `HEAD` has the tag `backend-v<VERSION>`, `version.txt` is `<VERSION>`; otherwise
   `<VERSION>+<7-char sha>`. No `-dirty`, no `+unknown` from the build (git is required; without it the script fails).
   The release workflow's existing check (`version.txt` must equal `VERSION`) stays.
5. **Uncommitted changes:** the script prints a warning that it builds `HEAD` (naming the short sha) and that
   uncommitted changes are not included, and goes on. *Designer's call: warn, not refuse.*
6. **What stays of the deploy check:** a few lines at the end of `build.sh` that fail the build when
   `vendor/autoload.php` or `version.txt` is missing, or when `vendor/` contains `phpunit`, `phpstan` or
   `friendsofphp`. The instance-URL and token scan and the `public/` allow-list go: the build can only hold tracked
   files from the list, and gitleaks and `scripts/check-private.mjs` scan tracked content.
7. **Deleted:** `bin/version.php`, `Version::format`, `bin/check-deploy.php`, and their tests (`CheckDeployTest`,
   `VersionScriptTest`, the `format` part of `VersionTest`); the setup.sh text checks in `TuningExampleTest` and
   `CredentialsExampleTest` (the part that runs check-deploy); the `bin/version.php` entry in
   `phpstan-security.neon`; the CODEOWNERS line for `check-deploy.php` (`backend/setup/` becomes `backend/bin/build.sh`).
   `Version::current` and `Version::base` stay; `Version::PATTERN` may keep accepting `-dirty` (harmless; builder's
   call).
8. **One behaviour test replaces the text tests:** it runs `bin/build.sh` into a temporary folder and checks the
   result: exactly the expected top-level entries, only `index.php` and `.htaccess` in `public/`, no `tests/`, no
   `credentials.php`, no dev tools in `vendor/`, `version.txt` matching the rule in 4, and that an untracked file in
   `public/` and an uncommitted edit don't reach the build. It needs git and Composer (network or Composer cache), so
   it lives in its own group or suite that CI runs; the builder decides where (designer's call: CI runs it on every
   push in `backend.yml`, skipped locally when Composer can't install).
9. **Docs that name the old scripts are updated:** `.github/workflows/backend-release.yml:55`;
   `backend/docs/setup.md` §3 (the build steps move to `CONTRIBUTING.md`, setup.md keeps a one-line pointer for
   people who build the zip themselves); backend spec 4.11 rule 6, 6.5 and 6.6 (deploy-folder check, version format);
   test catalog DP-01 and DP-02; `backend/CHANGELOG.md` (unreleased section); `tests/Unit/Cli/CleanupScriptTest.php:104`
   (path list); the threat-model rows that rely on `check-deploy.php` or `setup.sh` (hosting section: the
   extra-files-in-`public/` row, the forgotten-probe row, the sandbox-router row, the CODEOWNERS row; contract-harness
   section: the sandbox-override row).

## Constraints

- PHP `^8.3`, Composer 2, bash, git on the build machine (developer or CI runner). Nothing changes on the web server.
- The release workflow checks out the tag; `git describe --exact-match --tags --match 'backend-v*'` must work there
  as it does today for `version.php`.
- Follows the repository's TDD workflow; the build touches the deploy boundary, so the plan marks it
  `[security-critical: deploy]`.

## Left to the builder

- Bash details (temp folders, `trap`, how the pathspec list is passed to `git archive`).
- Where the behaviour test lives and how it is skipped when Composer can't install.
- Whether `Version::PATTERN` keeps `-dirty`.
