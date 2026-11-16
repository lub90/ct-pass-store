# Shared libraries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the extension's ChurchTools layer, generic KV store and fake into `lub90/ct-utils` (browser + Node), the
design system into `lub90/ct-extension-utils` (prefix `ceu`), and switch ct-pass-store to both via Git tags.

**Architecture:** Two libraries in their sibling checkouts (`../ct-utils`, `../ct-extension-utils`), each on a branch
`feature/v0.1.0`, built and tested on their own; a local integration dry run; then (after the maintainer pushes and
tags `v0.1.0`) ct-pass-store on `feature/shared-libraries` drops its copies and imports the tagged packages.

**Tech Stack:** TypeScript 6, Vue 3.5, Vite 8, Vitest 5, vue-tsc, ESLint 10, `@churchtools/churchtools-client`
≥ 1.7.1, valibot (ct-pass-store only), Node ≥ 23.6 (CI: Node 24).

**Spec:** [`specs/shared-libraries-design.md`](shared-libraries-design.md). Threat model: section "Shared libraries"
in [`docs/threat-model.md`](../docs/threat-model.md).

## Global Constraints

- **Pushes and tags in `lub90/ct-utils` and `lub90/ct-extension-utils` only after asking the maintainer** (stops marked
  **GATE**). Never push or tag on your own; never force-push.
- Never write into a library repo except on its branch `feature/v0.1.0`; ct-pass-store work on
  `feature/shared-libraries`.
- Libraries know no consumer: no `cps`, no `EXTENSION_KEY`, no `CtPassStore` string, no import of consumer code.
- `ct-utils` must not import `ct-extension-utils` and vice versa; `ct-extension-utils` imports only `vue` and `@mdi/js`.
- `ct-utils` `.` entry must not import `./testing`.
- No test is dropped or weakened in the move. Each moved test file keeps all its `it(...)` cases (count them before
  and after: `grep -c "it(" <file>`); a case may only change its imports and consumer names.
- Versions start at `0.1.0`; consumers pin `#v0.1.0` exactly. CHANGELOG format: Added / Changed / Fixed / Removed.
- CSS: design-system classes and tokens `ceu-*` / `--ceu-*`, root `.ceu`; ct-pass-store's own view classes keep `cps-`.
- English in code, comments and docs (ct-pass-store convention); UI texts stay where they are (callers pass them).
- Every commit in ct-pass-store passes `npm run check` in `extension/` and the pre-commit privacy check.
- **Maintainer decision 2026-11-16:** no test-reviewer / security-reviewer subagents for this plan (review points A
  and B skipped); Superpowers' own task reviews still run. The `[security-critical]` marks stay for the record.
- (Normally) CLAUDE.md workflow: tasks marked **[security-critical]** get review point A (test-reviewer + security-reviewer after
  Superpowers' reviews). Reviewers get the repo's diff plus, for moved files, the diff against the original in
  ct-pass-store (`git diff --no-index <old> <new>`), design section 10.

## Review Focus

1. **Node with no `window`:** `createClient()` without `baseUrl` in Node must throw a clear error, never a
   `ReferenceError` and never a default address → test in Task 2.
2. **Login token leaks:** a failed request (401, 403, 500, network error) made with `loginToken` must not carry the
   token in the thrown error's message, properties or `JSON.stringify` output → test in Task 2.
3. **Clean install:** a fresh `npm ci` (empty `node_modules`, no `dist/` in the library) must build `ct-utils` through
   `prepare` and ct-pass-store's `npm run check` must pass → verification step in Task 8 and Task 9.
4. **Two copies of a package:** a second copy of `ct-utils` or `@churchtools/churchtools-client` breaks `instanceof`
   (e.g. `CategoryMissingError`, `CtForbiddenError`) and CSRF setup → `npm ls` check in Task 9, plus an app test that
   an error thrown inside `ct-utils` is `instanceof` the class the app imports.
5. **Fake in the release bundle:** the fake from `ct-utils/testing` must make `check-dist.js` fail → test in Task 9.

---

## Phase 0: library repositories

### Task 0: Prepare the library checkouts

**Files:** none.

- [ ] **Step 1:** In `../ct-extension-utils`, local `main` is ahead 7 / behind 7 of `origin/main` (the same 7 commits
  with new hashes: the remote history was rewritten). Leave local `main` untouched; the work branch starts from
  `origin/main` (step 2). Mention it to the maintainer at the end.
- [ ] **Step 2:** In both repos: `git fetch && git switch -c feature/v0.1.0 origin/main`.
- [ ] **Step 3:** Privacy check of the existing history of both repos, with ct-pass-store's terms:
  from each repo run `node ../ct-pass-store/scripts/check-private.mjs --all` and
  `--range $(git rev-list --max-parents=0 HEAD)..HEAD`. Expected: exit 0, no output. A hit: stop and tell the
  maintainer (the history is public already).

---

## Phase 1: `ct-utils`

### Task 1: `ct-utils` package skeleton, CI and docs

**Files (in `../ct-utils`):**
- Delete: `lib/`, `types/`
- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`,
  `.gitignore` (`node_modules/`, `dist/`), `src/index.ts`, `src/testing/index.ts`, `tests/package.test.ts`,
  `scripts/check-private.mjs` (+ its test, copied), `.githooks/pre-commit`, `.github/workflows/ci.yml`, `README.md`,
  `CHANGELOG.md`, `CONTRIBUTING.md`, `LICENSE` (same as ct-pass-store's)

**Interfaces:**
- Produces: package `ct-utils@0.1.0`, `"type": "module"`, `exports`:
  `{ ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" }, "./testing": { "types": "./dist/testing/index.d.ts", "import": "./dist/testing/index.js" } }`,
  `files: ["dist"]`, scripts `prepare: "tsc -p tsconfig.build.json"`, `build` (same), `test`, `lint`, `typecheck`,
  `check`. `peerDependencies: { "@churchtools/churchtools-client": ">=1.7.1" }` (also in `devDependencies` at
  `^1.7.3`). `tsconfig.build.json`: `module`/`moduleResolution` `nodenext`, `declaration`, `outDir: dist`,
  `rootDir: src`, excludes `**/*.test.ts`; strictness flags as ct-pass-store's `extension/tsconfig.json`.

- [ ] **Step 1: Write the failing test** `tests/package.test.ts` (Vitest, `environment: 'node'`):
  - `it('the built entry loads in Node without a window')`: run `npm run build`, then `await import('../dist/index.js')`
    in a child `node` process (`execFileSync('node', ['-e', "import('./dist/index.js').then(m => console.log(Object.keys(m).length))"])`);
    expect exit 0.
  - `it('the main entry does not import the testing entry')`: read every `.ts` under `src/` except `src/testing/`;
    expect none to contain `testing`.
  - `it('nothing names a consumer')`: no file under `src/` contains `cps`, `CtPassStore`, `ctpassstore`, `EXTENSION_KEY`
    (case-insensitive for the first three).
- [ ] **Step 2:** `npx vitest run tests/package.test.ts` → FAIL (no build).
- [ ] **Step 3:** Create the skeleton; `src/index.ts` and `src/testing/index.ts` export nothing yet (`export {};`).
  Port `check-private.mjs`: same rules, terms from `$CT_PRIVATE_TERMS` or `../ct-pass-store/.private-terms`; the
  ct-pass-store-specific credential-file sources are dropped. CI (`ci.yml`): `permissions: contents: read`, actions
  pinned by SHA as in ct-pass-store's `extension.yml`, Node 24, `npm ci`, lint, typecheck, test, build,
  `npm audit --audit-level=high`, `node scripts/check-private.mjs --range <base>..<head>` (or `--all` without a base),
  gitleaks as in ct-pass-store.
  README: what the library is, the boundary rule (framework-free ChurchTools and KV code for browser and Node; Vue
  belongs in `ct-extension-utils`; neither depends on the other), install by tag, entries `.` and `./testing`.
  CONTRIBUTING: local work with `npm link` / `npm install ../ct-utils` (never committed), the non-breaking rule
  (design 6 verbatim), release steps (CHANGELOG, tag after green CI, ask the maintainer, tags never move).
  CHANGELOG: `## 0.1.0 (Unreleased)`.
- [ ] **Step 4:** `npm run check` → PASS.
- [ ] **Step 5: Commit** `ct-utils: package skeleton, CI, privacy check and docs; old lib removed`.

### Task 2: Client and errors **[security-critical]**

**Files (in `../ct-utils`):**
- Create: `src/client.ts`, `src/errors.ts`, `src/client.test.ts`, `src/errors.test.ts` (moved from
  `extension/src/ct/client.ts`, `errors.ts`, `client.test.ts`)
- Modify: `src/index.ts`

**Interfaces:**
- Produces:
  - `interface ClientOptions { baseUrl?: string; loginToken?: string; timeoutMs?: number }`
  - `createClient(options?: ClientOptions): ChurchToolsClient`
  - `instanceBaseUrl(): string` (browser only; unchanged behavior)
  - `retryAfterMs(response: { headers?: unknown }, now?: number): number` (unchanged)
  - `class MissingBaseUrlError extends Error` (name `'MissingBaseUrlError'`)
  - every class of `errors.ts` unchanged (`CtHttpError`, `CtForbiddenError`, `CtInvalidIdError`,
    `CtPasswordNotSetError`, `CtRateLimitedError`, `CtValidationError`, `NotAuthenticatedError`, `type CtFieldError`)

- [ ] **Step 1: Move the tests** `client.test.ts` unchanged except imports; count `it(` before and after (equal).
  Add, in a `describe('Node')` block with `// @vitest-environment node` in a separate file `src/client.node.test.ts`:
  - `it('without baseUrl outside a browser it throws MissingBaseUrlError')`: `expect(() => createClient()).toThrow(MissingBaseUrlError)`.
  - `it('loginToken sets Authorization: Login <token>')`: `createClient({ baseUrl: 'https://x.example', loginToken: 'tok' })`;
    expect `client.ax.defaults.headers.common.Authorization` to be `'Login tok'`.
  - `it('timeoutMs sets the request timeout')`: `createClient({ baseUrl: 'https://x.example', timeoutMs: 5000 })`; expect
    `client.ax.defaults.timeout` to be `5000`.
  - `it('CSRF and X-OnlyAuthenticated stay on with a login token')`: same assertions as the existing browser test,
    with `loginToken` set.
  - `it('an error from a request with a login token does not contain the token')`: stub the axios adapter to answer
    401, 403, 500 and a network error in turn; for each, catch the error from `client.get('/whoami')`, map it with
    `mapCtError` (Task 3 — in this task use the raw error) and expect
    `JSON.stringify(err, Object.getOwnPropertyNames(err))` and `String(err)` **not** to contain `'tok'`. If the raw
    client error does contain it, `createClient` must strip `config.headers.Authorization` from errors (an axios
    response interceptor) and the test pins that.
- [ ] **Step 2:** `npx vitest run src/client` → FAIL.
- [ ] **Step 3:** Implement. `window` is read only inside `instanceBaseUrl()` and only when `baseUrl` is missing; guard
  with `typeof window === 'undefined'` → `MissingBaseUrlError`. Token as ct-radius sets it
  (`client.ax.defaults.headers.common['Authorization'] = 'Login ' + token`); timeout via `client.setRequestTimeout`
  if it sets `ax.defaults.timeout`, else directly. Export all from `src/index.ts`.
- [ ] **Step 4:** `npm run check` → PASS.
- [ ] **Step 5: Commit** `ct-utils: client with base URL, login token and timeout for Node; errors`.

### Task 3: ChurchTools API **[security-critical]**

**Files (in `../ct-utils`):**
- Create: `src/api.ts`, `src/types.ts`, `src/api.test.ts` (moved from `extension/src/ct/`)
- Modify: `src/index.ts`

**Interfaces:**
- Consumes: Task 2's `createClient`, errors.
- Produces:
  - `createCtApi(client: ChurchToolsClient, moduleKey: string): CtApi` — both parameters **required**; an empty or
    whitespace `moduleKey` throws `TypeError`.
  - `interface CtApi` with every method it has in ct-pass-store at 9493db3 (after parts B and C, incl.
    `deleteCategory`, OAuth clients, `setPersonPassword`, persons, groups, permissions), signatures unchanged except
    `PersonOption` → `CtPerson`.
  - `interface CtPerson` — the exact shape of ct-pass-store's `PersonOption` (copy its fields from
    `extension/src/ui/PersonPicker.vue`).
  - `cmsUserIdTaken`, `mapCtError` and every type of `types.ts`, unchanged.

- [ ] **Step 1: Move** `api.test.ts`; replace `createCtApi(client)` calls by `createCtApi(client, 'testmodule')` and
  any `EXTENSION_KEY` by `'testmodule'`. `it(` count unchanged. Add:
  - `it('an empty module key throws TypeError')`: `expect(() => createCtApi(createClient({ baseUrl: 'https://x.example' }), ' ')).toThrow(TypeError)`.
- [ ] **Step 2:** `npx vitest run src/api` → FAIL.
- [ ] **Step 3:** Move `api.ts` and `types.ts`; remove the `@/config` and `@/ui` imports; add `CtPerson` to
  `types.ts`. Export from `src/index.ts`.
- [ ] **Step 4:** `npm run check` → PASS (the package test from Task 1 also proves no consumer names slipped in).
- [ ] **Step 5: Commit** `ct-utils: ChurchTools API (module key required, CtPerson)`.

### Task 4: Generic KV store **[security-critical]**

**Files (in `../ct-utils`):**
- Create: `src/kv/kv.ts`, `src/kv/memory-kv.ts`, `src/kv/churchtools-kv.ts`, `src/kv/errors.ts`
  (`CategoryMissingError`, moved from `extension/src/model/errors.ts`), `src/testing/kv-contract.ts`,
  `src/kv/memory-kv.contract.test.ts`
- Modify: `src/index.ts`, `src/testing/index.ts`

**Interfaces:**
- Consumes: `CtApi`, `CtCategory`, `CtValue`, `CtHttpError`.
- Produces: `interface KvBackend` (unchanged), `class MemoryKv`, `class ChurchToolsKv`, `class CategoryMissingError`
  (from `.`); `defineKvContract(name, make)` (from `./testing`).

- [ ] **Step 1:** Move the `MemoryKv` half of `extension/src/store/kv-contract.test.ts` to
  `src/kv/memory-kv.contract.test.ts` (the `ChurchToolsKv` half needs the fake and moves in Task 5).
- [ ] **Step 2:** `npx vitest run src/kv` → FAIL.
- [ ] **Step 3:** Move the files; imports only within the package.
- [ ] **Step 4:** `npm run check` → PASS.
- [ ] **Step 5: Commit** `ct-utils: generic KV store and its contract cases`.

### Task 5: Testing entry: fake ChurchTools, marker, contract cases

**Files (in `../ct-utils`):**
- Create: `src/testing/fake-churchtools.ts`, `src/testing/marker.ts`, `src/testing/ct-contract.ts`,
  `src/testing/fake-churchtools.test.ts`, `src/testing/fake.contract.test.ts`,
  `src/testing/churchtools-kv.contract.test.ts`, `src/testing/marker.test.ts`
- Modify: `src/testing/index.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces (from `ct-utils/testing`):
  - `FAKE_MARKER = '__CT_UTILS_FAKE__'`; every object the fake creates is tagged with it, as `tagDemo` does today.
  - `createFakeChurchTools(seed?: FakeCtSeed): …` and `type FakeCtSeed` — unchanged API.
  - `defineCtContract(name: string, make: () => Promise<CtContractSubject>): void` and `type CtContractSubject`, with
    the **generic** cases only. New required subject field `tempName: string` replaces the hard-coded first name
    `'CtPassStore'` of temporary persons.
  - The cases that import `@/setup/*` are **not** here: `'the group change’s revoke (W24…)'`, the `revokeChanges`
    part of `'status domain: …'`, `'bulk save adds to the OAuth clients …'`, `'create and delete an OAuth client'`,
    `'S1–S4 on a new person …'`. They stay in ct-pass-store (Task 9). Where a case mixes generic and setup steps,
    split it: the generic steps stay here under the same name, the setup steps move under the same name with
    `(app)` appended.

- [ ] **Step 1:** Move `fake-churchtools.test.ts`, `fake.contract.test.ts`, the `ChurchToolsKv` half of
  `kv-contract.test.ts`. Add `marker.test.ts`: port `extension/src/dev/markers.test.ts` (build a tiny entry importing
  `createFakeChurchTools` with Vite in production mode, minified; expect the output to contain `FAKE_MARKER`).
  Record the `it(` counts: moved generic cases + app cases (Task 9) = original count.
- [ ] **Step 2:** `npx vitest run src/testing` → FAIL.
- [ ] **Step 3:** Move and split. `contract-cases.ts` helpers that only setup cases use go with them.
- [ ] **Step 4:** `npm run check` → PASS.
- [ ] **Step 5:** CHANGELOG `0.1.0`: list the entries, `createClient` options, required `moduleKey`, `CtPerson`,
  `FAKE_MARKER`. **Commit** `ct-utils: testing entry with the fake ChurchTools, marker and contract cases`.

---

## Phase 2: `ct-extension-utils`

### Task 6: Design system moved, `cps` → `ceu`

**Files (in `../ct-extension-utils`):**
- Delete: `components/`, `composables/`, `styles/`, `types/`
- Create: `package.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.gitignore`, `src/**` (every file
  of `extension/src/ui/` except `guards/`), `scripts/check-private.mjs` (copy of Task 1's), `.githooks/pre-commit`,
  `.github/workflows/ci.yml`, `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `LICENSE`, `tests/package.test.ts`

**Interfaces:**
- Produces: package `ct-extension-utils@0.1.0`, source only: `exports`:
  `{ ".": "./src/index.ts", "./theme.css": "./src/theme.css", "./guards": "./src/guards/index.ts" }`, `files: ["src"]`,
  `peerDependencies: { "vue": "^3.5.0", "@mdi/js": "^7.4.0" }`. Same exports from `src/index.ts` as today, with
  `PersonOption` kept (structural, no import from `ct-utils`).

- [ ] **Step 1:** Move the component tests and `ui-boundary.test.ts`, `theme-rules.test.ts`; replace `cps` by `ceu` in
  their expectations. `tests/package.test.ts`: `it('nothing names a consumer')` (no `cps`, `CtPassStore`,
  `ctpassstore` under `src/`, case-insensitive; the word boundary rule: `cps` as a whole token or prefix `cps-`).
  Count `it(` per file before/after.
- [ ] **Step 2:** `npx vitest run` → FAIL.
- [ ] **Step 3:** Move the sources; rename `cps` → `ceu` (root class, `--cps-*` tokens, `cps-*` classes, comments).
  README with the boundary rule (mirror of Task 1's) and the consumer setup (Vite compiles the source; Vitest needs
  `server.deps.inline: ['ct-extension-utils']`). CONTRIBUTING and CI as in Task 1, without build and `prepare`; CI
  runs `vue-tsc --noEmit`.
- [ ] **Step 4:** `npm run check` → PASS.
- [ ] **Step 5: Commit** `ct-extension-utils: design system from ct-pass-store, prefix ceu; Vuetify content removed`.

### Task 7: Guards as exported checkers

**Files (in `../ct-extension-utils`):**
- Create: `src/guards/index.ts`, `src/guards/host-classes.ts`, `src/guards/motion.ts`, `src/guards/guards.test.ts`

**Interfaces:**
- Produces (from `ct-extension-utils/guards`, Node only, uses `node:fs`):
  - `HOST_UTILITIES: readonly string[]` (the list from `host-classes.test.ts`)
  - `hostClassViolations(dir: string): string[]` — `"<relative file>: <class>"` for every `.vue`/`.css` file under
    `dir` using a host utility as a class
  - `motionViolations(dir: string): string[]` — same rules as `motion-token.test.ts`
- `./guards` is not exported from `src/index.ts` (no `node:fs` in the browser entry).

- [ ] **Step 1:** `guards.test.ts`: the cases of `host-classes.test.ts` and `motion-token.test.ts`, now calling the
  functions on `src/` (the library's own components) and on a temp dir with one bad `.vue` file each (expect one
  violation each, naming file and class/property).
- [ ] **Step 2:** FAIL. **Step 3:** implement by extracting the logic. **Step 4:** `npm run check` → PASS.
- [ ] **Step 5:** CHANGELOG `0.1.0` lists components, `theme.css`, `guards`. **Commit**
  `ct-extension-utils: host-class and motion guards exported for consumers`.

---

## Phase 3: integration

### Task 8: Integration dry run — then **GATE** release

**Files:** none committed in ct-pass-store.

- [ ] **Step 1:** In a throwaway worktree of `feature/shared-libraries`, `npm install ../../ct-utils ../../ct-extension-utils`
  (local paths) and do Tasks 9 and 10 roughly, uncommitted, to find library gaps. Any gap: fix it in the library as
  a follow-up commit with a test (TDD), not in ct-pass-store.
- [ ] **Step 2:** Clean-install check: in each library, `rm -rf node_modules dist && npm ci && npm run check` → PASS.
- [ ] **Step 3:** Delete the throwaway worktree.
- [ ] **Step 4: GATE.** Ask the maintainer to approve: push `feature/v0.1.0` of both libraries, open PRs, merge to
  `main` after green CI, set the CHANGELOG date, tag `v0.1.0`. Do each push/tag only after the maintainer says yes.
  Then check: `git ls-remote --tags origin v0.1.0` in both.

---

## Phase 4: ct-pass-store

### Task 9: ct-pass-store uses `ct-utils` **[security-critical]**

**Files (in `ct-pass-store/extension`):**
- Modify: `package.json`, `package-lock.json` (`"ct-utils": "github:lub90/ct-utils#v0.1.0"`), every importer of
  `@/ct/*`, `@/store/kv`, `@/store/memory-kv`, `@/store/churchtools-kv`, `@/dev/fake-churchtools`,
  `CategoryMissingError`; every `createCtApi(...)` call (pass `EXTENSION_KEY`); `src/dev/*` (fake from
  `ct-utils/testing`); `scripts/check-dist.js` + `check-dist.test.js`; `src/model/errors.ts` (re-export
  `CategoryMissingError` only if that keeps imports simpler, otherwise drop); `src/ct/fake.contract.test.ts` →
  app part; `tests/contract/ct.contract.test.ts`; `vitest.config.ts`
- Create: `src/setup/ct-contract-cases.ts` (the app cases listed in Task 5), `src/ct-errors.test.ts`
- Delete: `src/ct/` (all), `src/store/kv.ts`, `memory-kv.ts`, `churchtools-kv.ts`, `kv-contract.ts`,
  `kv-contract.test.ts`, `src/dev/fake-churchtools.ts`, `fake-churchtools.test.ts`
- Keep: `src/store/repository.ts`, `new-value.ts` and their tests, `src/model/*`, `src/setup/*`

**Interfaces:**
- Consumes: Tasks 2–5 via `ct-utils` and `ct-utils/testing`.
- Produces: `defineAppCtContract(name: string, make: () => Promise<CtContractSubject>): void` in
  `src/setup/ct-contract-cases.ts`, run by the fake contract test and by `tests/contract/ct.contract.test.ts` next to
  `defineCtContract`.

- [ ] **Step 1: Failing tests:**
  - `check-dist.test.js`: `it('fails on the ct-utils fake marker')` — a dist file containing `__CT_UTILS_FAKE__` →
    failure `fake code (__CT_UTILS_FAKE__) in <file>`.
  - `src/ct-errors.test.ts`: `it('an error thrown inside ct-utils is instanceof the class the app imports')` — a
    `MemoryKv` read of a missing category rejects with an error that is `instanceof CategoryMissingError` imported
    from `ct-utils`; same for `CtForbiddenError` from the fake.
  - The app contract cases file with the cases moved out in Task 5 (count: generic + app = original).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Switch the imports, delete the moved files, extend `check-dist.js` to the second marker, pass
  `EXTENSION_KEY` and a `tempName` of `'CtPassStore'` in the contract subjects.
- [ ] **Step 4:** Verify:
  - `npm ls ct-utils @churchtools/churchtools-client` → one copy each.
  - `rm -rf node_modules && npm ci && npm run check` → PASS (clean install builds `ct-utils` via `prepare`).
  - `npm run test:contract` against the test instance → PASS (generic + app cases).
  - `npm run build` output contains neither marker (part of `check`).
- [ ] **Step 5: Commit** `Extension: ChurchTools layer, KV store and fake from ct-utils v0.1.0`.

### Task 10: ct-pass-store uses `ct-extension-utils`

**Files (in `ct-pass-store/extension`):**
- Modify: `package.json`, `package-lock.json` (`"ct-extension-utils": "github:lub90/ct-extension-utils#v0.1.0"`),
  every importer of `@/ui` (→ `ct-extension-utils`), `main.ts` (`import 'ct-extension-utils/theme.css'`), `App.vue`
  and views (design-system classes `cps-*` → `ceu-*`, root `.ceu`; own classes keep `cps-`), `e2e/**` selectors,
  `vitest.config.ts` (`server.deps.inline: ['ct-extension-utils']`), `scripts/check-dist.js` if it names `cps` tokens
- Create: `src/guards/design-system.test.ts`
- Delete: `src/ui/`

- [ ] **Step 1: Failing test** `src/guards/design-system.test.ts`:
  - `it('no view uses a host utility as a class')`: `expect(hostClassViolations(path.resolve('src'))).toEqual([])`.
  - `it('views use the motion token')`: `expect(motionViolations(path.resolve('src'))).toEqual([])`.
  - `it('no design-system class keeps the old prefix')`: no file under `src/` or `e2e/` uses a `cps-` class that
    `ct-extension-utils/theme.css` defines as `ceu-` (build the list from the library's `theme.css`).
- [ ] **Step 2:** FAIL. **Step 3:** switch, rename, delete `src/ui/`.
- [ ] **Step 4:** `npm run check` → PASS; `npm run test:browser` → PASS (layout unchanged at 375 px and desktop).
- [ ] **Step 5: Commit** `Extension: design system from ct-extension-utils v0.1.0 (prefix ceu)`.

### Task 11: Docs

**Files:** `specs/extension-spec.md` (E2: done, with date; section 9 points to the library), `extension/docs/development.md`
(working on a library locally; updating a library version: lockfile diff review), `TODO.md` (mark the subtree
cleanup in ct-pass-store done; remove the `ct-utils` / `ct-extension-utils` git remotes **after asking the
maintainer**), `extension/CHANGELOG.md`, `docs/threat-model.md` (section status "built"; scenarios point to the tests
of Tasks 2, 9, 10), `CONTRIBUTING.md` if it lists the folder layout.

- [ ] **Step 1:** Write the docs. **Step 2:** `node scripts/check-private.mjs --all` → exit 0.
- [ ] **Step 3: Commit** `Docs: shared libraries in use (E2 done), development and threat model`.

---

After Task 11: review point B (CLAUDE.md) per repository, then `/security-review`, then finishing the branch. The
maintainer decides on accepted risks #65 and #66 at the latest there.
