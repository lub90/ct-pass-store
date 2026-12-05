# Backend code cleanup: design

## Intent

The backend carries test seams in its production entry points, a configuration key that only ever repeats another
one, a self-check that can't fail, a load test that mixes timing with behaviour checks in one long method, and comments that cite review IDs no
document defines. The maintainer wants it as lean and clear as the extension after its cleanup, with no change for
admins, users or ct-radius beyond what is listed here.

## Goals

1. **Entry points without test seams.** `Kernel::bootstrap` and `Kernel::runCleanup` take only what production
   needs, in a readable order: credentials path, cache folder, log file, tuning path (and for `runCleanup` the
   arguments). The test seams (ChurchTools client, output streams, clock, HTTP handler) move into one optional
   object, `KernelSeams`, as the last parameter. `public/index.php` and `bin/cleanup.php` pass no seams and no
   `null` placeholders.
   - The regex test on the entry scripts (`tests/Unit/Deploy/EntryScriptsTest.php`) is replaced by a behaviour
     test: running the real entry scripts with a `config/tuning.php` shows that its values apply.
   - A guard test makes sure no file outside `tests/` constructs `KernelSeams` (so a seam can't reach production).
     The threat-model row "A test-only seam reaches production" cites this guard instead of the regex test.
2. **`CORS` goes; the allowed origin is always the instance's own (maintainer decision, approach A).**
   - The backend allows exactly `BackendConfig::instanceOrigin()` (derived from `CT_API_URL`).
   - The `CORS` key in `credentials.php` is no longer read. A `CORS` key in an existing file is ignored; the
     self-test („Backend & Status“, `/v1/test`) reports it as a harmless leftover that can be deleted (informational,
     never a failure).
   - The setup installer (`FileInstaller`) stops writing `CORS`. The sandbox stops reading
     `CPS_SANDBOX_CORS_ORIGIN`; the extension's contract helper stops setting it.
   - The threat model's "keep the equality a tested invariant" becomes true by construction; its row says so and
     cites the test that the CORS middleware allows exactly the derived origin.
   - `credentials-example.php`, `backend/docs/configuration.md`, the backend spec (3.1 table, D6 and wherever CORS
     is described), `backend/docs/development.md` (sandbox interface) and the backend CHANGELOG are updated. The
     CHANGELOG notes that ct-radius may drop `CPS_SANDBOX_CORS_ORIGIN`.
3. **`OAuthConfigurationCheck` goes.** `BackendConfig::fromArray` already refuses exactly what it checks, so it can
   never fail in a running backend. The self-check list in spec 4.8 and its tests are updated; the self-test
   response loses that one check (the extension shows checks generically; verify that no extension code or text
   names it).
4. **The load suite is split into a behaviour check and a timing measurement (maintainer decision: the timing
   stays).** Today one 718-line test method (`tests/Load/LoadTest.php`) both measures and checks behaviour.
   - **Contract: the real cleanup.** A new opt-in Contract case checks the real cleanup (web cron, dry run then
     apply until complete, and CLI) against the ChurchTools test instance with a small data set: it removes
     exactly the entries of archived and deleted persons and leaves every other entry and the baseline untouched.
     It asserts; it measures nothing.
   - **Load: timing only.** `LoadTest` keeps the stages (50/200/500 entries), the measured operations (KV list,
     person lookup, reads, writes, cleanup duration), `Stats`, the results file and `composer test:load`. It no longer
     asserts what the cleanup removes (the Contract case owns that); it still stops on a failed request.
   - **Shared, not copied.** Setup both need (sandbox, creating/archiving/deleting test persons, baseline protection,
     teardown of exactly what a run created, the same-instance check, the opt-in) lives in shared helpers that both
     use. What only one of them needs stays with it. Helpers nobody uses any more go, with their unit tests.
   - The test is split into readable steps (no 700-line class); docs (`backend/docs/development.md`,
     `CONTRIBUTING.md`, backend spec 6.1/6.6, the test catalog, `phpunit.xml.dist`/`phpunit-example.xml` comments)
     and the threat-model rows that cite the load helpers are updated to the new names. No threat-model row is lost;
     rows move with the helper they describe.
5. **The tuning-example test checks content, not wording.** `TuningExampleTest` keeps what matters: the example
   returns `[]`, it names every key of `Tuning::RANGES` exactly once with its default and allowed range, and
   `config/tuning.php` is gitignored. The exact comment phrasing (en dash, "default X, allowed min–max") is no longer
   pinned; the check parses the numbers instead.
6. **`FileMachineClientUsage` stays as it is (maintainer decision).** Only two small fixes: `Kernel` builds one
   instance and shares it (today two), and `SettingsChangeLog` depends on the port `Application/Port/MachineClientUsage`
   (extended by `prune()` if needed) instead of the concrete class. The TODO item about its cost is removed.
7. **Review IDs in comments and test titles** (about 26 in `backend/src` and `backend/tests`: "Review Focus N",
   "I2/I3", "Security M1–M3", "security review M6/M7", "test review M13/M14", "controller ruling", "Point-B") are
   replaced by the rule they mean (backend spec section, decision D1–D9, Q-number, test-catalog case ID, threat-model
   row), or by plain words when no document defines it. Defined IDs stay. A guard test like the extension's
   `process-ids.test.ts` keeps them out of `backend/src` and `backend/tests`. The stale "merged-review fix M2" in
   `docs/specs/backend-test-catalog.md` is fixed too.
8. **Small leftovers.**
   - `PasswordPolicy::isValid` and `ServiceUserPersonsRight::isGrantedIn` have no production caller: remove them if
     their tests can use the production path instead; otherwise keep and say why.
   - The empty `phpstan-baseline.neon` and its include go.

## Non-goals

- Changing what `FileMachineClientUsage` records or logs.
- Any API change visible to the extension or ct-radius (paths, status codes, problem types, token rules).
- The other TODO items (CSRF tokens, the settings-cache clock jump, key rotation, …).
- The extension's app code. Its contract test helpers (`extension/tests/contract/backend-sandbox.ts`,
  `helpers.unit.test.ts`) may change where goal 2 needs it; that task runs the extension's checks too.

## Anti-goals

- Weaker security checks: the seam guard and the CORS test must be at least as strong as what they replace.
- Losing the only end-to-end check of the real cleanup against ChurchTools, or the timing measurement.
- A configuration change an admin has to make: existing `credentials.php` files keep working unchanged.

## Constraints

- Test-driven development; `composer check` (code style, PHPStan, unit and API tests) and `composer test:build`
  green after every task. The Contract suite runs only against the test instance (by hand).
- Documents describe the current state; history only in git; spec section, test-catalog case and accepted-risk
  numbers stay stable (a removed one stays as "(unused)"). New backend test cases go into the test catalog first.
- All code, comments, test titles, commit messages and docs in English.
- Security-critical parts (marked in the plan): the entry points and seams (trust boundary), CORS (trust boundary),
  the self-test response, the cleanup contract case (untrusted ChurchTools data drives deletes).

## Approaches (CORS)

- **A: always derive, drop the key (chosen).** One setting less to get wrong; the equality the threat model demands
  holds by construction. A second address (custom domain) can no longer be added by hand, which only a hand-edited
  file allowed anyway.
- **B: derive by default, keep `CORS` as an override.** Keeps a back door for special cases, at the cost of more
  code and tests, and keeps exactly the test-only use the maintainer wants gone.

## Left to the builder (my calls, open to correction)

- The name and shape of `KernelSeams` (a small final class with named, nullable properties).
- How the entry-script behaviour test observes tuning (e.g. a `tuning.php` with a short cleanup deadline or cache
  time whose effect is visible), as long as it runs the real scripts.
- Where exactly the self-test reports a leftover `CORS` key (a new informational check or an existing one).
- Whether the moved cleanup contract case reuses `BackendSandboxManager` as is.
- **Seams beyond the two entry points.** `Kernel::churchToolsClient`, `create`, `selfCheck`, `cleanupServices` and
  `installer` also take test-only parameters, and the threat-model row names `churchToolsClient()`'s handler. The
  seam guard must cover every seam that row names: either those parameters also come only from `KernelSeams`, or a
  guard proves that no file outside `tests/` (and outside `Kernel` itself, passing on what it got from `KernelSeams`)
  passes them. The builder picks the cheaper of the two; the guard must not be weaker than today's regex test.
- **Safety rails of both destructive runs.** The cleanup contract case and the load test each keep every rail the load
  suite has today: an explicit opt-in variable (`CPS_LOAD_TEST=1` stays for the load test; the contract case gets its
  own, e.g. `CPS_CLEANUP_CONTRACT=1`, through the same shared opt-in helper), the check that
  `config/credentials.php` and `phpunit.xml` point to the same test instance, the admin token and `admin_users.json`
  prerequisites, baseline protection and teardown of exactly what the run created. Without its opt-in a run is
  skipped before anything is read or sent. `composer test:contract` without the new variable behaves as today.
- Where the shared helpers live (e.g. `tests/Support/LiveInstance/`) and how the load test is cut into steps.
