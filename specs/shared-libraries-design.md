# Shared libraries: `ct-utils` and `ct-extension-utils` — Design

Status: approved by the maintainer 2026-11-16.
Threat model: [`docs/threat-model.md`](../docs/threat-model.md), section "Shared libraries (`ct-utils`,
`ct-extension-utils`)".

## 1. Intent

The maintainer is reworking ct-radius now. Its extension should be rebuilt on ct-pass-store's design system instead of
Vuetify, and both its extension and its Node server should use ct-pass-store's ChurchTools layer and KV store. While
doing that, ct-radius's needs shape these components. To that end, the code moves out of ct-pass-store into the two
shared repositories, which both projects then use as versioned dependencies.

This fulfills extension spec decision **E2** ("`src/ui/` moves to `ct-extension-utils` once a second extension uses
it") and resolves the `ExtensionData` TODO in `ct-utils`' README. TODO.md, section "Dependencies & Shared Code".

## 2. Goals, non-goals, anti-goals

**Goals**
- `lub90/ct-extension-utils` holds the design system now in `extension/src/ui/` (prefix renamed `cps` → `ceu`).
- `lub90/ct-utils` holds the ChurchTools layer (`src/ct/`), the generic KV store (`src/store/` minus
  `repository.ts`) and the in-memory ChurchTools fake, usable **in the browser (extensions) and in Node (ct-radius's
  server)**.
- Both libraries are versioned; a consumer updates only when the maintainer chooses to.
- Changes driven by ct-radius are generic and non-breaking (section 6).
- ct-pass-store's extension uses both libraries, with its behavior and its tests unchanged.
- The old Vuetify content of `ct-extension-utils` and the old `lib/`/`types/` content of `ct-utils` are removed.

**Non-goals**
- The ct-radius rework itself (its own design in that repository). ct-radius keeps its subtree copies until then;
  removing the content upstream doesn't touch them.
- A shared base for `ExtensionStore` (revisions, size limit, read states, conflicts). `store/repository.ts` stays in
  ct-pass-store; a generic base is designed when ct-radius's guests need it, with two real users.
- Publishing to an npm registry (approach C below); revisited only if other people's extensions use the libraries.
- New components or new ChurchTools calls. They come with the ct-radius rework.

**Anti-goals** (failure even if it works)
- ct-pass-store behaves differently after the move, or a test is lost or weakened on the way.
- A consumer gets a change it didn't choose (floating versions, a moved tag).
- The libraries know about ct-pass-store: no `cps`, no `EXTENSION_KEY`, no ct-pass-store schemas, no import of the
  app's config.
- The fake or demo code ends up in a production bundle.
- `ct-utils` depends on `ct-extension-utils` or the other way round.

## 3. Constraints

- Both repositories are separate GitHub repositories under `lub90`, already used by ct-radius as subtrees
  (`ct-radius/extension/src/ct-extension-utils/`, `ct-radius/extension/src/ct-utils/`, `ct-radius/typescript/src/ct-utils/`).
- ct-pass-store's extension: Vue 3, Vite, Vitest, Node ≥ 23.6, `@churchtools/churchtools-client` ^1.7.3, valibot.
- ct-radius's server (`typescript/`): ESM (`"type": "module"`), `module: nodenext`, built with `tsc`, today on
  `@churchtools/churchtools-client` ^1.5.2. It builds its own client with `Authorization: Login <token>` and a request
  timeout (`core/churchtoolsSetup.ts`). `tsc` doesn't compile TypeScript from `node_modules`, so a Node consumer
  needs compiled JavaScript plus `.d.ts`.
- ChurchTools' AJAX API is deprecated (`setPersonPassword` among the calls that will go away): REST `/api` only for new
  calls; existing AJAX calls stay until a replacement exists.
- ChurchTools is trusted (project decision).
- Both library repositories are public (confirmed by the maintainer 2026-11-16), so Git-tag installs need no tokens.
  Before the first push of new content, their existing history is run through the private-terms check.
- **Order:** the move starts after the wizard's parts B (migration) and C (backup and restore), which are built on
  `feature/backend-cleanup` (up to 23ab984). `ct-utils` 0.1.0 contains their ChurchTools calls too. The ct-pass-store
  part runs on `feature/shared-libraries`, branched from `feature/backend-cleanup` at that point (`main` doesn't have
  the extension rework yet).
- **Push and tags only after asking the maintainer:** every push to `lub90/ct-utils` or `lub90/ct-extension-utils`
  and every tag is a stop in the plan where the maintainer is asked first.

## 4. Approaches

| | How | Trade-off |
| --- | --- | --- |
| A | Git subtree in both repos (as ct-radius does today) | Nothing to add, but no version, no visible "breaking or not", fiddly push/pull, copies drift |
| **B (chosen)** | Dependency on a Git tag (`github:lub90/<repo>#vX.Y.Z`), semantic versions, CHANGELOG | Every repo pins a version (lockfile pins the commit), updates are a one-line choice, semver states breaking vs. non-breaking; no registry, no tokens. Shaping needs a local link, then a release |
| C | npm package on GitHub Packages | Like B plus registry auth in both CIs and a publish step; adds nothing for one maintainer |

The maintainer chose **B** on 2026-11-16: it is the only one that makes "non-breaking, update when I choose" visible
and checkable.

## 5. Decided by the maintainer

1. CSS prefix of the design system: **`ceu`** (root class `.ceu`, tokens `--ceu-*`, classes `ceu-*`), replacing `cps`.
2. The old Vuetify content of `ct-extension-utils` is removed.
3. ct-radius-driven changes must be **non-breaking and generic**; ct-pass-store updates only when the maintainer chooses.
4. `src/ct/` and the generic part of `src/store/` move to `ct-utils`; `store/repository.ts` and the `setup/*`-specific
   contract cases stay in ct-pass-store.
5. **The setup wizard's calls move too** (OAuth clients, `setPersonPassword`, creating and deleting persons, groups,
   categories, permissions): ct-radius will likely use them, and a fix (e.g. a REST replacement for
   `setPersonPassword`) then reaches both.
6. **`ct-utils` also serves ct-radius's Node server**: configurable instance address, login token and timeout.
7. **Wait for the wizard's parts B and C**, then move everything at once (section 3, "Order").
8. Both library repositories are public; pushes and tags there only after asking the maintainer.

## 6. Versioning and the non-breaking rule

- Semantic versions, starting at **`0.1.0`**. In `0.x` a minor bump (`0.2.0`) is breaking and a patch (`0.1.1`)
  isn't; this matches npm's caret range for `0.x`. `1.0.0` once ct-radius uses the libraries in production.
- **Non-breaking** means: no export removed or renamed; no required parameter, prop or event payload field added; no
  behavior change for existing inputs; for `ceu`, no class or token renamed or removed and no visual change to an
  existing component unless it is opt-in (a new prop, variant or class). New things are added beside the old ones.
- **Generic** means: no consumer name, no consumer-specific default, no consumer config import. Texts come from the
  caller (no i18n inside the libraries, as today).
- Releases: a tag `vX.Y.Z` on `main` after CI is green, with a CHANGELOG entry ("Added / Changed / Fixed / Removed",
  breaking changes marked). Tags are never moved or deleted.
- Consumers depend on an exact tag (`#v0.1.0`), never on a branch. `package-lock.json` records the commit.
- While shaping, ct-radius uses a local checkout (`npm link` or a Vite/TS path alias); a release is tagged before
  ct-radius's `package.json` points at it. Documented in each library's CONTRIBUTING.

## 7. `ct-utils`

### 7.1 Contents

| From ct-pass-store | Notes |
| --- | --- |
| `ct/client.ts` | `createClient(options)` (7.2) |
| `ct/errors.ts` | unchanged |
| `ct/types.ts` | plus the person type now imported from `ui/` (`PersonOption` → e.g. `CtPerson`, same shape) |
| `ct/api.ts` | `createCtApi(client, moduleKey)`: `moduleKey` becomes **required** (no `EXTENSION_KEY` default); all calls listed in `CtApi` move, wizard calls included (decision 5) |
| `store/kv.ts`, `memory-kv.ts`, `churchtools-kv.ts`, `kv-contract.ts` | `CategoryMissingError` moves from `model/errors.ts` to the library |
| `dev/fake-churchtools.ts` | to a separate entry `ct-utils/testing` (7.3); **note 2026-11-16:** the fake also has its own entry `ct-utils/fake` (no vitest, for dev and demo code) |
| generic part of `ct/contract-cases.ts` | to `ct-utils/testing`; the cases that exercise `setup/*` stay in ct-pass-store and are run by its own test file |

Their tests move with them (`api.test.ts`, `client.test.ts`, `fake.contract.test.ts`, `kv-contract.test.ts`, …).
No test is dropped; a test that needs ct-pass-store code stays in ct-pass-store.

### 7.2 Browser and Node

- `createClient({ baseUrl?, loginToken?, timeoutMs? })`.
  - Browser default (no `baseUrl`): `window.settings.base_url`, else the page origin, as today. `window` is only read
    when `baseUrl` is missing; in Node a missing `baseUrl` is an error, not a crash on `window`.
  - `loginToken` sets `Authorization: Login <token>` (ct-radius's server). Without it the session cookie is used (an
    extension). The library never logs, stores or returns the token.
  - `timeoutMs` sets the request timeout; default stays as today in the browser.
  - CSRF (`setLoadCSRFForAPI`) and `setNeedsAuthentication(true)` stay on for both.
- `@churchtools/churchtools-client` is a **peer dependency** (`>=1.7.1`, needed for `setLoadCSRFForAPI`), so each
  consumer has one client copy. ct-radius has to move up from ^1.5.2 (its rework).
- Built with `tsc` to ESM JavaScript plus `.d.ts` in `dist/`. The build runs in the package's `prepare` script, so a
  Git-tag install builds it; `dist/` isn't committed. `package.json` `exports`: `.` and `./testing`.
- No dependency on Vue or the DOM in `.` beyond the guarded `window` read.

### 7.3 Test helpers and the production bundle

- `ct-utils/testing` holds the fake ChurchTools and the contract cases. Nothing in `.` imports it. **Note 2026-11-16 (as built):** the fake also has its own entry `ct-utils/fake`, which needs no vitest, for dev and demo code; `./testing` exports the fake plus the contract helpers (`defineCtContract` and the helpers the app's own cases use).
- The fake carries a marker string in its code (like ct-pass-store's `DEMO_MARKER`), exported so consumers can check
  for it. ct-pass-store's `scripts/check-dist.js` fails a build that contains either marker. A test in ct-utils proves
  the marker survives minification, as `markers.test.ts` does today.
- ct-pass-store's demo mode (`src/dev/`) keeps using the fake, now from `ct-utils/testing`. It stays a dev-only
  import, as today.

### 7.4 CI

Lint, typecheck, tests (against the fake only; no instance secrets in the library repos), build, `npm audit
--audit-level=high`, and the same private-terms check as ct-pass-store (`scripts/check-private.mjs`, ported). Actions
pinned as in ct-pass-store. ct-pass-store's contract run keeps running the generic cases against the real test
instance, now imported from `ct-utils/testing`.

## 8. `ct-extension-utils` (`ceu`)

- Contents: everything in `extension/src/ui/` (components, `theme.css`, `icons.ts`, `useConfirm`, `text.ts`,
  `index.ts`), their tests and the guards (`ui-boundary`, `host-classes`, `motion-token`, `theme-rules`).
- Shipped as **source** (`.vue`, `.ts`, `.css`); the consumer's Vite compiles it. Peer dependencies: `vue`,
  `@mdi/js`. No build step in the library; CI runs `vue-tsc`, Vitest and the guards.
- `cps` → `ceu` everywhere (classes, tokens, root class). The extension spec section 9 rules stay as they are
  (`:where(…)`, no `@layer`, no `!important`, z-index, spacing, a11y).
- `ui-boundary` still allows only `vue` and `@mdi/js`; `ceu` must not import `ct-utils`. `PersonPicker` keeps its
  own structural option type; it stays compatible with `ct-utils`' person type by shape, not by import.
- CI as in 7.4, minus the build.

## 9. ct-pass-store after the move

- `extension/package.json` depends on `ct-utils#v0.1.0` and `ct-extension-utils#v0.1.0`.
- `src/ui/`, the moved files of `src/ct/` and `src/store/` and `dev/fake-churchtools.ts` are deleted; about 27 files
  change their imports. `store/repository.ts`, `model/*`, `setup/*` stay.
- Views and `App.vue` use `ceu` classes for what the design system provides (`ceu-link`, `ceu-form-actions`, buttons,
  the `.ceu` root). Classes that belong to ct-pass-store's own views (e.g. `cps-manage`) **keep `cps-`**, so no
  ct-pass-store names end up in the library's namespace. *(Builder's call, 2026-11-16.)*
- Guards that scan all of `src/` (`host-classes`, `motion-token`) must keep covering ct-pass-store's views. The library
  exports their checker functions (e.g. from `ct-extension-utils/guards`), and ct-pass-store keeps a thin test that
  runs them over its own `src/`. No check is lost. *(Builder's call.)*
- Behavior, texts, the production bundle (apart from class names) and the test count per behavior stay the same.
- Docs: extension spec (E2 done, section 9 points to the library), `docs/development.md` (how to work on a library
  locally), TODO.md (items done), CHANGELOG.
- The libraries' first releases happen before ct-pass-store switches; ct-pass-store never depends on an untagged
  commit.

## 10. Reviews across three repositories

*(Builder's call, 2026-11-16.)* The CLAUDE.md workflow applies per repository. Review point A and B reviewers get each
repository's diff on its own, plus the list of files moved from ct-pass-store. For moved files they also get the
diff against the original in ct-pass-store, so a move without changes is checked as a move, and every change made on
the way (removed defaults, `createClient` options, the `ceu` rename) is reviewed in full. Tasks in `ct-utils` touching
`client`, `api` or the login token are `[security-critical]`.

## 11. Left to the builder

- Order of work inside the plan, as long as each library is released before ct-pass-store switches to it and
  ct-pass-store's suite is green at every commit.
- The exact name of the person type in `ct-utils` and of the fake's marker.
- How the library tests are reorganised in their new home, as long as none is lost.
- How the generic contract cases are split from the `setup/*` ones.
- Whether `ct-utils` uses `tsc` alone or `tsc` plus a small bundling step, as long as the output is ESM JS + `.d.ts`
  and Node and Vite both consume it.
