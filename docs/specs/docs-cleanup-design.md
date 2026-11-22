# CtPassStore – Docs and Specs Cleanup (Design)

> **Status: approved 2026-11-22.**

## Intent

The repository's Markdown has grown with every feature: finished plans and designs in `specs/`, a threat model that
reads like a dated log, two setup guides that point at each other, component READMEs that are developer or API pages,
and a TODO list full of done items. Readers can't tell the current truth from history. This project gives every reader
one clear entry point, makes every document describe the project **as it is today**, and leaves history to git.

## Readers

- **People deciding about or installing CtPassStore** (ChurchTools admins, the operator who runs the setup):
  the central README, the component READMEs, and the user guides.
- **Users and admins of the extension:** the user guide.
- **Contributors** (people and the review agents): `CONTRIBUTING.md` and what it links to: architecture, the reasoning
  behind it, specs, tests, workflow, threat model.

## Goals

1. **Central `README.md`** keeps its current style and content, checked line by line against today's project. Stale
   parts go or are corrected: the „TODOs“ section, the „Add a README for contributors“ item, the links to TODOs in the
   component READMEs, „the encryption key is never stored“ (it's the *private* key). The Credits line names Claude next
   to Microsoft Copilot. Developer material stays out of it and goes to `CONTRIBUTING.md` and the docs.
2. **`backend/README.md` and `extension/README.md`** in the same style as the central README: what the part does, its
   features, how it fits the whole, links to install, use and operate it, and one link to the contributor docs. The
   current API table and developer content move (see Layout).
3. **User docs** for setup, installation, operations and use, all reachable by links from the three READMEs.
4. **A contributor entry point** (`CONTRIBUTING.md`): architecture and the reasoning behind it, how to run every test
   layer, how specs, the test catalog and the threat model work, the development workflow (Superpowers, reviews), the
   pre-commit check, building and releasing.
5. **No history outside git.** No finished plans or designs, no „New <date>“, „Updated <date>“, „Resolved <date>“,
   „formerly …“, „what changed from the old backend“ or commit hashes as narrative in specs, docs, READMEs or TODO.md.
   Documents state the current behaviour and its reasons.
6. **One consistent layout** (below), with no loose setup files.
7. **Keep it from growing back:** the workflow and the security-reviewer's instructions are changed so new features
   don't add history (see Process changes).

## Non-goals

- Code changes beyond the items listed under „Small fixes“ and the MINOR test findings. The migration isolation, the
  `Kernel::runCleanup` signature, the extension's own SHA-256, the extension `deploy` script and `scripts/package.js`,
  the load-test suite and `FileMachineClientUsage` belong to the later code cleanup projects. Docs describe them as
  they are until then.
- Changing behaviour, the API, or the error `type` values.
- Translating docs (they stay English; the extension's UI texts stay German).

## Anti-goals

- **Losing knowledge.** Every threat scenario, mitigation, residual risk and accepted risk survives the rewrite (as
  current state). Every lasting decision in a deleted plan or design survives in a living spec or in
  `docs/architecture.md`. Deleting a file is only done after its lasting content has a home.
- **Breaking links that code or released builds depend on** (see Constraints).
- **A README that turns into a developer page** again.

## Constraints

- **`backend/docs/problems.md` stays at its path.** `ProblemType::TYPE_BASE_URI` points to
  `…/blob/main/backend/docs/problems.md#…`; clients (extension, ct-radius) identify errors by that value, and
  `ProblemTypeTest` keeps file and code in sync. The anchors (one per type) stay too.
- **`extension/docs/user-guide.md` stays at its path** (`extension/src/app/links.ts`, released builds link to it at
  their tag).
- Paths named in code or UI texts (self-check messages „see docs/setup.md“, the wizard text „backend/docs/setup.md,
  Schritt 7“, code comments citing `specs/…`) are updated together with any move, with their tests.
- **Spec section numbers stay stable** (code, tests and docs cite „spec 4.11“, „backend spec 6.3“). Removing a section
  leaves its number unused rather than renumbering.
- **Accepted-risk numbers stay** (`#73` and others are cited); the index stays.
- **CHANGELOGs stay.** They are the release notes admins read before updating, not development history.
  `release-check.js` / `release-check.php` read them.
- Plain GitHub Markdown, relative links; every link checked (no dead links after the move).
- The pre-commit check (gitleaks, `scripts/check-private.mjs`) passes on every commit: no instance URLs or private
  terms in docs.

## Approaches

| Approach | Trade-off | Decision |
| --- | --- | --- |
| **A. Docs next to each component, shared material in root `docs/`** | One setup guide for the whole install; `problems.md` and `user-guide.md` keep their paths; component contributor docs next to their code. A few code paths/texts to update. | **Picked by the maintainer** |
| B. Everything in root `docs/`, split by reader | Easiest to browse; `problems.md` stays an exception; more code and test changes for moved paths; component READMEs mostly links. | Not picked |
| C. Keep folders, only rewrite content | Least churn; duplicate setup guides and the `specs/` vs `docs/` split stay. | Not picked |

## Layout (decided)

```
README.md                    users: what it is, features, components, links (style as today)
CONTRIBUTING.md              contributors: start here
TODO.md                      open items only
docs/
  setup.md                   the one install path: get both parts, upload extension and backend,
                             who the operator is, run the setup assistant, migrate an old installation
  architecture.md            how the parts fit, trust boundaries, key flows, and why (decisions with reasons)
  threat-model.md            current state, by component
  specs/                     living specs + the design/plan of the feature in progress
    backend-spec.md, backend-test-catalog.md, extension-spec.md, wizard-spec.md, versioning.md
  reference/
    churchtools-platform.md  (today specs/ct-extension-info.md)
    infoscreen.md            (today specs/reference-infoscreen.md)
backend/
  README.md                  like the central README, for the backend
  CHANGELOG.md
  docs/
    operations.md            update, reconnect, backup, move, cleanup of gone persons, logs, rotating secrets
    configuration.md         manual setup without the assistant, credentials.php, tuning, PHP requirements,
                             permissions, admin group, troubleshooting
    problems.md              unchanged path (API error types)
    api.md                   the routes, authentication, limits (today in backend/README.md)
    development.md           tests (today testing.md), contract sandbox, building the backend, releasing
extension/
  README.md                  like the central README, for the extension
  CHANGELOG.md
  docs/
    user-guide.md            unchanged path
    development.md           demo/real mode, scripts, contract and browser tests, CI and releases
```

- `backend/docs/setup.md`, `backend/docs/testing.md`, `extension/docs/setup.md` and `backend/tests/Api/README.md`
  are dissolved into the files above (the API-tests note goes into `backend/docs/development.md`).
- `specs/` at the root is removed. Living specs move to `docs/specs/`.
- **Deleted after their lasting content has a home:** all finished `*-plan.md`, `*-implementation-plan.md` and
  `*-design.md` in `specs/` (including `backend-plan.md`, `merged-review-fix-plan.md`), and
  `backend-load-test-2026-11-13.md` (its result — fast enough up to 500 entries from a hosted server, slow from a home
  network above 50 — goes into the backend spec or `development.md` as a current fact, without the date narrative).
- Where reasoning lives: **what** the system does → specs; **why** it is built this way (decisions, rejected
  alternatives that still matter) → `docs/architecture.md`; **what can go wrong** → threat model; **how to run it** →
  user docs; **how to work on it** → component `development.md` and CONTRIBUTING.

## Content rules

- Every document states current behaviour in present tense. A decision keeps its reason, not its date or the branch it
  came from.
- Threat model: per component, the sections Assets, Attackers, Scenarios and mitigations (one row per scenario: the
  scenario, the mitigation, the residual risk, the tests that pin it), and Accepted risks (number, risk, reason,
  „approved“ or „proposed“). Resolved findings become plain mitigations; superseded mitigations disappear. Target: about
  a third of today's length, without dropping a scenario.
- Specs: remove status banners about past phases, „New in …“ notes, references to plans and old scripts; keep
  numbering.
- TODO.md: only open items, each one current; done items are removed (git has them). Private points stay in
  `TODO.private.md`.
- READMEs: user-facing only; check every claim (versions, release status, features, components, links).

## Process changes (decided by the maintainer)

- **`.claude/CLAUDE.md`:** a new step at the end of a branch, before finishing: move the feature's lasting decisions
  into the living specs, `docs/architecture.md` and the threat model, then delete the feature's design and plan in the
  same branch. Designs and plans of the feature in progress live in `docs/specs/`. The dated parenthetical about the
  review-strategy run is removed (history; the comparison notes are in the git-ignored `process-notes/`).
- **`.claude/agents/security-reviewer.md`:** add new threat scenarios to the matching component section as current
  state, update existing rows in place, no dates and no „new“ markers; new accepted risks are marked „proposed“ until
  the maintainer approves them. The reference to `docs/security-invariants.md` (which doesn't exist) goes.
- Check `.claude/agents/test-reviewer.md` for the same kind of instruction.

## Small fixes (from the repo review)

- `.github/pull_request_template.md`: `composer test:e2e` doesn't exist; name the real commands
  (`composer test:contract`, and the build/browser tests where relevant).
- `.github/workflows/extension.yml`: run only on changes under `extension/` (and the workflow itself, shared files it
  needs); the backend workflow already has a path filter.
- `.github/workflows/backend-release.yml` (and `backend.yml`): run `composer audit`.
- Paths in code comments, self-check messages and wizard texts follow the moved docs (with their tests).

## MINOR findings from the backend-build branch (to fix here)

1. `testTheBuildLeavesNoTraces` depends on test order and is vacuous when run alone (`--filter`).
2. Tests stash and pop changes on the shared fixture; make each such test independent of the others.
3. The „no git“ test skips tools that `which()` can't find; make the skipped set explicit or fail.
4. The stash assertion sits inside `try`, so a failing pop can hide its message.
5. The threat-model row for the bare release version doesn't cite the tag tests (done as part of the threat-model
   rewrite).
6. The plan's Task 4 Step 1 shows the old warning regex (moot: the plan is deleted).
7. The symlink error message is formatted loosely and prints absolute archive paths; print paths relative to the
   backend folder, one per line.

Items 1–4 and 7 are test or script changes in `backend/tests/Build/BuildScriptTest.php` and `backend/bin/build.sh`
and follow TDD.

## Left to the builder

- Exact wording and order of sections inside each document, as long as the content rules hold.
- How to check links (a small script, a CI step, or a manual check in the plan's verification step).
- Whether the load-test result fits better in the backend spec or in `backend/docs/development.md`.
- Task order, as long as no file is deleted before its lasting content has moved.
