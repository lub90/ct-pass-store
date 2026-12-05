# Extension on ct-utils v0.1.1: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The extension uses ct-utils v0.1.1, so a rejected ChurchTools request no longer carries the request body or
the CSRF token. A guard test in this repo proves it for the extension's real code paths.

**Architecture:** Pin bump plus a hand-edited lockfile. Then a leak guard: the real ct-utils client (`createClient` +
`createCtApi`) runs against a local HTTP server that fails the write in six ways. The guard checks every rendering of
the resulting error, its `cause` chain included.

**Tech Stack:** Vue 3 / TypeScript extension, Vitest (jsdom by default), npm lockfile v3, ct-utils from GitHub.

**Spec:** `docs/specs/ct-utils-0.1.1-design.md`

## Global Constraints

- `extension/package.json`: `"ct-utils": "github:lub90/ct-utils#v0.1.1"`.
- Lockfile entry `node_modules/ct-utils`: `"version": "0.1.1"`, `"resolved": "git+https://github.com/lub90/ct-utils.git#91454e75701307eaeb9b91da0a7a8dc170c029e5"`. Never `git+ssh`.
- `node_modules/@emnapi/core` and `node_modules/@emnapi/runtime` (2.0.0-beta.2, optional) must stay in the lockfile.
- Edit the lockfile by hand. No `npm install <pkg>`, no `npm audit fix`. After any npm run, re-check the two points above with `git diff extension/package-lock.json`.
- Verification commands, run from `extension/`: `npm ci`, `npx -y npm@11.19.1 ci --dry-run`, `npm run check`.
- Change only ct-pass-store, never ct-utils. Print or commit no values from `.private-terms`, test configurations or fixtures. No `--no-verify`. No push, no merge.
- Sentinels are invented: `SENTINEL-pw-Zq7!` (planted secret) and `SENTINEL-csrf-token-5f1c` (served by the test server as the CSRF token).

## Review Focus

- The timeout path (`hang`): from churchtools-client 1.7.4 on, the timeout error carries the original error as `cause`. The guard must use a short `timeoutMs` (300) and must check `cause` renderings. Covered in Task 1 by `renderings` plus `asText` from `storage-spy.ts`.
- The `RestoreError` wrapper: the secret sits one level down (`error.cause`). `util.inspect` with `depth: null` and `asText` both walk it. Covered in Task 1.
- An answered failure (401–500) must still map to the same typed errors (`CtForbiddenError`, `CtHttpError` with `status`), so the UI keeps deciding correctly. Covered in Task 1's "still tells what happened" test.
- Lockfile drift: npm silently rewriting `git+https` → `git+ssh` or dropping `@emnapi/*`. Covered by Task 1 step 6 and Task 2 step 3.
- `npm ci` on the CI runner's npm (11.19.1) differs from the local npm (11.6.2). Covered by Task 2's dry run.

---

### Task 1: Leak guard and ct-utils v0.1.1 [security-critical: tokens, secret handling] (point A)

**Files:**
- Create: `extension/src/guards/ct-server.ts` (test-only helper, like `src/views/settings/storage-spy.ts`)
- Create: `extension/src/guards/leak-sweep.test.ts`
- Modify: `extension/package.json:26`
- Modify: `extension/package-lock.json` (entry `node_modules/ct-utils`, around line 2234; root `packages[""].dependencies` entry)
- Modify: `docs/threat-model.md` (the row "A write that gets no answer …", Tests column: name `src/guards/leak-sweep.test.ts`)

**Interfaces:**
- Produces (`ct-server.ts`), adapted from ct-radius `extension/tests/helpers/ctServer.ts`:
  - `SENTINEL_CSRF`, `SENTINEL_PASSWORD` (values above)
  - `type Failure = '401' | '403' | '404' | '500' | 'drop' | 'hang'`
  - `startTestCt(failure: Failure): Promise<{ baseUrl: string; close(): Promise<void> }>` answers `GET /api/custommodules/ctpassstore` (`{ data: { id: 7, shorty: 'ctpassstore' } }`), `GET /api/custommodules/7/customdatacategories` (`settings` 11, `access` 12, `encryptionSettings` 13, `passwordStore` 14), `GET …/customdatacategories/{id}/customdatavalues` (`{ data: [] }`), `/api/csrftoken` (`{ data: SENTINEL_CSRF }`), and CORS preflights. Every other request fails as `failure` says.
  - `renderings(value: unknown): string[]` (ct-radius' set plus `asText(value)` from `../views/settings/storage-spy`)
  - `leaksIn(texts: string[], secrets: string[]): string[]` (as in ct-radius)
- Consumes: `executeRestore`, `RestoreError` (`src/backup/restore.ts`); `ExtensionStore.saveSettings(next, 0)` (`src/store/repository.ts`); `createFakeChurchTools` (`ct-utils/testing`); `createClient`, `createCtApi`, `ChurchToolsKv` (`ct-utils`); `EXTENSION_KEY` (`src/config.ts`).

- [ ] **Step 1: Write the failing guard** in `leak-sweep.test.ts`. Put `// @vitest-environment node` on the first line if jsdom's XHR can't reach the local server, otherwise keep jsdom with CORS headers as in ct-radius. Use real timers. Close servers in `afterEach`.

```ts
describe('a failed restore write', () => {
    for (const failure of FAILURES) {
        it(`never carries the password entry or the CSRF token (${failure})`, async () => {
            // ct: the fake from ct-utils/testing for everything (categories 11–14 exist, operator is super admin, as in
            // restore.test.ts `instance`), except `createValue`, which goes through the real client against startTestCt(failure):
            // { ...fake, createValue: real.createValue } with real = createCtApi(createClient({ baseUrl, timeoutMs: 300 }), EXTENSION_KEY)
            const e = await executeRestore(ct, context, OPERATOR, { writes: [{ category: 'passwordStore', deleteCount: 0,
                values: [{ personId: 1, secondaryPwd: SENTINEL_PASSWORD }] }] }, () => undefined, async () => true).then(() => undefined, (x: unknown) => x);
            expect(e).toBeInstanceOf(RestoreError);
            expect((e as RestoreError).reason).toBe('write');
            expect(leaksIn(renderings(e), [SENTINEL_PASSWORD, SENTINEL_CSRF])).toEqual([]);
        });
    }
});

describe('a failed settings save', () => {
    for (const failure of FAILURES) {
        it(`never carries the settings text or the CSRF token (${failure})`, async () => {
            // new ExtensionStore(new ChurchToolsKv(createCtApi(createClient({ baseUrl, timeoutMs: 300 }), EXTENSION_KEY), EXTENSION_KEY))
            // settings: a valid SettingsV2 (see SETTINGS in src/backup/collect.test.ts) with texts carrying SENTINEL_PASSWORD
            const e = await store.saveSettings(settings, 0).then(() => undefined, (x: unknown) => x);
            expect(e).toBeInstanceOf(Error);
            expect(leaksIn(renderings(e), [SENTINEL_PASSWORD, SENTINEL_CSRF])).toEqual([]);
        });
    }
});

describe('the scrubbed error still tells what happened', () => {
    it('keeps the type, message and code of a write without an answer', ...);
    // drop → cause (restore) / error (settings): name 'AxiosError', message 'Network Error', code 'ERR_NETWORK'; hang → code 'ERR_CANCELED'
    it('keeps the status of an answered failure', ...);
    // 403 → CtForbiddenError; 404 → status 404
});
```

If the `texts` schema rejects the sentinel's characters, plant it in a text value the schema accepts. The point is that it travels in the request body.

- [ ] **Step 2: Run the guard on v0.1.0 and verify it fails**

Run: `cd extension && npx vitest run src/guards/leak-sweep.test.ts`
Expected: FAIL for `drop` and `hang`, with leaks `SENTINEL-pw-Zq7!` and/or `SENTINEL-csrf-token-5f1c` / `CSRF-Token header`. The 401–500 cases and "still tells what happened" may already pass. If `drop`/`hang` pass on v0.1.0, the guard doesn't reach the leaking path. Stop and fix the guard, not the dependency.

- [ ] **Step 3: Pin v0.1.1** in `extension/package.json:26` (`#v0.1.0` → `#v0.1.1`). In `package-lock.json`, set `packages[""].dependencies["ct-utils"]` to the same spec, and in `node_modules/ct-utils` set `version` and `resolved` exactly as in Global Constraints. Check whether the v0.1.1 `package.json` (tag `v0.1.1` at lub90/ct-utils) changed `peerDependencies` or `dependencies`; if so, mirror that in the entry.

- [ ] **Step 4: Install from the lockfile**

Run: `cd extension && npm ci && grep -m1 '"version"' node_modules/ct-utils/package.json`
Expected: `"version": "0.1.1"`.

- [ ] **Step 5: Run the guard and verify it passes**

Run: `npx vitest run src/guards/leak-sweep.test.ts`
Expected: PASS, all cases.

- [ ] **Step 6: Lockfile check**

Run: `git diff --stat package-lock.json && grep -n 'git+ssh' package-lock.json; grep -c '"node_modules/@emnapi/\(core\|runtime\)"' package-lock.json`
Expected: only the ct-utils lines changed, no `git+ssh` match, count `2`.

- [ ] **Step 7: Name the guard in the threat model** row "A write that gets no answer …" (Tests column), then run `npm run check`. Expected: lint, typecheck, all tests and build pass.

- [ ] **Step 8: Commit**

```bash
git add extension/package.json extension/package-lock.json extension/src/guards docs/threat-model.md
git commit -m "Extension: ct-utils v0.1.1; leak guard for rejected ChurchTools writes"
```

### Task 2: cross-spawn 7.1.2 and CI install check

**Files:**
- Modify: `extension/package-lock.json` (entry `node_modules/cross-spawn`, around line 2190)

- [ ] **Step 1: Record the failing audit**

Run: `cd extension && npm audit --audit-level=high --json | node -e 'const a=JSON.parse(require("fs").readFileSync(0));console.log(Object.entries(a.vulnerabilities).filter(([,v])=>["high","critical"].includes(v.severity)).map(([k,v])=>k+" "+v.severity).join("\n"))'`
Expected: `cross-spawn critical` and `node-forge high`.

- [ ] **Step 2: Raise cross-spawn by hand** to `7.1.2`. Take `version`, `resolved` and `integrity` from `npm view cross-spawn@7.1.2 dist.tarball dist.integrity`, and `dependencies` from `npm view cross-spawn@7.1.2 dependencies`. If 7.1.2 needs other versions of `path-key`, `shebang-command` or `which` than the lockfile has, add or raise those entries the same way. Check that eslint's range for `cross-spawn` accepts 7.1.2.

- [ ] **Step 3: Verify install on both npm versions**

Run: `npm ci && npx -y npm@11.19.1 ci --dry-run && grep -n 'git+ssh' package-lock.json; grep -c '"node_modules/@emnapi/\(core\|runtime\)"' package-lock.json`
Expected: both installs succeed, no `git+ssh`, count `2`.

- [ ] **Step 4: Re-run the audit (Step 1)**
Expected: only `node-forge high`. That one is left to the follow-up branch.

- [ ] **Step 5: Full check** with `npm run check`. Expected: pass.

- [ ] **Step 6: Commit**

```bash
git add extension/package-lock.json
git commit -m "Extension: cross-spawn 7.1.2 (critical audit finding, dev dependency through eslint)"
```
