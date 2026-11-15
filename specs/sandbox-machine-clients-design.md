# Contract sandbox accepts a machine client (test code only) — design

Date: 2026-11-15. Requested by the ct-radius project. Branch `feature/sandbox-machine-clients` (from `116e0a3`, a
worktree of its own so it doesn't get in the way of the work in progress on `feature/backend-cleanup`; its commits
are cherry-picked onto that branch once the maintainer says so).

## Intent

ct-radius (`../ct-radius`) runs its own contract tests against the shared ChurchTools test instance. It starts this
repo's backend sandbox (`php -S 127.0.0.1:<port> extension/tests/contract/sandbox/router.php`, the `CPS_SANDBOX_*`
variables, its own random `JWT_SECRET`) and calls `GET /v1/entries/{id}` as a machine client: an EdDSA token signed
with an Ed25519 key generated fresh per run, kept only in memory. Today the sandbox's made-up `access` value always
has `machineClients: []`, so no machine client is accepted.

## Goals

- New variable `CPS_SANDBOX_MACHINE_CLIENTS`: a JSON list in exactly the format of `access.machineClients`. When set,
  the made-up `access` value carries this list instead of `[]`.
- It works without `CPS_SANDBOX_ADMIN_GROUP_ID`: then the made-up `access` value has no `groups` (nobody is an admin;
  acceptable in that sandbox, ct-radius needs no admins).
- The backend's `AccessParser` (and its parity cases in `shared/`) stays the only judge of the entries: the sandbox
  checks only that the value is a JSON list and hands the entries on unchanged. An entry with an invalid key is
  disabled by the backend, the sandbox still starts — as the real backend behaves.
- The sandbox entry point is declared an interface ct-radius uses (header of `router.php`,
  `extension/docs/development.md` contract-tests section).

## Non-goals / anti-goals

- No machine-client entry on the instance, no write to the instance's settings, no permanent key registered.
- No new credential file. No change in `backend/src` or `backend/public`, none to how the backend verifies tokens.
- No `backendUrl` override: the test instance's `settings` already has a `backendUrl` (an https:// URL, checked
  read-only 2026-11-15). ct-radius uses that value as `aud` and routes
  the requests to the sandbox in its own test code.

## Behaviour

- `CPS_SANDBOX_MACHINE_CLIENTS` unset or empty: unchanged (with neither override set, the real client is returned as
  it is).
- Set: decoded with objects and lists kept apart (`json_decode(..., false)`), so `{}` is not a list. Anything but a
  JSON list → `InvalidArgumentException` → `router.php` answers 500 and the sandbox doesn't start. `[]` is a list and
  allowed. The decoded list is re-encoded into the made-up value, so the backend parses the entries as given.
- The made-up `access` category (id −1, replacing the instance's `access` in `getCategories`) exists when the admin
  group **or** the machine-client list is set. Its value: `groups.admins.groupId` only if an admin group is given,
  `machineClients` the list (or `[]`).
- Writes (create/update/delete) to the made-up `access` category are refused (`LogicException`) whenever it exists.

## Tests (`extension/tests/contract/sandbox-overrides.unit.test.ts`; fake inner client, no network, no credentials)

- A valid list turns up in the access value the backend reads; parsed with the backend's `AccessParser`, a client
  from it is enabled, and a client with `permissions: ["entries:read"]` has exactly that permission (maintainer,
  2026-11-15).
- An entry with an invalid key is disabled by `AccessParser` while the sandbox starts (wrap succeeds, router 404).
- A malformed value (not a JSON list: `{}`, an object, a string, `not json`, …) stops the sandbox from starting
  (wrap throws; router 500).
- Without admin group the access value has no admin group (`AccessParser` gives a null group id).
- A write to the overridden access category is refused, also with only the machine-client override.
- Without the variable the real client is returned unchanged.

## Interface declaration

`router.php`, `credentials.php` and the variables they read: `CPS_SANDBOX_BACKEND_DIR`, `CPS_SANDBOX_CACHE_DIR`,
`CPS_SANDBOX_CT_API_URL`, `CPS_SANDBOX_CT_API_TOKEN`, `CPS_SANDBOX_CORS_ORIGIN`, `CPS_SANDBOX_OAUTH_CLIENT_ID`,
`CPS_SANDBOX_OAUTH_CLIENT_SECRET`, `CPS_SANDBOX_JWT_SECRET`, `CPS_SANDBOX_SETTINGS`,
`CPS_SANDBOX_SETTINGS_CATEGORY_ID`, `CPS_SANDBOX_ADMIN_GROUP_ID`, `CPS_SANDBOX_MACHINE_CLIENTS`, with the note:
"ct-radius's contract tests start this sandbox; renaming or removing any of these breaks them. Mention such a change
in the CHANGELOG." `CPS_SANDBOX_SETUP_MODE` and `CPS_SANDBOX_CONFIG_DIR` are named as not part of that interface
(extension-only). (My call.)

Also: one line in `extension/CHANGELOG.md` (developer-facing), and a row in `docs/threat-model.md`
(contract-test harness section): the sandbox now accepts machine clients from its environment.

## Approaches

1. **Extend `SandboxChurchTools` (chosen).** One more override in the existing read-side wrapper; the backend's own
   parser judges the entries. Small, and the guards against writes already exist.
2. Validate the entries in the sandbox as well: rejected — the request makes `AccessParser` the only judge, and a
   second validator could drift from it.
3. Register a temporary machine client on the instance: rejected — the request forbids writes and permanent keys.

## Left to the builder

Exact wording of messages and docs; test case selection beyond the list above.
