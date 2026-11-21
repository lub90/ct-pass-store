# Migration (Part B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build part B of the wizard spec: the migration wizard that turns an old CtPassStore installation (old
`settings`, `setupCompleted`, rights by hand, an old API user) into layout 2 with the new backend, run by the operator.

**Architecture:** `src/migration/` owns the flow: a pure planner (`plan.ts`) over migration facts, the
migration-only pages (backup, machine clients, rights cleanup, old API user) and `MigrationView.vue`. The steps that
are the same as in the setup (requirements, backend, groups, service user, OAuth client, connect, binding) are shared
page components moved from `src/setup/pages/` to `src/wizard/steps/` and used by both views (**decision M0 below,
changes extension spec 12**). Built **after** part C, whose backup the migration's step 2 uses.

**Tech Stack:** as part A.

**Spec:** [`wizard-spec.md`](wizard-spec.md) section 7 (and 3, 5, W10, W13, W16, W18–W25); extension spec 6.3 (old
layout), 12 (boundary); threat model #53–#64. Part A and part C plans for the reused modules:
[`wizard-setup-implementation-plan.md`](wizard-setup-implementation-plan.md),
[`wizard-backup-implementation-plan.md`](wizard-backup-implementation-plan.md).

**Process (maintainer, 2026-11-15):** TDD for every task. No test-reviewer. The security-reviewer and `/security-review`
run only at review point B, which covers parts B and C together (end of this plan).

**Decision M0 (confirmed by the maintainer 2026-11-16):** extension spec 12 says the migration imports
only setup's provisioning modules, not its views. Six migration steps are setup pages 1, 2, 5–10 with the same
security logic (binding check, E16 service-user rule, W18–W20 write order). Copying them would duplicate that logic.
So task M1 moves those pages, unchanged in behaviour, to `src/wizard/steps/`; `SetupView` and `MigrationView` both use
them; the guard test of 12 becomes "`src/migration/` imports no file under `src/setup/` except `provision/`, `rights.ts`,
`check-rights.ts`, `facts.ts`; shared pages live in `src/wizard/steps/`".

## Global Constraints

- As part A's Global Constraints (one commit per task, `npm run check`, REST only except `setPersonPassword`, bulk
  shape, both languages, secrets only in memory, operator re-checked before each write).
- The migration starts only in state `migration-needed` (`isOldLayout()`) for operators; everyone else sees the
  waiting text.
- Step 2 is a mandatory backup with part C's `collectBackup` (`layout: "old"`); continuing is possible only after the
  download.
- Old `settings` → layout 2: drop `adminUsers`, `readAccessUsers`, `machineClients`; `passwordLength` =
  `max(12, old)` capped at 64; keep the two booleans; add `schema: 2`, `revision: 1`; **no** `backendUrl` until step
  10; the value replaces the old value in place (same KV value ID).
- `setupCompleted`: created as a marker if missing (step 4), deleted **after** `backendUrl` is written (step 10); the
  delete needs `delete custom category` on it, granted to the operator in the same step and read back.
- The key in `encryptionSettings` always stays; missing key with entries → stop with the spec's text.
- Always a new service user (W10); the old API user is deleted only in step 11, with the typed last name, refused for
  the operator, the new service user and members of the users or admins group.
- Rights cleanup (step 7): preselected for removal = every write right and every right on `encryptionSettings` or
  `passwordStore`, except O1 (operator) and S1–S4 (new service user); view rights listed, not preselected; removal by
  `replace` with (current minus removed) like W24, never `delete` of a whole assignment.

## Review Focus

1. **An old installation with a broken or unexpected `settings` value** (missing fields, `passwordLength` 4,
   `adminUsers` with IDs of deleted persons, extra keys). Expected: a clear text before any write; deleted admins
   listed as missing, never added. Pinned in M2.
2. **The migration is interrupted after step 9** (settings already layout 2, `setupCompleted` still there).
   Expected: the state stays `migration-needed`, the operator resumes at the right step; nothing is created twice.
   Pinned in M3 (planner) and M6 (view test).
3. **Old machine clients that the new schema refuses** (duplicate keys, invalid key length). Expected: listed with the
   reason and dropped; valid ones moved. Pinned in M2.
4. **A person picked as the old API user who is the operator, the new service user or a group member.** Expected:
   refused with the reason. Pinned in M5.
5. **Rights the church granted by status** (e.g. `view` for all members). Expected: listed, not preselected; removing
   one keeps every other selection of that assignment. Pinned in M4.

---

### Task M1: Shared wizard steps (decision M0)

**Files:**
- Move: `extension/src/setup/pages/{RequirementsPage,BackendPage,GroupsPage,ServiceUserPage,OAuthPage,ConnectPage,BindingPage}.vue`
  → `extension/src/wizard/steps/`; update imports in `SetupView.vue` and tests
- Modify: the guard test for the boundary (`src/guards/`), `specs/extension-spec.md` 12 (the new boundary)
- Test: existing `SetupView.test.ts` stays green unchanged except import paths; guard test

**Interfaces:** each moved page keeps its props/emits; pages that are setup-specific (`CategoriesPage`, `KeyPage`,
`DonePage`) stay in `src/setup/pages/`. Where a moved page reads `mode` (`'setup' | 'reconnect'`), it gains
`'migration'` with the setup behaviour unless a task below says otherwise.
- [ ] **Step 1:** guard test first: `src/migration/**` may import only `src/wizard/**`, `src/setup/provision/**`,
  `src/setup/{rights,check-rights,facts,plan,session}.ts`, `src/backup/**` — FAIL (no such guard yet).
- [ ] **Step 2:** move with `git mv`, fix imports; **Step 3:** `npm run check` — PASS (no behaviour change).
- [ ] **Step 4: Commit** `Extension: shared wizard steps for setup and migration`

### Task M2: Old layout conversion (pure) [security-critical]

**Files:**
- Create: `extension/src/migration/convert.ts`
- Test: `extension/src/migration/convert.test.ts`

**Interfaces:**
- Consumes: part C `OldSettingsSchema` (`src/model/old-layout.ts`), `SettingsSchema`, `MachineClientSchema`,
  `conflictingClients`.
- Produces: `convertSettings(old: unknown): {ok: true; settings: SettingsV2 /* without backendUrl, oauthClientId */;
  oldBackendUrl: string | null; raisedLength: boolean} | {ok: false; problem: string}`;
  `adminCandidates(old, exists: (personId) => Promise<boolean>): Promise<{present: number[]; missing: number[]}>`;
  `machineClientsOf(old): {valid: MachineClient[]; dropped: {client: unknown; reason: string}[]}`.
- [ ] **Step 1: Write the failing tests:** Review Focus 1 and 3 inputs; `passwordLength` 8 → 12 with `raisedLength`;
  70 → 64; booleans kept; retired keys gone; no `backendUrl` in the result; duplicate machine-client keys dropped with
  the reason; deleted admins in `missing`.
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit**
  `Extension: convert the old layout (part B)`

### Task M3: Migration planner and facts

**Files:**
- Create: `extension/src/migration/plan.ts`, `extension/src/migration/facts.ts`, `extension/src/migration/session.ts`
- Test: `extension/src/migration/plan.test.ts`

**Interfaces:**
- Produces: `type MigrationStep = 'requirements' | 'backup' | 'backend' | 'categories' | 'groups' | 'clients' |
  'rights' | 'serviceUser' | 'oauth' | 'connect' | 'binding' | 'done' | 'oldUser'`;
  `nextMigrationStep(facts: MigrationFacts, session: MigrationSession): MigrationStep` with `MigrationFacts` = part A's
  `SetupFacts` fields plus `{oldSettings: unknown | null; settingsIsV2: boolean; setupCompletedExists: boolean;
  machineClientsMoved: boolean; rightsCleaned: boolean; backupTaken: boolean /* session */; oldUserHandled: boolean
  /* session */}`; `loadMigrationFacts(ct, store, context): Promise<MigrationFacts>`.
- Rules: `backup` until the session says downloaded; `clients` done when `access.machineClients` exists (written
  with the groups, W18); `rights` done when the session says cleaned or skipped; `done` writes `backendUrl` then deletes
  `setupCompleted`; after that the state is no longer `migration-needed`, so `oldUser` is shown from `done`'s page in
  the same session (and is skippable).
- [ ] **Step 1: Write the failing tests:** fresh old install → `requirements`; after backup → `backend`; Review
  Focus 2 (settings v2 + `setupCompleted` → resumes at `serviceUser`/`oauth` per session); without the OAuth secret
  in memory `connect` is never reached (as part A); binding failure never reaches `done`.
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit** `Extension: migration planner (part B)`

### Task M4: Rights cleanup [security-critical]

**Files:**
- Create: `extension/src/migration/rights-cleanup.ts`
- Test: `extension/src/migration/rights-cleanup.test.ts`

**Interfaces:**
- Consumes: part A `permissionDefinitions`, `permissionHolders` (with origins), `domainPermissions`, `revokeChanges`
  (`src/setup/group-change.ts`), `chunked`, `applyPermissions`, `RIGHTS`/`rightKey`.
- Produces: `cleanupCandidates(ct: CtApi, ids: RightIds, keep: {operatorId: number; serviceUserId: number}):
  Promise<CleanupItem[]>`, `CleanupItem = {domain: {type: 'person' | 'status' | 'group_role'; id: number; label:
  string}; right: string; categories: CategoryName[] | null; preselected: boolean}`; `applyCleanup(ct, items:
  CleanupItem[], recheck): Promise<void>` (fresh `domainPermissions` read per domain right before, `replace` with
  current minus removed, chunks of 100, read back).
- [ ] **Step 1: Write the failing tests:** preselection exactly per the Global Constraints; O1 and S1–S4 never
  listed; a status-granted `view` listed, not preselected (Review Focus 5); removing one selection keeps the others
  (fake `delete` that drops whole assignments must not matter); a 403 on holders → the step says it couldn't list
  them and offers skipping.
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit**
  `Extension: migration rights cleanup (part B)`

### Task M5: Settings in place, marker category, old API user [security-critical]

**Files:**
- Modify: `extension/src/store/repository.ts` (`replaceOldSettings(valueId: number, next: SettingsV2)`),
  `extension/src/setup/provision/categories.ts` (`ensureSetupCompletedMarker`, `deleteSetupCompleted` with the
  `delete custom category` grant and read-back), `extension/src/ct/api.ts` + fake (`deleteCategory`) if missing
- Create: `extension/src/migration/old-user.ts`
- Test: matching `*.test.ts`, a contract case for `deleteCategory` on a throwaway category (undo LIFO)

**Interfaces:**
- Produces: `replaceOldSettings`; `ensureSetupCompletedMarker(ct, moduleId): Promise<void>`;
  `deleteSetupCompleted(ct, context, operatorId): Promise<void>`; `oldUserRefusal(personId, {operatorId,
  serviceUserId, groupMembers: Set<number>}): 'operator' | 'serviceUser' | 'member' | null`.
- [ ] **Step 1: Write the failing tests:** the old value is replaced under its ID (no second value); the marker is
  created only when missing; `deleteSetupCompleted` grants, reads back, deletes, and never runs before `backendUrl`
  is stored (caller test in M6); Review Focus 4 refusals.
- [ ] **Step 2–4:** FAIL → implement → `npm run check` and the new contract case PASS. **Step 5: Commit**
  `Extension: migration writes (part B)`

### Task M6: Migration view and its own pages [security-critical]

**Files:**
- Create: `extension/src/migration/MigrationView.vue`, `extension/src/migration/pages/{BackupStep,CategoriesStep,ClientsStep,RightsStep,DoneStep,OldUserStep}.vue`
- Modify: `extension/src/App.vue` (`migration-needed` + operator → `MigrationView`), `extension/src/backup/BackupView.vue`
  (after an old-layout restore: „Datenumstellung jetzt starten“ with the backup step marked done), i18n files
- Test: `extension/src/migration/MigrationView.test.ts`

**Interfaces:** consumes M1–M5, part A provisioning and shared steps (with `mode: 'migration'`: the backend step
prefills the old `backendUrl` and its guide says to delete all old backend files first; the service-user step always
creates a new person, W10; the groups step prefills admins from `adminCandidates`).
- [ ] **Step 1: Write the failing view tests:** the full run on an old fake instance from requirements to old user;
  backup mandatory (created, offered for download; „Weiter“ enabled only after the download and the ticked checkbox „Ich habe die Sicherung heruntergeladen und sicher abgelegt.“, maintainer 2026-11-16); missing key with entries stops with the spec's text; machine clients moved and dropped ones
  listed; the backend step's guide (delete all old backend files, upload, continue right away) and the ct-radius note
  (WiFi outage until ct-radius is updated and registered, rule 4) in both languages; rights cleanup preselection and
  one bulk; settings replaced in place without `backendUrl`; `backendUrl`
  written, then `setupCompleted` deleted (order asserted); Review Focus 2 resume after a reload at each stored point;
  the old API user dialog (typed last name, refusals); non-operators see the waiting text; secrets never in storage or
  console (spies as part A).
- [ ] **Step 2–4:** FAIL → implement → `npm run check` PASS. **Step 5: Commit**
  `Extension: migration wizard (part B)`

### Task M7: Demo, browser test, docs

**Files:**
- Modify: `extension/src/dev/services.ts`, `demo-data.ts` (scenario `migration` with an old layout),
  `extension/e2e/demo.ts`; create `extension/e2e/migration.spec.ts`; `backend/docs/operations.md` (migration
  section: the real flow), `extension/docs/setup.md` / `user-guide.md` („Datenumstellung“), `CHANGELOG.md` entries
  (`passwordLength` raised to 12, stored passwords stay valid; ct-radius needs re-registering),
  `docs/threat-model.md` (scenario rows for the cleanup and the old user, dated), `specs/wizard-spec.md` (mark B
  built; M0 boundary), `TODO.md` (remove the done items)
- [ ] **Step 1:** failing browser test: the demo migration in de and en end to end. **Step 2–4:** FAIL → demo →
  PASS. **Step 5:** docs. **Step 6:** `npm run check` PASS. **Step 7: Commit**
  `Extension: migration demo, browser test and docs (part B)`

### Review point B (end of parts C and B)

- [ ] `security-reviewer` (standard mode) on both plans' commits with spec sections 7 and 8 and both plans; CRITICAL and
  IMPORTANT findings become tasks; repeat until APPROVED (3 rounds max, then ask the maintainer).
- [ ] Superpowers' final whole-branch review over both parts; one fix wave and one scoped re-review.
- [ ] `/security-review`; final report (verdicts, rounds, open MINOR findings, rulings).

### Review point B, round 1: tasks from the security review (2026-11-16)

The security-reviewer (standard mode, range 095252a..9c8707d) returned CHANGES_REQUIRED with F1–F3 (IMPORTANT) and
F4–F9 (MINOR). Each IMPORTANT finding becomes a task; the security-relevant MINOR findings are folded into the task
that touches the same code. F9 is a wording fix in the pending threat-model rows (controller).

### Task S1: Restored values as the store would write them [security-critical]

**Files:** `extension/src/backup/{format,plan,restore}.ts`, `extension/src/admin/backend-url-confirm.ts`,
`extension/src/store/repository.ts` (shared function), `extension/src/model/old-layout.ts`,
`backend/src/Infrastructure/Crypto/RsaPublicKey.php` (+ tests).

- F2: one shared function "a `settings`/`access` value as the store would write it as a new value" (strip
  `RETIRED_KEYS`; `newBackendUrlProblem` for a `backendUrl` that differs from the current one; the bidi rule for new
  machine-client names; trailing slashes as `save`), used by `ExtensionStore.save` and by the restore; a file failing it
  is refused before any write, naming the category. `confirmBackendUrlChange` also shows `connectedHost(next)`.
- F7: a file with more than one value in `settings`, `access` or `encryptionSettings` is refused (`invalid`, category).
- F8: restored `settings`/`access` get `revision = max(current, file) + 1`.
- F6: `publicKey` exponent must be 65537, in `EncryptionSettingsSchema` and in `RsaPublicKey::fromPem`.
- Tests: IDN/invisible-character address refused before any write; `adminUsers` in a v2 file not written; duplicate
  `settings` refused; revision bumped; e=3 key refused (extension and backend).

### Task S2: The restore confirmation shows what changes in `access` [security-critical]

**Files:** `extension/src/backup/{RestorePanel,RestoreRights}.vue`, `plan.ts`, i18n.

- F1: before the typed host, show for `access`: users and admins group (ID, name, active member count, „unbekannte
  Gruppe“ on 404), machine clients added/removed (id, name, `createdBy`, key fingerprint, rendered in `<bdi>` as on
  „Zugriff“), the service user (name, login), and the `publicKey` fingerprint (file vs current or „keiner“).
- m17: a v2 file without `access` says that no group rights are checked.
- Tests: a different admin group and a new client appear on the confirmation; the key fingerprints; m17 text.

### Task S3: The migration doesn't trust a planted layout-2 value [security-critical]

**Files:** `extension/src/migration/{plan,facts}.ts`, `pages/{DoneStep,BackupStep}.vue`, `extension/src/model/layout.ts`,
`extension/src/backup/collect.ts`, tests.

- F3: steps 2 and 7 are never inferred from `settingsIsV2` — the rights step is shown in every session that hasn't
  recorded `session.rights` (read-only listing; confirming with nothing ticked continues); a layout-2 value without its
  preconditions (`access` with `groups` and `serviceUser`, an `oauthClientId`) stops the migration („settings were
  changed outside the migration“); on the step-10 resume path without `session.binding === 'ok'` the page shows the
  stored address's host and requires the `confirmBackendUrlChange` dialog before deleting the marker.
- F4: one shared layout predicate for startup (`isOldLayout`), `collectBackup` and the migration facts; differential test.
- F5: `BackupStep` runs `readBackup(JSON.stringify(file))` before offering the download and refuses with the problem's
  category; `collectBackup` detects the layout from the highest-ID `settings` value.
- Tests: planner and page tests for a planted v2 value with and without `backendUrl`; the shared predicate; the
  unreadable-backup refusal.

### Task S4: Residual minors r1–r3 (maintainer 2026-11-21) [security-critical]

**Files:** `extension/src/migration/MigrationView.vue`, `extension/src/migration/facts.ts`,
`extension/src/migration/pages/ClientsStep.vue`, i18n de/en, their tests.

- r1: the `unreadable` retry must not loop forever. Besides "retry", the banner offers to grant the operator's own
  category rights (the same add-only `grantCategoryRights` the categories step and the backup use), then rechecks;
  and it links to the restore (`/settings/backup`). Test: a second operator without O1 resuming after step 9 gets out
  of `unreadable` through the grant; a failing grant shows its error, never a silent loop.
- r2: the I2 resume tolerance (newest layout 2, older values old layout) accepts the newest value only when it equals
  `convertSettings(older)` (older values all identical) plus a non-empty `oauthClientId`; anything else is not
  read as the migration's own value (so `settingsTampered` applies). Tests: exact match accepted; an extra or changed
  field (e.g. a planted `backendUrl`) refused.
- r3: step 6 shows each valid client's name, permission (can read / nothing) and key fingerprint(s), as the restore
  page does (plain text in `<bdi>`, invalid key shown as such). Test: the page lists name, permission and fingerprint.
