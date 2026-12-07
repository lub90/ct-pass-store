# Development roadmap

Planned maintenance with a date attached: platform versions that reach their end of support, and checks that start as
advisory and become required. Open bugs and improvements without a date are in [`TODO.md`](../TODO.md). When an item
here is done, the decision moves into the spec it belongs to and the item is removed.

## PHP versions of the backend

The backend requires PHP 8.3 or newer (backend spec, decision D3 in
[`docs/specs/backend-spec.md`](specs/backend-spec.md#d3-php-83)). Supported and tested in CI
([`.github/workflows/backend.yml`](../.github/workflows/backend.yml)):

| PHP | Support by the PHP project | In CI |
| --- | --- | --- |
| 8.3 | Security fixes only, until 31 December 2027 | Required, the minimum version |
| 8.4 | Bug fixes until 31 December 2026, security fixes until 31 December 2028 | Required |
| 8.5 | Bug fixes until 31 December 2027, security fixes until 31 December 2029 | Required |
| 8.6 | Released November 2026 | Advisory: a failing run shows red but doesn't fail the workflow |

Dates from [php.net/supported-versions](https://www.php.net/supported-versions.php).

Every CI run, advisory or required, checks the locked packages against the PHP version that runs (step „Platform
requirements“, `composer check-platform-reqs --lock`; the install alone resolves against the minimum in
`config.platform` and wouldn't notice) and runs the tests, which fail on deprecations. PHPStan analyses for the range
in `phpVersion` of `backend/phpstan.dist.neon` (8.3 to 8.6).

Planned:

- **Make PHP 8.6 required** once its advisory run has been green for a few weeks. A red advisory job sends no failure
  mail (the workflow run still succeeds), so look at the job in the Actions tab, including the weekly scheduled runs,
  before promoting it. Then drop `advisory: true` from its matrix entry, add it to the tested versions in backend spec
  6.5 and 6.6, and add its job, then named `check (PHP 8.6)`, to the required status checks of the protected branches.
  The advisory job itself is never a required check.
- **Early 2027: decide on raising the minimum to PHP 8.4.** Check what the usual shared hosting offers. Raising it
  means `^8.4` in `backend/composer.json` (`require` and `config.platform`), the runtime check of the setup
  (`PhpRuntimeCheck`, catalog SU-09), the CI matrix, `phpVersion.min` in `backend/phpstan.dist.neon`, decision D3 and
  every document that names "PHP 8.3 or newer" (README, `docs/setup.md`, `backend/docs/configuration.md`, the
  development guides, `CONTRIBUTING.md`).
- **By 31 December 2027 at the latest: the minimum is 8.4**, because 8.3 gets no more security fixes after that date
  (decision D3: the minimum is raised when 8.3 reaches its end of life).
- **Each November, when a new PHP version comes out:** add it to the CI matrix as an advisory run (as with 8.6) and
  raise `phpVersion.max` in `backend/phpstan.dist.neon`. A new version can need dependency updates first: Slim 4.15
  did not declare support for PHP 8.6 (the platform step reports that), and `slim/psr7` 1.8.0 used a function that 8.6
  deprecates (the tests report that).
