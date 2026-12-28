# Problem types

Every error response of the CtPassStore backend is an RFC 9457 problem details object with
`Content-Type: application/problem+json`. Its `type` is the URL of a section on this page. Clients decide based on
`type`, not on the status code or the text.

```json
{
  "type": "https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md#entry-not-found",
  "title": "No password entry",
  "status": 404,
  "detail": "Person 123 has no secondary password."
}
```

Each section names the status, the fixed `title`, what the problem means and what to do. This page is checked
against the code by a unit test.

## https-required

- **Status:** 400
- **Title:** HTTPS required

The request came over plain HTTP. The backend only answers over HTTPS; normally `.htaccess` redirects plain HTTP
before PHP runs, and this answer means the web server didn't (e.g. it ignores `.htaccess`).

**What to do:** Use the `https://` URL of the backend. If that's what you use, check that the web server or proxy
tells PHP the request is HTTPS (server variable `HTTPS=on`).

## invalid-id

- **Status:** 400
- **Title:** Invalid person ID

The person ID in the path isn't a positive whole number in decimal notation.

**What to do:** Use the numeric ChurchTools person ID, e.g. `/v1/entries/42`.

## invalid-body

- **Status:** 400
- **Title:** Invalid request body

The request body isn't empty and isn't a valid JSON object, or one of its fields is missing, unknown or has the wrong type.

**What to do:** Send a JSON object with only the fields the endpoint defines.

## oauth-code-invalid

- **Status:** 400
- **Title:** Invalid authorization code

ChurchTools rejected the authorization code during login: it's invalid, expired, already used, or the PKCE verifier doesn't match.

**What to do:** Start the login again.

## primary-password-required

- **Status:** 400
- **Title:** Primary password required

The settings require the ChurchTools password for changes, but the request doesn't contain `primaryPwd`.

**What to do:** Send your ChurchTools password in `primaryPwd`.

## custom-password-not-allowed

- **Status:** 400
- **Title:** Custom passwords not allowed

The request contains `secondaryPwd`, but the settings don't allow choosing your own password.

**What to do:** Omit `secondaryPwd` to get a generated password, or ask an admin to allow custom passwords.

## password-invalid

- **Status:** 400
- **Title:** Password doesn't meet the policy

The chosen password doesn't meet the policy. The member `violations` lists the rules it breaks.

**What to do:** Choose a password with the required length that contains a letter, a digit and one of `! @ $ % & * - _ + = ? .`, and no other characters.

## missing-token

- **Status:** 401
- **Title:** Missing access token

The request has no `Authorization` header.

**What to do:** Log in and send the access token.

## invalid-token

- **Status:** 401
- **Title:** Invalid access token

The access token isn't valid: wrong scheme, wrong signature, wrong claims, or ChurchTools doesn't accept it.

**What to do:** Log in again.

## token-expired

- **Status:** 401
- **Title:** Access token expired

The access token was valid but has expired.

**What to do:** Log in again; the extension does this automatically.

## no-service-access

- **Status:** 403
- **Title:** No access to the service

You don't have the right to use the CtPassStore extension in ChurchTools.

**What to do:** Ask a ChurchTools admin for the extension's rights.

## forbidden

- **Status:** 403
- **Title:** Not allowed

You're authenticated, but not allowed to do this with this entry (e.g. another person's entry).

**What to do:** Only your own entry is accessible, unless you're an admin.

## invalid-primary-password

- **Status:** 403
- **Title:** Wrong primary password

The ChurchTools password in `primaryPwd` is wrong.

**What to do:** Enter your ChurchTools password. After too many wrong attempts you're blocked for a while (`too-many-attempts`).

## not-found

- **Status:** 404
- **Title:** Unknown endpoint

There's no endpoint at this path. A wrong backend URL in the settings or in a client's configuration is the usual cause.

**What to do:** Check the backend URL; all endpoints are under `/v1/`.

## entry-not-found

- **Status:** 404
- **Title:** No password entry

The person has no secondary password stored. The person exists; `person-not-found` is the `404` for persons that don't.

**What to do:** Set a password first.

## person-not-found

- **Status:** 404
- **Title:** Person not found

The person doesn't exist in ChurchTools or is archived. Deleted and archived persons have no usable password, so the
backend neither returns nor sets one, even if an entry is still stored.

**What to do:** Check the person ID. Deleted and archived persons have no password.

## method-not-allowed

- **Status:** 405
- **Title:** Method not allowed

The endpoint exists but doesn't support this HTTP method. The `Allow` header lists the supported ones.

**What to do:** Use one of the methods in `Allow`.

## cleanup-running

- **Status:** 409
- **Title:** Cleanup already running

`POST /v1/cleanup` was called while another cleanup is running, started by the web cron or by `bin/cleanup.php`. Only
one cleanup runs at a time.

**What to do:** Nothing; the running cleanup does the work. Call less often if this happens regularly.

## payload-too-large

- **Status:** 413
- **Title:** Request body too large

The request body is larger than 16 KB.

**What to do:** Send a smaller body.

## unsupported-media-type

- **Status:** 415
- **Title:** Unsupported content type

A non-empty request body was sent without `Content-Type: application/json`.

**What to do:** Send JSON with `Content-Type: application/json`.

## too-many-attempts

- **Status:** 429
- **Title:** Too many attempts

Too many wrong ChurchTools passwords in a short time, or too many logins or rejected tokens from one address (or too many logins in total) within a minute. The `Retry-After` header and the member `retryAfter` say how many seconds are left.

**What to do:** Wait until the block ends.

## cleanup-too-soon

- **Status:** 429
- **Title:** Cleanup ran recently

`POST /v1/cleanup` starts a run at most once per cooldown (600 seconds by default, or your `CLEANUP_COOLDOWN_SECONDS`), counted from the start of the last run, also one that
failed. The `Retry-After` header and the member `retryAfter` say how many seconds are left.

**What to do:** Let the web-cron service call no more often than the cooldown.

## already-configured

- **Status:** 409
- **Title:** Already configured

`GET` or `POST /v1/setup` was called, but the backend already has a `config/credentials.php`. The setup only runs on a
backend without one, and the answer says nothing else about the instance.

**What to do:** If you want to run the setup assistant again, follow
[The assistant answers `409 already-configured`](configuration.md#the-assistant-answers-409-already-configured). Read it
to the end before you delete anything: without `config/credentials.php` the backend is in setup mode, so you have to go
on with the assistant at once. Otherwise there's nothing to do: the backend is set up.

## setup-check-failed

- **Status:** 422
- **Title:** Setup check failed

The setup assistant sent its values, but at least one check failed, so nothing was written. The member `tests` lists every
check with its `name`, `status` (`ok` or `fail`) and a `message`.

**What to do:** Fix what the failed checks name (for example the service user's rights or the OAuth client) and run the
setup assistant again.

## not-configured

- **Status:** 503
- **Title:** Not configured

The backend has no `config/credentials.php` yet, so it only answers `/v1/setup`. Every other request gets this answer.

**What to do:** Run the setup assistant in the CtPassStore extension.

## misconfigured

- **Status:** 500
- **Title:** Backend misconfigured

The backend or ChurchTools isn't set up correctly. A `config/credentials.php` that is **missing** isn't this problem: the backend then starts setup mode (see [not-configured](#not-configured)). A file that exists but is unreadable, invalid or has a syntax error is this problem and never starts setup mode. `detail` names exactly what's wrong: a key in `credentials.php`, a setting, the public key, the extension's data structure, the OAuth application or the service user's rights.

**What to do:** Fix what `detail` names. The self-check `/v1/test` and the backend log give more information.

## internal-error

- **Status:** 500
- **Title:** Internal error

An unexpected error, i.e. a bug. The response doesn't contain details; they're in the backend log.

**What to do:** Report it with the time of the request.

## upstream-unavailable

- **Status:** 502
- **Title:** ChurchTools unavailable

ChurchTools couldn't be reached, timed out or answered with a server error.

**What to do:** Try again later. If it persists, check ChurchTools and the backend's network.

## upstream-invalid

- **Status:** 502
- **Title:** Unexpected answer from ChurchTools

ChurchTools answered something the backend can't use, e.g. an incomplete list or a token without the `api` scope.

**What to do:** Try again. If it persists, check the ChurchTools version and the extension's setup.

If `detail` names the login name (`cmsUserId`), ChurchTools didn't show it to the person who logs in; the backend's log
names their ID. First check that the person has a login name (field "Benutzername"). If so, their right
"Sicherheitslevel eigene Daten sehen" is missing or lower than that field's level. Raise it for a group they are in or
for their status, and only as far as needed: everyone there then sees all fields of their own record up to that level.

## upstream-rate-limited

- **Status:** 503
- **Title:** ChurchTools rate limit reached

ChurchTools limits the number of requests (about 600 per minute per IP address). `Retry-After` and `retryAfter` say when to try again.

**What to do:** Wait the given number of seconds.
