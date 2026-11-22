# CtPassStore Backend – Specification

> **Status: DRAFT.** This document describes how the PHP backend behaves. It is the reference for the unit, API and
> contract tests ([`backend-test-catalog.md`](backend-test-catalog.md)). The reasons behind its shape are in
> [`docs/architecture.md`](../docs/architecture.md). It was derived from the old code, [`backend/README.md`](../backend/README.md),
> the old end-to-end tests, the consumers of the API (the extension and ct-radius) and measurements on a ChurchTools
> test instance.
>
> **This is a breaking redesign.** The API, its error format and its authentication changed. The extension and
> ct-radius are adapted to it (the ct-radius section in [`TODO.md`](../TODO.md)).
> [Section 10](#10-changes-from-the-old-backend) lists what changed compared with the old backend.
>
> **Section numbers are stable.** Code, tests and the test catalog cite them (e.g. "spec 5.3.11" = section 5.3, rule
> 11). Add new rules at the end of a section; never renumber.

**Legend**

| Marker | Meaning |
| --- | --- |
| *(no marker)* | Target behavior, implemented. |
| **❓ Qn** | Open question, collected in [section 7](#7-open-questions). Each has a proposal. |
| **Dn** | Decision, documented in [section 8](#8-decisions). |

---

## 1. Purpose and scope

The backend is a small REST service that stores **secondary passwords** for ChurchTools users. It:

- encrypts passwords with a public key and stores only the ciphertext in the extension's ChurchTools KV store,
- lets authorized external systems (e.g. a RADIUS server) fetch the **encrypted** passwords,
- never stores, logs or returns plaintext passwords, except a freshly **generated** password in the response to the
  user who requested it.

The backend never holds the private key and can't decrypt anything.

Out of scope: the ChurchTools extension UI, decryption (done by the external systems), and backup/restore of extension
data.

## 2. Actors and components

| Actor | Description |
| --- | --- |
| **User** | Any ChurchTools person with the extension's `view` permission. Manages their own entry. |
| **Admin user** | A person who is an active member of the ChurchTools group configured in `access.groups.admins.groupId` (D9). The backend checks it at login and puts the answer in the token. May read, set and delete **any** entry. |
| **Machine client** | An external system such as ct-radius that reads encrypted passwords without a human user. It authenticates with JWTs it signs itself (D5, 4.3). |
| **Extension** | The ChurchTools extension. Logs the user in via OAuth and calls the backend on their behalf. |
| **Service user** | The ChurchTools account the backend itself uses (`CT_API_TOKEN`). It's the only account allowed to write to `passwordStore`. It **may read persons** (to tell deleted and archived persons from active ones, D7), and it should have no other rights (see 4.8). |
| **ChurchTools** | OAuth authorization server, permission source and storage (KV store). |

Data lives in three KV categories of the `ctpassstore` module:

| Category | Content | Written by |
| --- | --- | --- |
| `passwordStore` | One value per person: `{"personId": <int>, "secondaryPwd": "<base64 ciphertext>"}` | Backend (service user) only |
| `settings` | One value: `requirePasswordForPasswordChange`, `allowCustomPassword`, `passwordLength`, `backendUrl`. It may also hold `schema`, `revision`, `oauthClientId` and `texts`, which the backend ignores. There's no `adminUsers`, `machineClients` or `readAccessUsers` any more (D9, Q23). | Extension admins |
| `access` | One value: `groups` (the backend reads only `groups.admins.groupId`) and `machineClients`. It may also hold `schema` and `revision`, which the backend ignores. | The admin group |
| `encryptionSettings` | One value: `publicKey` (PEM) | Extension setup |

- `backendUrl` in `settings` is read by the extension and currently also by ct-radius. Renaming or removing it is a
  breaking change for both.
- Our own JSON fields must never be named like the KV metadata (`id`, `dataCategoryId`). Helpers that merge the parsed
  value with the metadata would silently drop them.

## 3. Configuration

### 3.1 Local configuration (`config/credentials.php`, optional `config/tuning.php`)

| Key | Required | Meaning |
| --- | --- | --- |
| `CT_API_URL` | yes | ChurchTools API base URL, e.g. `https://example.church.tools/api` |
| `CT_API_TOKEN` | yes | Login token of the service user |
| `CORS` | yes | List of allowed origins. Must include the ChurchTools instance. |
| `OAUTH_CLIENT_ID` | yes | Client ID of the backend's OAuth application in ChurchTools (see 3.3) |
| `OAUTH_CLIENT_SECRET` | yes | Its client secret |
| `JWT_SECRET` | yes | Random secret (at least 32 bytes) for signing the backend's own access tokens (see 4.4) |
| `LOG_LEVEL` | no | Minimum log level (`debug`, `info`, `notice`, `warning`, `error`), default `info`. Any other value is `misconfigured` (Q18). |
| `CLEANUP_TOKEN` | no | Turns on the web-cron endpoint `POST /v1/cleanup` (4.12). A random string of at least 43 characters, e.g. `php -r 'echo bin2hex(random_bytes(32)), "\n";'` (64 characters). Not a string → `misconfigured`. Missing or shorter than 43 characters: the endpoint doesn't exist, and `/v1/test` says why. |

- The file must be readable by PHP but not by other users. The exact mode depends on the hosting:
  - PHP runs as the hosting user (PHP-FPM, suPHP; most shared hosts): `600`.
  - PHP runs as the web server user (e.g. `mod_php`): e.g. `640` with the web server's group.

  `/v1/test` checks exactly this.
- Formats: `CT_API_URL` is an `https://` URL without credentials, query or fragment. `CORS` is a non-empty
  list of origins (`https://host[:port]`, no path, no `*`). `JWT_SECRET` has at least 32 bytes.
- Missing or invalid keys don't cause a PHP error further down the line. The backend answers every request
  with `500 misconfigured` (see 4.9), naming the missing or invalid key (never its value) in `detail`, and logs an `error`. If the `CORS` key itself is
  broken, the answer (also to `OPTIONS`) has no CORS headers, so browsers show a CORS error; the admin finds the cause
  by calling the backend directly or in the log.
- Normally the file is written by the backend itself, through `POST /v1/setup` (4.10, D6). Because PHP
  creates it, PHP owns it, and the mode is always `600`, whatever the hosting case. Writing the file by hand stays
  possible (`config/credentials-example.php` documents it).
- The three states of the file decide what the backend is (4.10):
  - **Doesn't exist:** setup mode. Only `/v1/setup` works.
  - **Exists and is valid:** the normal backend.
  - **Exists but is unreadable, invalid or has a syntax error:** `500 misconfigured` as above. This **never** falls back to setup mode,
    so a lost read permission or a broken upload can't reopen the setup.
- **Optional `config/tuning.php`** (template `config/tuning-example.php`; operator guide: `docs/setup.md`, "Tuning";
  reasons: [`docs/architecture.md`](../docs/architecture.md), "Tuning file with locked security values"). It
  overrides six timing values in whole seconds (`src/Config/Tuning.php`). Without the file every value has its
  default. A file that PHP can't load, a key that isn't known, a value that isn't an integer (no `"300"`, no float) or
  a value outside its range is `500 misconfigured` (CLI: `Configuration error: …`, exit 2), exactly like
  `credentials.php` errors: the message names the key and the range, never a value or anything the file says. Anything
  the file prints is discarded. The file holds no secrets and isn't committed. It is **ignored in setup mode** (4.10):
  a broken `tuning.php` never blocks the setup.

  | Key | Default | Allowed | What it trades off |
  | --- | --- | --- | --- |
  | `CT_TIMEOUT_SECONDS` | 5 | 2–15 | Patience with a slow ChurchTools vs. how long a request holds a PHP worker (connect and total timeout, 5.6.5) |
  | `SETTINGS_CACHE_SECONDS` | 300 | 30–300 | How fast `settings`, `access` and the public key reach the backend vs. ChurchTools load (6.1). **Only lower:** 300 backs the 5-minute revocation of machine clients and keys (4.4a) and bounds an admin-group change |
  | `KV_IDS_CACHE_SECONDS` | 3600 | 300–86400 | The same for the module and category IDs, which practically never change |
  | `PERSON_CACHE_SECONDS` | 600 | 60–600 | Fewer lookups for RADIUS reads vs. how fast a gone person is locked out. **Only lower:** 600 backs „within 10 minutes“ (4.5, 5.8.3) |
  | `CLEANUP_DEADLINE_SECONDS` | 20 | 5–20 | Work per web-cron call vs. the host's and the cron service's time limits. **Only lower:** it bounds the ChurchTools calls a stolen `CLEANUP_TOKEN` can cause per run (4.12) |
  | `CLEANUP_COOLDOWN_SECONDS` | 600 | 600–3600 | How often a web-cron call may start a cleanup. **Only higher:** 600 backs „at most once per 10 minutes“ (4.12 rule 9) |

  Keys are checked one by one, without cross-key rules. The ranges keep the worst combination bounded: a web run stops
  starting lookups after at most 20 seconds and the last lookup takes at most 15, so a run ends within about 35
  seconds plus overhead.

  **Not tunable**, constants in their classes: the primary-password lockout (5 failures in 900 s, then a 900 s block),
  the per-address limits (30 logins and 60 rejected tokens per address per 60 s, 100 logins per 60 s in total), the
  token lifetimes and leeway (900 s, at most 300 s, 30 s), the minimum wait after a ChurchTools `429` (60 s) and the
  minimum failure memory (10 s), the RSA and password-policy bounds, the request limits (16 KB body, depth 32, field
  length 2048, token length 8192), the batch size 100, the 256 address buckets and the cache folder limit of 10,000
  files.

### 3.2 Settings from ChurchTools

- Settings and the public key are read from ChurchTools.
- They're cached (see [6.1](#61-performance-and-caching)).
- Settings are validated when loaded:
  - `passwordLength` is an integer from **12 to 64** (Q7).
  - `requirePasswordForPasswordChange` and `allowCustomPassword` are JSON booleans and present. Strings (`"true"`),
    numbers (`0`, `1`) and `null` are rejected.
  - `backendUrl` is an `https://` URL. It's normalized by removing a trailing slash; a query, fragment or credentials
    make it invalid. It's needed only for machine tokens (4.4a), so an invalid value is treated like a missing one:
    machine clients are refused (4.4a.3), users aren't affected, and the problem is logged as `warning` and reported by
    `/test`.
  - `publicKey` (in `encryptionSettings`, exactly one value) is a PEM-encoded **RSA** public key of at least 4096 bits.
    EC or Ed25519 keys, certificates and private keys are rejected. PEM with CRLF line endings is accepted.
  - `access` is read like `settings` and cached the same way (6.1). The service user needs `view custom data` on it.
    - `access.groups.admins.groupId` is a positive integer (a JSON integer, not a string such as `"12"`, `"012"` or
      `12.0`). Missing or invalid means **no admins**, logged as `warning` (once per cache period, not on every request).
      Users and machine clients aren't affected, and it never produces `500 misconfigured`: no admins is the safe side
      (D9). `/v1/test` is for admins only, so it can show the cause only on an installation that has an admin; where
      nobody is admin, the cause is in the log and in the extension's setup or migration.
    - A missing `access` category or value, or a service user that may not read it (`403`, or `404` on its values),
      means no admins and no machine clients, with the same reporting, and is remembered like a missing category.
      Only a failing ChurchTools (unavailable, rate limited) is passed on.
    - After uploading the backend, run the extension's migration at once. Until then ct-radius logins (machine clients)
      are refused and nobody is admin.
  - `access.machineClients` is a list of registered machine clients (D5; they used to live in `settings`):

    ```json
    [{ "id": "ct-radius", "name": "WiFi RADIUS", "publicKeys": ["<Ed25519 public key, base64>"],
       "permissions": ["entries:read"], "createdAt": "2026-11-01" }]
    ```

    - `id` is unique and matches `^[a-z0-9-]{3,40}$` (lowercase ASCII only, so lookalike characters can't imitate a
      registered client).
    - `publicKeys` is a non-empty list of valid Ed25519 public keys (the raw 32 bytes, base64 or base64url encoded, as
      Node.js exports them in a JWK's `x`). Several keys allow rotation without downtime.
    - `name` is a non-empty string (after trimming) and `createdAt` a real `YYYY-MM-DD` date. Without them the client is
      disabled and reported, because the extension couldn't list it (decided 2026-11-14). A missing `permissions`
      field is valid and grants nothing.
    - `permissions` may contain only known values; today that's just `entries:read`. Unknown values (`entries:write`,
      `*`) grant nothing and are reported by `/test`.
    - A missing `machineClients` field means an empty list.
    - A client with an invalid entry (bad `id`, duplicate `id`, empty or invalid `publicKeys`) is disabled and reported
      by `/test`; it doesn't break the others. With a duplicate `id`, all entries with that `id` are disabled.
    - Every client has its own key pair. Clients that share a public key are all disabled: whoever holds the private
      key chooses `kid`, `iss` and `sub`, and could act as any of them.
    - If `machineClients` itself isn't a list, all machine clients are disabled and `/test` reports it. Users aren't
      affected, because disabling machine clients never weakens security.
    - Every disabled client and ignored permission is logged as a `warning` when the settings are loaded. A disabled
      client only gets `401 invalid-token`, like an unknown one, so the log is where the admin finds the reason.
    - **Objects and lists stay apart.** The `access` value is decoded keeping JSON objects and arrays distinct, and the
      cache holds the JSON text (not a re-encoded structure). `machineClients`, `publicKeys` and `permissions` must be
      JSON arrays, and every entry an object: `{"0": …}` is no list, and `"permissions": {}` is invalid
      (`invalid-permissions`). A `machineClients` that isn't an array disables all clients; `publicKeys` that isn't a
      non-empty array is `no-keys`.
    - **Keys are canonical.** After trimming (below), a key is either standard base64 with padding
      (`^[A-Za-z0-9+/]{43}=$`) or base64url with or without padding (`^[A-Za-z0-9_-]{43}=?$`, Node's JWK `x`), and
      decoding then re-encoding must give the same text (no non-zero trailing bits). Mixed alphabets, inner whitespace
      and a 44th character other than a single `=` are `invalid-key`. Two keys are the same if their 32 bytes are the
      same, whatever the encoding.
    - **Parity fixture** `shared/access-client-cases.json` pins these rules for the backend (`AccessParserTest`, AG-13,
      also through the cache in `KvSettingsRepositoryTest`) and the extension's reader. It is a JSON list of cases,
      each with a `name` and one of: `{ "client": <raw entry>, "valid": true|false, "reasons": [<codes>] }` (one
      entry; `reasons` is empty if valid); `{ "clients": [<raw entries>], "enabled": [<ids>], "reasons": [[<codes>], …] }`
      (several entries, `reasons` has one list per entry); `{ "machineClients": <raw value>, "enabled": [] }` (the raw
      value of the field itself, for values that aren't a list). Reason codes, in the order they are reported:
      `not-an-object`, `invalid-id`, `duplicate-id`, `missing-name`, `invalid-created-at`, `no-keys`, `invalid-key`,
      `invalid-permissions`, `shared-key`. Every entry that shares its id with another entry gets `duplicate-id`,
      the earlier ones as well, whether or not they are otherwise valid (all of them are disabled). Codes of one entry
      are listed in the order above (so `["duplicate-id", "missing-name"]`).
      `invalid-id` and `duplicate-id` exclude each other; `invalid-key` appears once per client however many keys are
      bad; `shared-key` is given to every client that shares a key with another valid client. Trimming removes
      exactly PHP's `trim()` default characters (space, tab, LF, CR, NUL, vertical tab) and nothing else: a key is
      trimmed before decoding, a name before the emptiness check (and stored trimmed), and a non-breaking space
      (U+00A0) is not trimmed (a key padded with it is `invalid-key`; a name of only U+00A0 is valid; a name of only
      NUL is `missing-name`). `createdAt` must match `^\d{4}-\d{2}-\d{2}$` exactly (no time, no trailing newline) and be
      a real calendar date: `2024-02-29` is valid; `2025-02-29`, `2026-02-30`, month or day `00` and year `0000` are
      not. An `id` follows the pattern above literally: 3 to 40 characters, a leading hyphen and digits-only are
      allowed. `permissions` missing or `null` is valid; non-string items inside the list grant nothing and don't
      invalidate the client. An unpadded key of only letters and digits matches the base64url form and is valid; unpadded standard base64
      containing `+` or `/` is invalid. Unknown permissions don't make a client invalid. Both sides must read the file; don't copy cases.
- Invalid or missing settings produce `500 misconfigured` with a `detail` that names the setting, plus an
  `error` log entry. They must never produce a silent fallback that weakens security, such as a password length of `0`.

### 3.3 OAuth setup in ChurchTools

Users log in through ChurchTools' OAuth server (D4). Each ChurchTools instance needs:

1. **An OAuth application** for the backend:
   - confidential (with client secret)
   - redirect URI = `https://<instance>/ccm/ctpassstore/auth/callback`
   - The setup wizard can create it through `POST /api/oauthclients` (needs "administer settings"). ChurchTools
     returns the secret **only once**; the admin copies client ID and secret into `credentials.php`. The
     extension's setup wizard sends them to `POST /v1/setup` (4.10) instead, so nobody copies them.
2. **The right to use it** for every user of the extension: `churchcore` → "Bei Drittsystem via
   ChurchTools-Benutzerkonto einloggen" (`login to external system`, a per-client data permission). Without it, users
   see "Du bist nicht berechtigt dich bei … einzuloggen". The setup wizard grants it together with the module rights.

## 4. API contract

### 4.1 General rules

- **Transport:** HTTPS only (enforced by `.htaccess`).
- **Format:** Requests and responses are JSON (`Content-Type: application/json`), except `204` responses, which have no
  body. Errors use `application/problem+json` (4.9).
- **Paths (Q20):** every endpoint lives under `/v1/`: `POST /v1/auth/token`, `GET|PUT|DELETE /v1/entries/{id}`,
  `GET /v1/test`, and `POST /v1/cleanup` (4.12, only when `CLEANUP_TOKEN` is set). The old paths without prefix answer
  `404 not-found`.
- **Authentication:** Every endpoint except `POST /v1/auth/token`, `POST /v1/cleanup` and `OPTIONS` requires a bearer
  token (4.3). `POST /v1/cleanup` accepts only its own token, `CLEANUP_TOKEN` (4.12).
- **Errors** follow RFC 9457 "Problem Details" (D2, see 4.9). This includes `404`, `405` and `500`.
- **Unknown routes** return `404` with type `not-found`.
- **Wrong HTTP methods** on known routes return `405` with type `method-not-allowed` and an `Allow` header.
- **No side effects** on any error response: nothing is written to ChurchTools (asserted by the API tests). Clients
  may therefore resend a request that failed with `401` without risk.
- **Path parameter `{id}`** must be a positive integer in decimal notation without sign, leading zeros or whitespace,
  and at most `PHP_INT_MAX`. Anything else returns `400 invalid-id` (Q10).
- **Request bodies** must be empty or a JSON **object** in UTF-8. Invalid JSON, invalid UTF-8, a non-object, more
  than 32 levels of nesting, unknown or duplicate keys, or fields of the wrong type return `400 invalid-body`.
  - A non-empty body needs `Content-Type: application/json` (optionally with `charset=utf-8`); anything else is
    `415 unsupported-media-type`.
  - Bodies larger than **16 KB** are rejected with `413 payload-too-large` before they're parsed.
  - Fields that the endpoint doesn't define are rejected, so a client can't smuggle in `personId`, `username` or
    similar.
- **Secrets never appear** in problem details, logs or response headers.
- **Security headers** on all responses, also preflights and the misconfigured app (3.1): `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`.
- **No PHP output:** `display_errors` is off; PHP warnings, notices and deprecations go to the log, never into a
  response body.
- **Methods:** `X-HTTP-Method-Override`, `_method` and similar are ignored. `HEAD`, `PATCH`, `TRACE` and other
  undefined methods give `405` with `Allow`; `HEAD` never runs the `GET` handler.
- **Plain HTTP** is rejected with `400 https-required` when it's detectable at the PHP level, in addition to the
  redirect in `.htaccess` (Q17), so hosts that ignore `.htaccess` are protected too. The condition is exactly the
  redirect's: the server variable `HTTPS` is missing, empty or `off` (any case). Forwarding headers are ignored (6.3).
- **Order of checks** (when several problems apply, the first one wins):
  1. Route and method: `404 not-found`, `405 method-not-allowed`
  2. Authentication: `401 missing-token`, `invalid-token`, `token-expired`
  3. Request syntax: `413`, `415`, `400 invalid-id`, `400 invalid-body`
  4. Authorization: `403 forbidden`. This runs **before** any entry is looked up, so the answer never reveals whether
     another person has an entry.
  5. Everything else (primary password, password policy, storage)

  Configuration errors (`500 misconfigured`) can occur at any step that needs the broken part. Preflight requests
  (`OPTIONS`) are answered before step 1, then plain HTTP is rejected (`400 https-required`).

### 4.2 CORS

- Only origins listed in `CORS` get `Access-Control-Allow-*` headers. The `Origin` header is
  compared **exactly** with the configured origins (scheme, host and port); a trailing slash, a path, another port or
  a subdomain doesn't match. The allowed origin is echoed back; `*` is never sent.
- Preflight (`OPTIONS`) is answered by the CORS middleware without authentication, with `204`, and never
  runs an endpoint's logic. A preflight from a foreign origin gets no `Access-Control-Allow-*` headers.
- Headers for allowed origins:
  - `Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS`
  - `Access-Control-Allow-Headers: Authorization, Content-Type`
  - `Access-Control-Max-Age: 600`
  - **no** `Access-Control-Allow-Credentials` (the backend uses bearer tokens, not cookies).
- `Vary: Origin` on every response.
- Error responses (`4xx`, `5xx`) carry the same CORS headers as successful ones. Otherwise the extension
  couldn't read the problem details.
- **Exception: `/v1/setup`** (4.10) answers **every** origin, in every mode (setup, normal, misconfigured),
  with `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, OPTIONS` and
  `Access-Control-Allow-Headers: Content-Type`, without `Access-Control-Allow-Credentials`.
  - In setup mode, the backend has no `CORS` list yet.
  - In the other modes, the extension must be able to read `409 already-configured` even when someone else configured
    the backend with *their* origin. Otherwise it would see only a CORS error and couldn't tell it apart from a wrong
    URL.
  - `*` is safe here: the route takes no cookies and no `Authorization` header, and outside setup mode it does
    nothing.

### 4.3 Authentication and authorization pipeline

The backend accepts no ChurchTools login tokens from users. Every request (except `OPTIONS` and
`POST /v1/auth/token`) goes through these steps:

1. No `Authorization` header → `401 missing-token`.
2. The header isn't `Bearer <token>`, or the token isn't a JWT → `401 invalid-token`. The scheme is
   case-insensitive (RFC 9110: `bearer` and `BEARER` are accepted). Rejected with `401 invalid-token`: an empty token,
   whitespace inside the token, several `Authorization` headers or a comma-joined value.
3. The token's header decides how it's checked:
   - **No `kid`, `alg` = `HS256`:** a backend access token for a user (4.4).
   - **`kid` = a registered machine client's `id`, `alg` = `EdDSA`:** a machine client token (4.4a).
   - Anything else → `401 invalid-token`. Header parameters other than `alg`, `typ` and `kid` (in particular `jwk`,
     `jku`, `x5u`, `x5c`, `crit`) are never used for verification; a token with `crit` is rejected.

   **Validation order** for both kinds: structure → signature → claims (`iss`, `aud`, `nbf`/`iat`) → `exp` → replay
   (machine tokens). The signature is always checked first: a token with a bad signature is `invalid-token`, even if it
   has also expired. Only a token with a **valid** signature whose `exp` has passed gives `401 token-expired`; this
   applies to user and machine tokens.
4. For `/v1/entries/{id}`: the caller isn't allowed to act on `{id}` → `403 forbidden`, according to this matrix:

| Caller | GET own | GET other | PUT/DELETE own | PUT/DELETE other |
| --- | --- | --- | --- | --- |
| User | ✅ | ❌ | ✅ | ❌ |
| Admin user | ✅ | ✅ | ✅ | ✅ |
| Machine client with `entries:read` | ✅ (any ID) | ✅ | ❌ | ❌ |
| Machine client without permissions | ❌ | ❌ | ❌ | ❌ |

The matrix for persons is the old backend's, minus the removed read-access users (Q23).

- **Principals are typed.** A request is authenticated either as a **person** (from a user token, identified by its
  person ID) or as a **machine client** (identified by its client `id`). They're never compared with each other: a
  machine client with the `id` `123` isn't person 123 and has no "own" entry, and a user whose person ID equals a client
  `id` gets nothing of that client's permissions.

- The admin role is taken from the **token claim `admin`** (4.4), not from the settings. It was set at login from the
  membership in the admin group (D9). Removing someone from the group therefore takes effect when their token expires
  (15 minutes), like revoking `view`.
- **The extension's `view` permission is checked once, at login** (4.4), not on every request. Revoking it takes effect
  when the backend token expires.
- These steps need **no call to ChurchTools**, apart from loading `access` for machine clients (cached, 6.1).

### 4.4 `POST /v1/auth/token` (login)

Exchanges an OAuth authorization code from ChurchTools for a backend access token.

**Flow** (D4):

1. The extension starts the OAuth authorization code flow with PKCE at `https://<instance>/oauth/authorize` with
   `client_id`, `redirect_uri` (`https://<instance>/ccm/ctpassstore/auth/callback`), `response_type=code`, **`scope=api`**, `state` and
   `code_challenge` (S256). It keeps `state` and the code verifier in `sessionStorage`.
2. ChurchTools redirects back to the extension with `code` and `state`. Once a user has given consent, this happens
   without any visible step.
3. The extension checks `state` and sends the code to the backend.

**Request:**

```json
{ "code": "<authorization code>", "codeVerifier": "<PKCE verifier>", "redirectUri": "https://<instance>/ccm/ctpassstore/auth/callback" }
```

All three fields are required, non-empty strings of at most 2,048 characters.

**Processing:**

1. `redirectUri` is **parsed**; its scheme must be `https` and its host and port must equal those of `CT_API_URL`.
   A string prefix check isn't enough (`https://<instance>.evil.com`, `https://<instance>@evil.com`). Otherwise
   `400 invalid-body`, without calling ChurchTools. ChurchTools additionally checks it against the registered URI.
1a. **Before the code exchange,** the backend loads `settings` and `access` (cached, 6.1), because step 4 needs the
   admin group. Invalid or missing `settings` → `500 misconfigured` (also for a code that is invalid anyway); a
   ChurchTools failure while loading them → the usual upstream problem (`502 upstream-unavailable`,
   `503 upstream-rate-limited`, …; an outage is remembered briefly, 6.2). Both happen before ChurchTools sees the
   code, so the code isn't used up and the client can retry with it. Missing or invalid `access` content only means
   no admins (3.2). Broken `settings` therefore block every login until fixed.
2. The backend exchanges the code at `POST /oauth/access_token` with `grant_type=authorization_code`, its client ID and
   secret, `redirect_uri` and `code_verifier`.
   - Code invalid, expired or already used → `400 oauth-code-invalid`.
   - Client ID or secret rejected → `500 misconfigured`.
3. It checks the returned ChurchTools token (decoding only; ChurchTools publishes no key to verify the signature):
   - it's an RS256 JWT whose `aud` is a string equal to `OAUTH_CLIENT_ID`
   - `scopes` is an **array** that contains the exact string `api`
   - `sub` is a positive integer in decimal notation (as a string or number)

   Otherwise → `502 upstream-invalid`.
4. With the ChurchTools token as `Authorization: Bearer …` and `X-OnlyAuthenticated: 1`, it calls:
   - `GET /api/whoami`: the person ID must be a positive integer and equal the token's `sub` (both normalized to
     integers). The anonymous person (`-1`, `0`) or a mismatch → no token (`502 upstream-invalid`).
   - `GET /api/permissions/global`: `ctpassstore.view` must exist and be the JSON boolean `true`. Missing, `"true"`,
     `1` or anything else → `403 no-service-access`.
   - The username (`cmsUserId`) from `whoami` goes into the backend token (claim `username`). It's needed later for
     the primary password check (5.5), because ChurchTools' login checks username and password, not a person ID.
   - Only if `access.groups.admins.groupId` is set and valid (3.2): `GET /api/persons/{personId}/groups`. The person is
     an admin if an entry has `group.domainIdentifier` equal to the group ID (compared as integers) and
     `groupMemberStatus` `active`. `waiting`, `requested`, `to_delete` and other groups don't count. Otherwise
     `admin` is `false`. `404` or `403` from ChurchTools means `admin: false` and a `warning` in the log; `5xx` or a
     timeout → `502 upstream-unavailable`, so no token is issued with a guessed role.
5. **The ChurchTools access and refresh tokens are discarded.** They're never stored or logged.
6. It issues its own access token and logs at `info`: `User <id> logged in as admin.` for an admin, `User <id> logged in.`
   otherwise. No token, code or username is in the line. The admin role comes from a group membership that others may
   control (D9), so the log shows when it was used.

**Response `200`:**

```json
{ "accessToken": "<backend JWT>", "tokenType": "Bearer", "expiresIn": 900, "admin": false, "version": "1.0.0" }
```

**The backend access token** (Q21):

- JWT signed with HS256 and `JWT_SECRET`. The algorithm is pinned; `none` and any other algorithm are rejected.
- Claims:
  - `iss`: the constant `ctpassstore-backend`. It never comes from the request (e.g. the `Host` header).
  - `aud`: the constant `ctpassstore-api`
  - `sub`: the person ID (as a string)
  - `username`: the person's ChurchTools username at login
  - `admin`: a boolean, `true` if the person is an active member of the admin group (4.4 step 4)
  - `iat`, `nbf`, `exp` (15 minutes), `jti`
- All of these claims are required; a token missing one, or with `admin` that isn't a JSON boolean (`"true"`, `1`), is
  `invalid-token`.
- `version` in the response is the backend's version, `Version::current()` (6.5), so the extension can compare it with
  its own (`versioning.md`).
- Validation allows 30 seconds of clock skew.
- Changing `JWT_SECRET` invalidates all issued tokens immediately (emergency revocation).

**Known limitations:**

- Because of `scope=api`, the ChurchTools consent screen says that the application "can use ChurchTools in your name
  and access all data and functions you're permitted to". Users see this once. Without `api`, the backend couldn't
  verify the token: ChurchTools publishes no public key for its JWTs, and `/oauth/userinfo` doesn't accept the bearer
  token.
- ChurchTools ignores `prompt=login` and `max_age`, so OAuth can't force a fresh login. The primary password check
  (4.6) therefore stays.

### 4.4a Machine client tokens

**D5.** Machine clients don't log in. They sign a short-lived JWT for **every request** with their own private
key and send it as `Authorization: Bearer <jwt>`. The backend only knows the public key.

**Registration:**

1. The machine client generates an **Ed25519** key pair. This is a separate key pair, not the RSA key it uses for
   decrypting passwords. The private key never leaves the client.
2. An extension admin registers the client in `settings.machineClients` (3.2): `id`, `name`, public key, permissions.
   The extension offers a small admin UI for this.

**Token format** (created by the client):

| Part | Value |
| --- | --- |
| Header | `{"alg": "EdDSA", "typ": "JWT", "kid": "<client id>"}` |
| `iss` and `sub` | the client `id` |
| `aud` | the backend URL as stored in `settings.backendUrl`, normalized without a trailing slash |
| `iat`, `exp` | `exp - iat` greater than 0 and at most **300 seconds**; clients should use 60 |
| `jti` | a string of 16 to 128 characters, **unique per request** (required: a repeated `jti` is rejected). Clients should use at least 128 random bits, e.g. `crypto.randomBytes(16).toString('hex')`; the backend can't check randomness and doesn't need to, because the token is signed (see below). |

**Validation by the backend:**

1. `kid` names an enabled registered client; otherwise `401 invalid-token`. A client disabled because of an invalid
   settings entry (3.2) is treated like an unknown one.
2. The signature verifies with **one** of the client's public keys (PHP's built-in sodium extension). Keys embedded in
   the token header (`jwk`, `jku`, `x5u`, `x5c`) are ignored.
3. `iss` = `sub` = `kid`; `aud`, normalized the same way (a trailing slash removed), equals the normalized
   `settings.backendUrl`, otherwise exactly (scheme, host, port and path, case-sensitive in the path); `iat` isn't more than 30 seconds in the
   future; `exp` is greater than `iat`; the lifetime is at most 300 seconds. All claims are required.
   - If `settings.backendUrl` is missing or invalid, machine authentication **fails closed**: every machine request
     gets `500 misconfigured`, and an empty `aud` never matches. Requests of users don't depend on `backendUrl` and
     keep working.
4. `exp` isn't more than 30 seconds in the past; otherwise `401 token-expired`.
5. **Replay protection:** the pair (`kid`, `jti`) hasn't been seen before. It's recorded only **after** steps 1–4
   succeeded, so unauthenticated requests can neither fill the cache nor block another client's `jti`s in advance.
   A client that repeats a `jti` only locks out its own requests. A predictable `jti` gives an attacker nothing:
   without the client's private key no valid token can be made, and the cache is kept per client.
   Seen pairs are kept until their `exp` has passed. A reused token → `401 invalid-token`.
   - If the replay cache can't be read or written, machine requests are **rejected** (`500 misconfigured`), never
     accepted without replay protection.
6. The client's `permissions` decide what it may do (4.3 matrix).

**Revocation:** remove the client or one of its keys from `access`. This takes effect within the settings cache
TTL (6.1, default 300 seconds, `SETTINGS_CACHE_SECONDS` in `config/tuning.php` can only lower it), so within at most
5 minutes.

### 4.5 `GET /v1/entries/{id}`

Returns the encrypted secondary password of person `{id}`.

| Case | Response |
| --- | --- |
| Entry exists | `200` `{"secondaryPwd": "<base64 ciphertext>"}` |
| No entry | `404` with type `entry-not-found` |
| Several entries for `{id}` (corrupt state) | `200` with the entry that has the **highest value ID** (the newest), plus a `warning` log entry (Q9) |

- `entry-not-found` is only ever produced by the store's answer "this person has no entry". A `404` from ChurchTools for
  the module or a category (e.g. after a reinstall) never becomes `entry-not-found` (5.3).
- Clients must distinguish "no entry" from other `404`s by the problem `type`. A `404` with any other type (for example
  a wrong backend URL) is an error, not "no password".
- No primary password is needed.
- The response contains only ciphertext. Nobody can obtain a plaintext password through `GET`.
- **Existence check (D7).** If the caller isn't a person reading their **own** entry (every machine client, and every
  person reading another person's entry), the backend first asks ChurchTools whether person `{id}` exists and isn't
  archived. If not, the answer is `404 person-not-found` (detail: "Person 56 doesn't exist in ChurchTools or is
  archived.") and nothing is read.
  - The order is authorization → existence check → read. A caller who may not read the entry gets `403` before any
    lookup, so they learn nothing about which persons exist.
  - "Exists" is cached for at most 10 minutes (default; `PERSON_CACHE_SECONDS` can only lower it), "gone" never (6.1). A deleted or archived person's password therefore stops
    working within 10 minutes, whether or not the cleanup (4.11) has run.
  - A failed lookup gives the usual upstream problems (`502 upstream-unavailable`, `502 upstream-invalid`,
    `503 upstream-rate-limited`); a service user without the persons right gives `500 misconfigured`.
  - For ct-radius, `person-not-found` means "reject the login", like `entry-not-found`.

### 4.6 `PUT /v1/entries/{id}`

Sets or replaces the secondary password of person `{id}`.

**Request body** (all fields optional):

```json
{ "primaryPwd": "<caller's ChurchTools password>", "secondaryPwd": "<custom password>" }
```

**Processing order:**

1. Authorization according to 4.3.
2. If `requirePasswordForPasswordChange` is `true`:
   - `primaryPwd` is missing or empty → `400 primary-password-required`.
   - `primaryPwd` is wrong → `403 invalid-primary-password` (Q6). Not `401`, so the extension can tell it apart from
     an invalid token.
   - The primary password checked is the **caller's** own, also when an admin changes someone else's entry
     (Q4). The username comes from the caller's token, never from the request.
   - Failed attempts count against the **caller**, not against the target person (6.3).
3. If `secondaryPwd` is present (including an empty string):
   - `allowCustomPassword` is `false` → `400 custom-password-not-allowed`.
   - The password fails validation ([5.1](#51-password-policy-passwordpolicy)) → `400 password-invalid`, with the
     violated rules in the extension member `violations`.
4. If `secondaryPwd` is absent, a random password is generated ([5.1](#51-password-policy-passwordpolicy)).
5. The password is encrypted ([5.2](#52-encryption-rsapasswordcipher)) and stored ([5.3](#53-password-store)).
   **Only after the write has succeeded** is a generated password returned. If encryption or the write fails, the
   response is an error, the generated plaintext is discarded, and the previous entry stays as it was.
   - If the new value was written but deleting a duplicate fails (healing, 5.3), the request still succeeds: the
     password is stored and readable as the newest entry. The failed deletion is logged as `warning` and healed by the
     next write.

**Responses:**

| Case | Response |
| --- | --- |
| Custom password stored | `204`, empty body |
| Generated password stored | `200` `{"secondaryPwd": "<plaintext generated password>"}`. This is the only time plaintext leaves the backend, and only to the caller. |

- Afterwards, exactly **one** entry exists for `{id}` (see 5.3).
- Setting the same password again is allowed.
- **Existence check (D7).** Between steps 2 and 3, unless the caller is a person changing their **own** entry, the
  backend checks as in 4.5 that person `{id}` exists and isn't archived; otherwise `404 person-not-found` and nothing is
  stored. So an admin can't create an entry for a person who doesn't exist. Authorization and the primary password come
  first: an admin with a wrong primary password gets `403` without a lookup.

### 4.7 `DELETE /v1/entries/{id}`

Deletes the entry of person `{id}`.

- Authorization as for `PUT`.
- If `requirePasswordForPasswordChange` is `true`, `primaryPwd` is required in the body (Q5): missing or
  empty → `400 primary-password-required`, wrong → `403 invalid-primary-password`. The rate limit (6.3) applies as for
  `PUT`. The body has no other fields.
- **All** entries for `{id}` are deleted, including duplicates.
- Response `204`, also when no entry existed (idempotent).
- There is **no** existence check: an admin must still be able to delete the entry of a person who is gone.

### 4.8 `GET /v1/test` (self-check)

- Only admin users may call it (Q11); others get `403 forbidden`, machine clients too.
- It runs these checks and reports each one as `{name, status: "ok"|"fail", message}`:
  - `credentials.php` is readable by PHP but not by other users (3.1, instead of requiring `0600`), and
    `logs/` is writable
  - all settings can be read
  - `access` (check name "access"): the service user can read the category, and `groups.admins.groupId` is a positive
    integer (3.2). Whether the group exists isn't checked here: the extension's rights check does it (extension spec
    16.4), and the service user gets no group right.
  - the settings and `access` pass validation (3.2), including each machine client (disabled clients, unknown
    permissions and empty key lists are reported by name)
  - the cache folder is writable by PHP and not by other users
  - the cache folder supports the locking the security stores need (6.1): an exclusive lock on a test file can be
    taken, and a second, non-blocking attempt from the same request is refused
  - the security stores stay bounded (6.1): the number of files in the cache folder is reported, and the check fails
    above the limit of 6.1
  - `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` and `JWT_SECRET` are present, and `JWT_SECRET` is long enough
  - the public key loads and a test encryption succeeds
  - the service user can read `passwordStore`
  - the service user has **no more rights than needed**. The check fails if the service user has
    administrative rights such as `administer settings`, `administer persons` or `administer custom modules`, or
    write access to extension categories other than `passwordStore`, or in `churchdb` any right that writes, creates,
    deletes, exports or administers (`create person`, `write access`, `delete persons`, `edit person visibility`,
    `push/pull archive`, `export data`, `edit bulkletter`, `create print labels`, `send sms`, `edit relations`,
    `administer global filters`, `edit masterdata`, `edit group`, `delete group`, `create groups of grouptype`,
    `edit groups of grouptype`, `delete groups of grouptype`, `edit group memberships of grouptype`,
    `edit group memberships of group`, `administer groups`, `edit group memberships`), or a `security level person`
    above 1. Each of these `churchdb` rights must be absent or exactly `false` or `[]`; anything else counts as granted
    (fail closed). The excess rights are named, e.g. `churchdb write access`, `churchdb security level person above 1`.
    The `churchdb` part is a **deny-list** on purpose: ChurchTools gives every user default read values there
    (`security level view own data`, `view group`, …), which an allow-list would reject.
  - the service user **can read persons** (D7): `churchdb` `view`, `view alldata` for **every** department of the
    instance (from `GET /person/masterdata`), `view archive` and `view hidden persons`. Anything but exactly `true`
    (or, for `view alldata`, a list of integers containing the department) counts as missing. The check fails with
    "The service user can't read persons (missing: …); the cleanup job and the existence checks need it (see
    docs/setup.md).", naming the missing parts (e.g. `churchdb view archive`, `churchdb view alldata for department 3`).
    The administrative rights stay forbidden. The service user also needs `view custom category` on the
    extension's categories; without it ChurchTools lists no category and the check can't find `passwordStore`.
  - the service user may **create, edit and delete values in `passwordStore`** (`ServiceUserWriteRightsCheck`):
    `ctpassstore` `create custom data`, `edit custom data` and `delete custom data` each contain the category ID of
    `passwordStore`; the check fails naming the missing rights. The setup grants them (4.10).
  - ~~every person in `adminUsers` exists and isn't archived (`AdminUsersCheck`)~~ **Removed (D9):** membership lives in
    ChurchTools, and a deleted or archived person can't log in, so there's nothing left to report.
  - `CLEANUP_TOKEN` (`CleanupTokenCheck`): not set → ok, "The web-cron endpoint is off."; set with fewer than 43
    characters → fail, and the endpoint stays off (4.12); otherwise ok. The token is never printed.
  - OPcache (`OpcacheCheck`): whether OPcache is on and, if so, whether `opcache.validate_timestamps` is on (from
    `opcache_get_status(false)` and `ini_get`). A status that can't be read (no extension, `opcache.restrict_api`, no
    `opcache_enabled` key) reads as "off or not readable". Always ok, since OPcache is optional (setup.md). It replaces a
    `phpinfo()` page and reports these two values only: no paths, memory figures, versions or other host details.
  - only with `?write=1`: the service user can create, read and delete a test value in `passwordStore`
    (Q11). The test value uses the **reserved `personId` `0`** (5.3.11), which can never belong to a real person (4.1).
    Before writing, the self-test removes test values left over from an earlier run (e.g. after a timeout); after
    writing, it deletes its value again even if a step in between fails.
  - `Tuning` (the last of the read checks; the `?write=1` checks run after it): always `ok`; lists the values of `config/tuning.php` that differ from their default
    (3.1), or says that all values are defaults. (A broken file never gets here: it is `500 misconfigured`.) The
    check is absent from the setup wizard's self-check run (setup mode never reads `tuning.php`).
- Response: `200` if all checks pass, otherwise `207`. Body: `{"version": "...", "summary": "...", "tests": [...]}`
  (`version`, 6.5).
- The checks must not reveal secrets, file paths outside the project, or other users' data.

### 4.9 Error format (RFC 9457)

**D2.** Every error response has `Content-Type: application/problem+json` and this shape:

```json
{
  "type": "https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md#entry-not-found",
  "title": "No password entry",
  "status": 404,
  "detail": "Person 123 has no secondary password."
}
```

| Member | Meaning |
| --- | --- |
| `type` | Stable URI per kind of problem. **Clients decide based on this member.** The fragment is the slug from the table below; the page `backend/docs/problems.md` explains each type with cause and fix. |
| `title` | Short, fixed summary of the type |
| `status` | The HTTP status, repeated |
| `detail` | Explanation of this specific occurrence. For configuration problems it names exactly what's wrong and how to fix it. |
| Extension members | Only where useful: `violations` (list of rule codes) for `password-invalid`; `retryAfter` (seconds, the same value as the `Retry-After` header) for `upstream-rate-limited`, `too-many-attempts` and `cleanup-too-soon`; `tests` (the check list of 4.10) for `setup-check-failed` |

**Problem types:**

| Status | Type slug | When |
| --- | --- | --- |
| 400 | `https-required` | Request over plain HTTP that `.htaccess` didn't redirect (4.1) |
| 400 | `invalid-id` | `{id}` isn't a positive integer |
| 400 | `invalid-body` | Body isn't empty and isn't a JSON object, or fields are invalid |
| 400 | `oauth-code-invalid` | Authorization code invalid, expired or already used |
| 400 | `primary-password-required` | Primary password required but missing |
| 400 | `custom-password-not-allowed` | Custom password sent while disabled |
| 400 | `password-invalid` | Custom password fails the policy (`violations` lists the rules) |
| 401 | `missing-token` | No `Authorization` header |
| 401 | `invalid-token` | Wrong scheme, bad signature or claims; on `POST /v1/cleanup` a missing or wrong `CLEANUP_TOKEN` (4.12) |
| 401 | `token-expired` | Backend access token expired; log in again |
| 403 | `no-service-access` | No extension `view` permission (at login) |
| 403 | `forbidden` | Not allowed to act on this entry |
| 403 | `invalid-primary-password` | Wrong primary password (Q6) |
| 404 | `not-found` | Unknown route |
| 404 | `entry-not-found` | No entry for this person (`GET` only) |
| 404 | `person-not-found` | The person doesn't exist in ChurchTools or is archived (`GET` and `PUT` of `/v1/entries/{id}`, 4.5, 4.6) |
| 405 | `method-not-allowed` | Known route, wrong method |
| 409 | `cleanup-running` | `POST /v1/cleanup` while another cleanup runs (4.12) |
| 409 | `already-configured` | `/v1/setup` called while `credentials.php` exists (4.10) |
| 413 | `payload-too-large` | Body larger than 16 KB |
| 415 | `unsupported-media-type` | Non-empty body without `Content-Type: application/json` |
| 422 | `setup-check-failed` | A check of `POST /v1/setup` failed; `tests` lists all checks (4.10) |
| 429 | `too-many-attempts` | Too many primary-password attempts, or too many logins or rejected tokens from one address (see 6.3); with `Retry-After` |
| 429 | `cleanup-too-soon` | `POST /v1/cleanup` less than the configured cooldown (default and minimum 600 seconds) after the last start (4.12); with `Retry-After` |
| 500 | `misconfigured` | Configuration, settings, OAuth setup or service-user rights are missing or wrong. `detail` says exactly what. |
| 500 | `internal-error` | Anything unexpected. Generic `detail`; details only go to the log. |
| 502 | `upstream-unavailable` | ChurchTools unreachable, timed out or answered `5xx` |
| 502 | `upstream-invalid` | ChurchTools answered something the backend can't use (e.g. a token without the `api` scope) |
| 503 | `upstream-rate-limited` | ChurchTools answered `429`; with a `Retry-After` header |
| 503 | `not-configured` | Setup mode: any route except `/v1/setup` (4.10) |

- `detail` may contain input from the request (e.g. an unknown path), but only JSON-encoded inside the problem body.
  Error responses are always `application/problem+json`, also when the client sends `Accept: text/html`; an HTML error
  page is never rendered.

**`misconfigured` versus `internal-error`:** anything an admin can fix (credentials, settings, public key, OAuth
application, service-user permissions) is `misconfigured` with a precise `detail`. For example, a `403` from
ChurchTools on a service-user call means missing permissions, which is `misconfigured`, not an upstream failure. Only
real bugs are `internal-error`.

### 4.10 `/v1/setup` (first configuration)

**D6.** The backend configures itself from a request of the extension's setup wizard. The admin needs only FTP:
no shell, no build script, no copying secrets. The extension side is section 5 of [`wizard-spec.md`](wizard-spec.md).

1. **Setup mode.** It exists only while `config/credentials.php` doesn't exist (3.1). Then:
   - `GET /v1/setup` and `POST /v1/setup` work, with the CORS rules of 4.2 for this route.
   - Every other route answers `503 not-configured`.
   - There's no per-address limit (6.3): without `JWT_SECRET` there's no key to sign its counters, and the first
     successful setup ends setup mode.
2. **Outside setup mode,** both methods answer `409 already-configured` when the backend is configured, and `500
   misconfigured` when it's broken (3.1). Neither answer says which instance the backend is connected to.
3. **`GET /v1/setup`** (the pre-check) answers `200`:

   ```json
   {"state": "unconfigured", "version": "1.2.0",
    "tests": [{"name": "...", "status": "ok"|"fail", "message": "..."}]}
   ```

   The checks: PHP 8.3 or newer with the extensions `curl`, `json`, `mbstring`, `openssl` and `sodium`; `config/` writable by PHP; `cache/` and `logs/`
   exist and are writable, or can be created; `flock` works in `cache/` (6.1). It calls nothing outside the server.
   The extension runs it **before** it creates anything in ChurchTools.
4. **`POST /v1/setup`** takes the body
   `{"serviceLogin": "...", "servicePassword": "...", "oauthClientId": "...", "oauthClientSecret": "..."}`. The general
   body rules apply (4.1: 16 KB, JSON, `Content-Type`).
   - `serviceLogin` and `servicePassword` are the service user's login name and the random password the extension's
     wizard set for it. The backend fetches the service user's login token itself, because the wizard can't do it
     without replacing the admin's session (measured 2026-11-11, D6).
   - The backend uses the password only for that: it isn't stored, logged or returned, and it's discarded after the
     request. The backend never receives admin credentials.
   - The instance comes from the request's **`Origin` header**, not from the body: `CT_API_URL = <Origin>/api`,
     `CORS = [<Origin>]`. A browser can only connect the backend to the instance whose page runs the wizard.
     This relies on ChurchTools serving its API under `/api` at the root of the instance, which holds for hosted
     and self-hosted instances.
   - `JWT_SECRET` is generated by the backend (48 random bytes, base64url) and never leaves the server.
5. **Checks, in this order.** All of them run before anything is written. If one fails, the answer is
   `422 setup-check-failed` with all checks in `tests` (names and messages, never a secret), and nothing is written.
   1. The `Origin` header: present, `https://`, a host name (no IP literal), no path, and in its canonical form
      (lowercase host, no `:443`, no trailing dot or slash), because it goes into `CORS` as received and must later
      equal the browser's `Origin` exactly. The host must not resolve to a loopback, private, link-local or otherwise
      reserved address (IPv4 and IPv6). So a self-hosted ChurchTools that
      is reachable only on an internal network can't be set up this way; its admin writes `credentials.php` by hand
      (3.1).
   2. The checks of `GET /v1/setup`.
   3. ChurchTools, with the new values:
      - `POST /api/login` with `serviceLogin` and `servicePassword`, in a session of its own, answers `status` =
        `success`. `totp` or `twoFactorSetup` (the instance requires a second factor for this person) fail with a
        `message` saying so;
      - `GET /api/persons/{personId}/logintoken` in that session returns the token (`personId` from the login
        answer); `whoami` with that token returns the same person;
      - the module lookup succeeds (`view` on the extension, measured 2026-11-10);
      - the OAuth client is accepted: exchanging a made-up code answers `invalid_grant` (measured 2026-11-10);
      - the service user's rights pass the rights check of 4.8: no administrative rights, and enough rights for the
        extension's categories.
6. **Outgoing calls during setup** (server-side request forgery):
   - only to the address checked in rule 5, check 1, pinned for the request, so DNS can't change it in between;
   - no redirects;
   - the timeouts of 5.6;
   - the response body is limited to 1 MiB;
   - no proxy is used.

   ChurchTools being unreachable gives `502 upstream-unavailable`, like everywhere else.
7. **Writing:**
   1. Take an exclusive `flock` on `config/.setup.lock`.
   2. Check again that `credentials.php` doesn't exist; otherwise `409`. Of two parallel requests, only one wins.
   3. Write a temp file in `config/`. Values are written with `var_export`, so no input can inject PHP code.
   4. Set the mode to `600` and publish the temp file as `credentials.php` with `link()`, which never overwrites an
      existing file, then remove the temp name. So `config/` must support hard links; a host without them fails the
      check `Config folder writable`, and the admin writes `credentials.php` by hand (3.1).
   5. Create `cache/` and `logs/` (mode `700`) if they're missing.

   If writing fails, the temp file is removed, and the answer is `500 misconfigured` with a `detail` that says which
   folder isn't writable.
8. **Success** answers `201`:

   ```json
   {"instanceUrl": "https://example.church.tools", "oauthClientId": "...", "cleanupToken": "...", "version": "1.2.0", "tests": [...]}
   ```

   - `cleanupToken` is a generated `CLEANUP_TOKEN` (32 random bytes, base64url, written to `credentials.php`). It is the
     one secret the answer returns, **once**, so the wizard can show the web-cron URL (wizard spec 11.1).
   - `instanceUrl` and `oauthClientId` are what the backend is now connected to. The extension compares them with its
     own values (the binding check, D6).
   - `tests` are the checks of 4.8 (without `?write=1`), run once with the new file.
   - Neither the service user's token nor the password is part of the answer.
9. **Logging:** a successful setup is logged as `info` with the instance URL and the IP address; a failed one as
   `warning` with the failed check names and the IP address. Before `logs/` exists, PHP's `error_log` is used. No
   secret is ever logged, in particular not `servicePassword` or the fetched token.

### 4.11 Cleanup job (`bin/cleanup.php`)

Password entries remain in `passwordStore` after their person has left ChurchTools. The cleanup deletes the entries of
persons who are **deleted or archived** (D7). It is the scheduled counterpart of the existence checks of 4.5 and 4.6,
which stop such a password from working within 10 minutes. This section is the trigger for server cron; 4.12 is the
trigger for web-cron services. Both run the same use case (5.8).

```
php bin/cleanup.php            # dry run: reports, deletes nothing
php bin/cleanup.php --apply    # deletes the entries of gone persons
```

1. **Dry run by default.** Only `--apply` deletes. Any other argument prints `Usage: php bin/cleanup.php [--apply]` on
   stderr and ends with exit code 2. Outside the CLI the script answers `404` and stops, like `bin/release-check.php`.
2. **Order of steps:**
   1. Load `config/credentials.php`. Missing or broken → `Configuration error: …` on stderr, exit 2.
   2. Take the lock (5.8.8). The lock file can't be opened → `Cannot open the lock file cache/cleanup.lock; check that
      cache/ exists and is writable by this user.`, exit 2. The lock is held → `Another cleanup is running.`, exit 2.
   3. Run `CleanupOrphans` (5.8.6) without a deadline. The service user can't read persons →
      `The service user can't read persons (missing: …); see docs/setup.md.`, exit 2. Another failure →
      `Aborted, nothing was deleted: <message>`, exit 2. An unexpected error → `Aborted with an unexpected error; see the
      log.`, exit 2 (the log has the class only).
   4. Print the report and exit with the code of rule 4.
3. **Output.** Person IDs only, never names or other personal data.
   - stdout, one line per gone person, then a summary:

     ```
     deleted entry of person 56
     would delete entry of person 57 (dry run)
     checked 143 persons, deleted 1 entry
     ```

     In a dry run the summary reads `checked 143 persons, would delete 2 entries (dry run)`.
   - stderr, so cron mails it to the admin:

     ```
     could not delete the entry of person 58: <error>; the next run retries it
     ```

   - Every printed line is also logged (6.4): the stdout lines at `info`, a failed delete at `warning`,
     every abort at `error`.
4. **Exit codes:**

   | Code | Meaning |
   | --- | --- |
   | 0 | Done: nothing to do, or everything was deleted (in a dry run: would have been). |
   | 1 | Done with findings: a delete failed. |
   | 2 | Aborted before deleting anything: wrong arguments, configuration, lock held or unavailable, missing persons right, failed lookup, unexpected error. |

5. **Cron line**, in `backend/docs/setup.md`: `0 3 * * * php /path/to/backend/bin/cleanup.php --apply`. It must run as
   the same operating-system user as PHP; otherwise the script creates `logs/` and `cache/` files (mode `600`) that
   the web app can't write, and requests fail.
6. The CLI ignores the web cooldown (4.12). `bin/build.sh` ships `bin/cleanup.php` and no other script of `bin/`.

### 4.12 Web cron: `POST /v1/cleanup`

For hosts without server cron, a web-cron service (e.g. cron-job.org) can start the cleanup of 4.11.

```
POST /v1/cleanup            dry run
POST /v1/cleanup?apply=1    deletes
Authorization: Bearer <CLEANUP_TOKEN>
```

1. **Off unless configured.** Without a usable `CLEANUP_TOKEN` (3.1: set, at least 43 characters) the route **isn't
   registered**, so every method on this path answers like an unknown path (`404 not-found`).
2. **A separate credential.** `CLEANUP_TOKEN` opens only this endpoint, and this endpoint accepts nothing else (no
   backend token, no machine token). The route lies outside the authentication of 4.3; the controller compares the header
   itself in constant time (`hash_equals`). Exactly one `Authorization: Bearer <token>` header is accepted.
3. **Only `POST`;** other methods get `405` as everywhere. Link previews, crawlers and prefetchers never send `POST`.
4. **Query:** a `token` parameter is refused with `400 invalid-body` ("send the token in the Authorization header"), so the
   secret doesn't end up in URLs and access logs. `apply` accepts only `1`; any other value is `400 invalid-body`. These
   checks come first and need no token.
5. **Order of checks:** query → token → address limit (wrong tokens only) → cooldown → lock → run.
   - Missing or wrong token → `401 invalid-token`. It counts against the per-address limit for rejected tokens (6.3);
     a blocked address with a wrong token gets `429 too-many-attempts`.
   - **The limit throttles noise; it is not the protection.** It only slows wrong tokens, and it does not slow the
     guessing of the right one. A request with the right token never touches the limiter, so a blocked address with the
     right token still gets `200`. This is deliberate: a shared cron-service address can't be locked out by someone else's
     wrong tokens. The security rests on the 256-bit random token, which is why the setup docs tell admins to generate it
     with the documented command and not to choose one.
   - **Cooldown:** a run may start at most once per **600 seconds** (default and minimum; `CLEANUP_COOLDOWN_SECONDS` can only raise it). An earlier call gets `429 cleanup-too-soon` with
     `Retry-After`. The start time is kept in a security store (6.1, fail closed) and is set **before** the lock check,
     so a call that finds the lock held (`409`) or that fails also starts the period.
   - **Lock** (5.8.8): a call during a run gets `409 cleanup-running`. A lock file that can't be opened is a generic
     `500 internal-error`.
6. **Run:** `CleanupOrphans` (5.8.6) with a deadline of **20 seconds** (default and maximum; `CLEANUP_DEADLINE_SECONDS` can only lower it) after the request came in (5.8.4). `200`:

   ```json
   {"applied": true, "complete": true, "checked": 143, "gone": 1, "deleted": 1, "failedDeletes": 0}
   ```

   | Field | Meaning |
   | --- | --- |
   | `applied` | `false` for a dry run |
   | `complete` | `false` if persons were left unchecked because the deadline passed (during the lookups or the deletes); the next run continues |
   | `checked` | Persons with entries that were looked at |
   | `gone` | Gone persons found (a dry run: that would be deleted) |
   | `deleted` | Entries actually deleted; always `0` in a dry run |
   | `failedDeletes` | Deletes that failed; the next run (after the cooldown) retries them |

   Failed deletes still give `200`; the admin sees them in the log.
7. **The response holds counts only,** no person IDs. The IDs go to the backend log.
8. **Aborts before deleting:** a service user without the persons right → `500 misconfigured`; ChurchTools problems →
   `502`/`503` as usual. Nothing was deleted. Web-cron services usually alert on these.
9. **What a stolen token can do:** start the same harmless cleanup, at most once per 10 minutes. It deletes only persons
   that ChurchTools confirmed one by one as deleted or archived, and gives no access to entries, settings or anything else.
   It can also starve `?apply=1` runs by sending dry runs within the cooldown, so the setup docs say to rotate
   `CLEANUP_TOKEN` if it may have leaked.
10. **Logs:** a missing or wrong token is a `warning` with the address; a refused run (lock) is `info`.

## 5. Units

These sections describe behavior per unit. Each numbered rule should map to at least one unit test.

### 5.1 Password policy (`PasswordPolicy`)

**Validation:**

1. The allowed characters are `a–z`, `A–Z`, `0–9` and the symbols `! @ $ % & * - _ + = ? .`. Any other character (for
   example a space, `#`, umlauts or emoji) is invalid. **This set is a contract with ct-radius**, which rejects any
   other character; changing it requires changing both (Q8).
2. The password contains at least one letter, one digit and one symbol.
3. Its length is at least `passwordLength`.
4. Its length is at most **128** bytes (UTF-8, like `strlen`). RSA-4096 with OAEP/SHA-256 can encrypt at most 446 bytes, so a longer
   password would make the encryption fail (Q8). The length is checked **first**, before any other rule runs, so huge
   inputs cost nothing.
5. Validation works on bytes (`strlen`): the length rules count UTF-8 bytes, so `ä` counts 2, `€` 3 and an emoji 4 (and
   is invalid anyway).
6. Each violated rule is reported (`too-short`, `too-long`, `missing-letter`, `missing-digit`,
   `missing-symbol`, `invalid-character`) for the `violations` member.

**Parity fixture** `shared/password-policy-cases.json` pins rules 1–6 for the backend (`PasswordPolicyTest`) and for
the extension's mirror (`password/rules.ts`, and with it the fake backend). It is a JSON list of cases
`{ "name": "...", "password": "...", "minLength": 14, "violations": [<codes>] }`; `violations` holds the codes in the
order the backend reports them (empty if valid). It covers the length boundaries, each missing class alone and
combined, every kind of forbidden character at the start, middle and end, and non-ASCII input near the limits: the
length counts UTF-8 bytes, so `ä` is 2 bytes, `€` 3 and an emoji 4.

**Generation:**

1. It produces exactly `passwordLength` characters.
2. The result always passes validation (rules 1–4).
3. Every character comes from a cryptographically secure random source, and so does the final shuffle (never
   `str_shuffle`, which uses a non-cryptographic generator).
4. `passwordLength` outside 12–64 is a configuration error (`misconfigured`, 3.2) and never reaches the generator. The
   generator additionally rejects lengths below 3 as a programming error (`InvalidArgumentException`).
5. The generator takes a `Random\Randomizer` with a cryptographically secure engine as a dependency, for
   choosing characters and for shuffling. Tests pass a randomizer with a fixed seed to check positions
   deterministically.

### 5.2 Encryption (`RsaPasswordCipher`)

1. The algorithm is RSA with OAEP padding, SHA-256 as hash and SHA-256 for MGF1. ct-radius decrypts with
   exactly these parameters.
2. The output is the base64-encoded ciphertext.
3. The same plaintext encrypted twice gives different ciphertexts (OAEP is randomized). Tests must not compare
   ciphertexts, only decrypt them with the test key.
4. An invalid, non-RSA or too-small public key (under 4096 bits) is reported as `misconfigured`, not as a
   generic encryption failure. Larger RSA keys (e.g. 8192 bits) are accepted.
5. The plaintext never appears in exceptions or logs.

### 5.3 Password store

This covers the lookup and write logic in `KvPasswordRepository`.

1. Entries are matched by `personId` using **one consistent comparison**: both sides are normalized to `int`.
2. New entries store `personId` as an integer.
3. **Read:** returns the ciphertext for `personId`, or "none". With duplicates it returns the entry with the highest
   value ID (see 4.5). Value IDs are compared as **integers** (`10` > `9`).
4. **Write:** if no entry exists, one is created. If one exists, it's updated. If several exist, the entry
   with the highest value ID is updated and all others are deleted, so the state heals itself.
5. **Delete:** removes all entries for `personId`. Doing nothing is fine if none exist.
6. The KV store has no transactions and no conflict detection. Two concurrent writes for the same person can still
   create a duplicate, but rules 3–5 guarantee it never blocks anyone and disappears on the next write.
   A value that disappears between reading and writing (a concurrent delete or heal) isn't an error: if
   the update of the newest entry gets `404`, the write creates a new entry; a delete that gets `404` counts as done.
   Only a `404` for the module or a category stays `500 misconfigured` (rule 10); creating fails in that case too.
7. Broken values must not crash reading or writing for other people:
   - A value without a valid `personId` (broken JSON, missing, wrong type) is skipped with a `warning` log entry.
     `personId` `0` is not "invalid" but reserved (rule 11).
   - A value with a valid `personId` but a missing or invalid `secondaryPwd` counts as that person's **corrupt entry**:
     reading ignores it (as if there were no entry for it), writing overwrites it (no duplicate appears next to it),
     deleting removes it.
8. A value must stay under the KV store limit of 10,000 characters. A 4096-bit ciphertext in base64 is 684 characters,
   so this is only a sanity check.
9. **Completeness check:** the KV endpoint returns all values with `meta.count` and doesn't paginate (measured:
   no `meta.pagination`, and `page`/`limit` are ignored). Every read checks that the number of returned values equals
   `meta.count`. If not, or if `meta.count` is missing or not an integer, it fails with `502 upstream-invalid` instead
   of answering "no entry" or creating a duplicate.
10. **Module and categories:** if the module `ctpassstore` or one of its categories doesn't exist, the answer is
    `500 misconfigured`. If ChurchTools answers `404` for a **cached** module or category ID (e.g. after a
    reinstall) when reading or creating values, or a category is missing from the cached IDs (e.g. the setup was
    completed later), the cached IDs are discarded and resolved once more within the same request; if that fails too,
    `500 misconfigured`. A `404` on update or delete isn't retried: it means the value is gone (rule 6). A `404` for
    the module or a category never becomes `entry-not-found`.
11. **Reserved `personId` `0`:** values with `personId` `0` belong to the self-test (4.8). The normal operations
    for persons ignore them **silently** (no warning): they're never returned, overwritten or deleted on behalf of a
    person, and they don't count as duplicates. Only the self-test reads, writes and deletes them. A leftover test value
    therefore disturbs nothing.
12. **`personIds()`:** returns every person ID that has at least one entry, each once, ascending. IDs are normalized
    (rule 1), broken values are skipped and logged (rule 7), and the reserved person ID `0` is never returned (rule 11).
    The cleanup (5.8) uses it.
13. **`deleteEntriesOf(list<PersonId>, Closure $mayStart): BulkDeleteResult`:** the cleanup's delete (5.8.6). It lists
    the category **once** and then, person by person, deletes every entry of that listing that belongs to the person
    (rule 5: duplicates and broken entries too; an entry already gone counts as deleted). Before each person it asks
    `$mayStart`; once that answers false, no further person is started and the rest is returned as not started. A
    person whose delete fails is returned with its message and the others continue. A failing listing propagates and
    nothing is deleted. Values of person ID `0` are never touched. `delete()` (rule 5) stays as it is for
    `DELETE /v1/entries/{id}`.

### 5.4 Settings (`KvSettingsRepository`)

1. Settings and the public key are loaded lazily and at most once per request.
2. They're cached across requests (6.1).
3. They're validated according to 3.2 (`SettingsParser`).
4. Missing optional lists (`access.machineClients`) mean "empty".
5. `access` is loaded and cached like `settings` (`SettingsParser` reads both). A missing `access` category or value, or a
   missing or invalid `groups.admins.groupId`, or a category the service user can't read, gives "no admins" and "no
   machine clients" with a `warning` (3.2); it never throws for content or rights. Only unavailable or rate-limited
   ChurchTools propagates.

### 5.5 Authentication (`Login`, `UserTokens`, `MachineTokens`, `TokenRules`, `PrimaryPasswordVerifier`)

1. **Token exchange** (`Login`): implements 4.4, including the group check for the `admin` claim (step 4). It's the only place where a user's ChurchTools token exists, and only
   for the duration of the request.
2. **Issuing and validating backend tokens:** implements the token format of 4.4 (and 4.4a for machine tokens). The
   rules (required claims, lifetimes, leeway, order of checks) live in the application layer (`TokenRules`,
   `UserTokens`, `MachineTokens`); only signing and verifying is delegated to a small, well-known JWT library
   (`TokenCodec`, firebase/php-jwt). Validation pins the algorithm and checks `iss`, `aud`, `exp` and `nbf`.
3. **Primary password check:** `POST /api/login` with the caller's username and password. The username comes from
   the `username` claim of the caller's backend token (4.4), never from the request.
   - The check passes only if ChurchTools answers `200` **and** the person ID in the response equals the token's
     `sub`. A different person (e.g. a username that was reassigned meanwhile) counts as a wrong password and is
     logged as `warning`.
   - Network errors, timeouts and `5xx` count as `upstream-unavailable`, not as a wrong password, and
     they don't count against the rate limit: ChurchTools couldn't be asked. A `429` (`upstream-rate-limited`) or an
     answer the backend doesn't understand (`upstream-invalid`) isn't a wrong password either, but **it counts** against
     the rate limit, because the attempt reached ChurchTools. Otherwise a lockout that ChurchTools answers with `429`
     would let every attempt through.
   - Only the statuses `success`, `totp` and `twoFactorSetup` mean "password correct". Any other status in a `200` is
     `upstream-invalid`, never a pass.
   - Rate-limited (6.3).
   - The response creates a ChurchTools session; its cookie is discarded. No CSRF token is sent with `/login`.
   - **Two-factor authentication (Q13):** for users with two-factor authentication, ChurchTools answers `200` with
     `status: "totp"` (or `"twoFactorSetup"`) when the password is correct but the second factor is still missing. This
     counts as a **correct** primary password. The check only confirms that the user knows their password; the second
     factor protects the ChurchTools login itself, not this confirmation. Wrong passwords still give `400` and fail.
     This behavior is documented for admins in the setup docs.

### 5.6 ChurchTools client (`ChurchToolsClient`)

A small client of our own, built on Guzzle, instead of the `churchtools/php-client` library (D1). All
ChurchTools communication goes through it.

1. **Interface:** one PHP interface covering exactly the calls the backend needs:
   - `exchangeAuthorizationCode(code, redirectUri, codeVerifier)` and the two user calls `whoami(bearerToken)`,
     `globalPermissions(bearerToken)` (4.4)
   - `verifyLogin(username, password)` (5.5)
   - `getModuleByKey(key)`, `getCategories(moduleId)`, `getValues(moduleId, categoryId)`, `createValue(…)`,
     `updateValue(…)`, `deleteValue(…)` (service user)
   - for the self-check: the service user's own `globalPermissions`
   - persons (service user, D7, D8): `personStatus(id)`, `activePersonIds(ids)` and `personDepartmentIds()` (rules 11 and 12)

   Services depend on the interface only, so unit tests can use a fake implementation.
2. **Authentication:** user calls send the user's OAuth token as `Bearer`. KV calls send the service user's token as
   `Login`. All authenticated calls send `X-OnlyAuthenticated: 1`, so ChurchTools answers `401` instead of serving
   anonymous data. The client never logs tokens or passwords.
3. **Stateless:** no cookie jar and no sessions are kept between calls.
4. **URLs:** the base URL is normalized to end with `/`, and relative paths never start with `/`. This prevents the
   usual URL-joining mistake where `/api` gets dropped.
5. **Timeouts:** one central connect/request timeout for all calls (default 5 s, `CT_TIMEOUT_SECONDS` in `config/tuning.php`, 2–15 s).
6. **Transport security:** TLS certificate verification is always on (Guzzle's `verify` is never disabled), and
   redirects aren't followed, so credentials never go to another host.
7. **Error mapping:**

   | ChurchTools response | Result |
   | --- | --- |
   | `401` / `403` on a user call | not authenticated / not permitted |
   | `401` / `403` on a service-user call | configuration problem (`misconfigured`) |
   | `404` | not found |
   | `429` | rate-limited, including `Retry-After` (seconds or HTTP date; missing or unparsable counts as 60) |
   | Network error, timeout, `5xx` | upstream unavailable |
   | A body that isn't the expected JSON | upstream invalid |

   Each case is its own exception type, so the error middleware can turn it into the problem types of 4.9.
8. **No retries** inside a request (see 6.2). The only exception is the one-time re-resolution of module and category
   IDs (5.3.10).
9. **Responses:** JSON is decoded into plain arrays and unwrapped from ChurchTools' `data` envelope. Only the fields
   the backend uses are read.
10. **CSRF:** REST write requests with a login token work without a CSRF token (measured 2026-11). The client is built so that
   fetching one from `GET /api/csrftoken` can be added in one place if ChurchTools starts requiring it.
11. **`personStatus(int $personId): PersonStatus`** is `GET /persons/{id}` with the service user's credential:

    | ChurchTools answer | Result |
    | --- | --- |
    | `404` that is ChurchTools' JSON error for **this** person: JSON content type, an object whose `message` is exactly `Person [<id>] not found.` (measured) | `Gone` (a deleted person and a never-used ID look the same) |
    | Any other `404` (an HTML page of a proxy, firewall or maintenance page, another ID, no `message`) | `InvalidResponseException` (`upstream-invalid`): `Gone` deletes for good, so only ChurchTools' own answer counts |
    | `200`, `data.id` is the requested ID and `data.isArchived` is `true` | `Archived` |
    | `200`, `data.id` is the requested ID and `data.isArchived` is `false` | `Active` |
    | `403` | `ServiceCredentialRejectedException` (`misconfigured`): the service user lacks the persons right. **Never** read as "gone". |
    | Anything else (`401`, `429`, `5xx`, timeout, no `data`, `data.id` not the requested ID, `isArchived` missing or not a boolean) | The exception of rule 7 |

12. **`activePersonIds(list<int> $personIds): list<int>`** is `GET /persons?ids[]=…&limit=<n>` with the service user's
    credential, at most **100** IDs per call (`limit` equals the number of IDs; ChurchTools' default page size is 10).
    More than 100 → `\InvalidArgumentException` (callers chunk).
    - It returns the IDs of the returned persons whose `isArchived` is exactly `false`. Missing, deleted, archived and
      invisible persons simply aren't in the result; the method never says why.
    - The answer is checked like the KV values (5.3.9): `meta.pagination.total` must equal the number of returned
      persons, and every returned ID must have been asked for. Otherwise `InvalidResponseException`.
    - **`personDepartmentIds()`** is `GET /person/masterdata`, the IDs in `data.departments[]`; the persons right (4.8)
      needs `view alldata` for each of them.

### 5.7 Middleware

1. **Order:** security headers → CORS (answers preflights) → HTTPS check → error handling → routing (`HEAD` is `405`)
   → authentication → request syntax → authorization → endpoint, matching the order of checks in 4.1.
2. **Error middleware:** turns every exception into a problem details response (4.9). It logs internal errors with a
   stack trace and returns only a generic `detail` for `internal-error`.
3. **Auth middleware:** implements 4.3 and attaches the authenticated principal (person or machine client, typed) to
   the request.

### 5.8 Gone persons and cleanup (`PersonDirectory`, `GonePersons`, `CleanupOrphans`)

1. **`PersonDirectory`** (port): `exists(PersonId): bool` (true only for an active person; the authoritative single
   lookup), `confirmedActive(list<PersonId>): list<PersonId>` (may leave out active persons, never includes others) and
   `assertReadable()` (throws `PersonsNotReadableException`, reason `ServiceUserRejected` → `500 misconfigured`, if the
   service user lacks the persons right). The application knows only "exists or not"; archiving stays behind the port.
2. **`ChurchToolsPersonDirectory`** implements it on the client (5.6): `exists()` is true only for `Active`;
   `confirmedActive()` chunks into calls of 100; `assertReadable()` checks the service user's permissions and the
   department list (4.8) and names the missing parts: `The service user can't read persons (missing: …); see docs/setup.md.`
3. **`CachedPersonDirectory`** wraps another directory for the existence checks of 4.5 and 4.6 (not for the cleanup).
   `exists()` answers true from the cache if the person was confirmed within the last **600 seconds** (default and maximum; `PERSON_CACHE_SECONDS` can only lower it); otherwise it asks
   the inner directory and caches a true answer. **False is never cached.** The other two methods pass through. The
   cache is one record (`persons-active`) in the signed file cache (6.1, fail open): a map from person ID to expiry, with
   expired IDs dropped on every write. An expiry is only trusted if it lies within the next configured person-cache time (default 600 seconds); a record
   claiming more is a miss for that person. A broken record is a miss. Concurrent writers may lose an update, which costs one
   more lookup.
4. **`GonePersons::find(list<PersonId>, ?DateTimeImmutable $deadline): GoneResult`** is the only code that decides who is
   gone (D8):
   1. `confirmedActive()` on all of them (the batch pre-filter).
   2. For every person not confirmed, one after another and never in parallel (parallel calls ran into connection
      timeouts at ChurchTools): `exists()`. False → gone.
   3. If the deadline has passed (by the `Clock` port) before a single lookup starts, the remaining persons go to
      `unchecked` instead. The pre-filter isn't bounded by the deadline.

   `GoneResult` has `gone` and `unchecked`. Any failure propagates.
5. ~~`GoneAdmins::find(Settings)`~~ **Removed (D9).** Admins are members of a ChurchTools group, not a list in the settings.
   Membership lives in ChurchTools, and a deleted or archived person can't log in, so there's nothing to report. The
   cleanup reads no admin list and the service user needs no group right.
6. **`CleanupOrphans::run(bool $apply, ?DateTimeImmutable $deadline): CleanupReport`:**
   1. `assertReadable()`.
   2. Read the person IDs with entries (5.3.12) and the settings.
   3. `GonePersons::find()`.
   4. **Only after steps 1–3 succeeded,** and only with `$apply`: delete the entries of the gone persons with the
      repository's `deleteEntriesOf()`. It lists `passwordStore` **once** for all of them and, per person, removes
      every entry of that listing (like `delete()` of 5.3.5: duplicates and broken entries too); a person whose delete
      fails is reported and the others continue. With a deadline, no delete starts after the deadline: a started
      person is finished, the remaining gone persons go to `unchecked` (not reported as gone, so `complete` is false)
      and the next run continues. To leave time for the deletes, the single lookups of step 3 only start during the
      **first half** of the time up to the deadline. Persons in `unchecked` are left for the next run; since deleted
      entries leave the store, every run makes progress.
      **Accepted race:** the deletes work from the listing made in this step. A person who is restored in ChurchTools
      and sets a new password while the run is going on can lose that password (the new password updates the listed
      entry, which is then deleted). The window is the length of one run (seconds); the person just sets it again.
      Entries created after the listing are never touched.
   5. Return the report: persons checked, gone IDs, unchecked IDs, failed deletes. The exit code of 4.11 is 1 if there
      are failed deletes, else 0.

   If any lookup fails, the use case throws and **nothing is deleted**. A delete that fails in step 4 is logged
   (`warning`) and recorded; the run continues with the other persons, and the next run retries. Deletions and the summary
   are logged at `info`.
7. The cleanup uses the **uncached** directory: it must never act on a cached answer.
8. **`CleanupLock`:** an exclusive, non-blocking `flock` on `cache/cleanup.lock` keeps two runs (CLI or web) from
   overlapping. The folder `cache/` is created if missing; the lock file gets mode `600`. "Cannot open the lock file" (`CleanupLockUnavailableException`)
   is different from "lock held" (`tryAcquire()` returns false). The operating system drops the lock when the process ends.
9. **`CleanupCooldown`:** `start()` records the start of a web run in the security store under the name `cleanup:web-cron`
   and throws `CleanupTooSoonException` (`429 cleanup-too-soon`, with the seconds left) if the last start is less than 600
   seconds ago.

## 6. Non-functional requirements

### 6.1 Performance and caching

The security stores (`jti` replay cache, rate-limit counters;
`SignedFileStore`) exist; the rules on locking and bounded size below are built, with their check in
`/v1/test`.

- **Goal:** a typical request makes as few ChurchTools calls as possible. With backend tokens (4.3) authentication
  costs none; with the cache, a typical request only costs the calls to the `passwordStore` values.
- **Cached, with TTLs:**

  | Data | Proposed TTL | Effect |
  | --- | --- | --- |
  | Module ID, category IDs | 1 hour (default, 300 s to 24 h, see `config/tuning.php`) | These only change on reinstall |
  | Persons confirmed active | 10 minutes (default and maximum, see `config/tuning.php`) | A deleted or archived person is locked out of `GET` and `PUT` of their entry within 10 minutes (D7, 5.8.3). Only "exists" is cached, never "gone". |
| Settings, `access`, public key | 5 minutes (default and maximum, see `config/tuning.php`) | Changes to machine clients and their keys and to the public key take up to 5 minutes to apply. For admins: a new member is admin at their next login; a removed one stays admin until their token expires (up to 15 minutes); a changed `groupId` applies after up to 5 minutes (cache) plus a new login. Chosen 2026-11-11 over 60 s so that steady RADIUS traffic reloads the settings only once every 5 minutes. |

- `passwordStore` values are **never** cached. Reads must always see the latest write.
- **Cache backend:** a file cache outside the web root. No APCu, to keep the backend lean (Q3).
- **Cache integrity:** cache files contain no secrets and are stored as JSON (never `serialize`/`unserialize`). Each
  entry is signed with an HMAC whose key is derived from `JWT_SECRET`, and each cache file records an identifier of
  that key (a hash, not the key). Files are created readable and writable only by PHP (`600`, folder `700`, or the group variant of 3.1), so
  other users on shared hosting can't plant settings such as the admin group in `access`. Cache keys are hashed before they're used as
  file names.
- **Invalid entries** are handled differently for the two kinds of cache:

  | Situation | Settings and ID cache | Security stores (`jti` replay cache, rate-limit counters) |
  | --- | --- | --- |
  | Key identifier is old (`JWT_SECRET` was rotated) | Not trusted; reloaded from ChurchTools | **Cleared** and started over. This reopens a replay window of at most 300 seconds for tokens that were already intercepted, and resets the counters; only an admin can rotate the secret. |
  | Key identifier is current, but the HMAC is wrong or missing (tampering) | Not trusted; reloaded from ChurchTools; `error` logged | **Fail closed:** the affected requests are rejected (`500 misconfigured`) and an `error` is logged, until the admin clears the cache folder |

- **Failure behavior:** if the settings or ID cache can't be read or written, the backend loads from ChurchTools (slower,
  but correct). The security stores **fail closed**: if they can't be read or written, the affected requests are
  rejected (`500 misconfigured`). The backend is publicly reachable, so the security stores are never weakened to
  "best effort".
- **Locking (security stores):** every read-modify-write of a record holds an exclusive `flock` on the record's lock
  file, from reading to writing; the data file is replaced atomically with `rename`. This needs a cache folder on a
  file system where `flock` works between PHP processes (a local disk, not a network share without lock support). If
  the lock can't be taken, the request fails closed. `/v1/test` checks that locking works (4.8).
- **Bounded size (security stores):** the backend has no cron, so nothing may grow without limit, and nothing may be
  created per request by an unauthenticated caller without a fixed upper bound:
  - **Inside a record:** expired items (`jti` pairs past their `exp`, attempts outside the window) are removed on every
    write of that record.
  - **Number of records:**

    | Store | Records | Bound |
    | --- | --- | --- |
    | `jti` replay cache | one per registered machine client | number of clients |
    | Primary-password attempts | one per **authenticated** person who entered a primary password | number of persons |
    | Per-address limit (6.3) | a **fixed** number of buckets (e.g. 256); the address is hashed into one, plus one global login record | fixed |
    | Last seen settings (`audit:settings`, 6.4) | **one** record: the enabled machine clients (ID, sorted permissions, key fingerprints), the admin group ID and `backendUrl`, as last seen | one record, rewritten when they change; its size follows the configured clients |
    | Machine-client usage (`usage`, 6.4) | **one** record with one entry per configured client that made a request (key `c:<id>`): start of its hour, request count, at most `MAX_ADDRESSES + 1` (11) addresses | entries only for authenticated clients; loading `access` drops the entries of clients no longer configured, and every write drops entries whose hour began 14 days ago or more (the log's retention), logging their pending summary first |

    Per-address records are never one file per address: IPv6 gives an attacker practically unlimited addresses, and
    lock files are never deleted (deleting one under a waiting process breaks the lock). Two addresses sharing a bucket
    share its counter, which the generous limits allow for.
  - **Size of a record:** a `jti` record holds at most one entry per request of that client in the last 330 seconds
    (300 s lifetime plus 30 s leeway), and each update rewrites it. Only a holder of the client's private key can make
    it grow, and only the client itself is slowed down by it.
  - `/v1/test` reports the number of files in the cache folder and fails above **10,000** (4.8).
- Consumers matter too: ct-radius starts a new process per RADIUS request and has no cache of its own, so every login
  reaches the backend.
- **Store size.** The KV store has no read of a single value (`GET …/customdatavalues/{valueId}` answers `405`) and
  ignores every query parameter of the list, so every read and write lists the whole `passwordStore` (about 0.8 KB per
  entry, 400 KB at 500 entries). Measured with the `Load` suite (6.6) against the test instance, up to 500 entries:
  - From a hosted server (a shared web host in a data centre), reads are fast enough at every size: about 0.13 s
    cached and 0.19 s uncached at 500 entries (median); ChurchTools answers the list in about 55 ms at every size, and
    decoding it in PHP takes a few milliseconds. The list grows by about 9 ms per 100 entries.
  - From a slow connection (a home or mobile network), the download dominates: above about 50 entries a read takes
    more than the targets below.
  - Targets: a machine read below 1 s (p95) uncached and 0.5 s cached, a `PUT` below 3 s, the self-check below 10 s,
    a web-cron cleanup call within its budget and a CLI run below 5 minutes. All are met at 500 entries from a hosted
    server; the cleanup of 20 gone persons among 500 entries took one web call.

### 6.2 ChurchTools rate limit and availability

- ChurchTools allows about 600 requests per minute **per IP**, and all backend traffic shares one IP.
- When ChurchTools answers `429`, the backend doesn't retry within the request. It answers
  `503 upstream-rate-limited` with `Retry-After: 60` (or ChurchTools' value, if larger) (Q14).
- Timeouts or connection errors → `502 upstream-unavailable`.
- **Call budget for unauthenticated requests.** Because the 600/min are shared, an unauthenticated caller must
  not be able to spend them. With the settings cache, a forged or unknown token costs **0** ChurchTools calls; only
  `POST /v1/auth/token` costs calls (the code exchange and the two user calls of 4.4), and it's limited per address
  (6.3). Failures of ChurchTools while loading the settings are remembered briefly (its Retry-After for 429,
  otherwise 10 s), so an outage doesn't multiply calls. If the cache folder can't be written, every request loads
  again; `/v1/test` reports that misconfiguration.

### 6.3 Security

- Primary-password attempts are limited per **caller** (the authenticated person, not the target entry):
  - Wrong passwords count, and so do attempts that ChurchTools answered with `429` or something unexpected (5.5.3).
    Only outages (network error, timeout, `5xx`) don't count.
  - The limit applies to `PUT` and `DELETE` alike.
  - After the 5th wrong password within a sliding window of 15 minutes, every further attempt gets
    `429 too-many-attempts` without calling ChurchTools, until 15 minutes after that 5th failure. Four failures don't
    block; five failures spread over more than 15 minutes don't block either.
  - Attempts during a block are neither checked nor counted, so they don't extend it. `Retry-After` gives the
    remaining seconds of the block.
  - A correct password resets the counter.
  - An attempt counts from the moment it starts, in the same atomic step that checks the block, and is
    withdrawn again if ChurchTools can't be asked. So parallel requests can't run more than 5 checks; while 5 attempts
    are still in flight, further ones get `429` as well.

  This protects accounts, and it prevents the backend's IP from being locked out by ChurchTools.
- **Per-address limit** for requests that come before or without authentication:
  - It applies to `POST /v1/auth/token` (every request counts, checked before the body is read) and to requests
    rejected with `401 invalid-token` (a forged token as well as a malformed `Authorization` header). The token is verified first: a valid token never touches the limit (otherwise
    one address's garbage tokens would lock out others behind the same bucket, machine clients included), and a
    missing or expired token doesn't count.
    Exceeding it gives `429 too-many-attempts` with `Retry-After`, **without** calling ChurchTools.
  - The address is `REMOTE_ADDR`; IPv6 addresses count per `/64` prefix, because one host usually has a whole `/64`.
  - Limits are generous and windows short, so a parish behind one NAT address isn't locked out by one person's
    mistakes (Q26): at most **30** `POST /v1/auth/token` requests and **60** rejected tokens per address and
    minute, kept in **256** buckets. A block lasts until the window has passed.
  - A wrong or missing `CLEANUP_TOKEN` on `POST /v1/cleanup` counts in the same rejected-token bucket as a forged
    backend token. The right `CLEANUP_TOKEN` never touches the limit, so it always passes, also from a blocked address
    (4.12).
  - A global cap of **100** logins per minute across all addresses keeps logins below half of ChurchTools' budget,
    however many addresses an attacker has (ruling 2026-11-10, confirmed 2026-11-11). A refused login counts in
    neither the address bucket nor the global record. While a flood lasts, logins from everyone are refused; existing sessions (15-minute tokens)
    and machine clients keep working.
  - It's kept in a fixed number of buckets (6.1), and it fails closed for the login like the other security stores.
- The client IP address is always `REMOTE_ADDR`. `X-Forwarded-For`, `X-Real-IP` and `Forwarded` are ignored, because
  shared hosting has no trusted proxy configuration.
- Nothing outside `public/` is reachable over HTTP. Directory listings are off (`.htaccess`).
- Logs never contain passwords (primary, secondary or generated), tokens, codes or ciphertexts.
- The backend never receives a user's permanent ChurchTools login token (4.3, 4.4).
- **Long-lived secrets and how to rotate them:**

  | Secret | Where | Rotation |
  | --- | --- | --- |
  | Service user's login token | `credentials.php` | Change the service user's password in ChurchTools (this invalidates the token at once; measured 2026-11-10), fetch the new token (`GET /persons/{id}/logintoken` returns a new one), update `credentials.php` |
  | OAuth client secret | `credentials.php` | ChurchTools can't rotate it: delete and recreate the OAuth application, update `credentials.php` and the users' login right |
  | `JWT_SECRET` | `credentials.php` | Replace it; all backend tokens become invalid and users log in again silently |
  | Machine client private key | Only on the machine client | Register a second public key, switch the client to the new key, remove the old one |
  | `CLEANUP_TOKEN` | `credentials.php` and the web-cron service | Generate a new one, put it in both places. Rotate it if it may have leaked (4.12). |

  The first three can also be replaced together: delete `config/credentials.php` over FTP and run the
  extension's setup wizard again (4.10). It sets a new random password for the service user (which invalidates the old
  token) and creates a new OAuth client; the backend fetches the new token and generates a new `JWT_SECRET`.
- **Setup mode is open to the first caller** (4.10, D6). Between the upload and the setup, anyone who finds the
  backend's URL can configure it. Accepted (ruling 2026-11-11), because:
  - They can only connect it to an instance where they have a working login and an OAuth client, which in practice
    means their own instance. A member of the real instance can't create an OAuth client there.
  - The real admin always notices: the wizard gets `409 already-configured` or values that don't match, and its own
    OAuth login against the backend fails. The fix is to delete `credentials.php` over FTP.
  - No passwords exist yet at that point. The worst case is a blocked setup, not a data leak.
  - The setup docs tell the admin to run the wizard right after the upload, without a break.

### 6.4 Logging

- PSR-3 logger (Monolog) writing to `logs/app.log`.
- Configurable level (`LOG_LEVEL`, default `info`, 3.1). The log rotates daily (Monolog's
  `RotatingFileHandler`: `logs/app-YYYY-MM-DD.log`), keeping 14 files.
- **What gets logged:**

  | Level | Events |
  | --- | --- |
  | `warning` | Denied access, with person ID and IP address; a wrong `CLEANUP_TOKEN`; a failed delete in the cleanup; a missing or invalid admin group or machine-client setting; a `404` or `403` for a person's groups at login; a security-store record for the change log or the usage summary that can't be used or fails its integrity check (both fail open: the request goes on) |
  | `notice` | A change of what decides who may read every password, compared with the last seen values (`audit:settings`, 6.1) when settings or `access` are loaded from ChurchTools: the **enabled machine clients** (each as ID, sorted permissions and key fingerprints as the extension shows them, never a key or a name; „Added“, „Removed“, „Now enabled“), the **admin group** ID and the **backend address** (`backendUrl`), each with old and new value; the first load logs them once as „first seen“. The order of clients, keys and permissions is no change. |
  | `info` | Logins; password changes and deletions, attributed: „User 100 set the password of person 10.“ / „… deleted the password of person 10.“ (the principal is a user or a machine client; a delete is logged as the request, also when nothing existed); cleanup deletions and summaries; per machine client a **usage summary** at most once per hour (3600 s): the first request after the hour logs the request count and up to 10 addresses (more: „more than 10 addresses“) since the last summary; the first request in 14 days logs „first request in the last 14 days“; entries dropped from the `usage` record (6.1) log their pending summary first, so no hour is lost |
  | `error` | Upstream errors, configuration problems |

- Values written to the log are escaped, so control characters or newlines in input can't forge log lines: in the
  message and in context strings, ASCII controls (newlines included) become `\xNN`; in valid UTF-8 the other Unicode
  controls, format characters (`\p{Cc}`, `\p{Cf}`, e.g. the bidi override U+202E or U+200B) and U+2028/U+2029 become
  `\u{XXXX}`, so they can't reorder or split what a reader sees (e.g. in a logged backend address). In invalid UTF-8
  the byte sequences of the most important of them are escaped byte-wise.
- The backend version is part of the context of every `error` entry (PHP has no single startup moment).
- IP addresses and person IDs are personal data. They're logged only to detect abuse, and deleted with the rotated log
  files after 14 days. Document this for admins.

### 6.5 Platform and deployment

- **PHP:** `^8.3`; tested with 8.3, 8.4 and 8.5 (D3).
- Runs on ordinary shared hosting with Apache and `.htaccess`. No daemon, no database, no shell access needed at
  runtime.
- The `bin/build.sh <target>` build script produces an upload-ready folder from the committed files of git `HEAD`
  (only a fixed list of tracked paths; untracked, ignored and uncommitted files never ship). It sets sensible
  permissions there, and the setup docs list the target permissions for both hosting cases (3.1), because uploads don't
  keep them.
- Installation without a shell (D6):
  - `bin/build.sh` is the build script: the release workflow and developers use it. Admins don't run it. The release
    workflow builds an upload-ready zip, `ctpassstore-backend-x.y.z.zip`, with `vendor/` installed `--no-dev`, and
    without `credentials.php` or dev files. The build ships only tracked files, and fails if `vendor/` holds dev tools
    (6.6).
  - The admin uploads the zip's contents by FTP, sets `public/` as the web root and **right away** runs the extension's
    setup wizard, which configures the backend through `/v1/setup` (4.10). The backend sets its own file modes
    (3.1), because uploads don't keep them.
  - Developers run `composer install`.
- **Versioning** follows [`versioning.md`](versioning.md): backend and extension share `MAJOR.MINOR`; tags are
  `backend-v*.*.*`. The release check fails if the backend's `MAJOR.MINOR` differs from `extension/package.json`. The
  login answer (4.4) carries the version so the extension can compare.
- The backend reports its version in the `/v1/test` response and in every `error` log entry: `x.y.z` for a commit
  tagged `backend-vx.y.z`, `x.y.z+<sha>` (7-character sha) for other commits. There is no `-dirty` form: the build
  uses the committed `HEAD` only.

### 6.6 Quality gates

- PHPStan at an agreed level. Start with a baseline, then raise the level step by step.
- A code-style check.
- **Five test layers**, each its own PHPUnit suite and folder:

  | Layer | Suite / folder | What it tests | Runs |
  | --- | --- | --- | --- |
  | Unit | `Unit` / `tests/Unit` | Single classes in isolation (validator, encryption, store logic, token checks, error mapping) | CI, every push |
  | API | `Api` / `tests/Api` | The complete Slim app in-process: real HTTP requests and responses, ChurchTools replaced by a fake implementation of the client interface (5.6). The whole authorization matrix, every status code and every problem type are covered here. | CI, every push |
  | Build | `Build` / `tests/Build` | The real `bin/build.sh` on a throwaway git repository: what ships, what doesn't, the version string, the permissions, the `vendor/` check. | CI, every push (PHP 8.3) and before every release |
  | Contract | `Contract` / `tests/Contract` | Only what a fake can't prove: that ChurchTools really behaves as assumed (KV read/write and `meta.count`, service-user permissions, primary password check, OAuth code exchange errors), plus a few smoke tests against the running backend. Needs a test instance. | By hand, before each release |
  | Load | `Load` / `tests/Load` | The backend under realistic data sizes (up to 500 entries): response times of reads and writes, and the gone-persons cleanup. Needs a test instance and an admin token. | By hand, on demand (about 15 minutes) |

  Neither the unit nor the API layer needs network access.
- **Keeping the fake honest:** the contract cases for the ChurchTools client are written once and run against both the
  real client (contract layer) and the fake (unit layer). The API layer is only as good as the fake, so the fake must
  pass the same cases as the real ChurchTools.
- **Forbidden functions** (`eval`, `unserialize`, `exec`, `str_shuffle`, `rand`, `mt_rand`, loose comparison of
  secrets, …) are banned through a PHPStan rule set (e.g. `spaze/phpstan-disallowed-calls`), not through brittle
  source scans in tests.
- A GitHub Actions workflow runs on every push and pull request, for PHP 8.3, 8.4 and 8.5:
  - `composer validate`
  - `composer audit`
  - code style
  - PHPStan
  - unit and API tests
- **An architecture test:** `Domain` and `Application` import nothing from `Infrastructure`, `Http` or `Config`.
- **The build from the commit** (`bin/build.sh`, 6.5): it ships only a fixed list of tracked paths of `HEAD`, so no
  real `credentials.php`, no dev files (tests, `phpunit.xml`, fixtures) and nothing untracked or ignored reaches the
  folder. It fails if `vendor/` holds PHPUnit, PHPStan or PHP-CS-Fixer, if `vendor/autoload.php` or `version.txt` is
  missing, or if the archive or the built folder holds a symbolic link; once the folder is assembled, every failure
  says not to upload it. Uncommitted or untracked changes give a warning naming the built commit. The `Build` suite pins the layout, including that `public/` holds only `index.php` and `.htaccess`. There
  is no content scan of the built folder: gitleaks and `scripts/check-private.mjs` scan the tracked content (accepted
  risk #73 in the threat model).
- **A release workflow on tags `vX.Y.Z`:** a release check verifies that the tag, the version and a dated CHANGELOG
  section agree; the CHANGELOG section becomes the release notes.
- The contract suite isn't part of the default test run or the CI. Run without its configuration (`phpunit.xml`,
  fixtures), it aborts with a clear message naming what's missing. It's never reported as passed.

## 7. Open questions

No open questions.

**Answered 2026-11-13:** Q22 (admin role from a ChurchTools group, checked at login; `access` category; D9).

**Answered 2026-11-12:** Q16 (cleanup of entries of deleted and archived persons: a CLI script for server cron, 4.11, and a
web-cron endpoint protected by its own token, 4.12; plus the read check of 4.5 and 4.6; D7, D8).

**Answered 2026-11-10 by accepting the proposal:** Q26 (per-address limit: 30 logins and 60 rejected tokens per
address and minute, 256 buckets, see 6.3).

**Answered 2026-11-01 by accepting the proposals:** Q4 (an admin's own primary password is checked), Q5 (`DELETE`
needs the primary password), Q6 (wrong primary password → `403`), Q7 (`passwordLength` 12–64), Q8 (character set
stays; maximum 128), Q9 (duplicates: newest wins, healed on write), Q10 (invalid ID → `400`), Q11 (`/test` for admins
only; write test with `?write=1`), Q14 (ChurchTools `429` → `503` right away), Q17 (plain HTTP rejected), Q18
(configurable `LOG_LEVEL`), Q20 (`/v1/` prefix), Q21 (backend token: 15 minutes, HS256), Q23 (`readAccessUsers`
removed), Q13 (two-factor users: a correct password counts even while the second factor is pending; documented, see
5.5.3).

**Answered earlier:** Q1 (authentication; users via OAuth, D4), Q3 (cache; file cache only), Q2 (PHP version, D3), Q12 (error format, D2), Q15 (token
cache; replaced by Q21), Q19 (machine clients; signed JWTs, D5), Q24 (person and group lookups for ct-radius;
deferred to a possible second step, see section 9), Q25 (no exclusion of easily confused characters like `0`/`O`
from generated passwords; security comes first, the full character set stays).

## 8. Decisions

### D1. Own ChurchTools client instead of `churchtools/php-client`

**Decided 2026-09-30.** The backend dropped the `churchtools/php-client` library (it was taken
from the fork `lub90/ct-php-client`, branch `dev-version/3.126.2`). It uses its own thin client instead, as described in
[5.6](#56-churchtools-client-churchtoolsclient).

**Why:**

- **We use very little of it:**
  - `SimpleClient`, a 72-line wrapper around Guzzle
  - `GeneralApi::getWhoami()`
  - `Configuration`, `ApiException` and one response model
- **Deployment size:** the library is 59 MB and about 3,800 PHP files, out of 67 MB of dependencies. That makes
  uploads to shared hosting slow, and some hosts limit the number of files.
- **The fork dependency goes away.** No more depending on a branch of a fork.
- **Control:** the error handling this spec requires (`429`, outages vs. invalid tokens, central timeouts) is simpler
  in our own code than on top of generated classes.
- **Testability:** a small interface is easy to fake in unit tests.

**Not a reason: runtime speed.** Measured locally with PHP 8.3, the library costs about 2 ms per request with OPcache
and about 10 ms without. That's negligible next to 5–7 ChurchTools round trips per request. Speed improvements come
from caching (6.1) and from backend tokens (4.3).

**Cost:** about 150–200 lines plus unit tests. We give up generated, typed response models.

**Order:** implement this before the unit tests for authentication and the store, so those tests target the new
interface right away.

### D2. Errors as RFC 9457 Problem Details

**Decided 2026-11-01.** All error responses use `application/problem+json` (4.9).

**Why:** it's a standard that clients, libraries and logging tools understand, so we don't invent and document our own
format. The `type` URI distinguishes problems that share a status code; most importantly, "no entry" from "wrong URL"
(both `404`), which ct-radius can't tell apart with the old API. `detail` lets configuration errors (`500 misconfigured`)
explain exactly what to fix.

**Consequence:** a breaking change for all clients. They switch on `type`, not on free-text messages.

### D3. PHP `^8.3`

**Decided 2026-11-01.** The backend requires PHP 8.3 or newer and is tested with 8.3, 8.4 and 8.5.

**Why:** it must run on ordinary PHP web hosting and on a reasonably long-supported version. PHP has no LTS; each
version gets security fixes for four years. 8.2's end in December 2026 is too close, 8.3's is December 2027, and 8.3 is
widely available on shared hosting. The minimum is raised when 8.3 reaches its end of life.

### D4. User login via ChurchTools OAuth, then backend-issued tokens

**Decided 2026-11-01.** Users no longer send their permanent ChurchTools login token to the backend. The extension
logs them in through ChurchTools' OAuth server (authorization code with PKCE, confidential client, `scope=api`), the
backend exchanges the code, checks identity and the `view` permission once, discards the ChurchTools tokens and issues
its own short-lived JWT (4.4).

**Measured on a ChurchTools test instance (2026-11-01):**

- OAuth applications can be created through `POST /api/oauthclients`. Users need the per-client right "Bei Drittsystem
  via ChurchTools-Benutzerkonto einloggen".
- Only the scopes `api` and `DEFAULT` exist. `openid`, `profile`, `email` and others are rejected; there's no OpenID
  Connect discovery.
- The access token is an RS256 JWT (`sub` = person ID, `aud` = client ID, `iss` = the application's name, `scopes`),
  valid for 1 hour. Refresh tokens work.
- The REST API accepts the token as `Bearer` only with the `api` scope. `/oauth/userinfo` rejects it. No public key is
  published for verifying the JWT locally.
- `prompt=login` and `max_age` are ignored. After the first consent, ChurchTools redirects without any visible step.

**Why:** the backend never sees permanent credentials of users. Authorization needs no ChurchTools call per request.
Tokens expire on their own.

**Accepted downsides:**

- The consent text for `scope=api` is broad.
- Each instance needs an OAuth application and a per-user right; the setup wizard provisions both.
- Revoked rights take effect only when the backend token expires (Q21).
- The primary password check remains, because OAuth can't force a fresh login.

### D5. Machine clients authenticate with JWTs they sign themselves

**Decided 2026-11-01.** Machine clients such as ct-radius sign a JWT per request with their own Ed25519 private key;
the backend verifies it with the registered public key (4.4a).

**Alternatives considered:**

| Option | Why not |
| --- | --- |
| ChurchTools login token of a dedicated account (status quo) | The backend sees a permanent ChurchTools credential, and every request costs ChurchTools calls. |
| API key per client (stored as a hash) | Simpler and nearly as safe. But the permanent secret travels with every request; a single intercepted request (TLS-terminating proxy, a stray log) exposes it until revoked. |

**Why this one:**

- The secret never leaves the client. An intercepted token is useless after at most 300 seconds, and replay within
  that window is blocked by `jti`.
- The backend stores only public keys, which are worthless to an attacker.
- No ChurchTools call and no extra token request per login. That fits ct-radius, which starts a new process per
  RADIUS request.

**Cost:**

- Key generation and signing in the client (Node.js and PHP both support Ed25519 natively).
- Roughly synchronized clocks.
- A registry of clients in the settings with a small admin UI.
- A `jti` cache in the backend.

### D6. Setup over the extension, without a setup code

**Decided 2026-11-11** (replaces the setup-code lock and the copied setup bundle decided 2026-11-10). The extension's
setup wizard configures the backend directly with `POST /v1/setup` (4.10). Setup mode has no setup code: the first
valid setup wins, and the extension checks that it was its own.

**Why:** with a setup code, someone has to run `setup.sh` (shell, Composer) to create it, and copy it into the
backend. Without a code, installing is "upload by FTP, click in the extension".

**The binding check makes a takeover visible.** After `POST /v1/setup`, the extension:

- compares `instanceUrl` and `oauthClientId` in the answer with its own values;
- then logs in once through OAuth against the backend, which works only if the backend really trusts this instance and
  this client.

`409`, values that don't match, or a failed login give the admin a clear warning with the fix (delete
`credentials.php` over FTP and repeat). The remaining risk is a blocked setup (6.3).

The login is meaningful because of the binding the setup writes (4.10): `CORS = [<Origin>]` and
`CT_API_URL = <Origin>/api` come from the same `Origin`, so a backend that accepts this instance's page (CORS) also
checks the login's `redirectUri` and the OAuth code against this instance and this client (4.4). A backend set up from
another instance's page gives this page no CORS answer or refuses its code, and the check fails.

**The backend fetches the service user's token** (decided 2026-11-11). The wizard sends the service user's login name
and a random password instead of a token. Measured on the test instance: an admin can't read another person's token
(`403`), not even while simulating that person, and logging in as the service user in the admin's browser replaces the
admin's session. The backend logs in from the server, in its own session. It never receives admin credentials: an
admin's own login token would be a permanent credential for the whole instance.

**Alternatives considered:**

| Option | Why not |
| --- | --- |
| Setup code from `setup.sh`, entered in a PHP wizard page (2026-11-10) | Needs a shell and Composer; the admin copies a code and a bundle by hand. |
| The backend writes a code to a file outside `public/` on the first visit; the admin downloads it by FTP | Protects only the few minutes between upload and setup, and adds a manual step that confuses non-technical admins. |
| A backend HTML page that receives the data by form POST or `postMessage` | The extension can't read the result in the other tab, so the binding check needs a second round trip; the admin sees two UIs; the backend would need HTML templates. |
| The setup values in the link's query string | Secrets would land in access logs, browser history and `Referer` headers. |

**Cost:** one more route that answers every origin (4.2) and makes outgoing calls to a caller-chosen host, while the
backend is unconfigured. It is guarded against server-side request forgery (4.10): no internal addresses, no
redirects, short timeouts. What remains is that, until the setup is done, anyone can make the backend send a few
requests to public HTTPS hosts. Accepted: it gives them nothing they couldn't do from their own machine, and it ends
with the setup.

### D7. The service user reads persons; deleted and archived persons are gone

**Decided 2026-11-12.** The service user gets the persons right (4.8): `churchdb` `view`,
`view alldata` for every department, `view archive` and `view hidden persons`. Deleted **and archived** persons count as
gone: archiving means the person has left, and their secondary password should stop working. If an archived person is
restored, they or an admin set a new password.

**Why:** without the right, the backend can't tell "deleted" from "not visible". Measured on the test instance with a
dedicated service user: a deleted or never-used ID answers `404`; a person the service user may not see answers `403`;
with `view` and `view alldata` an active person answers `200` with `isArchived: false`; an archived person answers `200`
only with `view archive`. So `403` and `404` can be told apart, and `403` is a configuration error, never "gone".
`view hidden persons` couldn't be measured (setting a person to hidden needs a right the test admin lacks), but without
it a hidden person would answer `403`, so it's required as a precaution. None of these is an administrative right.

**Alternatives considered:**

| Option | Why not |
| --- | --- |
| A separate admin token in `credentials.php` for the cleanup | A much more powerful credential on the server. |
| Only delete when ChurchTools says `404`, ignore archived persons | An archived person's old password would keep working (e.g. for RADIUS). |
| Remove gone persons from `adminUsers` | Write access to the settings would let a leaked service token make anyone an admin. (Moot since D9: there's no `adminUsers` any more.) |

**Cost:** existing installations must grant the service user the right, otherwise `/v1/test` fails and every read of
another person's entry fails with `500 misconfigured` (RADIUS logins included).

### D8. Batch pre-filter, single confirmation

**Decided 2026-11-12.** A batch query (`GET /persons?ids[]=…`) only ever *confirms* persons as
active. Every person it doesn't confirm is looked up on its own (`GET /persons/{id}`), and only that answer can make a
person gone (5.8.4).

**Why:** a single lookup takes about 230 ms (measured), so 300 persons would take 70 seconds, too long for a web call. A
batch of 100 takes about 0.5 s. A batch can't tell "deleted" from "filtered" or "invisible", so it never decides
"gone": an unclear answer never deletes anything. The web run stops starting single lookups after 20 seconds (default and maximum, 4.12) and
the next run continues; the CLI has no deadline. (Refined 2026-11-12: single lookups only start in the first half of the
20 seconds, and no delete starts after them, 5.8.6.)

**Cost:** two code paths in the client, kept in line by shared contract cases against a real instance (6.6).

### D9. Admin role from a ChurchTools group, checked at login

**Decided 2026-11-13** (extension spec E4, E5, section 11; answers Q22). The admin role is membership in the ChurchTools
group `access.groups.admins.groupId`. At login the backend asks ChurchTools with the user's own token
(`GET /api/persons/{personId}/groups`) whether the person is an **active** member, and puts the answer in the token claim
`admin` (4.4). Authorization reads only that claim (4.3). The category `access` holds the groups and the machine clients;
`settings` keeps the policy, `backendUrl` and texts. `adminUsers` and `machineClients` are gone from `settings`.

**Why:**

- Membership is managed in ChurchTools, where admins already manage people, and it's visible only as ChurchTools allows.
  Person-ID lists in a setting were a second place to maintain.
- Users must read `settings` (the policy), but must not read who is an admin or which machine clients exist. A separate
  category `access` lets ChurchTools rights keep these apart; changing the policy no longer implies controlling access.
- The claim keeps 4.3 free of ChurchTools calls. The cost is delay: removing someone from the group takes effect when
  their token expires (15 minutes), like revoking `view`.
- Gone admins can't be reported or cleaned any more, and needn't be: membership lives in ChurchTools, and a deleted or
  archived person can't log in.

**Consequence:** whoever controls the membership of the admin group in ChurchTools holds the admin role. That includes
leaders whose group role may edit members, holders of `edit group memberships` (also `of group` or `of grouptype`),
`administer groups` or `administer persons`, and anyone who can join an open, auto-accepting or dynamic group. They
become admin at their next login. The backend can't check this; the extension's rights check does (extension spec 16.4,
rule 6) and `backend/docs/setup.md` tells the admin how to choose the group.

**Fail closed:** a missing or invalid group ID means no admins; `404` or `403` for the groups means `admin: false`; a
`5xx` or timeout refuses the login (`502`) rather than issue a token with a guessed role.

**Cost:** the service user's rights need `view custom data` on `access` (extension spec 16.2). `/v1/test` doesn't check
that the group exists; the extension's rights check does (extension spec 16.4, rule 5). Existing installations must
migrate `adminUsers` and `machineClients` into `access` (the extension's migration).

## 9. Later (not part of the first release)

- **Possible second step: ct-radius talks only to the backend.** A lookup endpoint for machine clients (e.g.
  `GET /v1/accounts/{username}`) would return the person ID, group IDs and the encrypted password in one call, so
  ct-radius needs no ChurchTools credential at all. It would require read rights on persons and groups for the service
  user, and a cached username-to-ID mapping. Guests (ct-guests) would have to move as well. **Deferred:** ChurchTools is
  reworking the KV store (as of 2026-11), which may make this step, or the whole backend, unnecessary (see below).
- **Re-evaluate the backend when ChurchTools' new KV store is available.** The backend exists because the current KV
  store can't express what ct-pass-store needs:
  - Permissions are per category, so anyone who may write `passwordStore` may overwrite every user's entry. Only the
    backend's service user may write there.
  - There are no keys per value, no filtering and no per-entry access for external readers.

  If the new KV store offers ownership or per-entry permissions ("users may only write their own entry"), lookups by
  key, and read access for a dedicated account, the extension could encrypt in the browser (it already ships an RSA
  library) and write directly, and ct-radius could read directly. The backend would then no longer be needed.
- Backup and restore of extension data (an extension feature, not a backend feature).

## 10. Changes from the old backend

For consumers migrating from the old API (the extension and ct-radius), and as a record of the bugs the
redesign fixed. The rules above are authoritative; this section only says what was different before.

**Breaking changes in the API:**

| Area | Old backend | Now |
| --- | --- | --- |
| Paths | `/entries/{id}`, `/test` without prefix | Under `/v1/`; the old paths answer `404 not-found` (Q20) |
| User authentication | The user's permanent ChurchTools login token (`Login` scheme), checked with `whoami` and `/permissions/global` on every request (two ChurchTools calls) | OAuth login once (`POST /v1/auth/token`), then a 15-minute backend token; no ChurchTools call per request (4.3, 4.4, D4) |
| Machine clients (ct-radius) | Login token of a dedicated account listed in `readAccessUsers` | Self-signed Ed25519 JWTs per request, registered in `machineClients` (4.4a, D5); `readAccessUsers` removed (Q23) |
| Errors | Ad-hoc bodies with a message; no error middleware, so unknown routes crashed | RFC 9457 problem details; clients switch on `type` (4.9, D2) |
| Wrong primary password | `401`, indistinguishable from an invalid token | `403 invalid-primary-password` (Q6) |
| `404` on `GET` | Same answer for "no entry" and "wrong URL" | `entry-not-found` versus `not-found` (4.5) |
| Invalid custom password | `400` with a message only | `400 password-invalid` with `violations` (5.1.6) |
| `/test` | Anyone with a valid token | Admins only (Q11); machine clients refused |
| Deleted and archived persons | Their entries stayed and their passwords kept working | `GET` and `PUT` of another person's entry answer `404 person-not-found` (4.5, 4.6); the cleanup deletes the entries (4.11, 4.12). **Existing installations must grant the service user the persons right (D7),** otherwise `/v1/test` fails and every read of another person's entry fails. |
| Configuration | `credentials.php` with `CT_API_URL`, `CT_API_TOKEN`, `CORS` | Also `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `JWT_SECRET` (required) and `LOG_LEVEL` (3.1) |

**Bugs and weaknesses the redesign fixed:**

- Wrong HTTP methods on known routes weren't answered with `405`.
- `{id}` was cast with `(int)`, so `"abc"` became `0`, and admins could create an entry for person `0` (now
  `400 invalid-id`, Q10).
- Request bodies that were JSON arrays or scalars weren't rejected; only invalid JSON was.
- The log level was hard-coded to `debug`.
- Missing or invalid configuration keys caused PHP errors further down the line instead of `500 misconfigured`.
- Settings weren't validated, so values like a password length of `0` could weaken security silently.
- Custom passwords had no maximum length; a long one crashed the encryption with a `500` (Q8).
- The generated password was shuffled with `str_shuffle` (non-cryptographic).
- An invalid public key was reported as a generic encryption failure, not as `misconfigured`.
- The store compared person IDs inconsistently (`getPwd` with `==`, `putPwd`/`deletePwd` with `===`).
- With duplicate entries for a person, `GET` answered `404` and every write threw; now the newest wins and writes heal
  the state (Q9, 5.3.3–4).
- Broken values in `passwordStore` could crash reading and writing for everyone (5.3.7).
- An incomplete KV answer could be taken as "no entry" (5.3.9).
- Network errors, timeouts and `5xx` during the primary password check counted as a wrong password (5.5.3).
- There was no rate limit on primary-password attempts (6.3).
- A typical request cost about 5–7 ChurchTools calls.
- The ChurchTools client library weighed 59 MB and about 3,800 files and came from a fork branch (D1).
