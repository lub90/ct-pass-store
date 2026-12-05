# Extension on ct-utils v0.1.1: design

## Intent

ct-utils v0.1.1 (lub90/ct-utils#2) fixes two leaks in `createClient`. A rejected request that got no answer (network
error, timeout) kept the request body (`config.data`) and the `CSRF-Token` header in its error. From
`@churchtools/churchtools-client` 1.7.4 on, a timeout error also carries the original error, login token included, as
`error.cause`. v0.1.1 strips the body, the headers `Authorization`, `CSRF-Token` and `Cookie`, and `request`, `cause`
and `event` from every rejected request. Status, response and message stay, so `mapCtError` is unchanged. It is a patch
release with no breaking change.

The extension is affected: `RestoreError` (`src/backup/restore.ts`) keeps the original write error as `cause`. A
dropped or hung restore write therefore carried the encrypted `passwordStore` values and the CSRF token, and every
rendering of the error showed them (`JSON.stringify`, `util.inspect`, `console.error(e)`).

## Goals

1. `extension/package.json` pins `"ct-utils": "github:lub90/ct-utils#v0.1.1"`.
2. In `extension/package-lock.json`, `node_modules/ct-utils` has `"version": "0.1.1"` and `"resolved":
   "git+https://github.com/lub90/ct-utils.git#91454e75701307eaeb9b91da0a7a8dc170c029e5"`. It must resolve over
   `git+https`, because CI runners and Docker have no SSH key.
3. The optional entries `node_modules/@emnapi/core` and `node_modules/@emnapi/runtime` (2.0.0-beta.2) stay in the
   lockfile. npm 11.19.1 on the CI runner needs them for `npm ci`.
4. `npm audit --audit-level=high` passes, except for `node-forge` (see Non-goals). `cross-spawn` (a dev dependency
   through eslint) goes from 7.0.6 to 7.1.2. `tar` is not in this lockfile.
5. A guard test runs the real extension code against a local HTTP server that drops or hangs the connection and
   fails with 401, 403, 404 and 500. It checks that no rendering of the error, its `cause` chain included, contains
   an invented secret or the CSRF token. The test is red on v0.1.0 and green on v0.1.1.

## Non-goals

- No change to ct-utils itself.
- `node-forge` (pinned 1.4.0, high findings in `npm audit`, fixed in 1.4.4). It is a cryptography library, so it gets
  its own branch and its own security review, right after this one. Until then this branch's CI stays red at the audit
  step, and only because of `node-forge`.
- No new handling of ct-utils errors in production code. The review found none that post-processes them or relies on
  `error.config`, `error.request` or `error.cause`. `storage-spy.ts` walks `cause`, but only tests use it. The own
  error classes with `this.cause` (`setup/group-change.ts`, `migrations/v0.0.0/rights-cleanup.ts`,
  `backup/restore.ts`) keep their causes.

## Constraints

- Edit the lockfile by hand rather than with `npm install` or `npm audit fix`. Those rewrite `git+https` to `git+ssh`
  and drop the `@emnapi` entries. After every npm run, check both again.
- Verify with `npm ci` and `npx -y npm@11.19.1 ci --dry-run`, then run typecheck, lint, tests and build.
- Print or commit no values from `.private-terms`, test configurations or fixtures. Don't bypass the pre-commit hook.
  Ask the owner before merge or push.

## Approaches

- **A (picked):** pin v0.1.1, edit the lockfile by hand, and add a guard test through the real restore path and a
  settings write. This proves the extension, not only the library, no longer leaks.
- **B:** only the pin and the lockfile. The library tests cover the fix. That is cheaper, but nothing in this repo
  would notice if a later change to ct-utils or `RestoreError` brought the leak back.
- **C:** scrub errors again in the extension (e.g. `RestoreError` keeps no `cause`). This duplicates the library fix,
  and the wizard and restore tests rely on `cause`.

The maintainer picked A, with node-forge as a separate, following branch.

## Left to the builder

- The guard test's place and helpers. The template is ct-radius' `extension/tests/guards/leakSweep.test.ts` with
  `tests/helpers/ctServer.ts`. Adapt the module key and categories to ct-pass-store, and widen `vitest.config.ts`'s
  `include` if the test lives outside `src/`.
- Which real paths it drives. At least `restoreBackup` writing a `passwordStore` value that carries a sentinel, plus
  one plain KV write (e.g. a settings save) for the CSRF token.
- The test environment (`node` or `jsdom`): whichever lets the real client reach the local server.
