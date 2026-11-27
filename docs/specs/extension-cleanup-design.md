# Extension cleanup: design

## Intent

The extension still carries the migration from the old installation (the earlier CtPassStore before release 0.1.0)
in about 25 places outside its own folder: app state, repository, backup and restore, setup, shared wizard steps,
demo and texts. The maintainer wants to delete the migration after a transition period by **deleting one folder**,
plus a short, fixed set of marked hook points that the tooling points out. A documented list of places to edit is not
enough. Some smaller leftovers of the extension go along with it.

Nothing changes for users: the migration, setup, backup and restore behave exactly as today.

## Goals

1. **Migration in one folder, named by version.** Everything that exists only for the old installation moves to
   `extension/src/migrations/v0.0.0/`. The folder name is the version the migration serves: the old installation is
   version `v0.0.0`. A later migration (for example when ChurchTools' reworked KV store needs a new layout) gets its own
   folder `src/migrations/<version it starts from>/` and is deleted on its own.
2. **Few hook points, enforced.** Only a fixed allowlist of files outside the folder may import from
   `@/migrations/v0.0.0/`. A guard test enforces the allowlist. Each hook is marked with the comment
   `migration v0.0.0 hook`, so that `git grep "migration v0.0.0 hook"` lists every place to edit when the folder is
   deleted. After deleting the folder and the marked lines, typecheck, tests and build pass.
3. **Shared wizard steps without migration branches.** Wherever a shared step (`src/wizard/steps/`) has a branch for
   the migration, it gets a neutral extension point (a prop or a slot) that the migration fills.
4. **No near-copy of the categories page.** `migration/pages/CategoriesStep.vue` disappears. The setup's categories
   page moves to the shared steps (`src/wizard/steps/`), because the import rules forbid the migration to import setup
   pages (wizard spec, import table). The migration's extra call (creating the `setupCompleted` marker) and its extra
   paragraph go in through the extension point.
5. **Smaller cleanups:**
   - SHA-256: replace the hand-written implementation in `admin/machine-clients.ts` with `forge.md.sha256`
     (`node-forge` is already a dependency). The comparison test against `node:crypto` stays.
   - `guards/no-bare-text.test.ts`: remove the exclusion of the non-existent `src/ui`; also the mention in the comment
     of `guards/design-system.test.ts`.
   - Tests that read source code keep their purpose but test behaviour:
     - The session holds secrets and must never be serialised or stored (`setup/plan.test.ts`,
       `migration/plan.test.ts`, which read `session.ts`). New: a test that serialising a session fails or yields no
       secret, and that no storage is written.
     - The demo must never reach a production build (`guards/dev-boundary.test.ts`, which compares a literal line of
       `main.ts`). New: the production build check (`scripts/check-dist.js`) fails when demo code is in `dist/`, with a
       test for it.
   - `npm run deploy` and `scripts/package.js`: one packaging script that both the release workflow
     (`.github/workflows/extension-release.yml`) and developers run, with the release ZIP's name and content. The
     template-style output goes. `docs/setup.md`, `CONTRIBUTING.md` and `extension/docs/development.md` point to it.
   - Process-ID citations in the extension's comments and test titles (W16–W25, "Task N", E14/E15 as history, "the
     plan asks"; about 50 in 32 files, found with the grep in `TODO.md`, "Code Cleanup") are replaced by the spec rule
     they mean.
6. **Docs.** The wizard spec and the extension spec describe the migration's folder, its hook points and how to delete
   it. They also state what deletion costs: backups made before the migration can no longer be restored, because
   restoring one always ends in the migration. `docs/architecture.md` names the pattern (one folder per migration,
   enforced hooks). `TODO.md` loses the done items; the `CORS` item moves to the backend cleanup.

## Non-goals

- Deleting the migration now, or deciding when. The maintainer decides that later.
- The `CORS` key in `credentials.php`. It's backend code, and the threat model keeps its equality with the ChurchTools
  origin a tested invariant. It moves to "Backend code cleanup" in `TODO.md`.
- A registry or plugin interface for migrations (approach B below).
- The "Leftover minor review findings" of the migration and backup in `TODO.md`. They are not part of this branch,
  except where moved code makes one disappear on its own.
- Making the extension tests less tied to markup and wording (its own TODO item).

## Anti-goals

- A behaviour change for users, operators or admins. That includes texts, step order and error handling.
- Weaker guards: the session and demo checks must stay at least as strong as today.
- Changes to the current backup format (layout 2) or to the KV layout.

## Constraints

- Test-driven development; `npm run check` stays green after every task.
- The import rules of the wizard spec (import table) and their guard tests stay in force. They are adjusted to the new
  paths, not loosened.
- Spec section numbers and accepted-risk numbers are stable. Documents describe the current state; history lives in
  git only. `node scripts/check-docs.mjs` stays clean.
- The threat model points to code paths under `src/migration/`; they are updated with the move.
- Security-critical parts (marked in the plan):
  - the move of the old backup format and its restore (untrusted input);
  - the rights cleanup and key handling of the migration (authorization, cryptography);
  - the new session and demo guards (secret storage, trust boundary);
  - the SHA-256 change (cryptography, used for key fingerprints).

## Approaches

- **A: few direct imports, fixed by a guard (chosen).** Only a fixed list of files imports from
  `src/migrations/v0.0.0/`. Each such place is marked, and a guard test enforces the list. Shared steps get neutral
  extension points. Easy to follow, no new abstraction. The core names the migration in those few places.
- **B: the migration registers itself.** `main.ts` calls `registerMigration()` once, and the core knows only a hook
  interface (startup check, old backups, texts, demo). Deleting means removing the folder and one line. But it adds an
  interface for a single migration, makes the code harder to follow, and leaves an empty shell behind after deletion.
  It is only worth it once several migrations live at the same time.

The maintainer chose A.

## Decided

- Folder `extension/src/migrations/v0.0.0/`, named by the version it serves. The old installation is `v0.0.0`.
- Approach A, with an enforced allowlist and marked hooks.
- The categories page moves to the shared steps and becomes the only one.
- The smaller cleanups listed under goal 5; `CORS` goes to the backend cleanup.
- **Old data stays guarded in the core, also without the migration.** The detection of an old installation
  (`isOldLayout`) and the stripping of retired keys (`RETIRED_KEYS`: `adminUsers`, `readAccessUsers`,
  `machineClients`) on every read and write stay in the core. They guard against old data and are not part of the
  migration. The core gets a neutral fallback that is in effect without the migration and is built and tested now:
  - Old installation: a fixed notice, with nothing to do next. German text: „Diese Installation stammt von einer
    älteren CtPassStore-Version. Installiere zuerst die letzte Version mit Datenumstellung (0.x) und stelle die Daten
    damit um.“ The English text says the same.
  - Old-format backup file: rejected with „Dateiformat wird nicht mehr unterstützt“, and the same in English.

  While the folder exists, the migration's hooks take these two places: the old installation goes to the migration
  wizard, and the old backup file to its restore. Deleting the folder therefore falls back to the notice on its own.
  Security-critical (untrusted input, the startup decision).

## Left to the builder (my calls, open to correction)

- **Final hook list.** From the current spread, about six or seven places are expected:
  - `App.vue`
  - `app/app-state.ts` and `app/useAppState.ts` (the state `migration-needed`, the old-layout detection at startup)
  - `backup/RestorePanel.vue` (old-format files, the hand-off to the migration)
  - `backup/plan.ts` (the marker rules on a restore)
  - `setup/SetupView.vue` (the old-installation hint)
  - the i18n entry (merging the migration's texts)
  - the demo services (the `migration` scenario)

  Everything else moves into the folder:
  - the old schema (`model/old-layout.ts`) and `RETIRED_KEYS` handling;
  - from the repository, `layoutOf`, `replaceOldSettings` and `currentSettingsValueId`, as functions built on the
    repository's general reads and writes;
  - the old backup parts of `backup/format.ts` and `backup/collect.ts`, and `failure-text.ts`;
  - the marker functions of `setup/provision/categories.ts`;
  - the texts, the demo scenario and the tests.

  The plan settles the exact list. A hook may be split differently if that yields fewer, simpler places.
- **Identifiers and terms (maintainer decision).** Stored data carries no layout number, so "layout 2" is only a
  counting of the specs.
  - Core identifiers name the general rule, because they always mean the current state: `isCurrentLayoutSettings`
    replaces `isLayout2Settings`, and `isOutdatedLayout` replaces `isOldLayout` (it detects any older installation).
    When a new layout comes, the function changes and the name stays right. Other core identifiers that count
    layouts (for example the backup format's layout value `'v2'`) get the same treatment where they are not a stored
    format; a stored format value stays unchanged (anti-goal).
  - Versioned code carries the version without underscores: the folder `migrations/v0.0.0/`, and inside it names
    such as `isV000Settings` or `convertFromV000` where the folder alone doesn't make the meaning clear.
  - The specs say "the layout of v0.1.0" instead of "layout 2" or "layout version 2", and "the old installation
    (v0.0.0)" instead of "old layout". Section numbers stay.
- **End-to-end test.** `e2e/migration.spec.ts` becomes `e2e/migrations/v0.0.0.spec.ts`.
- **Deletion check.** No automatic "build without the folder" run. The allowlist guard and the marked hooks are the
  safety net. The spec describes the deletion steps.
- **Hook count.** Only production files count as hooks. Tests that exist only for the migration move into the folder
  (for example the part of `model/layout.test.ts` that imports the migration's facts). The guard lists its own
  allowlist. Where a production file would become a hook only for a small piece, that piece moves into the folder
  instead: `failure-text.ts`, and the old-layout parts of `backup/collect.ts` and `backup/format.ts`, which split
  accordingly. The target is at most eight production hook files; the plan states the exact list.
- **`WizardMode` loses `'migration'`.** Each branch of a shared step becomes a neutral prop or slot:
  - `BackendPage`: the guide texts.
  - `GroupsPage`: `prefillAdmins` and the texts.
  - `ConnectPage`: its `prepare` hook.
  - `ServiceUserPage`: the rule that the migration never takes over a person it didn't create, together with the
    hidden choice. This becomes a prop with its own tests and is security-critical.

  `wizard/mode.ts` keeps only the setup modes.
- **`ensureCategories` keeps one creation path.** It gets a neutral parameter for extra categories. The migration
  passes the `setupCompleted` marker through it, and the marker functions move into the folder. Security-critical.
- **The session guard stays a test-only change.** `session.ts` is not changed. The source-reading tests are replaced
  by a behaviour test: during a full run of the setup wizard and of the migration, no storage (`localStorage`,
  `sessionStorage`, IndexedDB) is written. The demo guard moves to the build check as in goal 5. The spec text about
  `toJSON` stays true.
- **Packaging.** `scripts/package.js` expects a built `dist/` (CI has built it in `npm run check`) and writes
  `releases/ctpassstore-extension-<version>.zip` without `*.map`. CI keeps writing the SHA-256 file and the
  attestation. `npm run deploy` stays the developers' command (maintainer decision): it builds and then runs the script. The release workflow calls
  the script instead of its own `zip`, so developers and releases get the same file. Security-critical, because it
  touches the release workflow.
