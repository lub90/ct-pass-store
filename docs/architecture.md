# CtPassStore – Architecture

How the parts of CtPassStore fit together, where the trust boundaries are, how the main flows run, and why it is built
this way. **What** each part does in detail is in the specs; this page explains the shape and the reasons.

- Backend: [`backend-spec.md`](specs/backend-spec.md) (its decisions D1–D9 are in section 8)
- Extension: [`extension-spec.md`](specs/extension-spec.md) (decisions E1–E15 in section 2)
- Setup, migration, backup and restore: [`wizard-spec.md`](specs/wizard-spec.md) (decisions W1–W13 in section 2)
- Versions of both parts: [`versioning.md`](specs/versioning.md)
- What can go wrong: [`threat-model.md`](threat-model.md)
- Measured ChurchTools behaviour: [`churchtools-platform.md`](reference/churchtools-platform.md)

## Overview

### Components

| Component | Where it runs | Job |
| --- | --- | --- |
| **Extension** (`extension/`, Vue 3) | In the ChurchTools page, as a custom module (`/ccm/ctpassstore/`), with the user's ChurchTools session | The UI: a person's own password, admins managing others, the settings, and the operator's wizards (setup, reconnect, migration, backup and restore). Reads `settings` and `access` from the KV store; never sees a stored password in plaintext. |
| **Backend** (`backend/`, PHP, Slim) | On ordinary shared PHP hosting | Encrypts secondary passwords with the public key and stores the ciphertext in the KV category `passwordStore`. Of the roles, only its service user writes it in normal operation; the operator also holds write rights on it (O1, wizard spec 3.2) for backup and restore. Hands ciphertexts to the person, to admins and to registered machine clients. |
| **ChurchTools** | The church's instance | Identity (OAuth server, `whoami`), rights, group memberships, and storage (the extension's KV categories). |
| **Machine clients** (e.g. ct-radius) | The church's own systems | Fetch ciphertexts through the backend and decrypt them with the private key, which only they and the operator (from the setup download) hold. |
| **Shared libraries** (`ct-utils`, `ct-extension-utils`) | Dependencies of the extension (and of ct-radius) | The ChurchTools layer, the generic KV store and its fake; the design system. |

Data lives in four KV categories of the module `ctpassstore`: `settings` (policy, `backendUrl`, `oauthClientId`,
texts), `access` (the role groups, the service user, the machine clients), `encryptionSettings` (the public key) and
`passwordStore` (one ciphertext per person). Who reads and writes each is extension spec 6.1 and the rights table in
extension spec 16.2 with wizard spec 3.2.

### Trust boundaries

1. **Browser ↔ backend.** The backend never accepts a ChurchTools credential from a user as authentication. (The `primaryPwd` of `PUT` and `DELETE` is only a confirmation: it is checked against ChurchTools and never stored or logged.) It issues its own 15-minute
   token after an OAuth login and trusts only that token (backend spec 4.3, 4.4). CORS answers only the ChurchTools
   instance of `CT_API_URL`, exactly. Every request is validated before anything happens (backend spec 4.1).
2. **Machine client ↔ backend.** A machine client signs a short-lived JWT per request with its own Ed25519 key; the
   backend knows only public keys, registered in `access` (backend spec 4.4a, D5).
3. **Backend ↔ ChurchTools.** The backend talks to ChurchTools as its service user, with TLS verification and without
   following redirects (backend spec 5.6). ChurchTools itself is trusted: the backend takes its answers about
   identity, rights and persons as true, and checks only their shape.
4. **KV store ↔ both parts.** `settings` and `access` are configuration that people with ChurchTools rights can
   write. Both parts read them tolerantly and validate them; the backend fails closed (no admins, no machine clients)
   when `access` is missing or broken (backend spec 3.2). Whoever can write `settings` or `access`, or grant that
   right, is as trusted as a ChurchTools administrator (E15, W1, W2); normally that is only the operator.
5. **Web space ↔ other users of the same host.** `config/credentials.php` holds the secrets; the cache and the
   security stores are signed with a key derived from `JWT_SECRET`, so a file planted by another user of the host is
   not trusted (backend spec 6.1).
6. **The private key** never reaches ChurchTools or the backend. The setup generates it in the operator's browser and
   offers it once as a download (wizard spec 5, step 4); the operator keeps that copy offline, and the machine clients
   are given it. Neither ChurchTools nor the backend can decrypt a stored password.

## Key flows

### Login (user)

1. The extension reads `settings` (`backendUrl`, `oauthClientId`) and starts the OAuth authorization code flow with
   PKCE against the ChurchTools instance (`scope=api`, redirect URI `…/ccm/ctpassstore/auth/callback`).
2. ChurchTools redirects back with a code; the extension sends code, verifier and redirect URI to
   `POST /v1/auth/token`.
3. The backend exchanges the code with its client secret, checks the ChurchTools token (`aud`, `scopes`, `sub` against
   `whoami`), the extension's `view` right and, with the user's token, the membership in the admin group. It
   discards the ChurchTools tokens and answers with its own token, `admin` and its `version` (backend spec 4.4).
4. The extension keeps the token in `sessionStorage` and renews it before it expires, in a popup inside a click
   handler, so nothing typed is lost (extension spec 7.2). No hidden iframe is used for the renewal; the popup keeps
   `window.opener` and hands the code back (`churchtools-platform.md` section 4).

### Set a password

1. „Mein Passwort“ (or „Passwörter verwalten“ for an admin) sends `PUT /v1/entries/{id}` with the caller's ChurchTools
   password if the policy requires it, and a chosen password if custom passwords are allowed.
2. The backend authorizes (own entry, or admin), checks the primary password with `POST /api/login` (rate-limited per
   caller), checks that another person still exists, generates or validates the password, encrypts it with the public
   key and writes it as the service user (backend spec 4.6, 5.1–5.3).
3. A generated password is returned once, only after the write succeeded; the extension shows it until „Fertig“.

### Machine read (e.g. a RADIUS login)

1. The machine client signs a JWT (`kid` = its id, `aud` = `backendUrl`, lifetime ≤ 300 s, unique `jti`) and calls
   `GET /v1/entries/{id}`.
2. The backend verifies the signature against the client's public keys from the cached `access`, rejects a replayed
   `jti`, checks `entries:read`, checks that the person exists and isn't archived (cached for at most 10 minutes),
   lists `passwordStore` and returns the ciphertext (backend spec 4.4a, 4.5).
3. The client decrypts it with its private key. `entry-not-found` and `person-not-found` both mean „reject the
   login“; any other answer is an error.

### Setup

1. The operator (a ChurchTools super admin) uploads the backend by SFTP (or FTPS) and runs the extension's setup wizard
   right away.
2. The wizard checks the backend (`GET /v1/setup`), creates the categories, the key pair, the groups, the service user
   and the OAuth client in ChurchTools, and grants exactly the rights of the rights table (wizard spec 5).
3. `POST /v1/setup` sends the service user's login and a random password and the OAuth client's ID and secret. The
   backend takes the instance from the `Origin` header, logs in as the service user from the server, checks
   everything against ChurchTools and writes `config/credentials.php` (backend spec 4.10).
4. The wizard checks that the backend is bound to this instance and this client (the answer's values and one OAuth
   login of the operator), and only then writes `backendUrl`, which makes the installation „set up“ (E6, D6).

## Decisions

The decisions recorded in the specs (D1–D9, E1–E15, W1–W13) are not repeated here. The ones below shape more than one
section of a spec, or are about how the project is built and tested.

### Why there is a backend at all

**Decision:** a small backend holds the only credential that writes `passwordStore` in normal operation (the
service user's) and does the encryption. Besides it, only the operator holds write rights there (O1), for backup and
restore.

**Reason:** the ChurchTools KV store grants rights per category. Anyone who may write `passwordStore` may overwrite
every person's entry, and there are no per-entry rights, no reads by key and no filter. Only a separate account
(the service user) behind an API with its own authorization can let every person set exactly their own entry.

**Kept lean on purpose:** ChurchTools is reworking its KV store. If it gains per-entry ownership, reads by key and
read access for a dedicated account, the extension could encrypt in the browser and write directly, and machine
clients could read directly; the backend would no longer be needed (backend spec 9). Features that would deepen the
backend (person and group lookups for ct-radius, an APCu cache) are deferred for that reason.

### Encryption with a public key only

**Decision:** RSA (at least 4096 bits) with OAEP and SHA-256. The backend and ChurchTools hold only the public key; the private key
is held by the machine clients and, as an offline copy from the setup, by the operator (backend spec 5.2, wizard spec
5 step 4).

**Reason:** a compromised ChurchTools or backend reveals only ciphertexts of the data at rest. A compromised running backend also sees the passwords set and the primary passwords checked during the compromise, and a compromised ChurchTools can replace the extension (threat model #3, #42). The character set of passwords and the
encryption parameters are a contract with ct-radius (backend spec 5.1, 5.2).

### Backend layers and errors

**Decision:** the backend has the layers `Domain` (value objects, policies), `Application` (use cases, ports, token
rules), `Infrastructure` (ChurchTools, KV repositories, crypto, files, clock), `Http` (controllers, middleware,
problem details), `Config` and `Cli`. Dependencies point inwards: `Domain` knows only itself, `Application` knows
`Domain` and its own ports, `Infrastructure` and `Http` don't know each other, `Cli` uses only `Domain` and
`Application`. `src/Kernel.php` is the only place that wires everything (the composition root).
`tests/Unit/Security/ArchitectureTest.php` enforces the direction.

- Errors are exceptions with a `Reason` (an enum). `Http/Problem/ProblemMapping` maps every reason to exactly one
  problem type with an exhaustive `match`, so the HTTP layer never knows ChurchTools exception classes, and a new
  reason can't be forgotten (`ProblemTypeTest` also keeps `backend/docs/problems.md` in step).
- The token rules (required claims, lifetimes, leeway, order of checks) live in `Application`; only signing and
  verifying with firebase/php-jwt is in `Infrastructure` (`TokenCodec`).
- `SettingsParser` and `AccessParser` turn decoded JSON into domain objects plus findings; loading and caching is
  `KvSettingsRepository`.
- The self-check runs on application ports, so `Http` needs nothing from `Infrastructure`.
- `Kernel` builds one `FileMachineClientUsage` and hands it to `AuthMiddleware` (which records machine-client
  requests) and `SettingsChangeLog` (which drops clients no longer configured); both use it only through the port
  `Application/Port/MachineClientUsage`.
- The entry points `Kernel::bootstrap` and `Kernel::runCleanup` take only what production needs (the credentials
  path, cache folder, log file, tuning path, and for the cleanup its arguments). Their test-only inputs (a
  replacement ChurchTools client, a Guzzle handler, a clock, output streams) come only through one optional last
  parameter, `KernelSeams`, which only code under `backend/tests/` constructs. `KernelSeamsGuardTest` enforces this with
  a token scan of every other PHP file (so comments, strings and spacing neither hide nor fake a hit), checks that
  `public/index.php` and `bin/cleanup.php` pass no seams, and that production code passes none of the other test-only
  parameters of `Kernel`'s internal factory methods (threat model, "A test-only seam reaches production").

**Rejected:** folders per feature area (over-engineering for a backend of this size); a dependency-injection
container and service base classes (the wiring is small enough to read in one file).

### Gone persons: read check, cleanup and its triggers

**Decision:** a deleted or archived person's password stops working through a read check on `GET` and `PUT` (a
positive cache of 10 minutes; „gone“ is never cached), and a cleanup deletes their entries. The cleanup runs from
server cron (`bin/cleanup.php`) or from a web-cron service (`POST /v1/cleanup` with its own token), is a dry run unless
told to apply, and only a single lookup that ChurchTools answers clearly can make a person gone (backend spec 4.5,
4.6, 4.11, 4.12, 5.8, D7, D8).

**Reasons:**

- The read check closes the gap at once, however often the cleanup runs; the positive cache keeps RADIUS logins from
  costing a ChurchTools call each.
- Most hosts of the target audience have no server cron, but a web-cron service can send a `POST` with a header.
- A dry run by default means a wrong cron line or a manual test can't delete anything.
- A web run has a time budget instead of fixed batch sizes: a typical run is far below it, and the budget protects
  large installations from PHP's and the cron service's time limits. The next run continues where it stopped.
- The cleanup uses the uncached directory, so it never acts on a cached answer.

**Rejected:**

- **A cap on how many entries one run deletes.** ChurchTools is trusted, an entry is deleted only after ChurchTools
  answered „not found“ or „archived“ for that one person, and a fixed cap would block a legitimate bulk cleanup by the
  church office. The residual risk is accepted risk #51 in the threat model; an optional waiting period is in
  `TODO.md`.
- A separate admin token for the cleanup (a much more powerful credential on the server), and deleting only on `404`
  (an archived person's password would keep working).

### Tuning file with locked security values

**Decision:** an optional `config/tuning.php` overrides six timing values within fixed ranges; a value that backs a
promise of the spec can move only in the stricter direction. Every other limit is a constant in its class (backend
spec 3.1).

**Reasons:** an installation can adjust timeouts and cache times without patching code, but can't loosen a security
promise by accident (for example „a removed machine client stops working within 5 minutes“). A typo stops the
backend instead of being ignored. The locked values stay in their classes, because injecting a dozen values that never
change would add wiring to the domain and application layers for nothing. Setup mode ignores the file, so a broken
tuning file never blocks the setup.

**Rejected:** tuning keys in `credentials.php` (mixes secrets with values an operator may share); every value
overridable with stricter-only checks (much more surface and tests, and „stricter“ can still hurt, e.g. an aggressive
lockout).

### The backend is built from the commit

**Decision:** `bin/build.sh` builds the upload folder from a fixed list of tracked paths of git `HEAD` (`git archive`),
installs `vendor/` with `--no-dev`, and fails on symbolic links or dev tools in `vendor/`. Uncommitted changes give a
warning, not a refusal (backend spec 6.5, 6.6).

**Reasons:** untracked, ignored or uncommitted files can't reach a build, so no later scan has to catch them, and
every build is exactly one commit, which also gives an unambiguous version (`x.y.z` or `x.y.z+sha`). A list of what
ships (not exclusions in `.gitattributes`) means a new file never ships by accident. There is no content scan of the
built folder: gitleaks and `scripts/check-private.mjs` scan the tracked content (accepted risk #73).

**Rejected:** copying the tracked files of the working folder (`git ls-files`; uncommitted edits would still ship),
and copying the working folder with a stronger check afterwards (the check would grow with every new kind of stray
file).

### The contract sandbox lives in the backend's tests

**Decision:** the backend sandbox that the extension's contract tests and ct-radius's contract tests start is test
code in `backend/tests/Sandbox/`. Its router starts the backend through `Kernel::bootstrap()`, as `public/index.php`
does, with the ChurchTools client wrapped so that the sandbox's settings, admin group and machine clients replace the
instance's values in what the backend reads. Its entry point and variables are an interface used by ct-radius
(`backend/docs/development.md`, „Contract sandbox (interface for ct-radius)“).

**Reasons and rejected alternatives:**

- **No test seam in production code:** a decorator hook in `bootstrap()` would avoid the one line the router copies,
  but put test code into the release. `ProductionCodeStaysCleanTest` keeps `src/`, `public/`, `bin/` and `config/`
  free of the sandbox's namespace and variables.
- **The backend's parser is the only judge** of machine-client entries: the sandbox only checks that its variable is a
  JSON list. A second validator in the sandbox could drift from `AccessParser`; registering a temporary client on the
  test instance would write keys there.
- **It runs on `composer install --no-dev`:** the router registers its own autoloader for the sandbox namespace, so no
  dev package's code shares the process that holds the service user's token. Refusing to start with dev packages was
  rejected, because the extension's harness runs from a developer checkout.

### Shared libraries by Git tag

**Decision:** the ChurchTools layer, the generic KV store and the fake ChurchTools are in `ct-utils` (browser and
Node); the design system is in `ct-extension-utils` (CSS prefix `ceu`). The extension depends on exact Git tags
(`#vX.Y.Z`) of both.

**Reasons:** a second project (ct-radius) uses the same pieces, and its needs shape them. Semantic versions make
„non-breaking, update when the maintainer chooses“ visible: in `0.x` a minor step is breaking, a patch isn't, and a
consumer never gets a change it didn't pin. Release tags are never moved.

- The libraries know no consumer: no `cps`, no extension key, no ct-pass-store schemas. `ct-utils` and
  `ct-extension-utils` don't import each other. Views that belong to ct-pass-store keep the `cps-` prefix.
- The setup helpers that know no consumer are in `ct-utils` too: waiting out the rights cache (`withRightsRetry`),
  bulk grants (`applyAllPermissions`), creating or checking a group (`ensureGroup`). The rights table, the rights
  check and the group change stay here: they differ from ct-radius'.
- `store/repository.ts` (revisions, size limit, conflicts) stays in ct-pass-store. `ct-utils` has a smaller
  `RevisionedValue`, which ct-radius uses.
- The fake carries a marker, and `scripts/check-dist.js` refuses a build that contains it.

**Rejected:** Git subtrees (no version, copies drift); an npm registry (registry tokens in every CI and a publish
step, for one maintainer).

### Wizard steps shared by setup and migration

**Decision:** the steps that setup and migration have in common (requirements, backend, categories, key, groups,
service user, OAuth client, connect, binding) are components in `src/wizard/steps/`, used by both views (extension
spec 12). A step has no branch for the migration. Where the migration needs more, the step offers a neutral extension
point that the migration fills: the slot `guide` of the backend step, the props `texts` and `finish` and the slot
`note` of the categories step, the props `prefillAdmins` and `adminsNote` of the groups step, the prop `reuseOnlyOwn`
of the service-user step and the prop `prepare` of the connect step (wizard spec 10).

**Reason:** they carry the security logic of the setup (the binding check, the rule for reusing a stored service user,
the write order). Copying them into the migration would duplicate that logic. Extension points instead of branches
keep the steps free of the migration, so deleting it changes no shared step.

### One folder per migration, enforced hooks

**Decision:** everything that exists only for a migration lives in one folder, named by the version it starts from
(`extension/src/migrations/v0.0.0/` for the old installation). Outside it, a fixed list of hook files imports from
the folder, each such line marked `migration v0.0.0 hook`; a guard test enforces the list and the marks (wizard spec
7, „Folder, hooks and deletion“). The core keeps what guards against old data (`isOutdatedLayout`, `RETIRED_KEYS`)
and falls back to a fixed notice and a refused old backup file when the folder is gone.

**Reason:** the migration is needed only for a transition period. Deleting it should mean deleting one folder and the
lines `git grep` lists, not following a list of places that drifts. A later migration gets its own folder and is
deleted on its own.

**Rejected:** a registration interface (the migration registers itself with a startup check, old backups, texts and
demo, and the core knows only the interface). For a single migration it adds an abstraction, makes the code harder
to follow and leaves an empty shell after the deletion. It is worth it only once several migrations live at the same
time.

### Reads list the whole `passwordStore`

**Decision:** every read and write lists the whole `passwordStore` category and filters it in PHP; the values are never
cached (backend spec 5.3, 6.1).

**Reason:** the KV store has no read of a single value and no filter. Up to 500 entries a read is fast enough from a
hosted server (backend spec 6.1). Caching the list would let a read miss the latest write.

**Deferred:** splitting `passwordStore` into a fixed number of categories (for example by `personId mod 16`), only if
stores grow far beyond 500 entries; it changes backend and extension (`TODO.md`).

## Constraints

### ChurchTools platform

- **KV store:** rights per category; no per-entry rights, no reads by key or filter, no transactions; at most 10,000
  characters per value; a reinstall of the extension wipes its data (hence backup and restore in the extension).
- **Rate limit:** about 600 requests per minute per IP address. All of the backend's traffic shares one address, so
  unauthenticated requests must cost no ChurchTools call (backend spec 6.2).
- **OAuth:** only the scopes `api` and `DEFAULT`; no OpenID Connect, no published signing key, no forced
  re-authentication. So the backend checks a token by calling the API with it, and the primary-password check stays.
- **Legacy AJAX API is deprecated:** REST `/api` only, except `setPersonPassword`, for which no REST replacement exists
  (W8).
- **ChurchTools is trusted:** guards against ChurchTools misbehaving are added only when the maintainer decides so.

Details and measurements: [`churchtools-platform.md`](reference/churchtools-platform.md).

### Hosting

- Ordinary shared PHP hosting: PHP `^8.3`, Apache with `.htaccess`, no daemon, no database, no shell, no server cron
  guaranteed. Installation and updates are an upload by SFTP (or FTPS); the backend configures itself through the wizard
  (D6).
- The cache and the security stores are files that need `flock` between PHP processes (a local disk, not a network
  share without locking), and must stay bounded without any cron job (backend spec 6.1).
- The client address is always `REMOTE_ADDR`: shared hosting has no trusted proxy configuration (backend spec 6.3).
