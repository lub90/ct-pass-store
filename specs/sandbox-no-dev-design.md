# Contract sandbox without dev packages — design (short)

Date: 2026-11-22. Branch `feature/sandbox-no-dev` (own worktree, from `2cb5ae3` on `feature/backend-cleanup`).
Approved by the maintainer on 2026-11-21 (review of the sandbox against the current state of ct-radius).

## Intent

`vendor/autoload.php` includes the `autoload.files` of every installed package on every request, dev packages
included (today e.g. `phpstan/phpstan/bootstrap.php`, `phpunit/phpunit/src/Framework/Assert/Functions.php`,
`myclabs/deep-copy`). The sandbox needs a dev install, because its classes are autoloaded only through
`autoload-dev`. A compromised dev package therefore runs inside the sandbox process, and that process holds
`CPS_SANDBOX_CT_API_TOKEN`. The install advice in `backend/docs/testing.md` (install without the token in the
environment, or with `--no-plugins --no-scripts`) covers only the install. The proposed accepted risk in
`docs/threat-model.md` (row "New 2026-11-16 (feature/sandbox-in-backend, point B)") understates it.

Goal: the sandbox runs on a `composer install --no-dev`, so no dev package code needs to share a process with the token.

## Approaches

- **A (chosen): `router.php` registers its own autoloader** for `CtPassStore\Tests\Sandbox\` on `__DIR__`.
  It does this next to the existing `require …/vendor/autoload.php`. All sandbox classes use only production
  classes (checked by their `use` lines), so a `--no-dev` install is enough. With a dev install, composer's
  `autoload-dev` maps the same namespace to the same files, which is harmless. This is a few lines in test code, with
  no change to production code.
- B: the router refuses to start when dev packages are installed. Rejected because it would break the extension's
  harness, which runs from the developer's checkout with dev packages. It would also break ct-radius's current
  parity script.
- C: keep a dev install and only reword the risk. Rejected because the risk is avoidable at a cost of about five lines.

## Design

- `backend/tests/Sandbox/router.php` registers the autoloader. It must work both with a `--no-dev` vendor and with a
  dev vendor.
- `backend/docs/testing.md`, section "Contract sandbox (interface for ct-radius)":
  - The backend needs only `composer install --no-dev`. The advice becomes `composer install --no-dev --no-plugins
    --no-scripts` without the token in the environment.
  - State why: with dev packages, their code runs in the sandbox process that holds the token.
- The same section names the further parts of the backend that ct-radius uses. Renaming any of them breaks
  ct-radius, so mention such a change in `backend/CHANGELOG.md`:
  - `PHP_CLI_SERVER_WORKERS` in the sandbox environment is allowed.
  - ct-radius's parity run uses these classes from the exported backend: `RsaPasswordCipher`,
    `KvSettingsRepository`, `ExtensionData`, `KvSchema`, and the test helper
    `CtPassStore\Tests\Support\FakeChurchToolsClient`. It also uses `shared/password-policy-cases.json`.
  - The test helper is reached through `autoload-dev` only. With `--no-dev`, ct-radius's parity script has to load it
    itself. That is a note for ct-radius; nothing changes here.
- `backend/CHANGELOG.md`: the unreleased line "the backend needs its dev packages" becomes "`--no-dev` is enough
  (recommended)".
- `docs/threat-model.md`:
  - The proposed risk row is corrected to say that the code runs at runtime, not only at install time.
  - It is marked resolved for a `--no-dev` install.
  - A residual stays for callers that still install dev packages: today the extension's own harness and ct-radius's
    parity run. That residual falls under the dependency risk (#43).
  - *My call:* it stays "proposed" until the maintainer confirms it.

## Non-goals

No change to production code, to what the sandbox overrides, or to the variable list. No change in ct-radius from
this repo.

## Left to the builder

- How the test proves the red state. It has to be a router started on a backend whose autoloader is built with
  `--no-dev`, answering 404 when ready, where today it answers 500 or fatals.
- Constraints on that test:
  - no network;
  - the real `backend/vendor` is never modified;
  - it cleans up after itself;
  - its runtime stays reasonable for `composer test`.
- One option: a temp copy of `vendor/composer` and `vendor/autoload.php`, the package directories symlinked, then
  `composer dump-autoload --no-dev` in the copy. Before relying on that option, check that it writes only into the copy.
