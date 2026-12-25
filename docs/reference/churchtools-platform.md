# ChurchTools Extensions – Platform Notes

Practical knowledge about how ChurchTools extensions (a.k.a. "custom modules") behave, for anyone building one.
Most of it was observed on ChurchTools 3.136 (build 32882, 2026). ChurchTools doesn't document much of this, and it
may change between versions, so verify anything critical against your own instance.

---

## 1. Ground rules for investigating ChurchTools behaviour

- **A `404` from the API proves nothing.** Routes you're not allowed to use are invisible. Always test while logged
  in, with sufficient permissions, before concluding that something doesn't exist.
- **An empty list doesn't prove that nothing exists.** Missing permissions often produce an empty list rather than an
  error.
- **The OpenAPI spec is filtered per user.** It only shows endpoints the current user may call. Even as an admin with
  the feature enabled, the spec may contain the `CustomModule*` schemas but no `/custommodules` paths at all, so
  those types have to be written by hand.
- **Check the ChurchTools Academy first** (https://churchtools.academy) for rules, then measure against the instance.
  The API shows states; the docs show rules.
- **Test against a dedicated test instance, not the demo and not production.** ChurchTools provides developer instances
  free of charge while an extension is being developed, but charges for them if they're used productively.

## 2. Packaging, installing, updating, deleting

- The build output (`dist/`) is zipped with `dist/` as the top-level folder and uploaded under
  **System settings → Extensions → Add extension** (or `<instance>/custom/modules/overview`). There you set name,
  shorty (= extension key), description and sort index. The menu label comes from this form, not from the extension.
- The extension is served under `/ccm/<extension-key>/`. Set Vite's `base` accordingly.
- The instance must have custom modules enabled: `GET /api/config` contains `feature_custommodule: "1"`. On some
  instances ChurchTools has to enable it on request.
- Managing extensions requires the separate permission **"administer custom modules"**. "administer settings" or
  "administer persons" isn't enough (`POST /custommodules` then returns `401`).
- **Update = Edit + upload the new ZIP to the existing module.** This keeps all data.
  - Over the API (measured; not in the OpenAPI document): the admin page does `PUT /api/custommodules/{id}`
    with the module JSON (only needed when name, shorty etc. change), then `POST /api/files/custom_module/{id}` with the
    ZIP as multipart field `files[]` (plus `CSRF-Token`). That answers `200` with the stored file; the module serves the
    new build at once, with its data kept.
  - Deep paths are served: after the upload, `/ccm/ctpassstore/`, `/ccm/ctpassstore/settings/rules` and
    `/ccm/ctpassstore/auth/callback` all answered `200` with the extension's `index.html` (spec 14.2).
- **Delete + reinstall is NOT an update.** Deleting an extension removes:
  - all its categories and data values
  - its permissions on every role, including permissions an admin assigned manually
  - its entry in the permission catalog
  - the uploaded ZIP

  A reinstall under the same key gets a **new module ID** and starts empty. Plain ChurchTools objects the extension
  created (groups, wiki categories, users) stay behind.
- Deletion supports a preview: `DELETE /custommodules/{id}?dry_run=true` returns `409 "Dry Run Output"` with
  `deletable` and references; `dry_run=false` deletes (`204`).
- If your extension creates groups or other ChurchTools objects, store their IDs in its settings and offer an
  "uninstall setup" step that users must run **before** deleting the extension. Otherwise nobody knows afterwards
  which objects belonged to it.
- ChurchTools has no automatic updates from GitHub. Show the installed version somewhere in the UI.
- Build asset names carry a content hash. Browser tabs that stay open for a long time (kiosks, dashboards) will request
  files that no longer exist after an update. Prefer a single bundle without code splitting, and reload on
  module-load errors.

## 3. Runtime environment

- **No iframe.** ChurchTools renders its own page (navigation, its own Vue app, `<base href>`) and injects the
  extension's script and stylesheet into the **same document**. The extension renders in the content area below the
  main navigation.
- **CSS leaks in both directions.**
  - The host declares `@layer theme, base, oldcss, components, utilities` (Tailwind v4). Unlayered CSS beats layered
    CSS.
  - ChurchTools utility classes also apply to identically named classes inside your extension.
  - ChurchTools defines a global Vuetify theme as `:root` CSS variables. If you use Vuetify yourself, expect clashes,
    and avoid defining variables with the same names.
  - Scope your styles carefully, and don't let your styles break the host UI.
- **Host design tokens are available** as semantic CSS variables on `:root`, e.g.
  `--color-{basic|accent|info|success|warning|critical|error|…}-{primary|secondary|…}`, `--font-sans` (Lato),
  `--text-base` (14px) and `--radius-*`. A `.dark` class switches them for dark mode. Always provide fallbacks.
- **There is no public design system.** ChurchTools' internal styleguide packages aren't on npm.
- **Content Security Policy (sent as a header, also under `/ccm/`):**
  - `script-src` has **no `'unsafe-inline'`**, so the build must not emit any inline `<script>`. Watch out for things
    like Vite's modulepreload polyfill.
  - `style-src` allows `'unsafe-inline'`.
  - `img-src *`: external images work.
  - There is no `media-src`, so it falls back to `default-src 'self'`: **external videos are blocked**.
  - `child-src *`: iframes are allowed, but a `srcdoc` iframe inherits the parent CSP.
  - `connect-src *`.
- **Routing:**
  - Any unknown sub-path `/ccm/<key>/<anything>` returns `200` with the extension's `index.html`, so real history
    routes work.
  - Add a catch-all route that shows a proper error page; otherwise an unknown path renders an empty content area.
  - An unknown extension key (`/ccm/<unknown>/`) returns `404`.
  - Without the module's `view` permission, the page is served **without the extension's script**.
  - **Static files from the ZIP are served as files** (measured): `/ccm/<key>/THIRD-PARTY-LICENSES.txt`
    answered `200 text/plain` with the file's content for a logged-in user. Anonymous requests got `200` with
    ChurchTools' login page (`index.html`) instead, so static files of an extension aren't public.
- **The page embeds settings** as JSON in `<script type="application/json" id="ct-settings-json">`: `base_url`,
  `files_url`, `csrfToken`, version, the module list, the current user and a copy of the permissions. **Don't read
  permissions from it.** That copy is pruned and encoded differently (objects instead of arrays, empty entries
  removed). Use the API instead.
- Use `window.settings.base_url` in production and fall back to an env variable in development.

## 4. Authentication

- **Inside ChurchTools** the extension runs within the user's session. `GET /whoami` returns the current user; no
  separate login is needed.
- **Local development:**
  - `POST /login` with credentials from `.env`, only in development mode.
  - CORS must be configured on the instance for `http://localhost:5173`. By default CORS isn't configured and
    `access_control_allow_credentials` is `false`.
  - Safari blocks the session cookie on plain `http://localhost` and across domains. Fix: a Vite dev proxy
    (`/api → https://<instance>`) plus HTTPS (e.g. mkcert). Even better: authenticate inside the proxy with a login
    token, so the browser never sees credentials.
- **Never give anything that ends up in the bundle the `VITE_` prefix unless it may be public.** Vite inlines
  `import.meta.env.VITE_*` at build time. Keep instance URLs and tokens out of `dist/`, and consider a build check that
  fails if `*.church.tools` appears in the output.
  - A common trap: `window.settings?.base_url ?? import.meta.env.VITE_BASE_URL` puts the **development instance URL
    into the production bundle**, because the fallback is inlined even though it's never used there. Guard dev-only
    values explicitly with `import.meta.env.DEV`, or keep them out of the frontend entirely with a dev proxy.
  - Dev credentials (`VITE_USERNAME`/`VITE_PASSWORD`) only stay out of the bundle as long as the code that reads them
    is removed as dead code. Don't rely on that; keep credentials in non-`VITE_` variables used by the dev proxy.
- **Login tokens:**
  - A login token is effectively a **permanent password**. It stays valid until the user's password is changed, and
    there's **no admin endpoint to revoke** a token. Changing the password in the UI invalidates it immediately.
  - A token can be obtained via `POST /api/login/token` (username/password).
  - `?login_token=<token>&user_id=<id>` on a page URL logs the browser in.
  - Treat tokens like passwords: don't pass them to third-party services, and prefer short-lived credentials where
    possible.
- **Sessions last a fixed 24 hours.** Using a session doesn't extend it, and "Remember me" doesn't either.
  Long-running clients must re-authenticate on their own.
- **A browser holds only one ChurchTools session.** Different accounts need separate browsers or profiles.
- **Getting another person's login token** (measured on the test instance):
  - An admin, even with every right, can't read it: `GET /api/persons/{id}/logintoken` answers
    `403 Forbidden to see Login Token for Person[…]`.
  - Simulating the person doesn't help: `POST /api/simulate` works, but `GET` and `DELETE …/logintoken` then answer
    `403 Cannot get login token in simulation`. `DELETE /api/simulate` restores the admin's session.
  - `POST /api/login` as another person in the same cookie jar replaces the admin's session, and its answer holds no
    token.
  - Logging in as that person in a fresh session, then `GET /api/persons/{id}/logintoken`, works. That's why the
    backend, not the browser, fetches the service user's token during the setup (backend spec D6).
  - Changing a person's password invalidates their login token at once (`401 No valid token`); the next
    `GET …/logintoken` returns a new, working one.
- **A failed or missing login can look like "no data".** Anonymous requests to some endpoints return empty results
  instead of `401`, so check `/whoami` explicitly.
  - Sending the header **`X-OnlyAuthenticated: 1`** makes ChurchTools answer `401` instead of serving anonymous data.
    The JS client sets it via `setNeedsAuthentication(true)` (automatically when it was given a login token), or per
    request with the `needsAuthentication` option.
- **Re-login with a token:** `GET /api/whoami?login_token=<token>&user_id=<id>&no_url_rewrite=true` creates a new
  session (`with_session=true` forces one). The JS client does this automatically on a `401` when it was constructed
  with a login token, and queues other requests until the login has finished.
- **CSRF tokens:**
  - The legacy AJAX API always needs a CSRF token, fetched from `GET /api/csrftoken` and sent as the `CSRF-Token`
    header.
  - Multipart uploads (`FormData`) to the REST API need one as well.
  - For other REST write requests it's currently optional. The JS client sends it when `setLoadCSRFForAPI()` is
    enabled (since client version 1.7.1). The instance configuration has a `csrf_enabled` flag. Be prepared for
    ChurchTools to start requiring CSRF tokens for REST writes.
  - **Measured (extension contract test):** with `Authorization: Login <token>` and **no cookie at all**,
    `POST`, `PUT` and `DELETE` on `customdatavalues` answer `201`/`200`/`204` without a `CSRF-Token` header and with a
    bogus one alike; `GET /api/csrftoken` without a cookie answers `200` and sets cookies. So a proxy that drops the
    browser's cookies and adds the login token (the real-mode dev proxy) can write; nothing ties the CSRF token to a
    session for REST writes today.
  - **Measured (cookie-only cross-site writes, Chromium, test instance, a throwaway category only):**
    - The session cookies are `SameSite=None; Secure; HttpOnly`, so the browser may send them on cross-site requests.
    - Same-origin JSON writes with the session cookie succeed **without** a `CSRF-Token` header (`201`); same-origin
      `text/plain` bodies answer `500`.
    - A cross-site top-level form post (`text/plain`, a body a form can send without a preflight) **does** carry the
      cookie, and ChurchTools answers `401` „CSRF-Token is invalid“; nothing is created. Same after more than two
      minutes.
    - A cross-site `fetch` in `no-cors` mode doesn't send the cookie at all (third-party cookie blocking); nothing is
      created. A cross-site JSON request needs a CORS preflight, which ChurchTools doesn't grant.
    - So on this ChurchTools version a foreign site can't make an editor's browser create or change KV values: the
      protection is ChurchTools' server-side CSRF check for cookie-authenticated cross-site requests, plus the
      browser's cookie blocking. Both are outside an extension's control. Firefox wasn't measured.
    - The extension doesn't rely on it: a second value in a one-value category is never used and never deleted
      unseen (extension spec 6.2).
  - Never send a CSRF token with `POST /login`.
- Checking a user's password via `POST /api/login` creates a real session each time. Rate-limit that yourself.
  - The response is `{"data": {"status", "message", "personId", "location"}}`. `status` is `success` for a complete
    login, or `totp` / `twoFactorSetup` when the password was correct but a second factor is still required. The
    `personId` is included in all three cases. A wrong password gives `400`.
  - **Lockout after failed logins: not measured.** ChurchTools' policy for repeated wrong passwords isn't known.
    Keep deliberate failed logins in tests to a minimum (the contract run makes 3 per run) and never resend a
    deliberately wrong password on a retry.

### OAuth: ChurchTools as authorization server

ChurchTools can act as an OAuth 2 authorization server, so external apps and backends can log users in without ever
seeing their password or login token. Observed behavior:

- **Registering an application:**
  - In the admin UI, or through the API: `GET/POST /api/oauthclients`, `PUT/DELETE /api/oauthclients/{identifier}`.
    All of these need "administer settings".
  - A client is either **confidential** (with a generated 64-character secret, returned **only once** in the creation
    response) or **public** (no secret). This can't be changed later, and the secret can't be rotated; delete and
    recreate the client instead.
  - Each client has exactly **one** redirect URI. The `identifier` is the `client_id`.
- **Users need a right per application:** `churchcore` → "Bei Drittsystem via ChurchTools-Benutzerkonto einloggen"
  (`login to external system`, auth ID 18 on the measured instance), with the OAuth client as data permission. Without
  it the user sees "Du bist nicht berechtigt dich bei … einzuloggen". Admins appear to have it for every client.
- **Endpoints:**
  - `GET /oauth/authorize`: authorization code flow, with PKCE (`S256`) supported.
  - `POST /oauth/access_token`: grants `authorization_code` and `refresh_token`. Confidential clients send `client_id`
    and `client_secret` in the form body.
  - `/oauth/userinfo` exists but rejected bearer tokens in tests ("Not logged in").
  - There's no OpenID Connect discovery (`/.well-known/openid-configuration` → `404`) and no JWKS endpoint.
- **Scopes:** only **`api`** and **`DEFAULT`** were accepted. `openid`, `profile`, `email`, `groups` and others give
  `invalid_scope`. Omitting the scope yields `DEFAULT`.
- **Tokens:**
  - The access token is an **RS256-signed JWT** with the claims `iss` (the **application's name**, not a URL), `aud`
    (the client ID), `sub` (the **person ID** as a string), `scopes`, `jti`, `iat`, `nbf` and `exp`.
  - It's valid for **1 hour**. A refresh token is issued; refreshing gives another hour.
  - **Revocation** (measured on the test instance, 2026-12-12, confidential client, scope `api`):
    - Refreshing **rotates** the refresh token: the old one then answers `400 invalid_grant`.
    - A password reset by an admin (`setPersonPassword`) revokes **neither** token: the old access token still
      works, and the refresh token still gives a new, working access token. A user's own password change in the
      UI and logging out were not measured.
    - **Deleting the OAuth client** revokes everything at once: the old access token answers `401`, and a refresh
      answers `404` ("OAuthClientEntity … not found").
    - The rotation and the client deletion are checked on every contract run
      (`extension/tests/contract/oauth-revocation.contract.test.ts`); the password reset is not, because it would
      change the normal test user's password each time.
  - Since there's no published public key, the signature can't be verified locally. To trust a token, call the API
    with it.
- **Using the REST API with OAuth:** send `Authorization: Bearer <access token>`. This only works with the **`api`
  scope**; otherwise the API answers `403` "The access token does not have the api scope". With `api`, `GET /api/whoami`
  and `GET /api/permissions/global` work as the user.
- **Consent screen:**
  - On first use it lists the data passed on (profile picture, name, email, username, person ID, group memberships).
  - With `api` it adds that the application "can use ChurchTools in your name and access all data and functions you're
    permitted to". Keep that in mind when deciding whether you really need `api`.
  - After consent, later authorizations redirect immediately without any visible step.
- **No forced re-authentication:** `prompt=login` and `max_age=0` are ignored. An existing ChurchTools session is
  enough, so OAuth can't be used to confirm a user's password.
- **Error responses** contain a `hint` member, which suggests the PHP library `league/oauth2-server`. Its defaults
  (e.g. about 10 minutes for authorization codes) probably apply.
- **Redirect into an extension:** the registered redirect URI can be the extension's page (`/ccm/<key>/`). ChurchTools
  serves the extension for any sub-path, and the query parameters (`code`, `state`) survive client-side routing.
- **No Cross-Origin-Opener-Policy (measured):** ChurchTools sends no COOP, COEP or CORP header on
  `/oauth/authorize` (consent page logged in and anonymous) nor on `/ccm/<key>/…`. The CSP has `connect-src *` and
  `frame-ancestors 'self'`, plus `X-Frame-Options: SAMEORIGIN`. So an OAuth popup keeps `window.opener` and can hand
  the code back to the extension page; an iframe for silent renewal is not an option.
- **Deep redirect URI and consent (measured, contract test `AdminGroupContractTest`):**
  - `POST /api/oauthclients` accepts the `redirectUri` string `https://<instance>/ccm/ctpassstore/auth/callback` (`200`;
    the answer holds `data.identifier`, `data.clientSecret` and `redirectUri` as a list) and `DELETE
    /api/oauthclients/{identifier}` removes it.
  - **Client names are unique** (measured, extension contract run): while a client named `X` exists, a
    second `POST /api/oauthclients` with the name `X` (and another `redirectUri`) answers `400 There are validation
    errors`. A setup that creates a client under a fixed name fails while an older client of that name is left.
  - `GET /oauth/authorize` with a session cookie answers `200` with the consent page on the first use of a client
    (a Vue page, not a form: the authorize query sits in `window.grantPermissionData.queryParams`). Its approve button
    submits `POST /oauth/authorize_granted?<the same query>` with the form fields `grant_access=1` and `CSRF-Token`
    (from `GET /api/csrftoken`); that answers `302` with `Location: <redirect URI>?code=…&state=…`. A second
    `GET /oauth/authorize` then answers `302` to the same URI directly. `state` comes back exactly as sent.
  - A user without the right "login to external system" for that client gets `500` with the page text „Du bist nicht
    berechtigt dich bei „<client>“ einzuloggen.“ instead of a consent page. A freshly created client therefore needs
    the right for every user (the right's data ID is the client's numeric `id`, not its `identifier`). The contract
    test measured with a **normal user** after granting the right for the temporary client with
    `PUT /api/permissions/person/{id}` (`{"authId": <id>, "dataId": [<client id>]}`; `PUT` **adds** to the user's
    existing list for that right, it doesn't replace it) and removed it with `DELETE` and the same body (a `dataId`
    list removes only those entries). `/permissions/global` showed the client at once.
  - `POST /oauth/access_token` with the code, the `code_verifier`, `client_id`, `client_secret` and `redirect_uri` as
    form fields answers `200` with an `access_token`.
  - **The secret is required (measured, extension contract test):** for a confidential client, the same
    request **without** `client_secret` answers `400 {"error": "invalid_request", "hint": "Check the `client_secret`
    parameter"}`, and with a wrong secret `401 {"error": "invalid_client"}`; no token in either case. So a code that
    leaks from the browser (URL, history, Referer) is useless without the backend's secret.
  - **Checking a client without a browser:** `POST /oauth/access_token` with a made-up code answers
    `400 {"error":"invalid_grant"}` when client ID and secret are right, `401 {"error":"invalid_client"}` when the
    secret is wrong, and `404` with ChurchTools' own `error.notfound` (not an OAuth error) for an unknown client ID.
    The backend's setup and self-check test the OAuth client this way.
  - **Groups with the OAuth token:** `GET /api/persons/{id}/groups` with `Authorization: Bearer <token>` (and
    `X-OnlyAuthenticated: 1`) answers `200`. The active memberships are the same as with a session login;
    `group.domainIdentifier` is a string and `groupMemberStatus` is `active` for them.

## 5. The key-value store (custom data)

Hierarchy: **Module → Data categories → Data values.** Each value is a JSON string.

Endpoints:

```
GET    /custommodules                                   list all modules
GET    /custommodules/{extensionKey}                    get a module by its key (see note below)
GET    /custommodules/{moduleId}
GET    /custommodules/{moduleId}/customdatacategories
POST   /custommodules/{moduleId}/customdatacategories
PUT    /custommodules/{moduleId}/customdatacategories/{categoryId}
DELETE /custommodules/{moduleId}/customdatacategories/{categoryId}
GET    /custommodules/{moduleId}/customdatacategories/{categoryId}/customdatavalues
POST   /custommodules/{moduleId}/customdatacategories/{categoryId}/customdatavalues
PUT    /custommodules/{moduleId}/customdatacategories/{categoryId}/customdatavalues/{valueId}
DELETE /custommodules/{moduleId}/customdatacategories/{categoryId}/customdatavalues/{valueId}
```

- **Finding the module:** Use `GET /custommodules/{extensionKey}` to get a module by its key; this works in practice.
  Cache the module ID and category IDs.
  - For a key that **doesn't exist** (or a module the user can't see), ChurchTools answers `400 validation.integer`,
    not `404`: it then tries to read the key as a numeric module ID. Treat `400` from this endpoint as "module not
    found". (Measured with a contract test on a test instance.) If an existing key gives `400`, check the exact URL
    your client sends (see the slash pitfall below).
  - Another way is to list `GET /custommodules` and filter by `shorty` on the client. That's more cumbersome, and
    possibly less secure, since it fetches every module the user can see rather than only your own.
- **Slash pitfall when joining URLs (e.g. Guzzle / the ChurchTools PHP client):** Resolving a relative path against a
  base URL follows RFC 3986.
  - The base URL must **end** with a slash (`https://<instance>/api/`). The ChurchTools PHP client's `SimpleClient`
    does this for you.
  - Paths must **not start** with a slash (`custommodules/…`, not `/custommodules/…`). A leading slash resolves against
    the domain root and silently drops `/api`.
  - Without the trailing slash on the base, the last segment (`api`) gets replaced instead.
  - Both mistakes produce wrong URLs and confusing errors rather than an obvious failure.
  - **The JS client (`@churchtools/churchtools-client`) works the other way round.** It strips a trailing slash from
    the base URL and builds `${baseUrl}/api${uri}`, so its paths **must start** with a slash (`/custommodules/…`) and
    must not include `/api`.
- A freshly installed module returns an **empty list** from `GET /custommodules` for users without module
  permissions, even admins.
- **Data model** (current builds):
  - Categories have only `customModuleId`, `name`, `shorty`, `description` and `data`. There's no schema and no
    security level.
  - Values have only `id`, `dataCategoryId` and `value`. Older type snapshots also list `domainId`, `domainType`,
    `schema` and `securityLevelId`; those fields don't exist on current builds.
  - **Don't name your own JSON fields like the API metadata** (`id`, `dataCategoryId`, and for categories
    `customModuleId`, `name`, `shorty`, `description`). Helpers that merge the parsed `value` with the metadata (such as
    the extension boilerplate's `kv-store.ts`) let the metadata win, so your field would silently disappear. Names are
    case-sensitive (`ID` doesn't clash with `id`).
- **Limits:** 10,000 characters per value, 2,000 characters for a category's `data`. Check sizes before saving.
  Binary data (images as data URIs) doesn't fit.
  - **How the 10,000 are counted (measured, contract case in `ct-utils/testing` (`defineCtContract`)):** in characters
    (code points), not bytes or UTF-16 units. 10,000 × `ä` (20,000 bytes), 10,000 × `€` (30,000 bytes) and 10,000 × `😀`
    (20,000 UTF-16 units, 40,000 bytes) are stored and read back unchanged (emoji survive, so the database is
    4-byte-safe); 10,001 characters of any of them answer `400 validation.error` („Die Länge der Eingabe muss zwischen
    0 und 10000 sein.“), for `POST` and `PUT`. JavaScript's `string.length` counts UTF-16 units, so a check with it is
    stricter than ChurchTools for text with emoji, never looser.
- **No key, no version, no ETag, no transactions, no server-side filtering.** You always read a whole category and
  filter on the client. Consequences:
  - Store your own identifier (slug or entity ID) inside the JSON; don't rely on the server `id` as a stable address.
  - Concurrent writes can create duplicates or overwrite each other silently. Put a `revision` in the JSON: read and
    compare before writing, and detect conflicts instead of overwriting blindly. Make reads tolerant of duplicates.
  - Multi-value saves aren't atomic. Order writes so that references never dangle (children first, index last).
  - Performance scales with category size. Cache, and keep categories small.
- **Validate on the client** (e.g. with a schema library), because the server doesn't.
- **Version persisted data** and migrate it on read. Readers should tolerate newer data: ignore unknown fields, skip
  unknown types.
- The extension creates its categories itself on first run (setup wizard). That needs the `create custom category`
  permission, which is only required once.
- Put all KV access behind **one repository layer**, so you can mock it in tests and absorb API changes in one place.
- **Plan for backup and restore.** Because a reinstall wipes everything, offer an export and import of all categories
  and values.

## 6. Permissions

- Read them via **`GET /api/permissions/global`** → `data[<extensionKey>]`:

  ```json
  {
    "view": true,
    "view custom category": [4, 10],
    "create custom category": false,
    "edit custom category": [],
    "delete custom category": [],
    "view custom data": [4, 10],
    "create custom data": [],
    "edit custom data": [],
    "delete custom data": []
  }
  ```

  `view` and `create custom category` are booleans; the rest are **lists of category IDs**. Missing permissions are
  `false` or `[]`, never missing keys.
- **Admin rights don't include module rights.** Right after installation **nobody** can see the extension, admins
  included, until module permissions are assigned. Say so in your setup docs.
- Permissions are **additive** across person status, groups and roles. A permission granted only through a group
  disappears when the group is deleted, which can lock out the person running the setup. Group permissions only apply
  while the group is "active".
- **Permissions can be provisioned through the API.** Groups and group-role permissions can be created and fully
  removed through the API, so a setup wizard can create the groups and assign the module permissions itself instead
  of relying on manual configuration. It should then re-check them and warn about over-privileged groups.
  - Role permissions are identified by **numeric auth IDs** (e.g. `GET /api/permissions/group_role/{id}`,
    `GET /api/groups/{id}/roles`, `PUT/DELETE /permissions/person/{id}` with `{authId}`).
  - The catalog that maps IDs to names comes from REST: `GET /api/permissions/definitions?scope=global` (measured, see "Granting and checking rights through REST only" below). The legacy AJAX `getMasterData`
    (`POST ?q=churchauth/ajax`) has it too, but is legacy: don't use it.
  - **ChurchTools will soon switch off all legacy AJAX functions** (`?q=<module>/ajax`, e.g. `getMasterData` and
    `setPersonPassword`; maintainer's information). Don't build on them; use only REST `/api` endpoints,
    and look for the REST replacement on a test instance when a design names an AJAX function.
  - Module permission IDs are assigned at install time; don't hard-code them across instances.
- `/permissions/global` may be cached briefly after changes. Other lists (e.g. `GET /groups`) can also be stale for a
  few seconds after deletes.
- Different operations need different permissions: deleting a group only needs group management rights, but updating
  the extension's settings needs `edit custom data`. **Probe whether a save is allowed before a destructive
  multi-step operation**, or you can leave inconsistent state behind.
- `GET /persons/{id}/groups` returns the group ID as a **string** in `group.domainIdentifier`.
- **The server enforces permissions**; the UI should only hide what would fail anyway. Show users which permissions
  they're missing.
- **Reading the rights of others** (measured, ChurchTools 3.136):
  - `GET /api/permissions/{domainType}/{id}` with `domainType` `person`, `status` or `group_role` returns the rights
    granted to that one domain (`authId`, `dataId`, `isInherited`, `type`). `GET /api/permissions/group_role/{id}` for a
    role without rights answers `200` with an empty list.
  - **All holders at once:** the legacy `POST ?q=churchauth/ajax`, `func=getMasterData` returns (legacy AJAX: about to be switched off, see above), besides the catalog
    (`auth_table`, per module: `id`, `datenfeld`, German `bezeichnung`), the field `churchauth` with an `auth` map for
    **every** person (`churchauth.person`), status (`status`), group role (`groupMemberstatus`, with `group_id` and
    `group_type_role_id`) and group-type role (`grouptypeMemberstatus`). Each map goes from auth ID to `"<authId>"`
    (a plain right) or to a map of data IDs (a right per category, group, …). So "who can write category X" is
    answerable completely, without one request per person.
  - System admins (`churchauth.admins`) don't get module rights implicitly (see above), so the list has no hidden
    holders.
- **Granting rights through the API** (measured): `PUT /api/permissions/person/{id}` with
  `{"authId": <id>, "dataId": [<ids>]}` (`dataId` must be a **list**, also for a single ID) answers `204`;
  `DELETE /api/permissions/person/{id}` with `{"authId": <id>}` removes the right (`204`). Both need the CSRF token.
  `/permissions/global` of the affected person reflected the change on the next request.
- **Reading a category needs both rights** (measured): with only `view custom data` on a category, its
  values can be read (`GET …/customdatacategories/{id}/customdatavalues` → `200`), but the category is **missing from
  the category list**, so it can't be found by name. With only `view custom category`, it's listed, but reading its
  values gives `403`. An extension that looks its categories up by name needs both. (`GET
  …/customdatacategories/{id}` for a single category doesn't exist: `405`.)
- **Seeing persons and groups** (measured):
  - Person search (`GET /api/search?query=…&domainTypes[]=person`, `GET /api/persons?query=…`) needs only `churchdb`
    `view`, but finds only the persons the searcher may see (on the test instance a normal user saw 229 of 625).
  - A member of a group can read that group and its members (`GET /groups/{id}`, `/groups/{id}/members`); other groups
    answer `403 Forbidden to see group`.
  - **Membership without a role** (measured while building the extension contract test): active members
    added to a new distribution list (`groupTypeId` 4) through `PUT /groups/{id}/members/{personId}` with only
    `groupMemberStatus` (no `groupTypeRoleId`) could not read it (`403` for over 30 s). Members added to a new team
    (`groupTypeId` 2) with the type's default role (`GET /group/roles`, `isDefault`) read it at once. Whether the role or
    the group type made the difference wasn't separated; the contract test always sets the default role.
  - **Waiting and archived members:** `/groups/{id}/members` lists `waiting` members with that `groupMemberStatus`
    (filter for `active`). ChurchTools leaves archived persons out of the member list itself. Adding an archived person
    is refused (`403 Archived persons cannot be added to a group.`, measured 2026-12-25 on 3.140.2; earlier versions
    answered `200`); a member archived afterwards stays out of the list.
  - `GET /persons/{id}` of a person the caller may not see answers `403`; of a deleted person `404`.
  - **Telling deleted, archived and active persons apart** (measured for the gone-persons cleanup):
    - A deleted person: `GET /persons/{id}` answers `404` with a JSON body whose `message` is exactly
      `Person [<id>] not found.` (`messageKey` `error.notfound`, content type `application/json`). Other `404`
      answers (a proxy or maintenance page, an HTML body, another message) are not proof that the person is gone.
    - An archived person: `200`, with `isArchived: true`. An active person: `200`, with `isArchived: false`.
    - Seeing archived persons needs the `churchdb` right „Personenarchiv sehen“ (`view archive`) in addition to
      `view`. Without it they can't be told apart from deleted ones.
    - **Batch lookup:** `GET /persons?ids[]=1&ids[]=2&limit=<n>` returns the asked-for persons the caller can see,
      each with `isArchived`, and `meta.pagination.total`. Deleted persons are simply missing, so the batch call can
      only confirm "active"; use the single lookup above to prove "gone". Check that `total` matches the list and
      that every returned ID was asked for. Build the query by hand: Guzzle's `query` option encodes arrays as
      `ids[0]=…`.
    - Send the single lookups **one after another**: parallel calls ran into connection timeouts at ChurchTools.
    - In all our test and load runs, ChurchTools never reported an existing person as gone.
  - Creating and deleting a group needs an admin: `POST /groups` with `name`, `groupTypeId`, `groupStatusId` and
    `force: true` answers `201`; `DELETE /groups/{id}` answers `204`, then `GET` gives `404`.
  - `churchgroup` „view group“ („Gruppe inkl. ihrer Gruppenmitglieder sehen“, data = group ID) on one group lets a
    person read that group and its members with names, and makes those members visible to them in
    `GET /persons/{id}`, `/persons?query=` and `/search`. That's a far narrower way to let someone find a known set of
    persons than `view alldata`.

- **Granting and checking rights through REST only** (measured on the test instance; answers wizard spec
  14.1–14.3; the shared contract cases (`defineCtContract` in `ct-utils/testing`, `defineAppCtContract` in `extension/src/setup/ct-contract-cases.ts`) run against it):
  - **Catalog:** `GET /api/permissions/definitions?scope=global` → `data.modules[].permissions[]` with `authId`,
    `key`. The module's rights are `view` 2050, `view custom category` 2051, `create custom category` 2052,
    `edit custom category` 2053, `delete custom category` 2054, `view custom data` 2055, `create custom data` 2056,
    `edit custom data` 2057, `delete custom data` 2058 on this instance. They differ per instance, so look them up by
    `module.key` and `permission.key`. The catalog (135 entries here) has `churchcore:login to external system` too.
  - **Who may ask (14.1):** the catalog, `GET /permissions/origins/global/persons/{id}` and
    `GET /permissions/global/auths/{authId}/persons` all need `administer persons`. A person without it (the normal
    test user, also for their own ID, and the service user of the API token) gets `403` with the message
    `Forbidden to see permission definitions.` / `…origins.`, not an answer without `superAdmin`.
  - **`superAdmin` origin (14.1):** for the super admin (132 entries) 129 permissions carry `superAdmin`, among them
    all nine of this extension's. The three without it were `churchgroup:view group` (origin `groupRole` only) and two
    `churchcal` category rights (`edit category` with `person` and `groupRole`, `view category` with `status`,
    `publicUser`, `groupRole`, `groupTypeRole`). A direct `person` grant is listed next to `superAdmin`, not instead
    of it. Other origin types seen: `groupRole`, `groupTypeRole`, `status`, `publicUser`.
  - **Bulk (14.2):** `POST /api/permissions/bulk` with `{changes: [{domainType, domainId, operation, authId, dataId?,
    type: 'grant'}]}` answers `204`. `domainType` `person` with `save` and `dataId: [categoryId]` for `view custom data`
    shows in the person's `GET /permissions/global` within seconds; `delete` with the same `dataId` removes it again.
    `group_role` works the same, with the **group role ID** (`id` of `GET /groups/{id}/roles`, not `groupTypeRoleId`):
    after saving it for all four roles of a temporary group, an active member got the right (`view custom data` =
    `[<categoryId>]`). It is atomic: a valid entry together with an unknown `authId` answers `400` (`There are
    validation errors`) and the valid one is not applied. **A non-existing person or group role ID is accepted
    (`204`) without any visible effect**, so the caller must pass real IDs. A person who may not administer persons
    gets `403` (`Forbidden to update permission of type: person[<id>]`).
  - **`save` adds, `replace` replaces** (measured on the test instance, contract cases `bulk save adds …`
    and the group change's revoke case, `replace` with the rest): an assignment that holds `[a]` reads back `[a, b]` in
    `GET /api/permissions/{domainType}/{id}` after a `save` with `dataId: [b]`; the selection already assigned is kept.
    Measured on a group role and on a person with `view custom data` (category IDs), and on a group role with
    `churchcore:login to external system` (the numeric IDs of two throwaway OAuth clients). `replace` with `[b]` sets
    exactly `[b]`, and `replace` with `[]` removes the assignment. So a setup can `save` its own selection into an
    existing group or onto the operator without removing anything else (e.g. the church's other OAuth clients in
    `login to external system`). `delete` with `dataId: [id]` removes that one selection.
    **Not measured:** a `save` with an empty `dataId` (the bulk endpoint's documentation says it writes a row without
    data), a `delete` without `dataId` or with several IDs, the same (domain, right) twice in one bulk, `dataId` on a
    boolean right, the `403` for a non-admin on a `group_role` domain (measured for `person`), and ChurchTools' own
    limit of changes per bulk (the extension sends at most 100). The extension's fake marks these as `ASSUMPTION (not
    measured)`.
  - **Holders (14.3):** `GET /permissions/global/auths/{authId}/persons?data_id=<categoryId>&include=origins&limit=100`.
    `data_id` is required for selectable rights (`400`, `data_id is required for permissions with selection values`)
    and forbidden for boolean ones (`400`, `data_id must be omitted for permissions without selection values`).
    The answer is `data.selections[]` of `{dataId, personIds, persons: [{personId, origins}]}` (one selection for the
    given `data_id`; `dataId: null` for boolean rights) and `data.meta {total, page, limit}`; `total` counts persons.
    A group-role grant is reported as `{type: 'groupRole', groupId, groupRoleId, groupTypeRoleId, inherited,
    value: [<categoryId>], revokedByGroupRoleId: null}`; the same origin shows in the person's own origins list.
- **The service user: creating it, its rights and its password** (measured on the test instance for the
  wizard's service-user step; the shared contract cases `create and delete a person` and `setPersonPassword answers
  status` in `ct-utils/testing` (`defineCtContract`) and `S1–S4 on a new person` in
  `extension/src/setup/ct-contract-cases.ts` (`defineAppCtContract`) run against it):
  - **`security level person` in the origins is a plain number:** `GET /permissions/origins/global/persons/{id}`
    answered `effectiveValue: 1` (not `[1]`) for a new person with status 0, both from the `status` origin alone and
    with an extra `person` grant of level 1 (`origins: [{type: 'status', statusId: 0, value: 1}, {type: 'person',
    value: 1}]`). `security level view own data` (1) and `edit own data` (2) are plain numbers too. The extension's
    layer turns such a level into a list of one (`[1]`), the shape `GET /permissions/global` uses and the shared
    service-user cases expect; without that every correct service user failed the rights check.
  - **`security level view own data` decides what a person sees of itself** (measured 2026-12-25 on 3.140.2, contract
    case „without „security level view own data“ …“): with a status that gives no such level, `GET /whoami` answers
    `200` with a reduced person whose `cmsUserId` is `null`; a level of 1 or 2 shows it (the level belongs to the
    field and is set per instance). The levels differ per status. A `bulk` `save` with `dataId: [2]` on the person
    answers `204`; the rows keep every saved level (`[1, 2]`), the effective value is the highest of all origins (`2`;
    `[2]` in
    `GET /permissions/global`). ChurchTools accepts any number there, also `99`.
  - **Master data:** `GET /person/masterdata` lists `statuses` (with `securityLevelId`), `departments` and
    `campuses`; IDs start at **0** (status 0 „status.potential“, campus 0), so 0 is a valid ID in a person body. Each
    status of the test instance gives security level 1.
  - **`GET /config`** answers without the usual `data` wrapper; `privacy_policy_fields_mandatory` is `true` there.
  - **`POST /persons`:** `201` with `data.id`. Without the privacy fields: `400 There are validation errors` with
    `errors[]` for `privacyPolicyAgreementTypeId` and `…WhoId` (`args.validOptions` as a **string** `"1, 2, 3, 4"` /
    `"1, 2, 10000"`) and `…Date` (`args.sample: 'Y-m-d'`). A taken login name: field `cmsUserId`, `messageKey`
    `validation.cmsuserid` („Der Benutzername ist bereits vergeben.“), in the same `errors[]` as the privacy fields.
    A second person with the same first and last name is refused before validation (`400 Duplicate found`, `errors:
    []`, `args.duplicatePersonId`) unless `?force=true`; the wizard always sends `force`, the login name keeps it
    unique. `DELETE /persons/{id}` → `204`.
  - **`setPersonPassword` (wizard spec 14.5):** measured 2026-12-25 on 3.140.2, ChurchTools applies password rules here
    (`200` with `status: 'fail'`, the same answer as without "simulate persons"). Refused: the whole first name in any
    case, 6 characters, only lower case, only digits, empty. Accepted: 8 and more random characters with upper case,
    lower case and digits, also with half the first name or one word of the last name. The exact rules (minimum length,
    required character types) weren't separated. On earlier versions no password was refused: an empty one and one containing
    `ctpassstore` both answered `200 {"status":"success","data":null}`. So there is no "refused" answer to tell from
    "switched off"; the wizard applies its own rules. An unknown person ID, also one deleted a moment before:
    `404` (JSON `Person [<id>] not found.`); without the `CSRF-Token` header `401 CSRF-Token is
    invalid`; without "simulate persons" `200` with `status: 'fail'`. The JS client's
    `oldApi('churchdb/ajax', 'setPersonPassword', {id, password})` (a JSON body to `/?q=churchdb/ajax`, CSRF token from
    `GET /csrftoken`) sets the password just like the form-encoded call to `/index.php?q=churchdb/ajax`: the person
    could log in with it right after either.
  - **Login name:** a person created with only `cmsUserId` and one created with only `email` could each log in right
    after `setPersonPassword`, with that value as `username` in `POST /api/login`; no confirmation or invitation step
    was needed. A login name without an email address means ChurchTools never mails the account.
  - An additional person like the service user has no licensing or data-protection side effects.

## 7. API behaviour and limits

- **Rate limit: about 600 requests per minute per IP address.** Exceeding it returns `429`, with no `X-RateLimit-*`
  headers and not necessarily a `Retry-After`. Recommended handling: wait at least 60 seconds (longer if `Retry-After`
  says so), then back off exponentially.
  - The limit is **per IP**. All devices behind one NAT, or all users of one backend server, share it. Count your
    requests per operation and cache aggressively.
  - Avoid synchronized bursts: add jitter to polling, and stagger starts after an outage.
- `GET /api/config` (also anonymously) includes `timezone`; `Intl` is sufficient for time zone maths.
- `GET /api/info` returns basic church information, including the `build` number.
- **Response envelope:** REST responses wrap their payload in `{ "data": … }`. Paginated endpoints add
  `meta.pagination` (with `lastPage`) and accept `page` and `limit` parameters.
- The legacy API returns `200` with `{ "message": "Session expired!" }` instead of `401` when the session is gone.
- **KV performance at size** (the backend's load test, backend spec 6.1 „Store size“):
  - There is no read of a single value: `GET` and `HEAD …/customdatavalues/{valueId}` answer `405`; only `PUT` and
    `DELETE` take a value ID. The list ignores every query parameter tried (`limit`, `page`, `offset`, `ids[]`, `id`,
    `value`, `search`, `query`, `filter`, `q`, `personId`) and always returns the whole category.
  - Reading one entry means listing the whole category: at 500 values (about 400 KB) the list grows with every
    entry, and so does the read time.
  - A round trip to ChurchTools took 100–400 ms from a home network, but only about 0.13 s (cached in the backend) and
    0.19 s (uncached) per read from a shared web host in a German data centre at 500 values. Measure from where your
    backend will run.
  - Creating values one by one took about 240–260 ms each, including pacing for the rate limit.

### The JavaScript client (`@churchtools/churchtools-client`)

The official client, also used inside extensions. Things worth knowing:

- **Session handling:**
  - In the browser it sends cookies (`withCredentials: true`), so inside ChurchTools it runs with the logged-in user's
    session and needs no token.
  - In Node.js it needs a cookie jar (`axios-cookiejar-support` + `tough-cookie`, via `setCookieJar`) and sends a
    `User-Agent` header.
- **Unwrapping:** `get`/`post`/`put`/`patch`/`deleteApi` return the content of the `data` envelope. Pass
  `rawResponse: true` to get the full axios response, e.g. for `meta`.
- **Pagination:** `getAllPages(uri, params, perPage)` follows `meta.pagination.lastPage` and returns all items.
- **Legacy API:** `oldApi(module, func, params)` handles CSRF tokens itself.
- **Timeouts:** each request is aborted after **15 seconds** by default (`setRequestTimeout`).
- **Rate limit:** the opt-in interceptor (`setRateLimitInterceptor`) retries a `429` after a fixed **30 seconds**
  inside the same request (`setRateLimitTimeout`). That's shorter than ChurchTools' advice of 60 s, and it can
  collide with your own timeouts. Often it's better to handle `429` yourself.
- **Re-login:** the `401` interceptor re-logs in with the login token (see section 4). Register `onUnauthenticated`
  to react when that's impossible.
- **Validating an instance URL:** `validChurchToolsUrl(url)` checks via `/api/info` that a URL points to a
  sufficiently recent ChurchTools instance and resolves redirects. That's useful in setup forms.
- **Several instances:** create separate `new ChurchToolsClient()` objects; the default export is a single shared
  instance.
- Arrays in query parameters are encoded by axios as `ids[]=1&ids[]=2`.

## 8. Files, images, wiki

- There's **no file storage for extensions**. The workable option is a dedicated **wiki category**:
  - Upload with `POST /api/files/wiki_<categoryId>/<pageGuid>`. Wiki pages are addressed by GUID.
  - Creating a wiki category requires explicit booleans `inMenu` and `fileAccessWithoutPermission`, otherwise `400`.
  - `inMenu: false` doesn't hide the category from editors; it moves to a collapsed "Hidden" section.
  - Upload limit: 128 MB per file.
  - Videos from your own instance work, but viewers need wiki permissions.
- **Uploaded files get two URLs:**
  - `fileUrl` (`?q=public/filedownload…`) requires a login.
  - `imageUrl` (`/images/{fileId}/{hash}`) is **served anonymously, even if the category has
    `fileAccessWithoutPermission: false`**. Only the hash protects it. Treat uploaded images as effectively public.
- **The image service defaults to 150×150.** `w` or `h` alone overrides only one side. Always pass **both `w` and `h`**,
  plus `fit` (`max`/`contain` fit without cropping, `crop` crops centered, `fill` pads, `stretch` distorts, no `fit`
  crops).
- Images are cached (`max-age=604800`) but have no ETag or `Last-Modified`.
- The church logo is available anonymously at `/logo`, but only at 150×150.

## 9. Calendars and appointments (if your extension shows them)

- `GET /calendars/appointments` expands recurring series itself, including DST: one entry per occurrence with a shared
  `base.id` and its own `calculated.startDate`. Exceptions are omitted and additional dates are included.
- All-day appointments come as plain dates with an **inclusive** end date (`2026-10-16 → 2026-10-18`); timed ones as
  ISO strings with `Z`.
- Images attached to an appointment belong to the series (`base`), so they appear on every occurrence.
- **Logged-in accounts need read permission even for public calendars.** A single calendar without permission makes
  the **whole** request fail.
- Calendar colors can come as CSS color names, not only hex.
- The calendar's `randomUrl` is the secret iCal subscription URL. Treat it as a credential.

## 10. Project hygiene that pays off

- **CI on every push:** lint, typecheck (`vue-tsc`), unit tests, build.
- **A post-build check of `dist/`:** one JS bundle, no inline scripts, no instance URL or token.
- **Tests never run against a live instance.** Record API responses from a test instance as fixtures, sanitize them
  (personal data, instance URLs, tokens, iCal URLs, file/image hashes), and don't commit them. Tests that need
  fixtures should show as skipped, not pass silently.
- **Never commit credentials or instance URLs.** Provide `.env-example` / `credentials-example` files instead.
- Keep a log of measured platform behaviour (what, when, how), including dead ends, so nobody investigates the same
  thing twice.
- Tag releases, keep a CHANGELOG, and document the required permissions as a table, updated whenever the setup wizard
  changes.
- Document update and uninstall procedures for admins explicitly.
