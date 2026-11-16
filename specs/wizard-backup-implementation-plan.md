# Backup and Restore (Part C) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build part C of the wizard spec: the operator page `/settings/backup` that downloads one file with every
category and restores such a file, including after a reinstall of the extension.

**Architecture:** Pure modules in `src/backup/` (file format and reader per `formatVersion`, restore planner) and two
modules with ChurchTools access (collect, write). `BackupView.vue` shows the backup and restore flows and reuses
part A's provisioning (`ensureCategories`, `grantOperator`, `changesFor`, `grantServiceUser`, `readBackGroups`) for
the rights after a reinstall. Built **before** part B, because the migration's step 2 downloads a backup.

**Tech Stack:** Vue 3.5, TypeScript, vue-i18n 11, valibot 1, Vitest, Playwright (as part A).

**Spec:** [`wizard-spec.md`](wizard-spec.md) section 8 (and W9, W7, 3.2, 5 rule 5, 9); threat model
[`docs/threat-model.md`](../docs/threat-model.md) #55–#57, #60. Part A plan for the modules reused:
[`wizard-setup-implementation-plan.md`](wizard-setup-implementation-plan.md).

**Process (maintainer, 2026-11-15):** TDD for every task. No test-reviewer. The security-reviewer and `/security-review`
run only at review point B (end of this plan), plus Superpowers' own task reviews per task.

## Global Constraints

- One commit per task (two if docs are cleaner apart); every commit passes `npm run check` in `extension/`.
- File name `ctpassstore-backup-<instance host>-<YYYY-MM-DD>.json`; top level exactly
  `{format: "ctpassstore-backup", formatVersion: 1, layout: "v2" | "old", createdAt, instance, extensionVersion,
  categories: {<name>: [<value>…]}}`; values are the parsed JSON values as stored, without ChurchTools IDs,
  duplicates included; `layout: "old"` also holds `setupCompleted`.
- Restore reads at most **20 MB** (checked on the `File.size` before reading and on the text length).
- Every value is checked against its schema before any write: v2 `settings`/`access` with `SettingsSchema` /
  `AccessSchema`; `encryptionSettings` `{publicKey: string}` (the backend's RSA ≥ 4096 rule, as part A's key page);
  `passwordStore` `{personId: positive safe integer, secondaryPwd: non-empty base64 string}`; the old layout with the
  old schemas (task C1). Every value's JSON text stays ≤ `VALUE_LIMIT` (10,000).
- Write order: `encryptionSettings` and `passwordStore` (both or neither), then `access`, then `settings` with
  `backendUrl` last; each category: delete the existing values, then write the file's values.
- Throttle: at most **9** ChurchTools requests per second during the restore (under the ~600/min limit), with a
  progress bar.
- Confirmations: typed instance host when anything exists; the existing `backendUrl` warning dialog when it changes;
  its own confirmation when `publicKey` differs from the stored one.
- Refused before any write: a newer `formatVersion` or a newer `schema` („Diese Sicherung stammt von einer neueren
  Version. Aktualisiere zuerst die Erweiterung.“).
- Operators only (W3 check before every write); texts in de (informal „du“) and en; no secret is in a backup (it holds
  ciphertexts, the public key, person IDs, the machine-client configuration).
- After a reinstall: a restored `access.serviceUser` is reused under part A's E16 rule (automatic only for
  `ctpassstore-api[-N]`, otherwise named confirmation; excess check before any grant).

## Review Focus

1. **A crafted backup file** (wrong types, extra keys, a `personId` of `0`, `__proto__` keys, a 19 MB value, a
   `formatVersion` of `"1"`). Expected: refused before any write, with a text naming the first problem. Pinned in C1.
2. **The restore is interrupted** (tab closed, network error) after `passwordStore` was half written. Expected: a
   second restore from the same file finishes; no entry is duplicated. Pinned in C4 (`a second run after an
   interruption ends with exactly the file's values`).
3. **The backup is of another instance.** Expected: the comparison warns with both hosts and the typed confirmation
   names the current host. Pinned in C3.
4. **A restore while the operator lacks O1 on a category** (rights cache after granting). Expected: the read-back
   retry of part A, never a silent partial write. Pinned in C4.
5. **A `publicKey` in the file that differs from the stored one** while entries exist that the file doesn't have.
   Expected: the own confirmation says how many entries become unreadable. Pinned in C3.

---

### Task C1: Backup format and reader [security-critical]

**Files:**
- Create: `extension/src/backup/format.ts`, `extension/src/model/old-layout.ts`
- Test: `extension/src/backup/format.test.ts`, `extension/src/model/old-layout.test.ts`

**Interfaces:**
- Produces:
  - `old-layout.ts`: `OldSettingsSchema` (`requirePasswordForPasswordChange`, `allowCustomPassword`: boolean;
    `adminUsers`, `readAccessUsers`: positive integers; `passwordLength` integer ≥ 8; `backendUrl` string; optional
    `machineClients`), `SetupCompletedSchema` (`{setupCompleted: boolean}`), `EncryptionSettingsSchema`
    (`{publicKey: string}`), `PasswordEntrySchema` (`{personId, secondaryPwd}`) — the last two shared by both layouts.
  - `format.ts`: `type BackupLayout = 'v2' | 'old'`; `interface BackupFile {format; formatVersion: 1; layout;
    createdAt: string; instance: string; extensionVersion: string; categories: Partial<Record<BackupCategory,
    unknown[]>>}`; `type BackupCategory = CategoryName | 'setupCompleted'`; `buildBackup(meta, categories):
    BackupFile`; `backupFileName(instance: string, date: Date): string`; `readBackup(text: string): {ok: true; file:
    ParsedBackup} | {ok: false; problem: BackupProblem}` where `ParsedBackup` carries the validated values per
    category and `BackupProblem = {kind: 'not-json' | 'not-a-backup' | 'newer-format' | 'newer-schema' | 'invalid';
    category?: BackupCategory; index?: number}`.
- [ ] **Step 1: Write the failing tests:** round trip `buildBackup` → `JSON.stringify` → `readBackup` (v2 and old);
  file name `ctpassstore-backup-example.church.tools-2026-11-15.json`; each Review Focus 1 input → its `problem`;
  `formatVersion: 2` → `newer-format`; a `settings` value with `schema: 3` → `newer-schema`; duplicates are kept in
  order; unknown top-level keys are ignored, unknown categories refused (`invalid`); `layout: "old"` with
  `setupCompleted` accepted, `layout: "v2"` with `setupCompleted` refused.
- [ ] **Step 2: Run** `npx vitest run src/backup src/model/old-layout.test.ts` — FAIL.
- [ ] **Step 3: Implement** (valibot; `JSON.parse` once, no `eval`; objects checked with own-property reads).
- [ ] **Step 4: Run** `npm run check` — PASS. **Step 5: Commit** `Extension: backup file format and reader (part C)`

### Task C2: Take a backup [security-critical]

**Files:**
- Create: `extension/src/backup/collect.ts`, `extension/src/backup/BackupView.vue`
- Modify: `extension/src/router.ts` (`/settings/backup` → `BackupView`, `meta.requires: 'operator'`),
  `extension/src/views/settings/SettingsView.vue` („Sicherung“ card for operators), i18n files
- Test: `extension/src/backup/collect.test.ts`, `extension/src/backup/BackupView.test.ts`

**Interfaces:**
- Consumes: C1; part A `seeAllCategories`/`grantOperator` (`src/setup/provision/categories.ts`), `loadOperator`,
  `categoryIds`, `loadContext` (`src/setup/facts.ts`), `CtApi.values`, `CtApi.categories`.
- Produces: `collectBackup(ct: CtApi, context: SetupContext, operatorId: number, now: Date):
  Promise<BackupFile>` — first makes every existing category of the module readable for the operator (the view-all
  grant of W13 plus `view custom data` on each existing category, read back with `withRightsRetry`), then reads every
  category the module has (`settings`, `access`, `encryptionSettings`, `passwordStore`, and `setupCompleted` if it
  exists), sets `layout` by `isOldLayout`; `downloadBackup(file: BackupFile)` (Blob + object URL, revoked after).
- [ ] **Step 1: Write the failing tests:** a v2 instance → a file with the four categories and their values;
  an old instance → `layout: "old"` with `setupCompleted`; duplicates kept; a category the operator couldn't read
  before is readable after the grant; the page shows the "safe place" text and downloads one file; non-operators get
  the banner; the card is visible for operators only.
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit**
  `Extension: take a backup of every category (part C)`

### Task C3: Restore planner (pure)

**Files:**
- Create: `extension/src/backup/plan.ts`
- Test: `extension/src/backup/plan.test.ts`

**Interfaces:**
- Consumes: C1 (`ParsedBackup`).
- Produces: `planRestore(file: ParsedBackup, current: CurrentState): RestorePlan`, with `CurrentState = {instance:
  string; categories: Partial<Record<BackupCategory, unknown[]>>; missingCategories: BackupCategory[]}` and
  `RestorePlan = {comparison: CategoryComparison[]; otherInstance: boolean; needsTypedHost: boolean;
  backendUrlChange: {from: string | null; to: string | null} | null; keyChange: {unreadable: number} | null;
  converted: {category; fromSchema: number}[]; writes: WriteStep[]; layout: BackupLayout}`, `WriteStep = {category:
  BackupCategory; deleteCount: number; values: unknown[]}` in the write order of the Global Constraints (old layout:
  `encryptionSettings`, `passwordStore`, `setupCompleted`, `settings`).
- [ ] **Step 1: Write the failing tests:** the write order for v2 and old; `needsTypedHost` false only when nothing
  exists; `otherInstance` and both hosts; `backendUrlChange` only when it differs (trailing slashes ignored, as
  `bareUrl`); `keyChange.unreadable` = entries now stored for persons the file has none for, plus all entries when the
  key differs (Review Focus 5); `encryptionSettings` and `passwordStore` always planned together; a v2 file into an
  old instance keeps the file's layout and also plans deleting `setupCompleted`'s values.
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit** `Extension: restore planner (part C)`

### Task C4: Restore writer [security-critical]

**Files:**
- Create: `extension/src/backup/restore.ts`, `extension/src/backup/throttle.ts`
- Modify: `extension/src/setup/provision/categories.ts` (`ensureCategories` creates `setupCompleted` on request)
- Test: `extension/src/backup/restore.test.ts`, `extension/src/backup/throttle.test.ts`

**Interfaces:**
- Consumes: C3 (`RestorePlan`), part A `ensureCategories`, `grantOperator`, `withRightsRetry`, `CtApi` values calls.
- Produces: `throttle(perSecond: number): <T>(call: () => Promise<T>) => Promise<T>` (9 per second);
  `executeRestore(ct: CtApi, context: SetupContext, operatorId: number, plan: RestorePlan, onProgress: (done: number,
  total: number) => void, recheck: () => Promise<boolean>): Promise<void>` — creates missing categories, grants O1
  (read back), then per `WriteStep`: re-reads the category, deletes all its current values, writes the file's values;
  `recheck()` (operator) before each category; a `RestoreError {step; category; written: number}` on failure.
- [ ] **Step 1: Write the failing tests:** writes in plan order; deletes before writes; a second run after an
  interruption mid-`passwordStore` ends with exactly the file's values (Review Focus 2); never more than 9 calls per
  second (fake timers); a 403 right after granting O1 is retried (Review Focus 4); a failing `recheck` stops before
  the next category; the error names the category and the count written.
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit** `Extension: restore writer (part C)`

### Task C5: Restore on the page, rights after a reinstall [security-critical]

**Files:**
- Modify: `extension/src/backup/BackupView.vue`, i18n files
- Create: `extension/src/backup/RestoreRights.vue`
- Test: `extension/src/backup/BackupView.test.ts` (extend)

**Interfaces:**
- Consumes: C1–C4; part A `changesFor`, `applyPermissions`, `readBackGroups`, `describeServiceUser`,
  `grantServiceUser`, `isOurLogin`, the `backendUrl` warning dialog used on „Backend & Status“, `BackendApi.selfTest`,
  the reconnect route `/settings/setup`.
- [ ] **Step 1: Write the failing tests:** file pick → size refused above 20 MB before reading; an invalid file shows
  its problem and writes nothing; the comparison per category with „umgewandelt von Version n“ where converted; the
  typed-host confirmation (wrong host keeps the button disabled); the `backendUrl` warning dialog when it changes; the
  key-change confirmation with the unreadable count; the progress bar; after the writes, if the module was
  reinstalled (rights missing), the page grants the groups' rights from the restored `access` (one `bulk` per group,
  read back) and the service user's S1–S4 under the E16 rule (a restored foreign `serviceUser` needs the named
  confirmation; excess refused before any grant); then the self-check; a failing self-check offers „Backend neu
  verbinden“; an old-layout restore ends with the state `migration-needed` and a hint that the migration comes next
  (the button is added in part B); the "outside the web-cron window" hint (rule 2).
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit**
  `Extension: restore a backup, rights after a reinstall (part C)`

### Task C6: Demo, browser test, contract read, docs

**Files:**
- Modify: `extension/src/dev/services.ts`, `demo-data.ts` (scenario `backup`), `extension/e2e/demo.ts`; create
  `extension/e2e/backup.spec.ts`; `extension/src/ct/contract-cases.ts` or `tests/contract/ct.contract.test.ts` (a
  **read-only** case: `collectBackup` on the test instance — it is in the old layout — gives `layout: "old"` and a
  file `readBackup` accepts; the grant it needs is undone LIFO); `extension/docs/user-guide.md` („Sicherung“),
  `backend/docs/operations.md` (the extension backup next to the server backup), `docs/threat-model.md` (scenario rows
  for the crafted file and the interrupted restore, dated), `specs/wizard-spec.md` (mark part C built, note any
  deviation).
- [ ] **Step 1: Write the failing browser test:** backup download in de and en; restore of that file into the demo
  after deleting a value; a crafted file refused.
- [ ] **Step 2–4:** FAIL → implement the demo scenario → browser test and `npm run test:contract -- -t backup` PASS
  (if the permission system blocks the contract run, stop and report the command).
- [ ] **Step 5: Docs** as listed. **Step 6:** `npm run check` PASS. **Step 7: Commit**
  `Extension: backup demo, browser test, contract read and docs (part C)`

### Review point B

Runs once for parts C and B together, at the end of the migration plan
([`wizard-migration-implementation-plan.md`](wizard-migration-implementation-plan.md)).
