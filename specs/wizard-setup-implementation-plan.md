# Setup Wizard (Part A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build part A of the wizard spec: the extension's setup wizard and "reconnect the backend", on top of the
backend's `/v1/setup` (backend item 4.6), so a church installs CtPassStore with FTP and clicks.

**Architecture:** Two plans, run in this order on `feature/backend-cleanup`:
1. **Backend tasks B1–B7** in [`backend-setup-implementation-plan.md`](backend-setup-implementation-plan.md) (updated
   for the wizard spec 2026-11-15). They deliver `GET`/`POST /v1/setup`.
2. **Extension tasks E1–E14** below. ChurchTools calls live in `src/ct/` (`CtApi` plus the fake, both checked by the
   shared contract cases). Provisioning without UI lives in `src/setup/provision/`. A pure planner
   (`src/setup/plan.ts`) decides which step comes next from what exists, so resuming is the normal path. Pages in
   `src/setup/pages/` only render the planner's state and call the provisioning modules.

**Tech Stack:** Vue 3.5, TypeScript, vue-i18n 11, vue-router 5, valibot 1, `@churchtools/churchtools-client`,
node-forge (new), Vitest, Playwright; backend PHP 8.3 (see its plan).

**Spec:** [`wizard-spec.md`](wizard-spec.md) sections 1–6 and 9–14 (part A). Background:
[`extension-spec.md`](extension-spec.md) 3, 6, 12, 13, 16; [`backend-spec.md`](backend-spec.md) 4.8, 4.10, D6;
[`ct-extension-info.md`](ct-extension-info.md) 5, 6.

**Process for this plan (maintainer, 2026-11-15):** TDD for every task. **No test-reviewer** runs. The
security-reviewer runs **only at review point B** (whole branch, with both plans and the wizard spec), followed by
`/security-review`. Tasks are still marked **[security-critical]**, so the point-B review knows where to look.

## Global Constraints

- One commit per task; every commit passes `npm run check` in `extension/` (lint, typecheck, unit tests, build with
  `check-dist.js`) and, for backend tasks, `composer check` in `backend/`.
- REST only for ChurchTools, except `setPersonPassword` (W8). Never `getMasterData`, never
  `PUT /persons/{id}/password`.
- Auth IDs are always looked up by `modules[].key` and `permissions[].key` from `GET /api/permissions/definitions?scope=global`;
  never hard-coded.
- Rights are written only with `POST /api/permissions/bulk`: `{changes: [{domainType: 'person'|'group_role', domainId,
  operation: 'save'|'replace'|'delete', authId, dataId?: number[], type: 'grant'}]}`, at most **100** changes per call.
  Group rights go to **every role** of the group (`GET /api/groups/{id}/roles`).
- Every text is an i18n key in `src/i18n/de.ts` (informal „du“) and `src/i18n/en.ts`; the key-parity and
  `no-bare-text` guards cover the new folders.
- The OAuth client secret, the service-user password and the cron token live only in memory: never in KV,
  `sessionStorage`, `localStorage`, `console`, error messages or test snapshots.
- Names: groups „CtPassStore Nutzer“ / „CtPassStore Admins“ (defaults, German in both languages, because they are
  ChurchTools data); service user first name `CtPassStore`, last name `API`, `cmsUserId` `ctpassstore-api` (then `-2`,
  `-3` …); OAuth client name `CtPassStore <YYYY-MM-DD HH:MM>` (unique, E20; with ` (2)`… on a duplicate); redirect `https://<instance>/ccm/ctpassstore/auth/callback`.
- Key pair: RSA **4096**, private key PKCS#8 `ENCRYPTED PRIVATE KEY` with AES-256, password = base64 of **24**
  random bytes (node-forge `random.getBytesSync`); downloads `ctpassstore-public-key.pem`,
  `ctpassstore-private-key.pem`.
- Service-user password: **32** characters from `[A-Za-z0-9]`, with at least one upper case letter, one lower case
  letter and one digit, from `crypto.getRandomValues` with rejection sampling; it must not contain `ctpassstore`
  or `api` (case-insensitive, the ChurchTools name rule).
- `settings` written by the setup: `{schema: 2, revision: 1, requirePasswordForPasswordChange: true,
  allowCustomPassword: false, passwordLength: 12, oauthClientId}`, then `backendUrl` last.
- The operator is always a member of the admin group (W11).
- Shipped files may name only `example.church.tools` and `your.church.tools` (deploy check, `check-dist.js`).

## Review Focus

1. **ChurchTools caches rights for a few seconds** (`/permissions/global` may be stale, `ct-extension-info.md` 6).
   Right after O1 or a group grant, the next read can still fail with `403`. Expected: the step waits and retries a few
   times (as the contract helper `eventually()` does) instead of reporting a missing right. Pinned in E5
   (`retries a 403 right after granting`).
2. **The operator reloads the page in the middle of the wizard.** Expected: the wizard opens at the first unfinished
   step; nothing is created twice; a lost OAuth secret or password leads to a new client or password, never to a
   `POST /v1/setup` with stale values. Pinned in E10 (planner cases) and E12 (view test `resumes after reload`).
3. **A group, the service user or a category is deleted in ChurchTools between two runs of the wizard.** Expected: the
   stored ID answers `404`, and the step offers to create it again instead of failing forever. Pinned in E10
   (`a stored group that is gone is created again`).
4. **The operator's instance has several departments or campuses, or privacy fields are mandatory.** Expected: the
   service-user page asks for them; with exactly one of each, it chooses itself. Pinned in E7.
5. **A second browser tab runs the wizard at the same time.** Expected: no duplicate categories (names are checked
   right before creating), and `POST /v1/setup` has one winner (`409` for the other, handled by the binding check).
   Pinned in E5 (`a category created meanwhile is reused`) and E11 (`409 on the second tab`).

---

### Task E1: `access.serviceUser` instead of the service group [security-critical]

**Files:**
- Modify: `extension/src/model/schemas.ts` (the `access` schema), `extension/src/dev/demo-data.ts`,
  `extension/src/admin/duplicates.ts`, `extension/src/views/settings/AccessView.vue`
- Test: `extension/src/model/schemas.test.ts`, `extension/src/admin/duplicates.test.ts`,
  `extension/src/views/settings/AccessView.test.ts`

**Interfaces:**
- Produces: `AccessValue.groups: {users: GroupRef, admins: GroupRef}`;
  `AccessValue.serviceUser?: {personId: number, createdBySetup: boolean}` (optional until the setup writes it).
  `groups.service` in stored data is ignored (loose object) and dropped on the next save.

- [ ] **Step 1: Write the failing tests:** `access without groups.service is valid`; `serviceUser with a non-positive
  personId is invalid`; `a stored groups.service is dropped on save`; the duplicates chooser shows `serviceUser`
  instead of a service group; AccessView test no longer mentions a service group.
- [ ] **Step 2: Run** `npx vitest run src/model src/admin src/views/settings/AccessView.test.ts` — FAIL.
- [ ] **Step 3: Implement** the schema and the call sites; the demo data gets `serviceUser: {personId: <demo id>,
  createdBySetup: true}`.
- [ ] **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: access.serviceUser replaces the service group (wizard spec W5)`

### Task E2: Rights endpoints in `CtApi` [security-critical]

**Files:**
- Modify: `extension/src/ct/api.ts`, `extension/src/ct/types.ts`, `extension/src/ct/contract-cases.ts`,
  `extension/src/dev/fake-churchtools.ts`, `extension/tests/contract/instance.ts` (`loginAuthId` →
  `permissionDefinitions`), `extension/tests/contract/ct.contract.test.ts`
- Test: `extension/src/ct/api.test.ts`, `extension/src/ct/fake.contract.test.ts`

**Interfaces:**
- Produces, on `CtApi`:
  - `permissionDefinitions(): Promise<PermissionCatalog>`, where `PermissionCatalog = Map<string /* "module:key" */,
    number /* authId */>`.
  - `applyPermissions(changes: PermissionChange[]): Promise<void>`; `PermissionChange = {domainType: 'person' |
    'group_role'; domainId: number; operation: 'save' | 'replace' | 'delete'; authId: number; dataId?: number[]}`.
    More than 100 changes throw before any request.
  - `permissionOrigins(personId: number): Promise<OriginEntry[]>`; `OriginEntry = {module: string; auth: string;
    authId: number; originTypes: string[]}` (the `type` of each origin).
  - `permissionHolders(authId: number, dataId?: number): Promise<Holder[]>`; `Holder = {personId: number;
    originTypes: string[]}`, all pages read (`include=origins`, `limit=100`).
- The fake: an in-memory rights table per domain; `applyPermissions` validates **all** changes first and applies none
  if one is invalid (unknown `authId`, unknown domain), like ChurchTools.

- [ ] **Step 1: Write the failing contract cases** in `contract-cases.ts`:
  `the catalog names the module rights` (`ctpassstore:view` and `ctpassstore:edit custom data` exist);
  `bulk grants a person right that globalPermissions then shows`; `bulk with one bad entry changes nothing`;
  `origins of the current person list origin types`; `holders of a category right include a granted person`.
  Unit tests in `api.test.ts`: request bodies and paths exactly as in the Global Constraints; `101 changes are refused
  without a request`; `assertId` on every path ID.
  These cases also answer wizard spec 14.1–14.3: write what the test instance shows (which permissions carry
  `superAdmin`; a non-admin's `origins` answer; `group_role` and `person` in `bulk`; `data_id` in holders) into
  `ct-extension-info.md` section 6, dated.
- [ ] **Step 2: Run** `npx vitest run src/ct` — FAIL.
- [ ] **Step 3: Implement** in `api.ts` and the fake; switch `loginAuthId` in the contract helpers to the catalog.
- [ ] **Step 4: Run** `npm run check` — PASS; `npm run test:contract -- -t "catalog|bulk|origins|holders"` — PASS
  (needs the test instance; the subject's undo list removes every grant).
- [ ] **Step 5: Commit** `Extension: REST rights endpoints (catalog, bulk, origins, holders)`

### Task E3: Operator check replaces "setup-capable" [security-critical]

**Files:**
- Create: `extension/src/setup/provision/operator.ts`
- Modify: `extension/src/app/app-state.ts` (remove `setupCapableFrom`), `extension/src/app/useAppState.ts`
  (`setupCapable` → `operator`), `extension/src/router.ts` (`meta.requires: 'operator'` for `/settings/setup`,
  `/settings/backup`), every `setupCapable` use listed by `grep -rn setupCapable src`, `extension/src/views/settings/settings-harness.ts`
- Test: `extension/src/setup/provision/operator.test.ts`, `extension/src/app/app-state.test.ts`, `extension/src/router.test.ts`

**Interfaces:**
- Produces:
  - `operatorStatus(permissions: Permissions, origins: OriginEntry[] | 'forbidden'): OperatorStatus`, where
    `OperatorStatus = {operator: boolean; superAdmin: boolean; missing: ('view' | 'create custom category')[]}`.
    `operator` is true only for `superAdmin && missing.length === 0`.
  - `loadOperatorStatus(ct: CtApi, me: number, permissions: Permissions): Promise<OperatorStatus>`: calls
    `permissionOrigins(me)` only when `permissions['create custom category'] === true`; `CtForbiddenError` →
    `'forbidden'`.
  - `AppState.operator: Ref<boolean>` and `AppState.operatorStatus: Ref<OperatorStatus | null>`.

- [ ] **Step 1: Write the failing tests:** `superAdmin with both rights is operator`; `superAdmin without create
  custom category is not, and missing names it`; `forbidden origins is not operator`; `a non-admin with
  create custom category triggers exactly one origins call`; `without create custom category no origins call`;
  router: `/settings/setup` requires `operator`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; the waiting text and "can repair" hints read `operator`.
- [ ] **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: operator check over REST (wizard spec W3)`

### Task E4: Rights table and rights check [security-critical]

**Files:**
- Create: `extension/src/setup/rights.ts`, `extension/src/setup/check-rights.ts`,
  `shared/service-user-rights-cases.json`
- Modify: `backend/tests/Unit/Infrastructure/SelfCheck/ServiceUserRightsCheckTest.php` (runs the shared cases)
- Test: `extension/src/setup/rights.test.ts`, `extension/src/setup/check-rights.test.ts`

**Interfaces:**
- Produces:
  - `RIGHTS: readonly RightRow[]`, `RightRow = {id: 'U1'|'U2'|'U3'|'A1'|'A2'|'A4'|'A5'|'S1'|'S2'|'S3'|'S4'|'O1';
    holder: 'users'|'admins'|'serviceUser'|'operator'; module: string; key: string; on: CategoryName[] | 'oauthClient'
    | 'usersGroup' | 'allDepartments' | null}` exactly as wizard spec 3.2 (A1 expands to U1–U3 for admins).
  - `changesFor(holder, target: {kind: 'person', personId} | {kind: 'group', roleIds: number[]}, ids: RightIds):
    PermissionChange[]`, where `RightIds = {catalog: PermissionCatalog; categories: Record<CategoryName, number>;
    oauthClientId?: number; usersGroupId?: number; departmentIds: number[]}`.
  - `loadRightsInput(ct: CtApi, ids: RightIds, access: AccessValue): Promise<RightsInput>`: the group roles' and the
    service user's rights (`GET /api/permissions/{domainType}/{id}`), the holders of every category right
    (`permissionHolders`), the admin group's data; a part that can't be loaded is marked `unknown` (rules 4 and 6
    then report "couldn't verify").
  - `checkRights(input: RightsInput): RightsFinding[]` implementing extension spec 16.4 with wizard spec 3.4;
    `RightsFinding = {level: 'ok'|'warn'|'fail'; rule: 1|2|3|4|5|6; holder: string; right: string; detail: string /* i18n key */}`.
- The shared file holds service-user cases `{name, rights, expected: 'ok'|'fail'}`. The backend test feeds `rights`
  as the fake's `globalPermissions` to `ServiceUserRightsCheck`; the extension test feeds them to `checkRights`
  for `serviceUser`. Both must agree (extension spec 16.3).

- [ ] **Step 1: Write the failing tests:** `the table has exactly the rows of wizard spec 3.2`; `no row grants a
  category create/edit/delete right or a write right on encryptionSettings`; `changesFor(serviceUser) gives S1–S4
  as person changes`; `changesFor(admins) gives one change per role and right`; `checkRights` cases for rules 1–6
  (one each, plus `O1 on the operator isn't reported`); the shared cases (ok: S1–S4 exactly; fail: plus
  `administer persons`; fail: S3 missing; fail: S4 for one department only).
- [ ] **Step 2: Run** `npx vitest run src/setup` and `vendor/bin/phpunit --filter ServiceUserRightsCheck` — FAIL.
- [ ] **Step 3: Implement.** If the backend check and the extension disagree on a shared case, stop and ask the
  maintainer (security wins).
- [ ] **Step 4: Run** `npm run check` and `composer check` — PASS.
- [ ] **Step 5: Commit** `Extension: rights table, rights check and shared service-user cases`

### Task E5: Categories and groups [security-critical]

**Files:**
- Create: `extension/src/setup/provision/categories.ts`, `extension/src/setup/provision/groups.ts`,
  `extension/src/setup/provision/retry.ts`
- Modify: `extension/src/ct/api.ts` (`createCategory`, `createGroup`, `groupRoles`, `defaultRole`, `addMember`,
  `groupExists`), the fake, `contract-cases.ts`
- Test: `extension/src/setup/provision/categories.test.ts`, `.../groups.test.ts`, `.../retry.test.ts`

**Interfaces:**
- Produces:
  - `ensureCategories(ct, moduleId): Promise<{ids: Record<CategoryName, number>; created: CategoryName[]}>`: lists
    first, creates only the missing ones (name, shorty `sett`/`acc`/`eSett`/`pwdSt`), lists again right before each
    create.
  - `grantOperator(ct, operatorId, ids)`: one `applyPermissions` with O1.
  - `ensureGroup(ct, choice: {kind: 'new', name} | {kind: 'existing', groupId}, members: number[]): Promise<{groupId;
    createdBySetup; roleIds}>`; new groups: team type (`groupTypeId` 2), `groupStatusId` 1, members with the default
    role.
  - `withRightsRetry<T>(call: () => Promise<T>, waits = [1000, 2000, 4000]): Promise<T>`: retries `CtForbiddenError`
    only, then rethrows.

- [ ] **Step 1: Write the failing tests:** `only missing categories are created`; `a category created meanwhile is
  reused`; `grantOperator gives O1 on all four categories`; `a new group gets the default role for every member`;
  `an existing group is used as is`; `retries a 403 right after granting`; `other errors aren't retried`; contract
  cases `create and list a category`, `create a group with the default role`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: provisioning of categories and groups`

### Task E6: Key pair [security-critical]

**Files:**
- Create: `extension/src/crypto/keypair.ts`
- Modify: `extension/package.json` (`node-forge`, `@types/node-forge` as dev dependency)
- Test: `extension/src/crypto/keypair.test.ts`

**Interfaces:**
- Produces: `generateKeyPair(): Promise<{publicKeyPem: string; encryptedPrivateKeyPem: string; password: string}>`
  (node-forge `rsa.generateKeyPair({bits: 4096, workers: -1})`, `encryptRsaPrivateKey(..., {algorithm: 'aes256'})`);
  `writePublicKey(store, pem)` refuses when `encryptionSettings` already holds a value (W7).

- [ ] **Step 1: Write the failing tests** (mark the generating ones with a 120 s timeout):
  `public key is RSA 4096 SPKI PEM`; `private key PEM is ENCRYPTED PRIVATE KEY`; `the password decrypts it and the
  pair matches` (encrypt with the public key, decrypt with the decrypted private key); `the wrong password doesn't`;
  `openssl reads the private key with the password` (skip when `openssl` isn't on `PATH`;
  `openssl pkcs8 -in - -passin env:PW`); `the backend accepts the public key` (run `php -r` with
  `RsaPasswordCipher`, skip without PHP); `writePublicKey refuses an existing key`. Wizard spec 14.4 (the ct-radius
  key loader) can't be tested here: note it in `TODO.md` under ct-radius.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS; `check-dist.js` still
  passes (forge is bundled, no `eval`).
- [ ] **Step 5: Commit** `Extension: RSA key pair for encryptionSettings (wizard spec W6, W7)`

### Task E7: Service user [security-critical]

**Files:**
- Create: `extension/src/setup/provision/service-user.ts`, `extension/src/setup/provision/password.ts`
- Modify: `extension/src/ct/api.ts` (`personMasterdata`, `privacyFieldsMandatory`, `createPerson`, `deletePerson`,
  `cmsUserIdTaken`, `setPersonPassword`), the fake (with a switch `ajaxDisabled`), `contract-cases.ts`
- Test: `extension/src/setup/provision/service-user.test.ts`, `.../password.test.ts`

**Interfaces:**
- Produces:
  - `generateServicePassword(random?: (n: number) => Uint8Array): string` (Global Constraints).
  - `serviceUserForm(masterdata): {statuses; departments; campuses; chooseDepartment: boolean; chooseCampus: boolean}`.
  - `ensureServiceUser(ct, choice: {statusId; departmentId; campusId}, existing?: {personId}): Promise<{personId;
    cmsUserId; created: boolean}>`; tries `ctpassstore-api`, `-2` … up to `-9`, then fails with a named error.
  - `setServicePassword(ct, personId, password): Promise<'set' | 'manual'>`: `'set'` only for a JSON answer with
    `status: 'success'`; every other outcome (HTTP error, non-JSON, other status, network error) is `'manual'`.
- `setPersonPassword` in `api.ts`: `POST /index.php?q=churchdb/ajax`, form-encoded `func=setPersonPassword&id=&password=`,
  `CSRF-Token` header; it never logs the body.

- [ ] **Step 1: Write the failing tests:** password cases (length 32, classes present, 10,000 samples without
  `ctpassstore`/`api`, uses the injected randomness); `one department and one campus are chosen automatically`;
  `two departments ask the operator`; `privacy fields are sent only when mandatory`; `a taken cmsUserId moves to -2`;
  `an existing service user is reused`; `setServicePassword` → `'set'` for success, `'manual'` for `ajaxDisabled`,
  HTTP 500, HTML answer, `status: 'error'`; `the password never appears in an error message`. Contract cases
  `create and delete a person`, `setPersonPassword answers status` (on a throwaway person; also a refused password,
  wizard spec 14.5, recorded in `ct-extension-info.md`).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: service user and its password with manual fallback (wizard spec W8)`

### Task E8: OAuth client [security-critical]

**Files:**
- Create: `extension/src/setup/provision/oauth-client.ts`
- Modify: `extension/src/ct/api.ts` (`createOAuthClient`, `deleteOAuthClient`), the fake, `contract-cases.ts`
- Test: `extension/src/setup/provision/oauth-client.test.ts`

**Interfaces:**
- Produces: `createBackendOAuthClient(ct, instanceOrigin): Promise<{id: number; identifier: string; secret: string}>` (the
  answer's `data` may be a list: take the single entry; anything else throws); `deleteBackendOAuthClient(ct, identifier)`;
  `grantLogin(ct, roleIds, clientId, catalog)` (U3 via `changesFor`).

- [ ] **Step 1: Write the failing tests:** redirect URI exactly `https://<instance>/ccm/ctpassstore/auth/callback`;
  `confidential: true`; `a list answer is unwrapped`; `an empty answer throws`; `the secret isn't part of any error`;
  contract case `create and delete an OAuth client`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: OAuth client for the backend`

### Task E9: Backend setup calls and the binding check [security-critical]

**Files:**
- Create: `extension/src/setup/provision/connect.ts`
- Modify: `extension/src/backend/api.ts` (`getSetup`, `postSetup`), `extension/src/backend/contract-cases.ts`,
  `extension/src/dev/fake-backend.ts`, `extension/src/backend/auth.ts` (login for an address passed in)
- Test: `extension/src/setup/provision/connect.test.ts`, `extension/src/backend/api.test.ts`, `extension/src/backend/auth.test.ts`

**Interfaces:**
- Produces:
  - `BackendApi.getSetup(): Promise<SetupPrecheck>`, `SetupPrecheck = {state: 'unconfigured'; version: string; tests: SelfTestResult['tests']}`.
  - `BackendApi.postSetup(body: {serviceLogin; servicePassword; oauthClientId; oauthClientSecret}): Promise<SetupDone>`,
    `SetupDone = {instanceUrl: string; oauthClientId: string; version: string; tests; cleanupToken: string}`.
    Both send no `Authorization` header and no credentials (`credentials: 'omit'`).
  - `precheck(baseUrl, extensionVersion): Promise<PrecheckOutcome>`, `PrecheckOutcome = {kind: 'ok'} | {kind:
    'certificate' | 'not-ctpassstore' | 'configured' | 'misconfigured' | 'version'; detail?: string} | {kind: 'tests';
    failed: string[]}`.
  - `bindingCheck(done: SetupDone, expected: {instanceOrigin; oauthClientId}): boolean` (exact string equality).
  - `Auth.configure({backendUrl, clientId})` is used by the wizard before `settings.backendUrl` exists; the callback
    route completes a login whose record names that address (extension spec 7.1).

- [ ] **Step 1: Write the failing tests:** each `PrecheckOutcome` from a fake answer (`409` → `configured`, `500
  misconfigured` → `misconfigured`, an HTML answer → `not-ctpassstore`, `1.3.0` against `1.2.x` → `version`, a failed
  test → `tests`); `postSetup sends no Authorization header`; `bindingCheck` false for a different `instanceUrl` or
  `oauthClientId`, also for a trailing `/`; the popup login completes for a passed-in address while `settings` has no
  `backendUrl`; backend contract cases for `GET`/`POST /v1/setup` against the fake and the PHP sandbox.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: backend setup calls and the binding check`

### Task E10: Setup planner

**Files:**
- Create: `extension/src/setup/plan.ts`, `extension/src/setup/session.ts`
- Test: `extension/src/setup/plan.test.ts`

**Interfaces:**
- Produces:
  - `type StepId = 'requirements' | 'backend' | 'categories' | 'key' | 'groups' | 'serviceUser' | 'oauth' |
    'connect' | 'binding' | 'done'`.
  - `nextStep(facts: SetupFacts, session: SetupSession): StepId`. `SetupFacts` = what ChurchTools has now (operator
    status, categories, `publicKey` present, `access` value, groups existing, service user existing, `settings`
    value). `SetupSession` = in-memory `{backendUrl?; created: CreatedObject[]; oauth?: {identifier; secret};
    password?: string; done?: SetupDone}`.
  - `mode: 'setup' | 'reconnect'`: reconnect starts at `backend` and skips `categories`, `key` and `groups`.
  - `CreatedObject = {type: 'category' | 'group' | 'person' | 'oauthClient' | 'rights'; name: string; id: number | string}`.
- Rules (wizard spec 5 rules 1–3, 6): without `session.oauth` or `session.password` the planner never returns
  `connect`; it returns `oauth` (the old client is noted for deletion).

- [ ] **Step 1: Write the failing tests:** `fresh instance starts at requirements`; `a non-operator stays at
  requirements`; `existing categories skip to key`; `an existing publicKey skips key`; `after reload with groups
  stored the next step is serviceUser`; `without the oauth secret in memory connect isn't reached`; `a stored group
  that is gone is created again`; `reconnect starts at backend and skips key and groups`; `binding failure never
  reaches done`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (pure functions only). **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: setup planner`

### Task E11: Setup pages 1–5 [security-critical]

**Files:**
- Create: `extension/src/setup/SetupView.vue`, `extension/src/setup/pages/RequirementsPage.vue`,
  `.../BackendPage.vue`, `.../CategoriesPage.vue`, `.../KeyPage.vue`, `.../GroupsPage.vue`
- Modify: `extension/src/router.ts` (`/settings/setup` → `SetupView`), `extension/src/App.vue` (`setup-needed` +
  operator → `SetupView`), `extension/src/i18n/de.ts`, `en.ts`
- Test: `extension/src/setup/SetupView.test.ts` (with `settings-harness.ts`)

**Interfaces:**
- Consumes: E3, E5, E6, E9, E10.
- Produces: `SetupView` with props none; the page for `nextStep(...)`; a "created objects" list in the footer.

- [ ] **Step 1: Write the failing view tests:** requirements names each missing right with its path; backend page
  shows one text per `PrecheckOutcome`; categories page creates and grants O1; key page offers both downloads, shows
  the password once, keeps „Weiter“ disabled until the checkbox, and skips with an existing key; groups page
  preselects the operator in admins and doesn't let them be removed; `409 on the second tab` leads to the binding
  check text; both languages render (switch the locale in the harness).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: setup wizard pages 1–5`

### Task E12: Setup pages 6–10 and reconnect [security-critical]

**Files:**
- Create: `extension/src/setup/pages/ServiceUserPage.vue`, `.../OAuthPage.vue`, `.../ConnectPage.vue`,
  `.../BindingPage.vue`, `.../DonePage.vue`
- Modify: `extension/src/setup/SetupView.vue` (reconnect mode when the state isn't `setup-needed`), i18n files
- Test: `extension/src/setup/SetupView.test.ts` (extend)

**Interfaces:**
- Consumes: E7, E8, E9, E10.

- [ ] **Step 1: Write the failing view tests:** service-user page asks for status, and for department/campus only
  when there are several; the manual password step shows password, copy button and person link when
  `setServicePassword` answers `'manual'`; connect writes `settings` without `backendUrl` and `access` with groups and
  `serviceUser` **before** `POST /v1/setup`; `422` lists the failed tests and retries with the same values; the cron URL
  is shown once and is gone after leaving the page; binding mismatch shows the "someone else" text and doesn't
  write `backendUrl`; done writes `backendUrl` last; `resumes after reload` (new OAuth client, new password);
  reconnect deletes the old OAuth client only after the binding check; no secret in `sessionStorage`,
  `localStorage` or `console` (spy on all three).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: setup wizard pages 6–10 and reconnect`

### Task E13: Overview cards, „Zugriff“ status and „Gruppe ändern“ [security-critical]

**Files:**
- Modify: `extension/src/views/settings/SettingsView.vue` („Einrichtung“ card for operators; „Sicherung“ stays a
  placeholder until part C), `extension/src/views/settings/AccessView.vue` (status dots from `checkRights`; „Gruppe
  ändern“ per extension spec 16.5 for operators, refusing to remove the operator from admins), i18n files
- Test: `extension/src/views/settings/SettingsView.test.ts`, `AccessView.test.ts`

**Interfaces:**
- Consumes: E3, E4, E5.

- [ ] **Step 1: Write the failing tests:** card visible for operators only; dots ok/warn/fail from findings; group
  change plan lists rights to add and remove; write order grant → `access` → revoke → delete; the operator can't
  remove themselves from admins; admins without edit rights see the page read-only.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm run check` — PASS.
- [ ] **Step 5: Commit** `Extension: setup card, rights status and group change`

### Task E14: Demo, browser test, contract run, docs and spec updates

**Files:**
- Modify: `extension/src/dev/services.ts` and `demo-data.ts` (scenario `setup-needed` as operator, `reconnect`),
  `extension/e2e/demo.ts`, create `extension/e2e/setup.spec.ts`; `extension/tests/contract/ct.contract.test.ts`
  (full setup run on throwaway objects, undone last-in first-out, without `POST /v1/setup` against a real host);
  `extension/docs/setup.md`, `extension/docs/user-guide.md`, create `backend/docs/operations.md` (wizard spec 12.8),
  `README.md` (link), and the spec edits of wizard spec 12.1, 12.3, 12.5, 12.7
- Test: the browser test and the contract run

- [ ] **Step 1: Write the failing browser test** `setup.spec.ts`: the demo runs the wizard from requirements to done
  (key download intercepted), German and English; a binding mismatch scenario stops before `backendUrl`.
- [ ] **Step 2: Run** `npm run test:browser -- e2e/setup.spec.ts` — FAIL. **Step 3: Implement** the demo scenarios.
- [ ] **Step 4: Run** the browser test — PASS; `npm run test:contract` — PASS.
- [ ] **Step 5: Write the docs:** `extension/docs/setup.md` (rights the operator grants themselves, then the wizard;
  backend upload right before it); `user-guide.md` (operator vs admin, „Einrichtung“); `operations.md` with the
  sections update, reconnect, migration (placeholder line "comes with part B"), server backup, moving the backend.
- [ ] **Step 6: Spec edits** as listed; mark done in `backend-plan.md` 5.1 what part A built.
- [ ] **Step 7: Run** `npm run check` and `composer check` — PASS.
- [ ] **Step 8: Commit** `Extension: setup demo, browser test, docs and spec updates (part A)`

### Task E15: Reconnect to a new backend address; leftover texts [security-critical]

*Added 2026-11-15 during execution (found by E14's browser test; controller ruling W25 in the ledger).*

**Files:**
- Modify: `extension/src/app/useAppState.ts` and/or `extension/src/app/app-state.ts` (state while the wizard runs),
  `extension/src/setup/SetupView.vue`, `extension/e2e/setup.spec.ts` (remove the `test.fixme`),
  `extension/src/i18n/de.ts`, `en.ts`, `backend/docs/operations.md` (re-check "Moving the backend")
- Test: `extension/src/setup/SetupView.test.ts`, `extension/src/app/app-state.test.ts`, the browser test

**Interfaces:** none new.

- [ ] **Step 1: Write the failing tests:** reconnect to a different backend address runs from step 2 to step 10
  without the app state switching (no `version-mismatch` or other state page replacing the wizard after the step-9
  login); the binding login for the new address doesn't replace the app's login state before step 10 writes
  `settings`; the `test.fixme` in `e2e/setup.spec.ts` becomes a normal test.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** the smallest fix (e.g. the app state ignores the wizard's
  binding login until step 10, or the wizard keeps rendering while it runs). **Step 4: Run** `npm run check` and the
  browser test — PASS.
- [ ] **Step 5: Leftover texts:** remove „sobald es ihn gibt“ and similar texts that say the setup assistant doesn't
  exist (`settings.noRepairBackend`, `noRepairVersion`, `settingsNote`, `setupNote`); the „Einrichtung“ card text
  matches what the page does (setup, reconnect); both languages.
- [ ] **Step 6: Guard 13.4.6:** a guard test that the rights table in `extension/docs/user-guide.md` matches
  `src/setup/rights.ts` (extension spec 13.4.6, wizard spec 13).
- [ ] **Step 7: Commit** `Extension: reconnect to a new backend address; leftover setup texts`

### Tasks E16–E19: findings of review point B, round 1

*Added 2026-11-15 from the security-reviewer (CHANGES_REQUIRED) and the final whole-branch review ("with fixes").*

#### Task E16: A stored service user is reused only when it is ours [security-critical]

Security IMPORTANT 1: a planted `access.serviceUser.personId` becomes a grant of S1–S4 and a password reset of any
person.
- [ ] Step 1 (red tests): a stored service user whose login isn't `ctpassstore-api` or `ctpassstore-api-N` is not
  reused automatically; the page shows its name and login and needs an explicit confirmation, and the default is
  "create a new one". A stored service user with `excess` rights is refused **before** any `applyPermissions` or
  `setPersonPassword`. No grant and no password reset happen on a refused or unconfirmed person.
- [ ] Step 2: implement in `src/setup/provision/service-user.ts` (`ensureServiceUser`, `grantServiceUser`: read
  effective rights first) and `src/setup/pages/ServiceUserPage.vue`; texts in de and en.
- [ ] Step 3: `npm run check`; commit.

#### Task E17: ChurchTools behaviours the provisioning relies on [security-critical]

Final review IMPORTANT 1 and minors.
- [ ] Contract case: a role holds right X with `[a]`; `bulk save [b]`; `domainPermissions` shows `[a, b]`. If
  ChurchTools replaces instead, build every save as "current ∪ new" from a fresh `domainPermissions` read (like
  `revokeChanges`) for `grantLogin`, group grants, O1 and the view-all grant, with unit tests.
- [ ] Mark every unmeasured rule in the fake (`fake-churchtools.ts`) as `ASSUMPTION (not measured)` or as measured
  with the date.
- [ ] Confirm the W24 revoke, `deleteGroup` and `oauthClientNumericId` contract cases really run (not `ctx.skip()`)
  and record it in the report.
- [ ] `contract-cases.ts` `setPersonPassword(987654321, …)`: use an ID that was just deleted (security M8).
- [ ] `npm run check`, the contract run; commit.

#### Task E18: Backend pinning, proxy, ranges and logging [security-critical]

Security M2–M4, final review IMPORTANT 4–5 and minors.
- [ ] Pinned calls set `RequestOptions::PROXY => ''` (and `CURLOPT_NOPROXY => '*'`); test.
- [ ] Tests that the production wiring pins: the `GuzzleServiceTokenFetcher` default constructor and the client
  factory of `Kernel::installer` build a client whose config has `CURLOPT_RESOLVE` with the checked IP, the progress
  cap and `decode_content` false; replace the hollow `testThePinIsPassedToTheDefaultClient`.
- [ ] `InstanceAddress::isPublic` adds `FILTER_FLAG_GLOBAL_RANGE` (CGNAT, NAT64, 6to4, `::/96` refused); tests.
- [ ] `SetupApiTest`: the no-secret log assertion reads a log that really exists (create `logs/`), and covers the
  wrong-password and TOTP paths.
- [ ] `FileInstaller::install` logs the success line right after `write()` (a later failure doesn't lose it).
- [ ] `SetupCorsMiddleware` docblock corrected.
- [ ] `composer check`; commit.

#### Task E19: After the setup: settings, texts and docs

Security M1, final review IMPORTANT 2–3 and minors.
- [ ] After step 10 writes a changed `backendUrl`, the app reloads its settings (or the page) before any other
  page can send a request; view test.
- [ ] Step 2 `409 configured`: the text names both causes (an earlier, interrupted run of this assistant, or
  someone else) and says what to do; `extension/docs/setup.md` says an interruption after „Verbinden“ needs
  `config/credentials.php` deleted.
- [ ] Done page after the `409` path: hint that the cron token wasn't shown (set `CLEANUP_TOKEN` by hand, backend
  docs).
- [ ] The fake backend answers normal routes in setup and misconfigured mode like the real one (no CORS → transport
  error), or the mapping is documented as demo-only.
- [ ] Steps 8–10 show the typed backend host prominently before anything is sent there (threat model #64's cheap
  mitigation).
- [ ] „Gruppe ändern“ shows the old group's member count next to the delete offer (security M6).
- [ ] Docs: `operations.md` "Moving" (the old server stops at step 6; delete `credentials.php` on the **new**
  server); user guide's O1 row includes the unrestricted `view custom category`; `extension/docs/setup.md:38` stale
  line; backend spec D6 says the CORS equality is what makes the binding login meaningful.
- [ ] `npm run check`; commit.

#### Task E20: OAuth client names are unique in ChurchTools [security-critical]

Found by E17's contract run (measured 2026-11-15): ChurchTools refuses `POST /oauthclients` with `400` when a
client with the same name exists, even with another redirect URI. The wizard always names the client `CtPassStore`,
so a reconnect (old client kept until after the binding check, W20) always fails on a real instance, and so does a
setup while any client of that name is left over.
- [x] Red tests: the fake refuses a duplicate client name like ChurchTools (measured); a reconnect with the old
  client still present creates the new one and finishes; a setup with a leftover `CtPassStore` client finishes.
- [x] Implement: the wizard names each client uniquely, e.g. `CtPassStore` plus the creation date and time
  (`CtPassStore 2026-11-15 10:42`), with a numeric suffix if that is taken too; the created-objects list and texts
  show the name; nothing ever deletes a client by name (only by the stored identifier).
- [x] `npm run check`, the contract run (the wizard's real create path); commit.

Not fixed, with reasons (final report): security M5 (no rate limit in setup mode — accepted under D6/#53), M7
(forge's Fortuna seeded from `getRandomValues` is sound), the E12 login race (closed by both reviewers: `bound()`
drops a late token), final-review minors 7–8 (duplicated group chooser and small helpers — a refactor across two
screens after review; deferred to part B, which reuses them).

### Review point B (end of the branch)

- [ ] Dispatch the `security-reviewer` (standard mode) on the full branch diff with `wizard-spec.md`, this plan and
  the backend plan. Turn CRITICAL and IMPORTANT findings into new tasks appended here; repeat until APPROVED (stop
  after 3 rounds and ask the maintainer).
- [ ] Run `/security-review` (or ask the maintainer to run it); treat its CRITICAL and IMPORTANT findings the same way.
- [ ] Final report: verdicts and rounds, open MINOR findings.
