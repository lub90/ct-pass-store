# CtPassStore

A ChurchTools extension (`extension/`, Vue 3 and TypeScript) and a PHP backend (`backend/`) that give every
ChurchTools user an encrypted secondary password for other IT systems.

## Project settings

- Issue tracker: GitHub issues
- Merge mode: pull request
- Pushing: only when the owner says so
- CI: GitHub Actions
- Review gates: security, test
- Security policy: SECURITY.md

## Project rules

The general rules come from the coding-rules plugin.

- [`CONTRIBUTING.md`](CONTRIBUTING.md) says which document answers which question and how to change them, and how to
  run the tests. Follow it.
- Unit tests and type check here mean `composer check` in `backend/` and `npm run check` in `extension/`.
- Tests against a real ChurchTools instance (contract, cleanup and load tests) run, like the browser tests, only when the
  owner says so.
- Releases are tagged per part, `backend-vX.Y.Z` and `extension-vX.Y.Z`, not with a plain version number.
- A ruleset on `main` and `develop` refuses direct pushes, so the plugin's local merges for releases and hotfixes don't
  work here:
  - Release: a pull request from `develop` to `main`, merged with a merge commit (never squash or rebase). Then tag that
    commit on `main` and push the tag.
  - Hotfix: branch `fix/` off `main` and open two pull requests from it, one to `main` and one to `develop`. Then tag the
    merge commit on `main` as for a release, when the owner says so.
