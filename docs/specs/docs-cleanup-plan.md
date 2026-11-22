# Docs and Specs Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every README and doc describes the project as it is today, in the layout of the design (approach A), with
history left to git, and a check that keeps links and history markers clean.

**Architecture:** A small Node script (`scripts/check-docs.mjs`) checks relative links, anchors and history markers in
tracked Markdown; it is the „failing test“ for the doc tasks and runs in CI at the end. Code changes are limited to
the doc paths named in code and UI texts, the CI split, and the MINOR build-test findings, each with TDD.

**Tech Stack:** Markdown (GitHub flavoured), Node 23.6+ (`node:test`), PHP 8.3 / PHPUnit, Vitest, GitHub Actions.

**Spec:** [docs/specs/docs-cleanup-design.md](docs-cleanup-design.md)

## Global Constraints

- `backend/docs/problems.md` keeps its path and its anchors (`ProblemType::TYPE_BASE_URI`, `ProblemTypeTest`).
- `extension/docs/user-guide.md` keeps its path (`extension/src/app/links.ts`).
- Spec section numbers stay stable; a removed section leaves its number unused. Accepted-risk numbers and the index stay.
- CHANGELOGs stay and keep their format (`release-check.js`, `release-check.php` read them).
- No history outside git: no „New/Updated/Resolved/Correction/Approved/Proposed <date>“, „formerly …“, „changed from
  the old backend“, commit hashes as narrative. Present tense, current behaviour, reasons kept.
- Nothing is deleted before its lasting content has a home (living spec, `docs/architecture.md`, threat model, docs).
- Plain GitHub Markdown, relative links. READMEs are user-facing only.
- Every commit passes the pre-commit check (`scripts/check-private.mjs`, gitleaks): no instance URLs or private terms.
- English docs; the extension's UI texts stay German.

## Review Focus

1. **A secret scan stops running on some pushes after the CI split** → Task 2 verifies `repository.yml` has no path
   filter and contains both jobs unchanged.
2. **A threat scenario, mitigation or accepted risk disappears in the rewrite** → Task 8 checks the accepted-risk
   numbers before and after and records a scenario mapping in its report; point A security review.
3. **A self-check message or wizard text names a doc path that no longer exists** → Task 9 changes the texts test-first.
4. **A citation like „spec 4.11“ points to a removed section** → Task 7 lists every `spec N.N` citation and checks
   the section exists.
5. **A link or anchor into a moved or renamed doc breaks** (also GitHub anchors with German quotes and umlauts) →
   Task 1's anchor tests; `check-docs` runs green in Task 13.

## Marking

Tasks touching CI secret scanning and the threat model are trust-relevant. Task 2 and Task 8 are
„[security-critical: …] (point A)“. Task 3 touches the build script („[security-critical: deploy]“, no point A).

---

### Task 1: Docs check script

**Files:**
- Create: `scripts/check-docs.mjs`
- Test: `scripts/check-docs.test.mjs`

**Interfaces:**
- Produces: `node scripts/check-docs.mjs [--root <dir>]` — checks all git-tracked `*.md` under the root (default: the
  repository top level). Exit 0 and no output when clean; exit 1 with one line per problem,
  `<path>:<line>: <message>`, sorted by path and line. Later tasks run it as their failing/passing check.

Rules (the script's behaviour):
- **Links:** every inline link `[text](target)` and reference definition `[x]: target` whose target is not
  `http(s):`, `mailto:` or a bare `#…` is resolved relative to the file; the path (without `#…`) must be a tracked file
  or a directory containing tracked files. A bare `#anchor` is checked against the same file.
- **Anchors:** for a target `*.md#a`, `a` must match a heading slug of the target file or an explicit
  `<a id="a">`/`<a name="a">`. Slug: lowercase; remove every character that is not a Unicode letter, digit, space,
  `-` or `_`; spaces → `-`; repeated headings get `-1`, `-2`, … .
- **History markers** (not in any `CHANGELOG.md`, and not in `docs/specs/*-design.md` / `docs/specs/*-plan.md`, the
  in-progress feature files): `\b(New|Updated|Resolved|Correction|Approved|Proposed)\s+\d{4}-\d{2}-\d{2}`, and the word
  `formerly` (case-insensitive). Message: `history marker: <match>`.
- Content of fenced code blocks and inline code spans is ignored for all rules.

- [ ] **Step 1: Write the failing tests** in `scripts/check-docs.test.mjs` (`node:test`, temporary git repos like
  `check-private.test.mjs`, isolated git config). Test names and assertions:
  - `clean repo passes`: two files linking to each other with a valid anchor → exit 0, empty stdout.
  - `missing file is reported`: `[x](nope.md)` on line 3 of `a.md` → exit 1, stdout contains `a.md:3: broken link: nope.md`.
  - `untracked target counts as missing`: target exists on disk but isn't committed → reported.
  - `missing anchor is reported`: `[x](b.md#nope)` → `broken anchor: b.md#nope`.
  - `GitHub slug rules`: heading `## Who runs the setup: the operator` matches `#who-runs-the-setup-the-operator`;
    `## „Passwörter verwalten“ (admins)` matches `#passwörter-verwalten-admins`; a second `## Update` matches `#update-1`.
  - `explicit anchors`: `<a id="x"></a>` satisfies `#x`.
  - `same-file anchor`: `[x](#nope)` reported, `[x](#real-heading)` passes.
  - `external links are not checked`: `https://`, `mailto:` pass.
  - `code is ignored`: a broken link inside a fenced block and inside backticks passes.
  - `history markers`: `**New 2026-11-15.**` and `formerly` reported as `history marker: …`; the same lines in
    `CHANGELOG.md` and in `docs/specs/x-design.md` pass.
  - `directory links`: `[x](src/)` passes when `src/` has tracked files.
- [ ] **Step 2: Run** `node --test 'scripts/check-docs.test.mjs'` → FAIL (script missing).
- [ ] **Step 3: Implement** `scripts/check-docs.mjs` (no dependencies; `git ls-files` for the tracked set).
- [ ] **Step 4: Run** `node --test 'scripts/*.test.mjs'` → PASS. Run `node scripts/check-docs.mjs` on the repo and
  save the output to the report (expected: many findings — the baseline for later tasks).
- [ ] **Step 5: Commit** `scripts/check-docs.mjs scripts/check-docs.test.mjs` — „Docs: check-docs script (links,
  anchors, history markers)“.

### Task 2: CI split, extension path filter, release audit [security-critical: ci] (point A)

**Files:**
- Create: `.github/workflows/repository.yml`
- Modify: `.github/workflows/extension.yml` (remove the gitleaks and `private-check` jobs; add path filter)
- Modify: `.github/workflows/backend-release.yml` (build job: `composer audit` after „Checks“)
- Modify: `.github/pull_request_template.md` (`composer test:e2e` → the real commands)

**Interfaces:** Produces the `repository.yml` job `private-check`; Task 13 adds the docs check step to it.

- [ ] **Step 1:** Move the gitleaks job and the `private-check` job from `extension.yml` into
  `repository.yml` verbatim (same pins, permissions, `persist-credentials: false`, `fetch-depth: 0`, env, steps).
  `on: push` and `pull_request` **without** a path filter; top-level `permissions: contents: read` as in the source.
  Name: `Repository`.
- [ ] **Step 2:** `extension.yml`: `on.push.paths` and `on.pull_request.paths`: `extension/**`, `shared/**`,
  `.github/workflows/extension.yml`. Update the header comment.
- [ ] **Step 3:** `backend-release.yml` build job: step „Security audit“, `run: composer audit`, after „Checks“ and
  before the build test (same as `backend.yml`).
- [ ] **Step 4:** PR template: replace `composer test:e2e` with `composer test:contract`; add a line for
  `composer test:build` when `backend/bin/build.sh` or what it ships changes.
- [ ] **Step 5: Verify:** `actionlint` if on PATH, else
  `python3 -c "import sys,yaml;[yaml.safe_load(open(f)) for f in sys.argv[1:]]" .github/workflows/*.yml` → no error;
  `grep -n "paths" .github/workflows/repository.yml` → no output; diff of the moved jobs against the old file shows no
  change besides indentation context. Record all three in the report.
- [ ] **Step 6: Commit** — „CI: repository-wide scans in their own workflow; extension CI path filter; release audit“.

### Task 3: Build test MINORs [security-critical: deploy]

**Files:** Modify `backend/tests/Build/BuildScriptTest.php`, `backend/bin/build.sh`.

- [ ] **Step 1: Failing test:** in `testASymlinkInAShippedPathFailsTheBuild` (and the `.htaccess` link case) assert the
  message lists each link on its own line as a path relative to the backend folder, e.g. `  public/link.php`, and
  that the output contains no absolute path of the temporary build folder.
- [ ] **Step 2: Run** `composer test:build -- --filter Symlink` → FAIL.
- [ ] **Step 3:** `build.sh`: print archive-time links relative to `BUILD_DIR`, one per line, indented two spaces.
- [ ] **Step 4:** Test refactors (no behaviour change; the suite stays green after each):
  - `testTheBuildLeavesNoTraces` runs its own build and checks before/after state itself (passes with `--filter`).
  - Tests that change the fixture (stash, uncommitted edits) work on a private copy of the fixture repo (helper
    `privateFixture(): string`), so no test depends on another's cleanup.
  - The „no git“ test builds its PATH from an explicit list of tools; a tool missing from the machine fails the test
    with its name instead of being skipped.
  - The stash assertion runs after the `finally` that restores the fixture, so a failing restore can't hide it.
- [ ] **Step 5: Run** `composer test:build` and `composer check` → PASS; also
  `composer test:build -- --filter testTheBuildLeavesNoTraces` → PASS.
- [ ] **Step 6: Commit** — „Backend: build test independence; symlink message relative, one per line“.

### Task 4: Process changes

**Files:** Modify `.claude/CLAUDE.md`, `.claude/agents/security-reviewer.md`, `.claude/agents/test-reviewer.md` (only
if it has a dated or „new“ marker instruction).

- [ ] **Step 1:** `CLAUDE.md`, „Review point B“: new step before „Only then proceed with finishing“: „Move the
  feature's lasting decisions into the living specs (`docs/specs/`), `docs/architecture.md` and the threat model, then
  delete the feature's design and plan in the same branch. Designs and plans of the feature in progress live in
  `docs/specs/` as `<topic>-design.md` and `<topic>-plan.md`.“ Remove the „(Since 2026-11-22, run 2 …)“ paragraph.
- [ ] **Step 2:** `security-reviewer.md` item 18: replace „add them, marked as new with the date“ with: add new
  scenarios to the matching component section of `docs/threat-model.md` as current state, update existing rows in
  place, no dates and no „new“ markers; new accepted risks get the next number and „proposed“. Remove
  „and security invariants (docs/security-invariants.md), if present“ from the Input line.
- [ ] **Step 3: Verify:** `grep -n "security-invariants\|with the date\|Since 2026" .claude -r` → no output; run
  `bash .claude/hooks/only-threat-model-writes.test.sh` → PASS (unchanged guard).
- [ ] **Step 4: Commit** — „Process: no history in docs; designs and plans deleted when a branch finishes“.

### Task 5: Harvest and delete finished plans and designs

**Files:**
- Create: `docs/architecture.md`
- Modify: living specs in `specs/` where a decision belongs there (`backend-spec.md`, `extension-spec.md`,
  `wizard-spec.md`, `versioning.md`)
- Delete: `specs/backend-admin-group-plan.md`, `backend-build-from-git-design.md`,
  `backend-build-from-git-implementation-plan.md`, `backend-cleanup-design.md`, `backend-cleanup-implementation-plan.md`,
  `backend-load-test-2026-11-13.md`, `backend-phase4-implementation-plan.md`, `backend-plan.md`,
  `backend-setup-implementation-plan.md`, `backend-tuning-design.md`, `backend-tuning-implementation-plan.md`,
  `extension-implementation-plan.md`, `merged-review-fix-plan.md`, `sandbox-in-backend-design.md`,
  `sandbox-in-backend-implementation-plan.md`, `sandbox-machine-clients-design.md`,
  `sandbox-machine-clients-implementation-plan.md`, `sandbox-no-dev-design.md`, `sandbox-no-dev-implementation-plan.md`,
  `shared-libraries-design.md`, `shared-libraries-implementation-plan.md`, `wizard-backup-implementation-plan.md`,
  `wizard-migration-implementation-plan.md`, `wizard-setup-implementation-plan.md` (all under `specs/`)

**Interfaces:** Produces `docs/architecture.md` with the sections: Overview (components and trust boundaries), Key
flows (login, set password, machine read, setup), Decisions (one subsection each: decision, reason, alternatives that
were rejected and still matter), Constraints (ChurchTools platform, hosting). Later tasks link to it.

- [ ] **Step 1:** For each file to delete, list in the report its lasting decisions (decision, reason) and where each
  goes: a living spec section (by number) or `docs/architecture.md`. Steps, checklists, review logs and dates are not
  lasting. The load-test result becomes a current fact in `backend-spec.md` (the section on store size/performance):
  reads are fast enough up to 500 entries from a hosted server; from a slow home network, above about 50.
- [ ] **Step 2:** Write `docs/architecture.md` and the spec additions. No history markers, no plan references.
- [ ] **Step 3:** `git rm` the files above. Replace every reference to them in code comments, workflows
  (`backend.yml` header „see specs/backend-plan.md, item 0.4“), `.php-cs-fixer.dist.php`, `tests/Load/LoadTest.php`,
  `TODO.md` and docs with the new home or remove it: `grep -rnE "backend-plan|implementation-plan|-design\.md|merged-review-fix|load-test-2026" --exclude-dir=node_modules --exclude-dir=vendor . | grep -v "^./docs/specs/docs-cleanup-"` → no output.
- [ ] **Step 4: Verify:** `composer check` (backend) and `npm run check` (extension) → PASS (comment-only code edits);
  `node scripts/check-docs.mjs | grep -c "architecture.md"` → 0.
- [ ] **Step 5: Commit** — „Docs: architecture.md; lasting decisions into the specs; finished plans and designs removed“.

### Task 6: Move living specs and reference notes

**Files:** `git mv` `specs/{backend-spec,backend-test-catalog,extension-spec,wizard-spec,versioning}.md` →
`docs/specs/`; `specs/ct-extension-info.md` → `docs/reference/churchtools-platform.md`;
`specs/reference-infoscreen.md` → `docs/reference/infoscreen.md`. Remove the empty `specs/`.

- [ ] **Step 1:** Move the files.
- [ ] **Step 2:** Update every reference (links in Markdown, code comments, `links.ts` comment, `retry.ts` comment,
  workflows, CODEOWNERS if any): `grep -rnE "specs/(backend-spec|backend-test-catalog|extension-spec|wizard-spec|versioning|ct-extension-info|reference-infoscreen)" --exclude-dir=node_modules --exclude-dir=vendor .` → only `docs/specs/…` and `docs/reference/…` paths remain.
- [ ] **Step 3: Verify:** `composer check`, `npm run check` → PASS; `node scripts/check-docs.mjs` shows no
  `broken link` into the moved files.
- [ ] **Step 4: Commit** — „Docs: living specs to docs/specs, reference notes to docs/reference“.

### Task 7: Specs without history

**Files:** Modify `docs/specs/*.md` (not this project's design and plan), `docs/reference/*.md`.

- [ ] **Step 1:** Remove status banners about past phases, „New in …“, „since …“, plan and old-script references,
  „formerly“; rewrite as current behaviour. Keep all section numbers.
- [ ] **Step 1a (point A MINOR M3 of Task 2):** extension spec 13.7 describes the CI as it is now: the extension
  workflow runs on changes under `extension/`, `shared/` (and the paths of Task 13), the gitleaks scan and the privacy
  check run in `repository.yml` on every push and pull request.
- [ ] **Step 2: Verify citations:** list every `spec N.N` / `section N` citation in the repo
  (`grep -rnoE "(backend |extension |wizard )?spec [0-9]+(\.[0-9]+[a-z]?)?" …`) and confirm each section exists in the
  cited spec; record the list in the report.
- [ ] **Step 3: Verify:** `node scripts/check-docs.mjs` → no findings in `docs/specs/` (except this project's files)
  and `docs/reference/`.
- [ ] **Step 4: Commit** — „Docs: specs state current behaviour only“.

### Task 8: Threat model as current state [security-critical: threat model] (point A)

**Files:** Modify `docs/threat-model.md`.

- [ ] **Step 1:** Before editing, save to the report: the list of accepted-risk numbers with status, and the list of
  section headings.
- [ ] **Step 2:** Rewrite per the design's content rules: per component — Assets, Attackers, Scenarios and mitigations
  (columns: Scenario | Mitigation | Residual risk | Tests), Accepted risks (number, risk, reason, approved/proposed).
  Resolved findings become plain mitigations; superseded mitigations go; rows about the same scenario merge. Cite
  tests by class/method name (the „bare release version“ row cites the tag tests of `BuildScriptTest`). Paths follow
  Tasks 5–6. Target about a third of today's length.
- [ ] **Step 3:** Record in the report a mapping old row → new row for every scenario row (merged rows name all
  sources).
- [ ] **Step 4: Verify:** accepted-risk numbers and statuses identical to Step 1;
  `node scripts/check-docs.mjs | grep threat-model` → no output.
- [ ] **Step 5: Commit** — „Docs: threat model as current state, by component“.

### Task 9: User docs

**Files:**
- Create: `docs/setup.md` (from `extension/docs/setup.md` and the wizard part of `backend/docs/setup.md`),
  `backend/docs/configuration.md` (manual setup: service user, OAuth app, credentials.php, tuning, PHP requirements,
  upload and permissions, admin group, test the backend, logs and personal data, rotating secrets, troubleshooting),
  `backend/docs/api.md` (routes, authentication, errors pointer to `problems.md`, limits — from `backend/README.md`)
- Modify: `backend/docs/operations.md` (gains „Clean up entries of gone persons“ from setup.md §7; the migration part
  moves to `docs/setup.md`), `extension/docs/user-guide.md` (history and stale links only; path unchanged)
- Delete: `extension/docs/setup.md`, `backend/docs/setup.md`
- Modify code texts + tests: `backend/src/Infrastructure/SelfCheck/{ServiceUserWriteRightsCheck,OpcacheCheck,ServiceUserRightsCheck}.php`
  („see docs/setup.md“ → „see docs/configuration.md“), `extension/src/i18n/de.ts` and `en.ts` `cronMissed`
  („backend/docs/setup.md, Schritt 7“ → „backend/docs/operations.md, „Clean up entries of gone persons““ in each
  language's wording), any other UI text or link naming the deleted files.

- [ ] **Step 1: Failing tests:** in the self-check unit tests and the i18n/wizard tests that cover these texts, assert
  the new paths (add the assertion where none exists). Run `composer test` and `npm test` → FAIL on those.
- [ ] **Step 2:** Change the texts → tests PASS.
- [ ] **Step 3:** Write the docs. `docs/setup.md` is one path from download to a working installation; backend-only
  details link to `configuration.md`. Every section current; no history.
- [ ] **Step 4: Verify:** `grep -rn "docs/setup.md" backend/src extension/src` → only `docs/setup.md` at the root
  meant, or none; `composer check`, `npm run check` → PASS; check-docs shows no findings in these files.
- [ ] **Step 5: Commit** — „Docs: one setup guide; backend configuration, API and operations docs“.

### Task 10: Contributor docs

**Files:**
- Create: `backend/docs/development.md` (from `backend/docs/testing.md`, the „Building the backend“ section of
  `CONTRIBUTING.md`, `backend/tests/Api/README.md`; plus releasing the backend)
- Modify: `extension/docs/development.md` (history removed: e.g. the „78b4913: historic root .env …“ block; the
  scripts table and CI notes from `extension/README.md` move here), `CONTRIBUTING.md` (entry point: architecture →
  `docs/architecture.md`; how to run every test layer of both parts, linking the development docs; specs and test
  catalog; threat model and accepted risks; the workflow from `.claude/CLAUDE.md` in prose; pre-commit check;
  building and releasing; `check-docs`)
- Delete: `backend/docs/testing.md`, `backend/tests/Api/README.md`

- [ ] **Step 1:** Write the docs; update references to the deleted files (code comments, tests, workflows).
- [ ] **Step 2: Verify:** `grep -rn "testing.md\|tests/Api/README" --exclude-dir=node_modules --exclude-dir=vendor .`
  → no stale reference; `composer check`, `npm run check` → PASS; check-docs clean for these files.
- [ ] **Step 3: Commit** — „Docs: CONTRIBUTING as contributor entry point; development docs per component“.

### Task 11: READMEs

**Files:** Modify `README.md`, `backend/README.md`, `extension/README.md`.

- [ ] **Step 1: Central README:** same style and sections; check every claim against the code and docs (release
  status of 0.1.0, features, components, versions, links). Fix „encryption key is never stored“ → private key. Remove
  the „TODOs“ section. „Contribution“ links to `CONTRIBUTING.md`. Credits: „Challenged, tested and companioned by
  Microsoft Copilot and Claude 🤝.“ Setup links → `docs/setup.md`, operations, user guide.
- [ ] **Step 2: Backend and extension READMEs** in the same style: title with emoji, About (what the part does, how
  it fits), Features, Install (link `docs/setup.md`), Use/Operate (backend: `docs/operations.md`,
  `docs/configuration.md`, `docs/api.md`, `docs/problems.md`; extension: user guide), Changes (CHANGELOG), Contributing
  (one link to `CONTRIBUTING.md` and the component's `docs/development.md`), License. No developer content.
- [ ] **Step 3: Verify:** check-docs clean for the three files; `grep -n "TODO\|formerly\|old backend" README.md
  backend/README.md extension/README.md` → no output.
- [ ] **Step 4: Commit** — „Docs: READMEs for the project, the backend and the extension“.

### Task 12: TODO.md

**Files:** Modify `TODO.md`.

- [ ] **Step 1:** Remove every done item (`[x]`) and done sub-points; rewrite remaining items in present tense with
  current paths; drop „(formerly …)“, plan and branch references. Add the open items the design names as later
  projects (backend code cleanup, extension cleanup with migration isolated) if not present.
- [ ] **Step 2: Verify:** `grep -c "\[x\]" TODO.md` → 0; check-docs clean for `TODO.md`.
- [ ] **Step 3: Commit** — „Docs: TODO.md open items only“.

### Task 13: Docs check in CI, final sweep

**Files:** Modify `.github/workflows/repository.yml` (step in `private-check` job, after the tests:
„Docs check“, `run: node scripts/check-docs.mjs`), `CONTRIBUTING.md` (one line: run it before committing docs).

- [ ] **Step 1: Run** `node scripts/check-docs.mjs` → fix every remaining finding (outside this project's design and
  plan) in the file it names.
- [ ] **Step 2: Run** `node scripts/check-docs.mjs` → exit 0; `git ls-files '*.md'` matches the design's layout (no
  `specs/`, no `backend/docs/setup.md`, `testing.md`, `extension/docs/setup.md`).
- [ ] **Step 3:** Add the CI step; verify YAML as in Task 2 Step 5.
- [ ] **Step 3a (point A MINORs of Task 2):** `extension.yml`: add `'backend/docs/problems.md'` to both `paths` lists
  (the extension's `problem-coverage.test.ts` reads it). `extension.yml` and `backend.yml`: add a weekly
  `schedule:` trigger (e.g. `cron: '17 5 * * 1'`) so `npm audit` / `composer audit` also run without changes.
- [ ] **Step 4: Run** `composer check`, `composer test:build`, `npm run check`, `node --test 'scripts/*.test.mjs'` → PASS.
- [ ] **Step 5: Commit** — „CI: docs check“.

### Finishing (controller, after review point B and /security-review)

Per the new CLAUDE.md step: this project's lasting decisions (the doc layout and the no-history rule) go into
`CONTRIBUTING.md`; then delete `docs/specs/docs-cleanup-design.md` and `docs/specs/docs-cleanup-plan.md` and run
`node scripts/check-docs.mjs` once more.

## Point B round 1 fix tasks

### Task 14: Test gaps from point B [security-critical: deploy]

**Files:** `scripts/check-docs.test.mjs` (and `scripts/check-docs.mjs` only if a new test exposes a bug),
`backend/tests/Build/BuildScriptTest.php`, `extension/src/setup/SetupView.test.ts` (or the test that covers `cronMissed`).

Each item: write the test, see it fail against a mutant or the real gap where possible, keep it green on the real code.
- [ ] **Step 1 (IMPORTANT):** symlink message, one path per line — commit two links in shipped paths (e.g.
  `public/link.php` and `src/x.php`) and assert both `\n  public/link.php\n` and `\n  src/x.php\n` (order-independent).
- [ ] **Step 2 (IMPORTANT):** check-docs rules pinned: a broken link after fenced blocks reports its exact line; one
  history line per keyword `New`, `Updated`, `Resolved`, `Correction`, `Approved`, `Proposed`; a heading only inside a
  code fence is not an anchor (`broken anchor`); a `~~~` line inside a backtick fence (and the reverse, and a shorter
  fence) doesn't close it; a double-backtick inline span containing a backtick is ignored; `docs/specs/sub/x-design.md`
  is not exempt from history markers.
- [ ] **Step 3 (MINOR):** check-docs smaller gaps: repo-root link `[x](/README.md)` from a nested file; `my%20file.md`;
  `[x](<a b.md>)`; link syntax in a heading (`## See [x](y)` → `#see-x`); untracked `.md` not scanned; tracked symlinked
  `.md` skipped; link target `../outside.md` escaping the root reported; `--root` on a non-git folder exits 2; `formerly`
  only as a whole word; two markers on one line sorted by column; unknown option prints `usage:` on stderr, empty stdout.
- [ ] **Step 4 (MINOR):** English `cronMissed` text asserted with the new path.
- [ ] **Step 5 (MINOR):** build tests: a failed build (symlink or post-build check failure) leaves no temp folder
  (before/after diff of `tmp/`); `testAnEmptyArgumentIsRefused` uses a before/after diff instead of an empty `tmp/`;
  the six tag/commit tests use `privateFixture()` (then remove the TODO.md item for it).
- [ ] **Step 6:** `node --test 'scripts/*.test.mjs'`, `composer test:build`, `composer check`, `npm run check` → PASS; commit.

### Task 15: Doc fixes from point B and the final review

**Files:** `README.md`, `extension/README.md`, `CONTRIBUTING.md`, `TODO.md`, `docs/architecture.md`,
`backend/docs/{api,operations,configuration}.md`, `backend/docs/problems.md` (text only, anchors unchanged),
`backend/CHANGELOG.md`, `docs/threat-model.md`, `.github/workflows/extension.yml` (only if Step 6 says so),
`.claude/CLAUDE.md` (step 6 layout only).

- [ ] **Step 1 (IMPORTANT):** READMEs on roles: admins set or delete other people's passwords and see the settings
  read-only; the operator (a super admin) changes password rules, texts, access and machine clients
  (`README.md:~22,~34`, `extension/README.md:~4,~9`; source: wizard spec W2, extension spec 16.2, user guide).
- [ ] **Step 2 (IMPORTANT):** `TODO.md`: add the two open feature items from the old README TODOs — require the current
  secondary password for a password reset (on top of the primary-password option); service-specific access rights
  depending on groups.
- [ ] **Step 3 (IMPORTANT):** `CONTRIBUTING.md` section "How the documents work": new backend test cases go into the
  test catalog first; spec section, catalog case and accepted-risk numbers are stable (a removed one stays "(unused)");
  accepted risks are "proposed" until the maintainer approves them; where reasoning lives (what → specs, why →
  architecture.md, what can go wrong → threat model, how to run it → user docs, how to work on it → development docs and
  CONTRIBUTING); history lives in git only; designs and plans of a feature in progress live in `docs/specs/` and are
  deleted when the branch finishes.
- [ ] **Step 4 (security MINORs):** `docs/architecture.md:~123` limit "reveals only ciphertexts" to data at rest (a
  compromised running backend sees passwords set and primary passwords checked during the compromise; a compromised
  ChurchTools can replace the extension; #3, #42); `docs/architecture.md:~32` the backend never accepts a ChurchTools
  credential *as authentication*; `primaryPwd` of PUT/DELETE is only checked against ChurchTools, never stored or
  logged; `backend/docs/api.md` Limits: "per caller"; `README.md` security claim: one clause that a compromised backend
  or redirected `backendUrl` sees passwords set during the compromise.
- [ ] **Step 5 (final-review MINORs):** `operations.md`: a short pointer to "Logs and personal data" and "Rotating
  secrets" in `configuration.md` (layout deviation accepted, documented by the pointer); the repeated
  `chmod 700 config` / `mod_php` parenthetical said once in configuration.md "Upload and set permissions" and linked
  from the other places (`operations.md`, `configuration.md`, `problems.md` — keep problems.md anchors); align
  `backend/CHANGELOG.md:4` with README/TODO on what the release waits for (check `TODO.md` "Release 0.1.0");
  terminology: user docs say "setup assistant" and say once (in `docs/setup.md`) that specs call it the setup wizard;
  `TODO.md:~42` present tense; `operations.md:~43` "old login token"; wrap long lines in `CONTRIBUTING.md`,
  `configuration.md:~234-237`, `backend/docs/development.md:~297`; `.claude/CLAUDE.md` step 6 as two sub-bullets.
- [ ] **Step 6:** `docs/threat-model.md:~857` path-filter row: check whether `extension/src/crypto/keypair.test.ts`'s PHP
  cross-check runs in the extension CI (php and `backend/vendor` present?). If it runs, add
  `backend/src/Infrastructure/Crypto/**` to both `paths` lists of `extension.yml`; if it is skipped in CI, correct the
  row to say so (residual risk). Threat-model edits as current state.
- [ ] **Step 7:** `node scripts/check-docs.mjs` exit 0; commit.

### Task 16: Point B round 2 test MINORs

**Files:** `scripts/check-docs.test.mjs`, `scripts/check-docs.mjs` (only for a bug a test exposes),
`extension/src/i18n/keys.test.ts`.

- [ ] **Step 1:** heading with inline code and an underscore: ``## Configure `x_y.php` by hand`` is matched by
  `#configure-x_yphp-by-hand` (pins slugging on the raw heading and `_` in the slug class).
- [ ] **Step 2:** `[x](src/code.txt#L1)` to a tracked non-Markdown file passes with exit 0 and no output (today a
  mutant crashes with exit 2; make sure the real code doesn't).
- [ ] **Step 3:** a ```` ```js ```` line inside a backtick fence doesn't close it (fourth row of the fence-case table).
- [ ] **Step 4:** `keys.test.ts`: the `cronMissed` test checks that the heading it names exists in
  `backend/docs/operations.md` (read the file), or is renamed to say it pins the text.
- [ ] **Step 5:** `node --test 'scripts/*.test.mjs'`, `npm test` (extension), `node scripts/check-docs.mjs` → PASS; commit.
