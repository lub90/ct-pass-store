# Contributing to CtPassStore

Developer notes for working on this repository. For what CtPassStore is and how to set it up, see
[`README.md`](README.md) and [`docs/setup.md`](docs/setup.md).

## Where to start

- **Architecture:** [`docs/architecture.md`](docs/architecture.md) explains how the parts fit together, where the trust
  boundaries are, how the main flows run and why it is built this way. Read it first.
- **Specs:** [`docs/specs/`](docs/specs/) holds what each part does in detail: the
  [backend spec](docs/specs/backend-spec.md), the [extension spec](docs/specs/extension-spec.md), the
  [wizard spec](docs/specs/wizard-spec.md) (setup, migration, backup and restore) and the
  [versioning rules](docs/specs/versioning.md). The
  [backend test catalog](docs/specs/backend-test-catalog.md) lists every backend test case with the behaviour it
  proves.
- **Threat model:** [`docs/threat-model.md`](docs/threat-model.md) lists what is protected, who may attack it, the
  scenarios and the accepted risks. A change that touches cryptography, authentication, authorization, secret
  storage or untrusted input starts there. An accepted risk is a decision of the maintainer: don't close or widen
  one on your own.
- **Platform facts:** [`docs/reference/`](docs/reference/) records measured ChurchTools behaviour.
- **Roadmap:** [`docs/roadmap.md`](docs/roadmap.md) lists planned maintenance with a date, such as the PHP versions
  the backend supports and when the minimum goes up.

## How the documents work

Each question has one home, so a fact is written once and the other documents link to it:

- **What** a part does: the specs in `docs/specs/`.
- **Why** it is built this way: [`docs/architecture.md`](docs/architecture.md).
- **What can go wrong**: [`docs/threat-model.md`](docs/threat-model.md).
- **How to run it**: the user docs (the READMEs, [`docs/setup.md`](docs/setup.md),
  [`docs/operator-guide.md`](docs/operator-guide.md), the user guide, the backend's configuration and operations
  guides).
- **How to work on it**: the development guides of the two parts and this file.

Rules for changing them:

- New backend test cases go into the [backend test catalog](docs/specs/backend-test-catalog.md) first, then into the
  tests.
- The numbers of spec sections, catalog cases and accepted risks are stable, because other documents cite them. A
  removed one stays in place as "(unused)".
- Two files keep their paths and headings: [`backend/docs/problems.md`](backend/docs/problems.md) (the backend's
  error `type` values point to its anchors; `ProblemTypeTest` keeps both in sync) and
  [`extension/docs/user-guide.md`](extension/docs/user-guide.md) (the extension links to it at its release tag).
- An accepted risk is "proposed" until the maintainer approves it.
- The documents describe the current state. History lives in git only.
- The design and the plan of a feature in progress live in `docs/specs/` and are deleted when the branch finishes
  (see the workflow below).

## Setting up and running the tests

The two parts have their own development guides; they describe every test layer, what it needs and which commands
run it:

- Backend (PHP 8.3, Slim, PHPUnit, PHPStan, PHP-CS-Fixer):
  [`backend/docs/development.md`](backend/docs/development.md)
- Extension (Vue 3, Vite, strict TypeScript, Vitest, Playwright):
  [`extension/docs/development.md`](extension/docs/development.md)

In short, from the part's folder:

| Layer | Backend (`backend/`) | Extension (`extension/`) |
| --- | --- | --- |
| Everything CI runs | `composer check` (code style, PHPStan, unit and API tests) | `npm run check` (lint, typecheck, tests, build with its check) |
| Unit and app/API tests | `composer test` | `npm test` |
| Build tests | `composer test:build` (needs git and Composer) | `npm run build` (includes `scripts/check-dist.js`) |
| Contract tests, against a ChurchTools **test** instance | `composer test:contract` | `npm run test:contract` |
| Cleanup contract case | `CPS_CLEANUP_CONTRACT=1 composer test:contract` | none |
| Load test, against a ChurchTools **test** instance | `CPS_LOAD_TEST=1 composer test:load` | none |
| Browser tests (by hand, not in CI) | none | `npm run test:browser` |

The contract tests, the cleanup contract case and the load test write to a real instance: run them only against a dedicated test instance, never against
production, and keep the credential files private (mode `600`). The guides say how.

Code changes follow test-driven development: write the failing test first, make it pass, then refactor. Run
`composer check` or `npm run check` before you commit.

Comments and test titles cite the rule they mean (a spec section, a decision, a Q-number, a test-catalog ID or a
threat-model row), never a review or process ID that no tracked document defines. A guard test in each part keeps it
so (`backend/tests/Unit/Guards/ProcessIdsTest.php`, `extension/src/guards/process-ids.test.ts`).

## Development workflow

New features and larger changes go through these steps:

1. **Brainstorming.** The feature starts with the Superpowers brainstorming skill: goals, options, decisions. For a
   security-relevant feature, [`docs/threat-model.md`](docs/threat-model.md) is created or updated at the same time.
2. **Spec and plan.** The design and the implementation plan are written down as `docs/specs/<feature>-design.md` and
   `docs/specs/<feature>-plan.md`. They live there only while the feature is in progress. The plan marks every task that
   touches cryptography, authentication, authorization, secret storage or untrusted input as
   `[security-critical: <area>]`, and the tasks that touch authentication, authorization, tokens, cryptography or a
   trust boundary also as `(point A)`. Other `[security-critical]` tasks get no point A review; review point B covers
   them.
3. **Subagent-driven development.** Claude proposes it for the implementation. The plan is carried out task by task,
   each with TDD and the Superpowers reviews of the task.
4. **Review point A, after each `(point A)` task.** Once the task's own reviews approve it, the `security-reviewer`
   reviews that task's diff. Its CRITICAL and IMPORTANT findings go back to the implementer as a fix (again with TDD and
   the task's own reviews), and the security review repeats until it approves. Only then does the next task start.
5. **Review point B, at the end of the branch.** The `test-reviewer` and the `security-reviewer` review the full
   branch diff against the spec and the plan. Every CRITICAL and IMPORTANT finding becomes a new task that is worked
   through like any other, and both reviewers run again, until both approve. Then Claude Code's built-in
   `/security-review` runs on the branch as an independent second check; its findings are treated the same way. If it
   contradicts the security reviewer or flags an accepted risk, the maintainer decides.
6. **Extended security review** (with tools and fuzzing) runs only when the maintainer asks for it.
7. **End of the branch.** The decisions that last move into the documents that describe the current state: behaviour
   into the specs, shape and reasons into [`docs/architecture.md`](docs/architecture.md), risks into
   [`docs/threat-model.md`](docs/threat-model.md). Then the feature's design and plan files are deleted. The branch is
   finished only after that.

MINOR findings are collected and then fixed or explicitly justified. At the end the maintainer gets a final report: the
verdicts of the extra reviewers per review point, the number of rounds and any open MINOR findings.

After three review rounds at one review point without approval, the maintainer decides. If reviewers contradict each
other, the security finding wins; if that is unclear, the maintainer decides. The agents' own instructions and the
security-reviewer's write guard are in [`.claude/`](.claude/). [`.claude/CLAUDE.md`](.claude/CLAUDE.md) opts the
project into the maintainer's user-level `review-gates` skill, which carries these steps; without that skill, Claude
follows this section.

## Building and releasing

Admins normally use the release zips. Developers and the release workflows build them from the committed `HEAD`:

- **Backend:** `bash backend/bin/build.sh <empty folder>` builds the upload-ready folder; a tag `backend-vX.Y.Z`
  releases it. Steps and checks: [`backend/docs/development.md`](backend/docs/development.md#building-the-backend) and
  [Releasing the backend](backend/docs/development.md#releasing-the-backend).
- **Extension:** `npm run build` builds `dist/`, `npm run deploy` zips it as
  `extension/releases/ctpassstore-extension-X.Y.Z.zip` (the same script as the release workflow); a tag
  `extension-vX.Y.Z` releases it. Steps and checks: [Releases](extension/docs/development.md#releases) in the
  extension's guide.

Both parts keep the same `MAJOR.MINOR` ([`docs/specs/versioning.md`](docs/specs/versioning.md)); the release checks
refuse a mismatch. Ask the maintainer before you push a tag.

## Checking the documentation

`node scripts/check-docs.mjs` checks the tracked Markdown files: links and anchors must resolve, and history markers
(dated status notes and the like) don't belong in current docs. It prints one line per problem and nothing when all is
well.
Run it before you commit docs; CI runs it on every push.

## Pre-commit check (secrets and private terms)

A repository hook refuses commits that add private or secret values. Enable it once per clone (no npm or composer
needed; it only sets `core.hooksPath` in the clone's `.git/config`):

```sh
sh scripts/install-hooks.sh      # or: git config core.hooksPath .githooks
```

`.githooks/pre-commit` runs `node scripts/check-private.mjs`, which checks **only the lines added in the staged diff**
(and the paths of the staged files) against:

- the local, gitignored block list **`.private-terms`** at the repository root: copy `.private-terms.example` and
  list one term per line (`#` comments; case-insensitive; spaces, dots, hyphens and underscores inside a term match any
  such separators or none). Intended occurrences get a path exception: `Some Term ## allow: LICENSE, docs/specs/*.md`
  (globs on the repo-relative path; `*` within a directory, `**` across). Worth listing: the church's name and
  abbreviations, real person names, ChurchTools instance host names, e-mail addresses, phone numbers, addresses;
- the values in your local credential files, if present: `extension/.env` and `extension/.env.*` (values of 6 or
  more characters, plus the host name of URL values), the `<env value>`s of `backend/phpunit.xml`, and the
  pwd/password/token/secret/username fields of `backend/tests/Contract/fixtures/*.json`.

In a linked worktree (`git worktree add` doesn't copy these gitignored files), the block list is the worktree's own
`.private-terms` if it has one, else the main checkout's; the credential files are read from both.

Harmless words that coincide with such values (`ctpassstore`, `churchtools`) never block. A hit prints only
`<file>:<line>: matches <source> entry #<n>` (the term's line in `.private-terms`, or the key and line in the credential
file), **never the value**; the commit is refused. Without `.private-terms` the hook prints a one-line hint and still
checks the credential files. If a `gitleaks` binary is on `PATH`, the hook also runs it on the staged changes with
`.gitleaks.toml` and `--redact`; otherwise it prints a one-line hint (CI runs gitleaks on the whole history anyway).

Other modes: `node scripts/check-private.mjs --range main..HEAD` (every line added by every commit in the range, also
lines a later commit removed again, and the lines a merge commit adds itself; see "Merge commits" below) and `--all`
(every tracked file). Tests: `node --test 'scripts/*.test.mjs'` (also run in CI, `.github/workflows/repository.yml`, job
`private-check`).

### Merge commits

In `--range` mode, a merge commit is read as a combined diff (`git log --cc`). Only the lines the merge adds against
every parent are its own (for example a conflict resolution) and are checked under the merge commit. Lines that come
from a parent are checked in that parent's commit when it is in the range, not again under the merge.

### Known gaps

- **Content of binary files:** this script doesn't check it. A file with a NUL byte shows up in a diff only as
  `Binary files differ`, and `--all` skips files with a NUL byte in their first 8000 bytes. Only gitleaks scans such
  content: in CI, or locally in the hook if a `gitleaks` binary is installed. The **paths** of binary files, like those
  of empty files and of renamed files, are still checked against the block list and the credential values: in
  `--staged` and `--range` mode from the `diff --git` (or `diff --cc`) header, in `--all` mode from `git ls-files`.
  The path of a deleted file is not a hit; the path of a file whose mode alone changes (e.g. `chmod +x`) is.

### Emergency bypass

`git commit --no-verify` skips the hook. It should be rare and deliberate: prefer fixing the line or adding a reviewed
`## allow:` exception; never bypass for a real credential.
