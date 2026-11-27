# Extension Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gather everything that exists only for the old installation into `extension/src/migrations/v0.0.0/`, reached
from a short, guarded list of marked hook files, with a neutral core fallback; plus the smaller extension cleanups of
design goal 5 and the docs of goal 6.

**Architecture:** The core keeps detecting old data (`isOutdatedLayout`, `RETIRED_KEYS`) and gets a neutral fallback
(a fixed notice, old backup files refused). Shared steps and core backup functions get neutral extension points
(props, slots, an optional `OutdatedBackup` argument) that the migration fills. A guard test enforces the hook
allowlist and the `migration v0.0.0 hook` markers, so deleting the folder plus the marked lines leaves a working app.

**Tech Stack:** Vue 3, strict TypeScript, Vitest (jsdom), Playwright, valibot, node-forge, vue-i18n.

**Spec:** docs/specs/extension-cleanup-design.md

All paths below `extension/` unless they start with `docs/`, `.github/` or are named `TODO.md`/`CONTRIBUTING.md`.
Every `npx vitest`/`npm` command runs in `extension/`; `node scripts/check-docs.mjs` runs in the repository root.

## Global Constraints

- Folder: `extension/src/migrations/v0.0.0/` (the old installation is version `v0.0.0`); end-to-end test `e2e/migrations/v0.0.0.spec.ts`.
- Hook marker comment, verbatim: `migration v0.0.0 hook` (`// migration v0.0.0 hook` in TS, `<!-- migration v0.0.0 hook -->` in templates), on every line that exists only for the migration.
- Old installation notice (de), verbatim: „Diese Installation stammt von einer älteren CtPassStore-Version. Installiere zuerst die letzte Version mit Datenumstellung (0.x) und stelle die Daten damit um.“
- Old installation notice (en): "This installation comes from an older CtPassStore version. Install the last version with the data migration (0.x) first and migrate the data with it."
- Old-format backup file (de), verbatim: „Dateiformat wird nicht mehr unterstützt“; (en): "File format is no longer supported".
- Naming: core identifiers name the general rule (`isCurrentLayoutSettings`, `isOutdatedLayout`, state `outdated-installation`); versioned code carries the version without underscores (`migrations/v0.0.0/`, `V000_BACKUP`, `replaceV000Settings`); specs say "the layout of v0.1.0" and "the old installation (v0.0.0)".
- At most eight production hook files; the guard asserts the exact list (section "Final hook list", complete after Task 16).
- `npm run deploy` stays the developers' command; release ZIP name `releases/ctpassstore-extension-<version>.zip`, without `*.map`.
- No behaviour change for users, operators or admins: texts, step order, error handling stay as they are.
- Stored formats unchanged: KV layout, backup format (`format`, `formatVersion: 1`, `layout: 'v2' | 'old'`, category keys incl. `setupCompleted`).
- `RETIRED_KEYS` and the old-data detection stay in the core (decided in the design).
- `npm run check` green after every task; `node scripts/check-docs.mjs` prints nothing after every docs change.
- Documents describe the current state; history lives in git only; spec section and accepted-risk numbers are stable.
- Commit messages end with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

The five input classes or failure modes most likely to slip past the tasks' own tests, most likely first:

1. **A hook leaves a dangling reference.** An identifier imported from the folder is used on an unmarked line, so
   deleting the folder and the marked lines breaks the build. Test: Task 4, "what a hook file imports from the folder
   is used only on marked lines".
2. **Core code names a migration text by key.** `t('migration.…')` outside the folder typechecks and fails only at run
   time after deletion. Test: Task 15, "no file outside the folder names a key of the migration's texts".
3. **Layout and category confusion in a backup file.** A `v2` file carrying `setupCompleted`, an `old` file carrying
   `access`, or an `old` file without the support must never slip through to a write. Test: Task 5, "refuses
   `setupCompleted` in a v2 file, with and without the support" and "an old file with `access` is invalid".
4. **A stale choice reuses a foreign service user.** With `reuseOnlyOwn`, a `storedChoice` of `reuse` left from before
   must not take over a person the wizard didn't create. Test: Task 12, "with reuseOnlyOwn a foreign person is never
   reused, even with storedChoice reuse".
5. **SHA-256 over byte views and large inputs.** `forge` takes a binary string: a `subarray` view (non-zero
   `byteOffset`), bytes ≥ 0x80 (UTF-8 encoding by mistake) or a large input (spread argument limit) give a wrong digest
   or throw. Test: Task 18, "matches node:crypto on a subarray view, on all byte values and on 200 000 bytes".

## Final hook list

Production hook files (4 of at most 8), plus one dev file and one file outside `src/`:

| File | Marked lines |
|------|--------------|
| `src/App.vue` | import of `MigrationView`; the `migrationWizard` computed; `<MigrationView v-else-if="migrationWizard" />`; `<WaitingView v-else-if="state === 'outdated-installation'" />` |
| `src/backup/outdated.ts` | import of `V000_BACKUP`; its entry in `SUPPORT` |
| `src/setup/SetupView.vue` | import of `SetupHint`; the `<SetupHint … />` element |
| `src/i18n/index.ts` | import of the migration's texts; its entry in `EXTRA_MESSAGES` |
| `src/dev/services.ts` (dev code, never built) | import of `V000_DEMO`; its entry in `EXTRA_SCENARIOS` |
| `e2e/demo.ts` (not built) | the `'migration'` member of `Scenario`; the `migration` screenshot row |

Deleting the migration: delete `src/migrations/v0.0.0/` and `e2e/migrations/v0.0.0.spec.ts`, delete every line
`git grep -n "migration v0.0.0 hook"` lists, empty `HOOKS` in the guard, run `npm run check`.

---

### Task 1: Core identifiers name the general rule [security-critical: untrusted input]

Pure rename; the test is the existing suite plus typecheck and a grep.

**Files:**
- Modify: `src/model/layout.ts`, `src/model/layout.test.ts`, `src/store/repository.ts`, `src/store/repository.test.ts`, `src/app/app-state.ts`, `src/app/app-state.test.ts`, `src/app/useAppState.ts`, `src/App.vue`, `src/views/WaitingView.vue`, `src/backup/collect.ts`, `src/backup/plan.ts`, `src/backup/RestorePanel.vue`, `src/migration/MigrationView.vue`, `src/migration/facts.ts`, `src/migration/plan.ts`, and every test the grep below lists (`src/app.test.ts`, `src/backup/*.test.ts`, `src/migration/*.test.ts`, `src/backup/restore.test.ts`)

**Interfaces:**
- Produces: `isCurrentLayoutSettings(value: unknown): boolean` (was `isLayout2Settings`); `isOutdatedLayout(settingsRaw: unknown, categoryNames: string[]): boolean` (was `isOldLayout`); private `outdatedLayoutOf(newest: CtValue | undefined, names: string[]): boolean` (was `layoutOf`) in `store/repository.ts`; `ExtensionStore.readStartup(): Promise<{ outdatedLayout: boolean; settings: Read<SettingsV2> }>`; `AppStateInputs.outdatedLayout: boolean`; `AppState` member `'outdated-installation'` (was `'migration-needed'`).
- Unchanged: the backup file's `layout` values `'v2' | 'old'` (stored format), `BackupLayout`, `RETIRED_KEYS`.

- [ ] **Step 1: Rename** with the editor or `sed` over the files of `git grep -lE "isOldLayout|isLayout2Settings|migration-needed|\boldLayout\b|\blayoutOf\b" -- src e2e`. Comments in `model/layout.ts` that cite "migration step 9" say instead "a converted value of an older installation".
- [ ] **Step 2: Check nothing is left**

Run: `git grep -nE "isOldLayout|isLayout2Settings|migration-needed|\boldLayout\b|\blayoutOf\b" -- src e2e`
Expected: no output.

- [ ] **Step 3: Run** `npm run check` — expected: green, test count unchanged.
- [ ] **Step 4: Commit**

```bash
git add -A src
git commit -m "Extension: core names the general layout rule (isOutdatedLayout, outdated-installation)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: Fixed notice for an outdated installation [security-critical: untrusted input]

The core fallback: `StateView` draws `outdated-installation` as the fixed notice. While the migration exists `App.vue`
never reaches it (operators get the migration, others the waiting text), so it is tested on `StateView` itself.

**Files:**
- Modify: `src/views/StateView.vue`, `src/i18n/de.ts`, `src/i18n/en.ts`
- Create/Test: `src/views/StateView.test.ts`

**Interfaces:**
- Produces: i18n key `state.outdatedInstallation` (texts verbatim from Global Constraints).

- [ ] **Step 1: Failing test** in `src/views/StateView.test.ts` (mount `StateView` with `createAppI18n(language)`, a memory router, and `APP_STATE_KEY` provided with a stub whose `state` is `ref('outdated-installation')`):

```ts
it.each([
    ['de', 'Diese Installation stammt von einer älteren CtPassStore-Version. Installiere zuerst die letzte Version mit Datenumstellung (0.x) und stelle die Daten damit um.'],
    ['en', 'This installation comes from an older CtPassStore version. Install the last version with the data migration (0.x) first and migrate the data with it.'],
] as const)('outdated-installation shows the fixed notice (%s), with nothing to do next', async (language, text) => {
    for (const operator of [false, true]) {
        const wrapper = mountState({ language, state: 'outdated-installation', operator, editor: { settings: operator, access: operator } });
        expect(wrapper.text()).toBe(text);
        expect(wrapper.findAll('a, button')).toHaveLength(0);
    }
});
```

- [ ] **Step 2: Run** `npx vitest run src/views/StateView.test.ts` — expected: FAIL (empty text).
- [ ] **Step 3: Implement** `<p v-else-if="app.state.value === 'outdated-installation'">{{ t('state.outdatedInstallation') }}</p>` in `StateView.vue` (first branch after `no-access`), the two texts in `de.ts`/`en.ts`, and `outdated-installation` in the file comment's list of states.
- [ ] **Step 4: Run** the test — PASS; then `npm run check`.
- [ ] **Step 5: Commit** `git add src/views/StateView.vue src/views/StateView.test.ts src/i18n/de.ts src/i18n/en.ts` with message `Extension: fixed notice for an outdated installation (core fallback)` + trailer.

### Task 3: Move the migration to `src/migrations/v0.0.0/` [security-critical: authorization] (point A)

Pure move (`git mv` + import updates); the test is the existing suite plus the import-boundary guard. Moves the rights
cleanup and key handling unchanged.

**Files:**
- Move: `src/migration/**` → `src/migrations/v0.0.0/**`; `e2e/migration.spec.ts` → `e2e/migrations/v0.0.0.spec.ts` (its import becomes `'../demo'`)
- Move/Test: the part of `src/model/layout.test.ts` that imports `loadMigrationFacts` (the agreement of startup, backup and facts, around line 90–112) → `src/migrations/v0.0.0/layout.test.ts`; the rest stays
- Modify: `src/App.vue`, `src/backup/RestorePanel.vue` (import paths), `src/guards/import-boundary.test.ts`, `src/migrations/v0.0.0/plan.test.ts` (the `readFileSync` path `src/migrations/v0.0.0/session.ts`), `TODO.md` (the `BackupStep.vue` path in the KeyPage item)

**Interfaces:**
- Produces: in `import-boundary.test.ts`, `boundaryViolation` applies the migration rules to `fromFile.startsWith('migrations/')` (every migration folder), with the same `MIGRATION_ALLOWED_SETUP`.

- [ ] **Step 1: Failing test** — change the self-checks in `import-boundary.test.ts` to the new paths:

```ts
expect(resolveImport('migrations/v0.0.0/A.vue', '@/setup/rights')).toBe('setup/rights');
expect(resolveImport('migrations/v0.0.0/pages/A.vue', '../../../setup/rights')).toBe('setup/rights');
expect(boundaryViolation('migrations/v0.0.0/MigrationView.vue', '@/setup/pages/KeyPage.vue')).not.toBeNull();
expect(boundaryViolation('migrations/v0.1.0/MigrationView.vue', '@/setup/SetupView.vue')).not.toBeNull();
expect(boundaryViolation('migrations/v0.0.0/MigrationView.vue', '@/setup/provision/groups')).toBeNull();
```

and rename the folder test to `'src/migrations/ imports from src/setup/ only the provisioning code and the listed modules'` over `violationsIn('migrations')`, plus `expect(files(path.join(SRC, 'migrations', 'v0.0.0')).length).toBeGreaterThan(20)` (the folder is found).
- [ ] **Step 2: Run** `npx vitest run src/guards/import-boundary.test.ts` — expected: FAIL (folder empty, `migrations/` not restricted).
- [ ] **Step 3: Move** with `git mv`, fix relative imports inside the folder (one level deeper: `'../model/…'` → `'../../model/…'`, or `@/…`), and the two importers.
- [ ] **Step 4: Run** the guard — PASS; `npm run check`; `npx playwright test e2e/migrations/v0.0.0.spec.ts` — PASS.
- [ ] **Step 5: Commit** `git add -A src e2e TODO.md` with message `Extension: migration moves to src/migrations/v0.0.0/` + trailer.

### Task 4: Guard for the hook allowlist and markers

**Files:**
- Create/Test: `src/guards/migration-hooks.test.ts`
- Modify: `src/App.vue`, `src/backup/RestorePanel.vue`, `e2e/demo.ts` (markers)

**Interfaces:**
- Produces (exported from the guard for its self-checks):
  - `const FOLDER = 'migrations/v0.0.0/'`, `const MARKER = 'migration v0.0.0 hook'`
  - `export const HOOKS: readonly string[]` — paths below `src/`; this task: `['App.vue', 'backup/RestorePanel.vue']`
  - `const MARKED_ELSEWHERE = ['e2e/demo.ts']` — paths below `extension/`
  - `export function folderImports(fromFile: string, text: string): { line: number; specifier: string; names: string[] }[]` — `from '…'`, bare `import '…'` and `import('…')` resolving into `FOLDER` (reuse `resolveImport` from `import-boundary.test.ts`); `names`: default and named bindings.
  - `export function unmarkedUses(text: string, names: readonly string[]): number[]` — 1-based lines that contain one of `names` as a whole word and no `MARKER`.
- Consumes: `resolveImport` (Task 3).

- [ ] **Step 1: Failing tests** in `src/guards/migration-hooks.test.ts`:

```ts
describe('migration hook checker (self-check)', () => {
    it('finds imports into the folder by alias and relative path, with their names', () => {
        expect(folderImports('App.vue', "import MigrationView from '@/migrations/v0.0.0/MigrationView.vue'; // migration v0.0.0 hook"))
            .toEqual([{ line: 1, specifier: '@/migrations/v0.0.0/MigrationView.vue', names: ['MigrationView'] }]);
        expect(folderImports('backup/outdated.ts', "import { V000_BACKUP as B, type X } from '../migrations/v0.0.0/backup';")[0]!.names).toEqual(['B', 'X']);
        expect(folderImports('a.ts', "await import('@/migrations/v0.0.0/x')")).toHaveLength(1);
        expect(folderImports('a.ts', "import x from '@/migrations/v0.1.0/x'")).toEqual([]);
    });
    it('reports a use of an imported name on an unmarked line', () => {
        const text = "import { V000_BACKUP } from '@/migrations/v0.0.0/backup'; // migration v0.0.0 hook\nconst a = V000_BACKUP;\nconst b = V000_BACKUPS;";
        expect(unmarkedUses(text, ['V000_BACKUP'])).toEqual([2]);
    });
});

describe('migration hooks', () => {
    it('lists at most eight production hook files', () => expect(HOOKS.filter((f) => !f.startsWith('dev/')).length).toBeLessThanOrEqual(8));
    it('only the hook files import from the folder (tests and dev code included)', () => expect(importers()).toEqual([...HOOKS].sort()));
    it('every import from the folder sits on a marked line', () => expect(unmarkedImports()).toEqual([]));
    it('every hook file is marked', () => expect(HOOKS.filter((f) => !read(f).includes(MARKER))).toEqual([]));
    it('what a hook file imports from the folder is used only on marked lines', () => expect(danglingUses()).toEqual([]));
    it('the marker appears only in the hook files, the listed files outside src and the folder', () => expect(markedFilesOutside()).toEqual([]));
    it('no other path string points into the folder (vi.mock, import.meta.glob, new URL)', () => expect(otherPathStrings()).toEqual([]));
});
```

`danglingUses()` yields `` `${file}:${line}` `` for every hook file and every name of its `folderImports`;
`markedFilesOutside()` scans `src/` and `e2e/` (excluding the folder, `HOOKS`, `MARKED_ELSEWHERE` and this guard);
`otherPathStrings()` finds string literals matching `/['"`](?:@\/|\.{1,2}\/[^'"`]*)migrations\/v0\.0\.0\b/` in files
outside the folder that aren't import specifiers of a hook file (this guard excluded).
- [ ] **Step 2: Run** `npx vitest run src/guards/migration-hooks.test.ts` — expected: FAIL (no markers).
- [ ] **Step 3: Mark the hooks.** `App.vue`: import line marked; `const migrationWizard = computed(() => state.value === 'outdated-installation' && app.operator.value); // migration v0.0.0 hook`; `waiting` becomes `state.value === 'setup-needed'`; template `<MigrationView v-else-if="migrationWizard" /> <!-- migration v0.0.0 hook -->` then `<WaitingView v-else-if="state === 'outdated-installation'" /> <!-- migration v0.0.0 hook -->` before the existing `<WaitingView v-else-if="waiting" />`. `RestorePanel.vue`: the import and the `markBackupRestored();` call marked. `e2e/demo.ts`: the `'migration'` member of `Scenario` on its own line and the `{ path: './', scenario: 'migration' }` row, each marked.
- [ ] **Step 4: Run** the guard — PASS; `npm run check`.
- [ ] **Step 5: Commit** `git add src/guards/migration-hooks.test.ts src/App.vue src/backup/RestorePanel.vue e2e/demo.ts` with message `Extension: guard for the migration's hook allowlist and markers` + trailer.

From here on, every task that adds or removes a hook updates `HOOKS` in the same commit.

### Task 5: Backup reading takes the old format only through the support [security-critical: untrusted input] (point A)

**Files:**
- Create: `src/backup/outdated.ts` (hook), `src/migrations/v0.0.0/schemas.ts`, `src/migrations/v0.0.0/backup.ts`
- Move/Test: `src/model/old-layout.ts` → `EncryptionSettingsSchema`, `PasswordEntrySchema` (and their key check) into `src/model/schemas.ts`; `OldSettingsSchema`, `SetupCompletedSchema` into `src/migrations/v0.0.0/schemas.ts`; `src/model/old-layout.test.ts` splits into `src/model/schemas.test.ts` (shared schemas) and `src/migrations/v0.0.0/schemas.test.ts`; delete `src/model/old-layout.ts`
- Modify: `src/backup/format.ts`, `src/backup/RestorePanel.vue`, `src/backup/format.test.ts`, `src/i18n/de.ts`, `src/i18n/en.ts`, `src/guards/migration-hooks.test.ts` (`HOOKS` += `'backup/outdated.ts'`)
- Create/Test: `src/migrations/v0.0.0/backup.test.ts` (old-file cases moved from `format.test.ts`), `src/backup/outdated-fallback.test.ts`

**Interfaces:**
- Produces, `src/backup/outdated.ts`:

```ts
/** What a migration adds to „Sicherung“ for the outdated installation it serves (files with `layout: 'old'`). */
export interface OutdatedBackup {
    /** Schemas of the categories an old file holds (`readBackup`). */
    readonly schemas: Readonly<Partial<Record<BackupCategory, v.GenericSchema>>>;
}
const SUPPORT: readonly OutdatedBackup[] = [
    V000_BACKUP, // migration v0.0.0 hook
];
/** The support of the migration there is; `undefined` once its folder is deleted. */
export const OUTDATED_BACKUP: OutdatedBackup | undefined = SUPPORT[0];
```

  (Tasks 6, 8 and 9 add members; the import line is marked too.)
- Produces: `readBackup(text: string, outdated?: Pick<OutdatedBackup, 'schemas'>): ReadResult`; `BackupProblem['kind']` gains `'unsupported-format'`; `V000_BACKUP: OutdatedBackup` in `src/migrations/v0.0.0/backup.ts` with `schemas: { settings: OldSettingsSchema, encryptionSettings: EncryptionSettingsSchema, passwordStore: PasswordEntrySchema, setupCompleted: SetupCompletedSchema }`; i18n `backup.restore.unsupportedFormat`.
- Rule: `readBackup` checks the header exactly as today; then a file with `layout: 'old'` and no `outdated` is `{ ok: false, problem: { kind: 'unsupported-format' } }` before any value is read. `RestorePanel` passes `OUTDATED_BACKUP`.

- [ ] **Step 1: Failing tests.** `src/backup/format.test.ts` (no support):

```ts
const header = { format: 'ctpassstore-backup', formatVersion: 1, createdAt: '2026-01-01T00:00:00.000Z', instance: 'example.church.tools', extensionVersion: '0.0.9' };
it('refuses an old file without the support: unsupported-format, before any value is checked', () => {
    expect(readBackup(JSON.stringify({ ...header, layout: 'old', categories: { settings: [{ nonsense: true }] } }))).toEqual({ ok: false, problem: { kind: 'unsupported-format' } });
});
it('checks the header first: an old file with a broken header is invalid', () => {
    expect(readBackup(JSON.stringify({ ...header, createdAt: 5, layout: 'old', categories: {} }))).toEqual({ ok: false, problem: { kind: 'invalid' } });
});
it.each(['OLD', ' old', 'v1', '__proto__'])('a layout of %j is invalid', (layout) => {
    expect(readBackup(JSON.stringify({ ...header, layout, categories: {} }))).toEqual({ ok: false, problem: { kind: 'invalid' } });
});
it('refuses setupCompleted in a v2 file, with and without the support', () => {
    const text = JSON.stringify({ ...header, layout: 'v2', categories: { setupCompleted: [{ setupCompleted: true }] } });
    expect(readBackup(text)).toEqual({ ok: false, problem: { kind: 'invalid', category: 'setupCompleted' } });
});
```

`src/migrations/v0.0.0/backup.test.ts`: the moved old-file cases now call `readBackup(text, V000_BACKUP)`, plus
`'an old file with access is invalid'` → `{ ok: false, problem: { kind: 'invalid', category: 'access' } }` and the
`setupCompleted`-in-v2 case again with `V000_BACKUP`. `src/backup/outdated-fallback.test.ts` with
`vi.mock('@/backup/outdated', () => ({ OUTDATED_BACKUP: undefined }))`: the operator picks an old file on the backup
page → the error text is exactly „Dateiformat wird nicht mehr unterstützt“ (en: "File format is no longer supported"),
no comparison is shown and the fake ChurchTools recorded no write (reuse the harness of `BackupView.test.ts`; move
shared helpers to `src/backup/backup-harness.ts` if they are local).
- [ ] **Step 2: Run** `npx vitest run src/backup src/migrations/v0.0.0/backup.test.ts` — expected: FAIL (`unsupported-format` unknown, module missing).
- [ ] **Step 3: Implement** as in Interfaces; `RestorePanel`'s problem text maps `'unsupported-format'` to `t('backup.restore.unsupportedFormat')`; mark both lines in `outdated.ts`; update `HOOKS`.
- [ ] **Step 4: Run** the tests — PASS; `npm run check`.
- [ ] **Step 5: Commit** `git add -A src` with message `Extension: old backup files only through the migration's support; refused without it` + trailer.

### Task 6: Collecting a backup of an outdated installation through the support [security-critical: untrusted input] (point A)

**Files:**
- Modify: `src/backup/outdated.ts`, `src/backup/collect.ts`, `src/backup/failure-text.ts`, `src/backup/BackupView.vue`, `src/backup/RestorePanel.vue` (passes `OUTDATED_BACKUP` to `readStoredTexts`, so the current state still holds the marker), `src/setup/provision/categories.ts` (`ExtraCategory`), `src/migrations/v0.0.0/backup.ts`, `src/migrations/v0.0.0/pages/BackupStep.vue`
- Test: `src/backup/collect.test.ts` (fallback), `src/migrations/v0.0.0/backup.test.ts` (old-instance cases moved from `collect.test.ts`), `src/backup/outdated-fallback.test.ts`

**Interfaces:**
- `OutdatedBackup` gains:

```ts
    /** The old installation's marker category (`setupCompleted`), read into its files. */
    readonly marker: ExtraCategory & { readonly name: 'setupCompleted' };
    /** Categories an old file never holds (`access`): left out when collected. */
    readonly absent: readonly BackupCategory[];
    /** Whether a collected old file couldn't be restored because its newest `settings` are converted already. */
    halfMigrated(newestSettings: unknown): boolean;
    /** i18n keys of the backup page's texts for old files. */
    readonly texts: { readonly halfMigrated: string };
```

  `ExtraCategory` is added to `src/setup/provision/categories.ts` in this task as `export interface ExtraCategory { readonly name: string; readonly shorty: string }` (used by Task 7).
- `readStoredTexts(ct: CtApi, moduleId: number, operatorId: number, outdated?: Pick<OutdatedBackup, 'marker'>): Promise<StoredTexts>` — reads the four categories, plus `outdated.marker.name` when given; `StoredTexts.names: string[]` (new): every category name of the module, for the layout decision.
- `collectBackup(ct, context, operatorId, now, instance = instanceBaseUrl(), outdated?: OutdatedBackup): Promise<BackupFile>` — layout from `isOutdatedLayout(newest, names)`; an outdated installation without `outdated` throws `OutdatedInstallationError` (new, no fields) before building a file; with it, `absent` categories are left out and the self-check uses `readBackup(…, outdated)`.
- `BackupUnreadableError(layout: BackupLayout, category: BackupCategory | undefined, duplicates: boolean, outdatedText: string | null)` — field `outdatedText` replaces `halfMigrated` (the support's `texts.halfMigrated` when `halfMigrated(newest)`).
- `backupFailureText(t, error)`: `OutdatedInstallationError` → `t('state.outdatedInstallation')`; `BackupUnreadableError` with `outdatedText` → `t(outdatedText)`; the rest unchanged. `failure-text.ts` stays in the core.
- `V000_BACKUP`: `marker: { name: 'setupCompleted', shorty: 'setC' }` (Task 8 replaces it by `SETUP_COMPLETED` of `marker.ts`), `absent: ['access']`, `halfMigrated: isCurrentLayoutSettings`, `texts.halfMigrated: 'backup.halfMigrated'` (moved in Task 15). `BackupView` and `BackupStep` pass the support (`OUTDATED_BACKUP` / `V000_BACKUP`).

- [ ] **Step 1: Failing tests.** `collect.test.ts`: `'an outdated installation without the support is refused before any file is built'` — a fake with `settings` `[{ adminUsers: [1] }]` → `collectBackup(ct, context, 1, now)` rejects with `OutdatedInstallationError`; also with only a `setupCompleted` category and a current `settings` value. `backup.test.ts` (moved): the old-instance cases with `V000_BACKUP`, incl. `toMatchObject({ outdatedText: 'backup.halfMigrated', category: 'settings', layout: 'old' })` and `outdatedText: null` for the duplicate cases. `outdated-fallback.test.ts`: on an old installation „Sicherung erstellen“ shows exactly the de notice of Global Constraints.
- [ ] **Step 2: Run** `npx vitest run src/backup src/migrations/v0.0.0/backup.test.ts` — FAIL.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run** — PASS; `npm run check`.
- [ ] **Step 5: Commit** `git add -A src` with message `Extension: collecting an old installation's backup through the migration's support` + trailer.

### Task 7: `ensureCategories` takes extra categories [security-critical: authorization] (point A)

**Files:**
- Modify: `src/setup/provision/categories.ts`, `src/backup/restore.ts`, `src/migrations/v0.0.0/pages/CategoriesStep.vue` (call site only)
- Test: `src/setup/provision/categories.test.ts`

**Interfaces:**
- `ensureCategories(ct: CtApi, moduleId: number, extra: readonly ExtraCategory[] = []): Promise<{ ids: Record<CategoryName, number>; created: CategoryName[]; extraIds: Record<string, number> }>` — one creation path for the four and the extra ones (same see-all grant, same list-again-before-create); extra ones never appear in `created`. An extra name equal to one of the four or given twice throws `Error('extra category <name> is not allowed')` before any ChurchTools call.
- `SHORTIES` keeps only the four. Until Task 8 moves it, `categories.ts` exports `SETUP_COMPLETED: ExtraCategory = { name: 'setupCompleted', shorty: 'setC' }` (core may not import the folder); `ensureSetupCompletedMarker` (still in `categories.ts`) calls `ensureCategories(ct, moduleId, [SETUP_COMPLETED])`; `executeRestore` calls `ensureCategories(ct, moduleId, createMarker ? [SETUP_COMPLETED] : [])` and reads `extraIds.setupCompleted`.

- [ ] **Step 1: Failing tests** in `categories.test.ts`:

```ts
it('creates a missing extra category with its shorty, reuses an existing one, never lists it as created', async () => {
    const { ct, calls } = fake({ categories: ['settings'] });
    const r = await ensureCategories(ct, MODULE, [{ name: 'marker', shorty: 'mrk' }]);
    expect(calls.createCategory).toContainEqual({ name: 'marker', shorty: 'mrk' });
    expect(r.created).toEqual(['access', 'encryptionSettings', 'passwordStore']);
    expect(Object.keys(r.extraIds)).toEqual(['marker']);
    const again = await ensureCategories(ct, MODULE, [{ name: 'marker', shorty: 'mrk' }]);
    expect(again.extraIds.marker).toBe(r.extraIds.marker);
    expect(calls.createCategory.filter((c) => c.name === 'marker')).toHaveLength(1);
});
it.each([[[{ name: 'settings', shorty: 'x' }]], [[{ name: 'm', shorty: 'a' }, { name: 'm', shorty: 'b' }]]])('refuses %j before any call', async (extra) => {
    const { ct, calls } = fake({ categories: [] });
    await expect(ensureCategories(ct, MODULE, extra)).rejects.toThrow(/is not allowed/);
    expect(calls.total).toBe(0);
});
```

(Adapt `fake` to the file's existing helper; the existing `setupCompleted` option tests become `extra` tests.)
- [ ] **Step 2: Run** `npx vitest run src/setup/provision/categories.test.ts` — FAIL.
- [ ] **Step 3: Implement**; callers adapted, behaviour of the setup, restore and migration unchanged.
- [ ] **Step 4: Run** — PASS; `npm run check`.
- [ ] **Step 5: Commit** `git add src/setup/provision src/backup/restore.ts src/migrations/v0.0.0/pages/CategoriesStep.vue` with message `Extension: ensureCategories takes extra categories (one creation path)` + trailer.

### Task 8: Restore plan and execution take the marker rules from the support [security-critical: untrusted input, authorization] (point A)

**Files:**
- Move: `SETUP_COMPLETED`, `ensureSetupCompletedMarker`, `deleteSetupCompleted` from `src/setup/provision/categories.ts` and `grantSetupCompleted` (with `SETUP_COMPLETED_RIGHTS`) from `src/backup/restore.ts` → `src/migrations/v0.0.0/marker.ts`; their tests from `categories.test.ts` → `src/migrations/v0.0.0/marker.test.ts`
- Modify: `src/backup/outdated.ts`, `src/backup/plan.ts`, `src/backup/restore.ts`, `src/backup/RestorePanel.vue`, `src/migrations/v0.0.0/backup.ts`, `src/migrations/v0.0.0/pages/CategoriesStep.vue`, `src/migrations/v0.0.0/pages/DoneStep.vue`
- Test: `src/backup/plan.test.ts`, `src/backup/restore.test.ts` (fallback cases), `src/migrations/v0.0.0/backup.test.ts` (old-file and marker cases moved from both)

**Interfaces:**
- `OutdatedBackup` gains:

```ts
    /** Write order of an old file's restore. */
    readonly order: readonly BackupCategory[];
    /** Adds the operator's data rights on the marker for a restore (add only, read back). */
    grantMarker(ct: CtApi, operatorId: number, categoryId: number): Promise<void>;
    /** Deletes the marker category with its values; the caller has stored `backendUrl` before. */
    deleteMarker(ct: CtApi, context: SetupContext, operatorId: number): Promise<void>;
```

  `texts` gains `markerKept: string` (`'backup.restore.markerKept'` until Task 15).
- `planRestore(file: ParsedBackup, current: CurrentState, outdated?: Pick<OutdatedBackup, 'order' | 'absent' | 'marker'>): RestorePlan` — the v2 order stays in the core; an old file without `outdated` throws `Error('old backup file without its support')` (`readBackup` refused it already); the marker steps (delete the category after `settings` when the restored `settings` hold `backendUrl`, else empty it and `markerKept: true`) and the emptying of `absent` categories run only with `outdated`. `ALL` is the four plus `outdated.marker.name` when given.
- `executeRestore(rawCt, context, operatorId, plan, onProgress, recheck, outdated?: Pick<OutdatedBackup, 'marker' | 'grantMarker' | 'deleteMarker'>): Promise<void>` — a step on `marker.name` without `outdated` throws a `RestoreError(-1, …, 'prepare')` before any write.
- `V000_BACKUP`: `marker: SETUP_COMPLETED`, `order: ['encryptionSettings', 'passwordStore', 'setupCompleted', 'settings']`, `grantMarker: grantSetupCompleted`, `deleteMarker: deleteSetupCompleted`. `RestorePanel` passes `OUTDATED_BACKUP` to `readStoredTexts`, `planRestore` and `executeRestore`; `CategoriesStep` and `DoneStep` import from `../marker`.

- [ ] **Step 1: Failing tests.** `plan.test.ts`:

```ts
it('without the support a v2 restore leaves any marker alone', () => {
    const plan = planRestore(file({ settings: [{ ...v2Settings, backendUrl: 'https://b.example' }] }), state({ setupCompleted: [{ setupCompleted: true }] }));
    expect(plan.writes.map((w) => w.category)).not.toContain('setupCompleted');
    expect(plan.markerKept).toBe(false);
    expect(plan.comparison.map((c) => c.category)).not.toContain('setupCompleted');
});
it('an old file without the support is never planned', () => {
    expect(() => planRestore(file({ setupCompleted: [{}] }, { layout: 'old' }), state())).toThrow('old backup file without its support');
});
```

`restore.test.ts`: `'a marker step without the support writes nothing'` — `executeRestore(…, { writes: [{ category: 'setupCompleted', deleteCount: 0, values: [{ setupCompleted: true }] }] }, …)` rejects with `RestoreError` of `reason: 'prepare'`, `step: -1`, and the fake recorded no write. `backup.test.ts`: the moved marker cases (`markerKept` true/false, deleteCategory after `settings`, the old file's `access` emptied, the restore's marker grant) now pass `V000_BACKUP` and keep their exact assertions.
- [ ] **Step 2: Run** `npx vitest run src/backup src/migrations/v0.0.0` — FAIL.
- [ ] **Step 3: Implement**; no other change to `planRestore`'s or `executeRestore`'s order of calls.
- [ ] **Step 4: Run** — PASS; `npm run check`.
- [ ] **Step 5: Commit** `git add -A src` with message `Extension: restore takes the old installation's marker rules from the migration's support` + trailer.

### Task 9: Hand-off after an old restore through the support [security-critical: untrusted input]

**Files:**
- Modify: `src/backup/outdated.ts`, `src/backup/RestorePanel.vue`, `src/migrations/v0.0.0/backup.ts`, `src/guards/migration-hooks.test.ts` (`HOOKS` −= `'backup/RestorePanel.vue'`)
- Move/Test: the hook cases of `src/backup/BackupView.test.ts` („an old-layout backup ends with …“, „… offers „Datenumstellung jetzt starten“ …“, the `markerKept` text case) → `src/migrations/v0.0.0/hooks.test.ts`

**Interfaces:**
- `OutdatedBackup` gains `startAfterRestore(): void` (`markBackupRestored` of `handoff.ts`); `texts` gains `restored: string`, `startMigration: string` (`'backup.restore.migration'`, `'backup.restore.startMigration'` until Task 15). Final `OutdatedBackup`: `schemas`, `order`, `marker`, `absent`, `halfMigrated`, `grantMarker`, `deleteMarker`, `startAfterRestore`, `texts: { halfMigrated, markerKept, restored, startMigration }`.
- `RestorePanel`: the done banner for `plan.layout === 'old'` shows `t(OUTDATED_BACKUP.texts.restored)` and the button `t(…startMigration)`, whose handler calls `OUTDATED_BACKUP?.startAfterRestore()` then `router.push('/')`; `migrationNow` = old plan and state `outdated-installation`. No import from the folder is left.

- [ ] **Step 1: Failing test.** In `hooks.test.ts` the moved cases keep their exact texts and assertions (the migration opens with the backup step done). Update the guard's `HOOKS`; run `npx vitest run src/guards/migration-hooks.test.ts` — FAIL (`RestorePanel.vue` still imports the folder).
- [ ] **Step 2: Implement** as in Interfaces.
- [ ] **Step 3: Run** `npx vitest run src/guards src/backup src/migrations/v0.0.0` — PASS; `npm run check`.
- [ ] **Step 4: Commit** `git add -A src` with message `Extension: hand-off to the migration after an old restore through its support` + trailer.

### Task 10: Replacing the old settings moves into the folder [security-critical: untrusted input]

**Files:**
- Create: `src/migrations/v0.0.0/replace-settings.ts`
- Move/Test: the `replaceOldSettings` cases of `src/store/repository.test.ts` (around line 1131) → `src/migrations/v0.0.0/replace-settings.test.ts`
- Delete: `ExtensionStore.replaceOldSettings`, `ExtensionStore.currentSettingsValueId` (no production caller) and its tests
- Modify: `src/store/repository.ts`, `src/migrations/v0.0.0/MigrationView.vue`

**Interfaces:**
- `replaceV000Settings(kv: KvBackend, valueId: number, next: SettingsV2): Promise<void>` — the same rules as before, all before the write: `next.schema === SCHEMA_VERSION`, `SettingsSchema` after removing trailing slashes from `backendUrl` (`withoutTrailingSlashes`), JSON within `VALUE_LIMIT` (`ValueTooLargeError`), `valueId` among `kv.values('settings')` (`InvalidValueError(['settings: no such value'])`), then `kv.update('settings', valueId, json)`. Issues are clipped to 200 characters like the store's.
- `MigrationView.convertInPlace` calls `replaceV000Settings(new ChurchToolsKv(services.ct, EXTENSION_KEY), newest.id, { ...result.settings, oauthClientId })`.

- [ ] **Step 1: Failing test** — the moved cases call `replaceV000Settings(kv, id, …)` with their exact assertions, plus `'refuses an over-limit value with ValueTooLargeError and writes nothing'` (`rejects.toBeInstanceOf(ValueTooLargeError)`, stored text unchanged).
- [ ] **Step 2: Run** `npx vitest run src/migrations/v0.0.0/replace-settings.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement**; delete the two store methods; `MigrationView.test.ts` stays green unchanged.
- [ ] **Step 4: Run** — PASS; `npm run check`.
- [ ] **Step 5: Commit** `git add -A src` with message `Extension: in-place settings conversion moves into the migration folder` + trailer.

### Task 11: One categories page in the shared steps [security-critical: authorization] (point A)

**Files:**
- Move: `src/setup/pages/CategoriesPage.vue` → `src/wizard/steps/CategoriesPage.vue`
- Delete: `src/migrations/v0.0.0/pages/CategoriesStep.vue`
- Modify: `src/setup/SetupView.vue`, `src/migrations/v0.0.0/MigrationView.vue`
- Create/Test: `src/wizard/steps/CategoriesPage.test.ts`

**Interfaces:**
- Props: `{ facts: Pick<SetupFacts, 'categories'>; context: SetupContext; recheck: () => Promise<boolean>; texts?: CategoriesTexts; finish?: () => Promise<void> }` with `export interface CategoriesTexts { intro: string; working: string; action: string }` (default: the `setup.categories.*` texts); slot `note` after the list. `finish` runs after O1 is granted and before `done`; its errors are shown like the page's own. Class `cps-setup__categories` for both.
- `MigrationView` passes `:texts="{ intro: t('migration.categories.intro'), working: t('migration.categories.working'), action: t('migration.categories.prepare') }"`, `:finish="() => ensureSetupCompletedMarker(services.ct, context.moduleId)"`, and the `keyKept` paragraph (`v-if="facts.encryptionSettingsEmpty === false"`) in `#note`.

- [ ] **Step 1: Failing tests** in `CategoriesPage.test.ts`:

```ts
it('runs finish after O1 is granted and before done', async () => {
    const order: string[] = [];
    const w = mountPage({ finish: async () => void order.push('finish'), onGrant: () => order.push('grant'), onDone: () => order.push('done') });
    await clickAction(w);
    expect(order).toEqual(['grant', 'finish', 'done']);
});
it('shows a failing finish as the forbidden or failed text and emits no done', async () => {
    const w = mountPage({ finish: () => Promise.reject(new CtForbiddenError('x')) });
    await clickAction(w);
    expect(w.emitted('done')).toBeUndefined();
    expect(w.text()).toContain(de.setup.forbidden);
});
it('shows the given texts and the note slot', () => {
    const w = mountPage({ texts: { intro: 'I', working: 'W', action: 'A' }, slots: { note: '<p class="n">N</p>' } });
    expect(w.find('p').text()).toBe('I');
    expect(w.find('button').text()).toBe('A');
    expect(w.find('.n').text()).toBe('N');
});
it('a failed operator check runs nothing', async () => { /* recheck → false: no ensureCategories call, no finish, no done */ });
```

- [ ] **Step 2: Run** `npx vitest run src/wizard/steps/CategoriesPage.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement**; both views use the shared page; `SetupView.test.ts` and `MigrationView.test.ts` stay green with unchanged texts.
- [ ] **Step 4: Run** — PASS; `npm run check` (the import-boundary guard covers the shared step).
- [ ] **Step 5: Commit** `git add -A src` with message `Extension: one categories page in the shared steps, filled by the migration` + trailer.

### Task 12: ServiceUserPage: the never-take-over rule as a prop [security-critical: authorization] (point A)

**Files:**
- Modify: `src/wizard/steps/ServiceUserPage.vue`, `src/migrations/v0.0.0/MigrationView.vue`
- Create/Test: `src/wizard/steps/ServiceUserPage.test.ts`

**Interfaces:**
- Prop `reuseOnlyOwn?: boolean` (default `false`) replaces `mode`. With it, a stored person the wizard didn't create (`!stored.ours`) is never reused, whatever `storedChoice` holds, and the choice fieldset is not drawn; a person it created is reused as before. `MigrationView` passes `reuse-only-own` instead of `mode="migration"`.

- [ ] **Step 1: Failing tests** in `ServiceUserPage.test.ts` (mount with a fake whose `access` names a stored service user):

```ts
it('with reuseOnlyOwn a foreign person is never reused, even with storedChoice reuse', async () => {
    const w = await mountWithStored({ ours: false, reuseOnlyOwn: true });
    expect(w.find('.cps-setup__stored-choice').exists()).toBe(false);
    (w.vm as unknown as { storedChoice: string }).storedChoice = 'reuse';
    await submit(w);
    expect(created(w)).toEqual([expect.objectContaining({ type: 'person', name: 'CtPassStore API' })]);
    expect(passwordSetFor(w)).not.toBe(STORED_PERSON_ID);
});
it('with reuseOnlyOwn the person the wizard created is reused', async () => { /* ours: true → no new person, password set on STORED_PERSON_ID */ });
it('without reuseOnlyOwn the operator may pick the foreign person', async () => { /* fieldset shown, choice reuse → STORED_PERSON_ID reused, confirmed */ });
```

(`storedChoice` is reachable the way `SetupView.test.ts` sets it today; `created`/`passwordSetFor` read the emitted objects and the fake's calls.)
- [ ] **Step 2: Run** `npx vitest run src/wizard/steps/ServiceUserPage.test.ts` — FAIL (prop unknown).
- [ ] **Step 3: Implement**: `if (!named.ours && props.reuseOnlyOwn) return null;` in `reuse`; `v-if="!reuseOnlyOwn"` on the fieldset.
- [ ] **Step 4: Run** — PASS; `npm run check`.
- [ ] **Step 5: Commit** `git add src/wizard/steps/ServiceUserPage.vue src/wizard/steps/ServiceUserPage.test.ts src/migrations/v0.0.0/MigrationView.vue` with message `Extension: ServiceUserPage takes the never-take-over rule as a prop` + trailer.

### Task 13: `WizardMode` loses `'migration'`

**Files:**
- Modify: `src/wizard/mode.ts`, `src/wizard/steps/BackendPage.vue`, `src/wizard/steps/GroupsPage.vue`, `src/wizard/steps/OAuthPage.vue`, `src/wizard/steps/ConnectPage.vue`, `src/migrations/v0.0.0/MigrationView.vue`
- Test: `src/wizard/steps/BackendPage.test.ts` (create if missing), `src/wizard/steps/GroupsPage.test.ts` (create if missing)

**Interfaces:**
- `src/wizard/mode.ts`: `export type WizardMode = SetupMode;` (`setupModeOf` removed).
- `BackendPage` props `{ appVersion: string; initialUrl?: string }`, slot `guide` where the migration banner was. `GroupsPage`: prop `adminsNote?: string` replaces `missingAdmins` and is drawn as `<p class="cps-setup__missing-admins">` in the admins block when non-empty; `prefillAdmins` stays. `OAuthPage`, `ConnectPage`: `mode: SetupMode`. `MigrationView` passes `mode="setup"`, the banner in `#guide`, and `:admins-note="admins.missing.length > 0 ? t('migration.groups.missingAdmins', { ids: admins.missing.join(', ') }) : undefined"`.

- [ ] **Step 1: Failing tests**: `'BackendPage draws the guide slot above the intro'` (slot `<p class="g">G</p>`; `w.html().indexOf('class="g"') < w.html().indexOf(de.setup.backend.intro)`), `'GroupsPage shows adminsNote in the admins block only'` (`adminsNote: 'N'` → `.cps-setup__missing-admins` exists once, text `'N'`; without it, none), and `expectTypeOf<WizardMode>().toEqualTypeOf<SetupMode>()` in `src/wizard/mode.test.ts`.
- [ ] **Step 2: Run** `npx vitest run src/wizard` — FAIL.
- [ ] **Step 3: Implement**; `git grep -n "migration" -- src/wizard` lists only neutral comments.
- [ ] **Step 4: Run** — PASS; `npm run check`; `npx playwright test e2e/migrations/v0.0.0.spec.ts e2e/setup.spec.ts` — PASS.
- [ ] **Step 5: Commit** `git add -A src/wizard src/migrations/v0.0.0/MigrationView.vue` with message `Extension: shared steps without migration branches (slots and props)` + trailer.

### Task 14: The old-installation hint of the setup moves into the folder

**Files:**
- Create: `src/migrations/v0.0.0/SetupHint.vue`
- Modify: `src/setup/SetupView.vue` (hook), `src/guards/migration-hooks.test.ts` (`HOOKS` += `'setup/SetupView.vue'`)
- Move/Test: the `.cps-setup__old-installation` case of `src/setup/SetupView.test.ts` → `src/migrations/v0.0.0/hooks.test.ts`

**Interfaces:**
- `SetupHint.vue`: no props; `<p class="cps-setup__old-installation">{{ t('setup.backend.oldInstallation') }}</p>` with its style. `SetupView`: `import SetupHint from '@/migrations/v0.0.0/SetupHint.vue'; // migration v0.0.0 hook` and `<SetupHint v-if="mode === 'setup' && step === 'backend'" /> <!-- migration v0.0.0 hook -->` in place of the paragraph.

- [ ] **Step 1: Failing test** — update `HOOKS`; run `npx vitest run src/guards/migration-hooks.test.ts` — FAIL. The moved hint case keeps its exact text.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** `npx vitest run src/guards src/setup src/migrations/v0.0.0` — PASS; `npm run check`.
- [ ] **Step 4: Commit** `git add -A src` with message `Extension: the setup's old-installation hint comes from the migration folder` + trailer.

### Task 15: The migration's texts live in the folder

**Files:**
- Create: `src/migrations/v0.0.0/i18n/de.ts`, `src/migrations/v0.0.0/i18n/en.ts`, `src/migrations/v0.0.0/i18n/index.ts`, `src/migrations/v0.0.0/i18n/keys.test.ts`
- Modify: `src/i18n/index.ts` (hook), `src/i18n/de.ts`, `src/i18n/en.ts`, `src/migrations/v0.0.0/**` (keys), `src/migrations/v0.0.0/backup.ts` (`texts`), `src/migrations/v0.0.0/SetupHint.vue`, `src/guards/migration-hooks.test.ts` (`HOOKS` += `'i18n/index.ts'`)

**Interfaces:**
- The folder's texts are one top-level namespace `migration`: today's `migration.*`, plus `pages.migration` → `migration.title`, `backup.halfMigrated` → `migration.backupHalfMigrated`, `backup.restore.markerKept` → `migration.restore.markerKept`, `backup.restore.migration` → `migration.restore.restored`, `backup.restore.startMigration` → `migration.restore.start`, `setup.backend.oldInstallation` → `migration.setupHint`. Texts unchanged.
- `src/migrations/v0.0.0/i18n/index.ts`: `export default { de, en } satisfies MigrationMessages` with `export interface MigrationMessages { de: { migration: Record<string, unknown> }; en: { migration: Record<string, unknown> } }` declared in `src/i18n/index.ts`.
- `src/i18n/index.ts`: `import v000 from '@/migrations/v0.0.0/i18n'; // migration v0.0.0 hook`, `const EXTRA_MESSAGES: readonly MigrationMessages[] = [` / `    v000, // migration v0.0.0 hook` / `];` and `messages: { de: Object.assign({}, de, ...EXTRA_MESSAGES.map((m) => m.de)), en: … }`; a top-level key already in `de` throws at start (`Error('message namespace <key> exists')`).
- Guard rule added: no file outside the folder (this guard excluded) contains `/['"`]migration\./`.

- [ ] **Step 1: Failing tests.** Guard: `it('no file outside the folder names a key of the migration\'s texts', () => expect(migrationKeysOutside()).toEqual([]))` with self-check `expect(migrationKeysOutside(["t('migration.groups.x')", "'migrations/v0.0.0'"])).toEqual([0])`. `src/migrations/v0.0.0/i18n/keys.test.ts`: same keys in de and en, no empty text, only ’ in English, and `'every key the folder uses exists'` (scan `t('…')` in the folder's `.vue`/`.ts` against `de`). `src/i18n/index.test.ts`: `'merges an extra namespace and refuses one that exists'` — `mergeMessages(de, [{ de: { setup: {} }, en: { setup: {} } }])` throws `'message namespace setup exists'`.
- [ ] **Step 2: Run** `npx vitest run src/guards src/i18n src/migrations/v0.0.0/i18n` — FAIL.
- [ ] **Step 3: Implement** (`export function mergeMessages(base, extra)` in `src/i18n/index.ts`); update every key use in the folder; mark the two hook lines.
- [ ] **Step 4: Run** — PASS; `npm run check`; `npx playwright test e2e/migrations/v0.0.0.spec.ts e2e/backup.spec.ts` — PASS.
- [ ] **Step 5: Commit** `git add -A src` with message `Extension: the migration's texts live in its folder, merged at the i18n entry` + trailer.

### Task 16: The demo scenario `migration` moves into the folder [security-critical: trust boundary] (point A)

**Files:**
- Create: `src/migrations/v0.0.0/dev/demo.ts`, `src/migrations/v0.0.0/dev/demo-strings.ts`, `src/migrations/v0.0.0/dev/demo.test.ts`
- Modify: `src/dev/services.ts` (hook), `src/dev/demo-data.ts`, `src/dev/demo-data.test.ts`, `src/dev/services.test.ts`, `src/dev/markers.test.ts`, `src/guards/dev-boundary.test.ts`, `scripts/check-dist.js`, `scripts/check-dist.test.js`, `scripts/build.test.ts`, `src/migrations/v0.0.0/MigrationView.test.ts` (import of `DEMO_OLD_PUBLIC_KEY`), `src/guards/migration-hooks.test.ts` (`HOOKS` += `'dev/services.ts'`)

**Interfaces:**
- `src/dev/services.ts`: `export interface ExtraDemoScenario<Id extends string = string> { id: Id; label: string; values(): CtValue[]; persons: FakePerson[]; categories: CtCategory[]; permissions: Permissions; grants: FakeGrant[]; viewAllGroups: boolean }` (`FakePerson`/`FakeGrant` from the options type of `createFakeChurchTools`); `const EXTRA_SCENARIOS = [` / `    V000_DEMO, // migration v0.0.0 hook` / `] as const;` (the import line marked too); `export type DemoScenario = (typeof CORE_SCENARIOS)[number] | (typeof EXTRA_SCENARIOS)[number]['id']`; the `migration` branches become one lookup of the extra scenario. Labels, ids and seeds unchanged.
- `src/migrations/v0.0.0/dev/demo.ts`: `export const V000_DEMO: ExtraDemoScenario<'migration'>` with what moves from `demo-data.ts` (`DEMO_OLD_PUBLIC_KEY`, `DEMO_OLD_SEED`, `DEMO_OLD_API_USER_ID`, `DEMO_OLD_API_GRANTS`, `DEMO_MIGRATION_PERMISSIONS`, `DEMO_SETUP_COMPLETED_CATEGORY`); it carries `tagDemo`.
- `src/migrations/v0.0.0/dev/demo-strings.ts`: plain data, no imports: `export const DEMO_STRINGS: string[]` with the strings only the moved seed has (`'yTz0HhZaSycBo2vUxB7z'`, `'Altschnittstelle'`, `'ctpassstore-alt'`, and `'Defekter Client'`, `'defekter-client'` if no core seed uses them).
- `scripts/check-dist.js`: `export async function loadDemoStrings(srcDir: string): Promise<string[]>` — `DEMO_STRINGS` of `<srcDir>/dev/demo-data.ts` plus of every `<srcDir>/migrations/*/dev/demo-strings.ts`; each must be a non-empty list of non-empty strings, else it throws naming the file (fail closed). The CLI's second argument becomes the `src` folder.
- Dev code is every file below a `dev/` folder (`src/dev/`, `src/migrations/*/dev/`): `dev-boundary.test.ts` and `markers.test.ts` (which also bundles `demo.ts`'s `V000_DEMO`) use that rule.

- [ ] **Step 1: Failing tests.** `check-dist.test.js`: `'loads the demo strings of every migration folder'` (temp `src` with `dev/demo-data.ts` → `['Aaaaaaa1']` and `migrations/v9.9.9/dev/demo-strings.ts` → `['Bbbbbbb2']` → `['Aaaaaaa1', 'Bbbbbbb2']`); `'fails closed on an empty migration list'` (`[]` → throws `/migrations\/v9\.9\.9\/dev\/demo-strings\.ts/`); `'a dist with a migration demo string fails'` (dist containing `"Altschnittstelle"` → failure `demo data "Altschnittstelle" in assets/index-abc.js`). `dev-boundary.test.ts`: `'production code never imports a migration folder\'s dev code'` and the self-check `expect(isDevFile('migrations/v0.0.0/dev/demo.ts')).toBe(true)`. `demo.test.ts`: the moved `migration` scenario case of `services.test.ts` and `'lists every recognisable text of the old seed in the migration\'s DEMO_STRINGS'`. `build.test.ts`: `buildApp` uses `loadDemoStrings(SRC)`; the development build also reports `demo data "Altschnittstelle"`.
- [ ] **Step 2: Run** `npx vitest run scripts/check-dist.test.js src/dev src/guards src/migrations/v0.0.0/dev` — FAIL.
- [ ] **Step 3: Implement**; mark the two hook lines.
- [ ] **Step 4: Run** — PASS; `npx vitest run scripts/build.test.ts` — PASS; `npm run check`; `npm run dev` with scenario „Datenumstellung (alte Installation)“ opens the migration (manual check), `npx playwright test e2e/migrations/v0.0.0.spec.ts` — PASS.
- [ ] **Step 5: Commit** `git add -A src scripts` with message `Extension: the migration demo scenario lives in its folder; the build check reads its strings` + trailer.

### Task 17: The demo guard is the build check [security-critical: trust boundary] (point A)

The production build check already fails on demo code (`__DEMO__`, `__CT_UTILS_FAKE__`) and demo strings, and
`scripts/build.test.ts` proves a production build passes and a development build fails it. What goes is the source
comparison of `main.ts`; what comes is a test that the check catches the demo services themselves.

**Files:**
- Modify: `src/guards/dev-boundary.test.ts` (delete `'main.ts chooses the demo with the literal build condition'`), `scripts/build.test.ts`

**Interfaces:** none new.

- [ ] **Step 1: Failing test** in `build.test.ts`: `'a production build that starts the demo unconditionally fails the build check'` — `buildEntry("import { startDemo } from '<src>/dev/services'; startDemo('de');")` builds a temp `index.html` + entry with the app's `vite.config.ts` in mode `production`, `NODE_ENV=production`, `CPS_ALLOW_NON_PRODUCTION_BUILD` unset; then `expect(checkDist(out, { demoStrings: await loadDemoStrings(SRC) }).some((f) => f.startsWith('demo code (__DEMO__)'))).toBe(true)`. Run `npx vitest run scripts/build.test.ts` — expected: FAIL (`buildEntry` missing).
- [ ] **Step 2: Implement** `buildEntry(entryCode: string): Promise<string>` (returns the out folder) in `build.test.ts`; delete the literal-line test.
- [ ] **Step 3: Run** `npx vitest run scripts/build.test.ts src/guards/dev-boundary.test.ts` — PASS; `npm run check`.
- [ ] **Step 4: Commit** `git add scripts/build.test.ts src/guards/dev-boundary.test.ts` with message `Extension: the demo guard is the build check, not a source line of main.ts` + trailer.

### Task 18: SHA-256 through node-forge [security-critical: cryptography] (point A)

**Files:**
- Modify: `src/admin/machine-clients.ts`
- Test: `src/admin/machine-clients.test.ts`

**Interfaces:**
- `sha256(data: Uint8Array): Uint8Array` unchanged in signature: `forge.md.sha256.create()`, `update(binary, 'raw')` with the bytes converted in chunks of at most 8192 (`String.fromCharCode(...data.subarray(i, i + 8192))`), `digest().getBytes()` back to 32 bytes. `K` and the hand-written rounds are deleted.

- [ ] **Step 1: Failing test** (passes on the old code; it must keep passing, so first confirm it fails against a deliberately wrong forge use, e.g. `update(str, 'utf8')`):

```ts
it('matches node:crypto on a subarray view, on all byte values and on 200 000 bytes', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const big = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 131 + 17) & 0xff);
    const view = new Uint8Array([9, 9, ...all]).subarray(2);
    for (const bytes of [all, big, view]) expect(Buffer.from(sha256(bytes)).toString('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(sha256(all)).toHaveLength(32);
});
```

- [ ] **Step 2: Run** `npx vitest run src/admin/machine-clients.test.ts` against the wrong variant — FAIL; then implement correctly.
- [ ] **Step 3: Run** `npx vitest run src/admin src/crypto` — PASS (the comparison tests and the shared fingerprint vectors); `npm run check`.
- [ ] **Step 4: Commit** `git add src/admin/machine-clients.ts src/admin/machine-clients.test.ts` with message `Extension: SHA-256 through node-forge` + trailer.

### Task 19: The guards forget `src/ui`

**Files:**
- Modify: `src/guards/no-bare-text.test.ts`, `src/guards/design-system.test.ts` (comment)

- [ ] **Step 1: Test**: add `it('scans every .vue file below src (self-check)', () => expect(vueFiles(SRC).length).toBe(allVueFiles().length))` where `allVueFiles` lists every `.vue` below `src` without exclusions; run `npx vitest run src/guards/no-bare-text.test.ts` — PASS already (no `src/ui`), so it pins that nothing is excluded.
- [ ] **Step 2: Implement**: delete `UI` and the `full === UI` exclusion; the file comment drops "outside `ui/`, whose components get their texts as props"; `design-system.test.ts`'s comment drops "the way the old `src/ui/guards` tests did".
- [ ] **Step 3: Run** — PASS; `npm run check`.
- [ ] **Step 4: Commit** `git add src/guards` with message `Extension: guards without the src/ui exclusion` + trailer.

### Task 20: The session guard tests behaviour [security-critical: secret storage]

`session.ts` is not changed.

**Files:**
- Modify/Test: `src/setup/plan.test.ts`, `src/migrations/v0.0.0/plan.test.ts` (drop the `readFileSync` parts; keep `'toJSON' in s` false and the empty start), `src/setup/SetupView.test.ts`, `src/migrations/v0.0.0/MigrationView.test.ts`

**Interfaces:**
- A shared helper `src/views/settings/storage-spy.ts` (test-only, beside the harness): `export function spyStorage(): { writes: () => { key: string; value: string }[]; idbOpened: () => number; logged: () => string[]; restore: () => void }` — spies `Storage.prototype.setItem`, stubs `globalThis.indexedDB` with `open`/`deleteDatabase` spies, and spies `console.log/info/warn/error/debug`. The dev-boundary guard's harness exclusion covers it (add it there).

- [ ] **Step 1: Failing tests** in both views' full-run suites:

```ts
it('a full run writes no browser storage and logs no secret', async () => {
    const spy = spyStorage();
    const { secret, password } = await runToDone(); // the suite's existing full run, returning the OAuth secret and the service password it saw
    expect(spy.writes().filter((w) => w.key !== LOGIN_KEY)).toEqual([]);
    for (const w of spy.writes()) expect(w.value.includes(secret) || w.value.includes(password)).toBe(false);
    expect(spy.idbOpened()).toBe(0);
    expect(spy.logged().some((line) => line.includes(secret) || line.includes(password))).toBe(false);
    spy.restore();
});
```

Run `npx vitest run src/setup/SetupView.test.ts src/migrations/v0.0.0/MigrationView.test.ts` — FAIL (`spyStorage` missing). If the run writes a key other than `LOGIN_KEY`, stop and report: that is a finding, not a test to loosen.
- [ ] **Step 2: Implement** the helper; delete the two source-reading assertions.
- [ ] **Step 3: Run** — PASS; `npm run check`.
- [ ] **Step 4: Commit** `git add -A src` with message `Extension: the session guard checks storage and logs during full wizard runs` + trailer.

### Task 21: One packaging script for developers and releases [security-critical: release supply chain]

**Files:**
- Modify: `scripts/package.js`, `.github/workflows/extension-release.yml` (step „Zip it“), `extension/docs/development.md`, `docs/setup.md`, `CONTRIBUTING.md`
- Create/Test: `scripts/package.test.js`

**Interfaces:**
- `export function packageExtension(root: string): string` (JS with JSDoc) — reads `version` from `<root>/package.json`, requires `<root>/dist/` (else throws `Error('dist/ not found: run npm run build first')`), deletes an existing `<root>/releases/ctpassstore-extension-<version>.zip` first, runs `zip -r -q <zip> dist/ -x '*.map' '*.DS_Store'` with `execFileSync` in `root` (no shell), returns the ZIP's path. CLI `node scripts/package.js [root]` prints the path relative to `root`, exits 1 with the error's message. No emoji, no "next steps".
- Workflow „Zip it“: keeps the version checks, then `node scripts/package.js` and `mv "releases/ctpassstore-extension-${VERSION}.zip" "$RUNNER_TEMP/release/"`; SHA-256 and attestation steps unchanged. `npm run deploy` stays `npm run build && node scripts/package.js`.

- [ ] **Step 1: Failing tests** in `scripts/package.test.js` (temp root with `package.json` `{"version":"1.2.3"}` and `dist/index.html`, `dist/assets/a.js`, `dist/assets/a.js.map`, `dist/.DS_Store`; list with `unzip -Z1`):

```js
it('zips dist/ without maps into releases/ctpassstore-extension-<version>.zip', () => {
    const zip = packageExtension(root);
    expect(path.relative(root, zip)).toBe(path.join('releases', 'ctpassstore-extension-1.2.3.zip'));
    expect(list(zip).sort()).toEqual(['dist/', 'dist/assets/', 'dist/assets/a.js', 'dist/index.html']);
});
it('replaces an older ZIP of the same version instead of adding to it', () => {
    packageExtension(root); fs.rmSync(path.join(root, 'dist/assets/a.js')); packageExtension(root);
    expect(list(path.join(root, 'releases/ctpassstore-extension-1.2.3.zip'))).not.toContain('dist/assets/a.js');
});
it('refuses without dist/ and writes nothing', () => {
    fs.rmSync(path.join(root, 'dist'), { recursive: true });
    expect(() => packageExtension(root)).toThrow('dist/ not found: run npm run build first');
    expect(fs.existsSync(path.join(root, 'releases'))).toBe(false);
});
```

Run `npx vitest run scripts/package.test.js` — FAIL (no export).
- [ ] **Step 2: Implement**; workflow and the three docs point to `npm run deploy` / `scripts/package.js` and the ZIP name.
- [ ] **Step 3: Run** — PASS; `npm run check`; `npm run deploy` writes `releases/ctpassstore-extension-0.1.0.zip`; `node scripts/check-docs.mjs` (root) — no output.
- [ ] **Step 4: Commit** `git add scripts/package.js scripts/package.test.js ../.github/workflows/extension-release.yml docs/development.md ../docs/setup.md ../CONTRIBUTING.md` with message `Extension: one packaging script for npm run deploy and the release workflow` + trailer.

### Task 22: Spec rules instead of process IDs; neutral core comments

**Files:**
- Modify: the 32 files of `git grep -lE "\bW(1[6-9]|2[0-5])\b|\bTask [0-9]+\b|\bE1[45]\b|the plan asks" -- src e2e`; core comments that still describe the migration (`git grep -n -i "migration" -- src ':!src/migrations'`)
- Create/Test: `src/guards/process-ids.test.ts`

- [ ] **Step 1: Failing test**:

```ts
it('no comment or test title cites a process ID (W16–W25, Task N, the plan asks)', () => {
    expect(hits(/\bW(1[6-9]|2[0-5])\b|\bTask [0-9]+\b|the plan asks/, ['src', 'e2e'])).toEqual([]);
});
```

Run `npx vitest run src/guards/process-ids.test.ts` — FAIL (about 40 hits).
- [ ] **Step 2: Replace** each citation by the spec rule it means (wizard or extension spec section, threat-model row, accepted risk). `E14`/`E15` stay where they cite the spec decisions E14/E15, and go where they name review rounds ("Found in E14 (fixed in E15, ruling W25)" → the rule). Core comments say "an outdated installation" or "the migration's support" instead of naming migration steps.
- [ ] **Step 3: Run** — PASS; `npm run check`.
- [ ] **Step 4: Commit** `git add -A src e2e` with message `Extension: comments and test titles cite spec rules, not process IDs` + trailer.

### Task 23: Docs: folder, hooks, deletion, naming; TODO

**Files:**
- Modify: `docs/specs/wizard-spec.md` (part B: the folder, the hook list as in this plan, the deletion steps, the cost: backups made before the migration can no longer be restored, since restoring one always ends in the migration; the import table row and the guard rows for `src/migrations/v0.0.0/`; 8.x: the `unsupported-format` refusal and the backup-page behaviour on an outdated installation without the migration), `docs/specs/extension-spec.md` (E11, 3.2 row 3 `outdated-installation` with the fixed notice as the fallback, 6.3 `isOutdatedLayout`/`isCurrentLayoutSettings`, 12.3 around line 650, the module list at line 7, "the layout of v0.1.0" for "layout 2"/"layout version 2", "the old installation (v0.0.0)" for "old layout"; section numbers unchanged), `docs/architecture.md` (the decision "One folder per migration, enforced hooks", and "Wizard steps shared by setup and migration" naming the extension points), `docs/threat-model.md` (code paths and test names that moved: `BackupView.test.ts` cases now in `src/migrations/v0.0.0/hooks.test.ts`, `model/layout.ts`, `old-user.test.ts`, `MigrationView.test.ts`, `SetupView.test.ts` session row also names the storage test), `TODO.md` (remove the done items of „Extension cleanup“ and the item itself; the `CORS` point moves to „Backend code cleanup“ as its own sub-point (the backend could derive the origin from `CT_API_URL`; the threat model keeps their equality a tested invariant); the KeyPage item's path), `extension/docs/development.md` (where the migration lives, how to delete it)

- [ ] **Step 1: Check** `git grep -nE "src/migration/|isOldLayout|isLayout2Settings|migration-needed|layout version 2|layout 2\b" -- docs extension/docs CONTRIBUTING.md TODO.md ':!docs/specs/extension-cleanup-*'` — lists what to change; afterwards no output.
- [ ] **Step 2: Write** the changes; renamed headings keep their numbers, and every link to a changed anchor is updated.
- [ ] **Step 3: Run** `node scripts/check-docs.mjs` (root) — no output; `npm run check` (extension) — green (`keys.test.ts` reads `backend/docs/operations.md`, unchanged).
- [ ] **Step 4: Commit** `git add docs extension/docs TODO.md` with message `Docs: migration folder, hooks and deletion; layout naming; TODO` + trailer.

### Task 24: Deleting the folder leaves `npm run check` green [security-critical: untrusted input]

Found in Task 23: after deleting the folder and the marked lines in a scratch worktree, typecheck passes but tests
outside the folder still depend on it (list in the Task 23 report, "Concern 1"), and the documented `git grep` also
lists the guard file's own marker lines.

**Files:**
- Modify: the tests outside `src/migrations/v0.0.0/` that need the folder (`src/app.test.ts`,
  `src/backup/outdated-fallback.test.ts`, `src/backup/BackupView.test.ts`, `scripts/build.test.ts`,
  `scripts/check-dist.test.js`, `src/dev/markers.test.ts`, `src/guards/dev-boundary.test.ts`,
  `src/guards/import-boundary.test.ts`), `src/guards/migration-hooks.test.ts`, the deletion steps in
  `docs/specs/wizard-spec.md` (and wherever else they are written)

**Interfaces:**
- Each migration-only test case moves into the folder (e.g. `src/migrations/v0.0.0/hooks.test.ts`), or, where a core
  test must keep a case that only holds while a migration exists, the case is written so that it holds with and
  without the folder (e.g. a guard asserts "if a migration folder exists, …"), never by weakening what it checks
  while the folder exists.
- The deletion grep excludes the guard file (e.g. `git grep -n "migration v0.0.0 hook" -- ':!src/guards/migration-hooks.test.ts'`),
  and the docs say so.

- [ ] **Step 1: Rehearse** in a scratch worktree (`git worktree add`, `npm ci`, backend vendor if `keypair.test.ts`
  needs it): delete the folder, `e2e/migrations/v0.0.0.spec.ts` and the listed marked lines, empty `HOOKS` and
  `MARKED_ELSEWHERE`; run `npm run check`; record every failure. Remove the worktree afterwards.
- [ ] **Step 2: Fix** each failure as in Interfaces, in the real checkout; with the folder present, `npm run check`
  green and no test count lost (moved, not dropped).
- [ ] **Step 3: Rehearse again** — `npm run check` green without the folder (typecheck, tests, build, dist check).
- [ ] **Step 4: Docs** — the deletion steps match what was rehearsed; `node scripts/check-docs.mjs` prints nothing.
- [ ] **Step 5: Commit** with the exact trailer.

### Task 25: The App shows the fixed notice without the folder [security-critical: untrusted input]

Point B test review, IMPORTANT 1: no core test mounts the App in `outdated-installation` once the folder is gone;
a leftover `WaitingView` branch would pass `npm run check` after deletion.

**Files:** `src/app.test.ts` (or a new core test using `src/app-harness.ts`), `src/backup/outdated-fallback.test.ts`,
`src/app-harness.ts`, `src/wizard/steps/ServiceUserPage.test.ts`

- [ ] **Step 1: Failing test** — a core test mounts the App for an operator and a non-operator in
  `outdated-installation` and holds with and without the folder: if `src/migrations/v0.0.0` is absent, `main`'s text
  is exactly the de notice of Global Constraints (no link, no button); if it is present, the test asserts the folder's
  own app tests exist (no `skipIf` that silently vanishes). Show it red in a scratch worktree without the folder
  against a mutant App.vue (`WaitingView` for `outdated-installation`), green on the real App.vue.
- [ ] **Step 2:** `outdated-fallback.test.ts` asserts what is shown (or `h.store.readStartup()`) instead of
  `wrapper.vm.state`.
- [ ] **Step 3:** pin ServiceUserPage's second barrier (`if (!named.ours && props.reuseOnlyOwn) return null;`) with a
  test that reaches `reuse` while `reuseOnlyOwn` is set (e.g. change props after mount), or report why it can't be
  reached and leave it documented as unpinned.
- [ ] **Step 4:** remove the double blank line in `src/app-harness.ts` (~203). `npm run check`; commit.

### Task 26: The hook guard can't pass while finding nothing

Point B test review, IMPORTANT 2; final review Minors 2, 3; test review Minor 5.

**Files:** `src/guards/migration-hooks.test.ts`, `src/backup/outdated.ts`, `scripts/build.test.ts`,
`scripts/check-dist.test.js`, `docs/specs/wizard-spec.md` (deletion steps), the comments named below

- [ ] **Step 1: Failing self-checks** — `otherPathStrings` matches `vi.mock('@/migrations/v0.0.0/x')`,
  ``import.meta.glob('../migrations/v0.0.0/*.ts')``, `new URL('./migrations/v0.0.0/a', import.meta.url)` and not
  `'@/migrations/v0.1.0/x'`; `markedFilesOutside` becomes a function over `{ file, text }` pairs with a self-check
  (a marked line in a non-hook file is reported); the source scan asserts it found known files (`main.ts`,
  `App.vue`) so a wrong root fails even with `HOOKS = []`. Prove each with a mutant (detector disabled → a test fails).
- [ ] **Step 2:** `src/backup/outdated.ts`: more than one entry in `SUPPORT` fails loudly (a guard assertion or a
  thrown error at module load), with a test.
- [ ] **Step 3:** one shared `migrationDemoStrings` helper for `build.test.ts` and `check-dist.test.js` that asserts a
  non-empty result whenever a `src/migrations/*/dev` folder exists.
- [ ] **Step 4:** comments that become wrong after deletion (`src/views/WaitingView.vue:3`,
  `src/backup/RestorePanel.vue` ~15-18, the `src/backup/BackupView.vue` header, `src/backup/outdated.ts` docs) are
  worded neutrally ("an outdated installation", "the migration's support, if any") so nothing needs adjusting at
  deletion. `npm run check`; commit.

### Task 27: The leak check sees every browser storage and nested errors [security-critical: secret storage]

Point B test review, IMPORTANT 3; security review Minor (cookies, Cache API); final review Minor 1 (T20).

**Files:** `src/views/settings/storage-spy.ts`, `src/views/settings/storage-spy.test.ts`

- [ ] **Step 1: Failing self-checks** in `storage-spy.test.ts`:
  - `localStorage['cps-x'] = 'n'` (property assignment) is reported;
  - a secret only in `Error.cause` (also nested twice), in `AggregateError.errors`, or in an Error inside a logged
    object or array is seen;
  - `document.cookie = 'a=secret'` and `caches.open(...)` are reported.
- [ ] **Step 2: Implement** — `expectNoSecretLeak` also checks the end state (`window.localStorage.length === 0`,
  the keys of `window.sessionStorage` ⊆ `AUTH_KEYS`, no stored value contains a secret); `asText` follows `cause`
  recursively, `AggregateError.errors`, and uses a JSON replacer for Error/Map/Set at any depth; the spy watches the
  `document.cookie` setter and stubs `caches.open`, and `expectNoSecretLeak` asserts neither was used.
- [ ] **Step 3:** the setup and migration full-run and resume tests stay green (no new allowance); `npm run check`;
  commit.

### Task 28: Docs leftovers from the final review

**Files:** `docs/specs/extension-spec.md` (13.4 items 3 and 4 name `ui/`), `docs/threat-model.md` (rows ~674, 702,
706, 708, 711, 715: "layout-2"/"old layout" → "the layout of v0.1.0"/"the old installation (v0.0.0)", row text only)

- [ ] **Step 1:** fix both; `node scripts/check-docs.mjs` prints nothing; commit.

Review point B, `/security-review`, and moving lasting decisions out of this plan and the design (then deleting both)
follow the project workflow in `.claude/CLAUDE.md`.
