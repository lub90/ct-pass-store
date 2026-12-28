# Configure the CtPassStore backend

This guide is for the people who set up or tune the backend's configuration: the service user, the OAuth application,
`config/credentials.php`, the tuning values, the file modes, the logs and the secrets. The normal installation needs
none of the manual steps: the extension's setup assistant does them, see [`docs/setup.md`](../../docs/setup.md). Read on
to configure the backend by hand (for example for a self-hosted ChurchTools that is reachable only on an internal
network, see [Troubleshooting](#troubleshooting)) or to know what the backend expects. Updating the backend,
reconnecting it, what to back up on the server and moving it to another server are described in
[`operations.md`](operations.md).

## OPcache

Turn on OPcache if your host offers it. Without it, PHP compiles the backend's files on every request, which adds
roughly 30–40 ms. Some hosts have a switch for it in the PHP settings of the hosting control panel. Others read a
`php.ini` from the folder of the running script (common with PHP as CGI/FastCGI): there, copy
`config/php.ini-example` to `public/php.ini` and follow the steps in the file. It explains what to do if the host
rejects the file. Because a folder `php.ini` can replace the host's whole configuration, the template also keeps
error messages out of responses (`display_errors` and `display_startup_errors` off, `log_errors` on) and hides the PHP
version (`expose_php` off). The check "OPcache" in `GET /v1/test` (see [Test the backend](#test-the-backend)) shows whether OPcache runs; you don't
need a `phpinfo()` page for that. `public/.htaccess` keeps that `php.ini` from being served. Hosts with PHP-FPM or
`mod_php` ignore a folder `php.ini`.

## Create the service user

The setup assistant creates this user and grants the rights below to the person (not to a group). Read on to do it by
hand or to know what the backend expects.

The backend needs its own ChurchTools account, the **service user**. It is the only account that may write to
`passwordStore`, so give it **no more rights than needed**. Pick a name you will recognize later and assign these
rights in ChurchTools' rights management:

- **View** the CtPassStore extension (the backend looks up the extension's module with it; without it every request
  fails).
- **View custom category** and **view custom data** for `passwordStore`, `encryptionSettings`, `settings` and `access`
  (the admin group and the machine clients are in `access`; the service user only reads it).
- **Create, edit and delete custom data** in `passwordStore` only. `/v1/test` checks it as `Service user write rights`
  and names the missing right.
- **Read persons**, so the backend can tell a deleted or archived person from an active one (the read check and the
  cleanup, see below).

| Module | Right | For |
| --- | --- | --- |
| CtPassStore extension | View | Looking up the extension |
| CtPassStore extension | View custom category | `passwordStore`, `encryptionSettings`, `settings`, `access` (without it ChurchTools lists no category) |
| CtPassStore extension | View custom data | `passwordStore`, `encryptionSettings`, `settings`, `access` |
| CtPassStore extension | Create, edit, delete custom data | `passwordStore` only |
| Persons (`churchdb`) | "Personen" sehen (`view`) | Reading persons |
| Persons (`churchdb`) | "Personen eines Bereiches sehen" (`view alldata`) | **Every** department of the instance |
| Persons (`churchdb`) | "Personenarchiv sehen" (`view archive`) | Seeing archived persons |
| Persons (`churchdb`) | "Auch versteckte Personen sehen" (`view hidden persons`) | Seeing hidden persons |
| Persons (`churchdb`) | "Sicherheitslevel eigene Daten sehen" (`security level view own data`) | At least the level of the field "Benutzername"; the assistant grants 2. Only the setup needs it: without it ChurchTools hides the service user's own login name. `/v1/test` doesn't check it. |

Do **not** give it administrative rights such as `administer settings`, `administer persons` or
`administer custom modules`, and no write access to any other extension category, `access` included. None of the persons rights above is
administrative. `/v1/test` fails when the service user has more rights than needed, and also when it lacks one of the
other rights in the table: for the persons right it names the missing parts, e.g.
`The service user can't read persons (missing: churchdb view archive)`.

Give the persons rights in a **dedicated role** that holds no other persons rights, and assign only that role (and
the role with the extension rights) to the service user. In `churchdb` the service user may only read: `/v1/test` also
fails if it may create, change, delete, archive or export persons, edit groups or group memberships, send SMS, or has a
person security level above 1. ChurchTools' default read values (e.g. "security level view own data") are fine.

**Updating a backend that doesn't have these rights yet:** grant the persons rights before you update it. Without them
`/v1/test` fails, and every read of another person's entry (RADIUS logins included) fails with `500 misconfigured`. If
you add a department to ChurchTools later, give the service user `view alldata` for it too.

Then fetch its login token: log in as the service user, open the profile, **Permissions**, **Login token**, and copy
the token. It goes into `credentials.php` as `CT_API_TOKEN`.

## Create the OAuth application and the login right

Users log in through ChurchTools' OAuth server. Each ChurchTools instance needs:

1. **An OAuth application** for the backend, confidential (with client secret), with the redirect URI
   `https://<your instance>/ccm/ctpassstore/auth/callback`. The extension's setup assistant can create it for you (it needs the
   right "administer settings"). ChurchTools shows the client secret **only once**, so copy the client ID and the
   secret right away.
2. **The right to use it** for every user of the extension: `churchcore` "Bei Drittsystem via
   ChurchTools-Benutzerkonto einloggen" (`login to external system`, a data permission per client). Without it users
   see "Du bist nicht berechtigt dich bei ... einzuloggen". The assistant grants it together with the module rights.

## PHP requirements and building the zip yourself

The webserver needs PHP 8.3 or newer with the extensions `curl`, `json`, `mbstring`, `openssl` and `sodium` (all are
part of most hosting PHPs; `composer.json` requires them, so `composer install` refuses a PHP without them).

Admins use the release zip. If you want to build the upload folder yourself, see "Building the backend" in
[`development.md`](./development.md#building-the-backend).

## Configure `config/credentials.php` by hand

Only needed without the setup assistant (for example for a self-hosted ChurchTools that is reachable only on an internal
network, see the troubleshooting section). While `config/credentials.php` doesn't exist, the backend is in setup mode.

Copy `config/credentials-example.php` to `config/credentials.php` in the new folder and fill in:

```php
<?php

return [
    'CT_API_URL' => 'https://your.church.tools/api',
    'CT_API_TOKEN' => 'LOGIN_TOKEN_OF_THE_SERVICE_USER',
    'OAUTH_CLIENT_ID' => 'CLIENT_ID_OF_THE_OAUTH_APPLICATION',
    'OAUTH_CLIENT_SECRET' => 'CLIENT_SECRET_OF_THE_OAUTH_APPLICATION',
    'JWT_SECRET' => 'RANDOM_SECRET_OF_AT_LEAST_32_BYTES',
    // 'LOG_LEVEL' => 'info',
    // 'CLEANUP_TOKEN' => 'RANDOM_TOKEN_OF_AT_LEAST_43_CHARACTERS',
];
```

| Key | Meaning |
| --- | --- |
| `CT_API_URL` | The API base URL of your instance, `https://...`, including the trailing `/api`, without credentials, query or fragment. |
| `CT_API_TOKEN` | Login token of the service user (see [Create the service user](#create-the-service-user)). |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` | From the OAuth application (see [Create the OAuth application and the login right](#create-the-oauth-application-and-the-login-right)). |
| `JWT_SECRET` | Signs the backend's own access tokens. Generate it, at least 32 bytes: `php -r 'echo bin2hex(random_bytes(32)), PHP_EOL;'` |
| `CLEANUP_TOKEN` | Optional. Turns on the web-cron endpoint `POST /v1/cleanup` (see [Clean up entries of gone persons](operations.md#clean-up-entries-of-gone-persons-optional)). At least 43 characters; generate it, do not choose it. |
| `LOG_LEVEL` | Optional. `debug`, `info` (default), `notice`, `warning` or `error`. Anything else makes the backend answer `500 misconfigured`. Keep `info`: `notice` or higher hides the `info` audit lines (who set or deleted whose password, machine-client usage summaries; see [Logs and personal data](#logs-and-personal-data)). |

The backend answers the browser only for the ChurchTools instance in `CT_API_URL`. There is no key for allowed origins; an old
`CORS` line is ignored and can be deleted. The allowed origin is derived from the host of `CT_API_URL` (scheme `https`,
host in lower case, the default port 443 dropped), so `CT_API_URL` must use exactly the address your browser uses for
ChurchTools. Unusual host forms (an international domain name, a trailing dot) don't match what the browser sends, so
the browser blocks the answers until `CT_API_URL` is fixed.

A missing or invalid key never fails silently: every request answers `500 misconfigured` and names the key (never its
value). A `credentials.php` with a syntax error or one PHP can't read answers `500 misconfigured` too. Only a file
that doesn't exist at all starts setup mode.

## Tuning (optional)

The defaults suit most installations. Only if yours needs different timings, copy `config/tuning-example.php` to
`config/tuning.php` in the same folder and remove the `//` in front of the values you want to change. Leave out
everything else. Without `config/tuning.php` the backend uses the defaults. All values are whole seconds. If you
took write permission on `config/` away after the setup (see [Upload and set permissions](#upload-and-set-permissions)), give yourself
write permission first (see [Upload and set permissions](#upload-and-set-permissions)) before you upload a changed `tuning.php`, and take it away
again afterwards.

A key that doesn't exist, a value outside its range, or a file PHP can't load makes the backend answer
`500 misconfigured` (naming the key and its range, never the value). The setup mode ignores the file: a fresh
installation and the setup assistant always run with the defaults. `GET /v1/test` (see [Test the backend](#test-the-backend)) shows the check "Tuning"
and lists the values that differ from the default.

| Key | Default | Allowed | What it trades off |
| --- | --- | --- | --- |
| `CT_TIMEOUT_SECONDS` | 5 | 2–15 | Patience with a slow ChurchTools vs. how long a request can hang and hold a PHP worker. Raise it for a slow or distant ChurchTools; see the worst case below. |
| `SETTINGS_CACHE_SECONDS` | 300 | 30–300 | How fast changed settings, the admin group and machine clients (also their removal) reach the backend vs. ChurchTools load. **Can only be lowered:** removing a machine client takes effect within 5 minutes. |
| `KV_IDS_CACHE_SECONDS` | 3600 | 300–86400 | How long the extension's module and category IDs are remembered. They hardly ever change. |
| `PERSON_CACHE_SECONDS` | 600 | 60–600 | Fewer ChurchTools calls for RADIUS reads vs. how fast a deleted person is locked out. **Can only be lowered:** a deleted or archived person is locked out within 10 minutes. |
| `CLEANUP_DEADLINE_SECONDS` | 20 | 5–20 | Work per web-cron call vs. the host's PHP time limit and the web-cron service's timeout. **Can only be lowered.** The server cron (CLI) has no deadline. |
| `CLEANUP_COOLDOWN_SECONDS` | 600 | 600–3600 | How often a web-cron call may start a cleanup. **Can only be raised:** a stolen token starts a cleanup at most once per cooldown (10 minutes by default). |

Values that back a security promise can only move in the stricter direction, so tuning can't weaken the backend.

**Worst case of a web-cron run.** A run starts lookups only in the first half of the deadline (at most 10 seconds)
and deletes until the deadline (at most 20 seconds). A lookup or delete that starts just before then can take as long
as the timeout (at most 15 seconds). One run can therefore take about 35 seconds, plus a little overhead for the
preparatory ChurchTools calls. If you raise `CT_TIMEOUT_SECONDS`, make sure the host's `max_execution_time` and the
web-cron service's timeout allow for that.

**Ordinary requests too.** A request with a cold cache makes several ChurchTools calls in a row, each of which can
take up to `CT_TIMEOUT_SECONDS` when ChurchTools hangs. Such a request can hold a PHP worker for several times the
timeout, so raise it only as far as you need.

### Fixed values

These can't be changed. Each protects a promise of the backend or a limit of ChurchTools.

| Value | Why fixed |
| --- | --- |
| Primary-password lockout: 5 failures in 900 s, then a 900 s block | Brute-force protection of the primary password |
| Per-address limits: 30 logins and 60 rejected tokens per address per 60 s; 100 logins per 60 s in total | Abuse protection; the total keeps logins below half of ChurchTools' budget. Reads with valid machine tokens aren't counted, so 200–500 Wi-Fi logins in 10 minutes are unaffected. |
| User token lifetime 900 s, machine token lifetime at most 300 s, clock leeway 30 s | How long a stolen token is useful |
| Minimum wait after a ChurchTools `429` (60 s), minimum failure memory (10 s) | Respecting ChurchTools' rate limit |
| RSA of at least 4096 bits, password policy bounds, request body 16 KB and depth 32, field length 2048, token length 8192 | Input and crypto bounds |
| Batch size 100, address buckets 256, cache folder limit 10 000 files | ChurchTools API limit or bounded storage |

## Upload and set permissions

Upload the folder's contents to your hosting and make **`public/`** the web root. Everything outside `public/` must
not be readable over HTTP; the `.htaccess` file takes care of that on Apache. `public/.htaccess` denies hidden files
(such as `.user.ini`) and `php.ini` on its own, independent of the rewrite rules, so this holds whether the web root
is `public/` or the folder above it. These deny blocks need `AllowOverride AuthConfig Limit` (or `All`) for
`public/`; if every request answers `500` right after the upload, the host doesn't allow them, which its error log
shows. Nginx needs its own rules (not yet tested).

Put no other files into `public/`: everything there can be served. The `php.ini` from the template is the only
exception.

**Uploads do not keep file modes.** The setup assistant sets the modes of `credentials.php`, `cache/` and `logs/` itself;
if you write `credentials.php` by hand, set them on the server. Which modes are right depends on who runs PHP:

| Hosting | `config/credentials.php` | `config/` | `cache/` and `logs/` |
| --- | --- | --- | --- |
| PHP runs as your hosting user (PHP-FPM, suPHP; most shared hosts) | `600` | `700` | `700` |
| PHP runs as the web server user (e.g. `mod_php`) | `640`, group = the web server's group | `750`, same group | `770`, same group |

With `mod_php` the `750` on `config/` already withholds write permission from PHP. The assistant then needs write
permission on `config/` granted temporarily (for example `chmod 770 config`, and back to `750` afterwards), or you write
`credentials.php` by hand. You, as the owner, can already write to `config/` with `750`: don't run `chmod 700 config` there, it removes the
web server group's read access and the backend answers `500 misconfigured`.

**After the setup is done,** take the PHP user's write permission on `config/` away again (for example `chmod 500
config` and `chmod 400 config/*.php` where PHP runs as your hosting user). `credentials.php` and `tuning.php` are
code that runs on every request, so nobody who can write there should be able to replace them. Only the assistant
needs to write `config/`; to run it again, or to change `tuning.php` or delete `credentials.php`, give yourself write
permission first: `chmod 700 config` if PHP runs as your hosting user. Under `mod_php` you can already write, so don't
run it (see above).

Under `mod_php` the assistant writes `credentials.php` as the web server user, with mode `600`. That file then stays
writable for PHP even after `config/` is back to `750`, and your hosting user can neither `chmod` nor read it over SFTP
(or FTPS). So under `mod_php` write `credentials.php` by hand instead: copy `credentials-example.php`, fill it in, and
set mode `640`, your hosting user as owner and the web server's group as group.

The other files and folders can stay `640` and `750`. Under `mod_php` all files must belong to the web server's group
(e.g. `chgrp -R <webserver-group> .`), otherwise PHP cannot read them.

The backend must be served over HTTPS, and `credentials.php` must never be committed to a repository.

`/v1/test` checks that `credentials.php` is readable by PHP, not writable by its group and closed to other users, and
that `logs/` and `cache/` are writable and closed to other users.

The **`cache/` folder must be on a local disk** where `flock` works between PHP processes, not on a network share
without lock support. The backend keeps its security stores (replay cache, rate limits) there and, if locking fails,
rejects the affected requests instead of weakening the protection. `/v1/test` checks locking and fails above 10,000
files in `cache/`.

Save the URL of the backend: you need it in the settings of the CtPassStore extension.

## Choose the admin group

Whoever controls the membership of the admin group **is an admin**: they can set and delete everyone's password and read
every entry, but only in encrypted form (reading a password needs the private key). They become admin at their next login. Use a group whose membership only the intended people can change:

- The group is closed: no sign-up, no requests, and not dynamic or filled automatically.
- No group role of the group may edit its members (no leader rights to add or remove people).
- Few people hold the ChurchTools rights `edit group memberships`, `edit group memberships of group` or `of grouptype`,
  `administer groups` and `administer persons`; each of them can make themselves admin.

The extension's rights check warns about these cases. For the group roles it can only warn that it could not verify
the leader roles, so check the group roles in ChurchTools yourself, in the group's settings: the membership and
sign-up settings and the group roles (leader roles with rights to edit members). The backend logs
`User <id> logged in as admin.` at every admin login.

## Test the backend

Log in to the extension as a member of the admin group (admins are the active members of the group named in the
`access` category) and call `GET /v1/test` with that user's backend token (others get `403`). A healthy installation answers `200`:

```json
{
    "version": "0.1.0",
    "summary": "All backend self-tests passed successfully.",
    "tests": [
        { "name": "Credentials file", "status": "ok", "message": "..." }
    ]
}
```

If something fails the status is `207` and each failed check names what to fix. `GET /v1/test?write=1` additionally
creates, reads and deletes a test value in `passwordStore` (with the reserved person ID `0`) to prove that the
service user may write.

The check "OPcache" only reports whether OPcache is on and whether it checks for changed files
(`validate_timestamps`); it never fails, since OPcache is optional. With `validate_timestamps` off, uploaded updates
take effect only after an OPcache reset or a PHP restart. "Off or its status is not readable" also appears when the
host restricts the OPcache functions (`opcache.restrict_api`); OPcache may still run then.

## Logs and personal data

The backend writes `logs/app.log`, rotated daily (`app-YYYY-MM-DD.log`); the **last 14 files** are kept and older
ones are deleted. The log contains IP addresses and ChurchTools person IDs (denied access, logins, password changes
and deletions). These are **personal data**: the backend logs them only to detect abuse. Tell your users, and do not
copy the logs elsewhere for longer than 14 days. Passwords, tokens, codes and ciphertexts are never logged.

What to look for when you review the log. The default `LOG_LEVEL` `info` shows all of it; with `notice` or higher
the `info` lines below (password changes and deletions, usage summaries) are not written, so keep `info`:

| Level | Line | Meaning |
| --- | --- | --- |
| `info` | `User 100 set the password of person 10.` / `User 100 deleted the password of person 10.` | Who changed or deleted whose password (person IDs). A different first number means an admin changed someone else's password. A delete is logged as the request it was, also when the person had no password; the `Deleted password entry …` lines show which entries were removed. |
| `notice` | `Enabled machine clients, first seen: …` / `The enabled machine clients changed. Added: … Removed: … Now enabled: …` | The machine clients that may read passwords, each with its ID, permissions and key fingerprints (the same 16 characters the extension shows under „Zugriff“; never the key). Logged when the backend next loads `access` from ChurchTools (the settings cache lasts 5 minutes; the next machine-client request, login or password change after that loads it). An entry you did not make means someone with edit rights on `access` added a reader: remove it and check who has those rights. |
| `notice` | `Admin group, first seen: …` / `The admin group changed from 12 to 99.` | The ChurchTools group whose active members are admins changed (`none`: nobody is admin). |
| `notice` | `Backend address, first seen: …` / `The backend address changed from … to ….` | The `backendUrl` setting changed (old and new value). The extension sends logins to this address. |
| `info` | `Machine client ct-radius is in use; 523 requests from 1 address since the last summary at ….` | A usage summary, at most once per hour and client, with the address of the current request and the addresses (up to 10) since the last summary. An unknown address can mean a leaked client key. `first request in the last 14 days` starts the count anew. |

The "last seen" values for these comparisons and the usage counts are kept in `cache/` (signed records). Emptying
`cache/` or changing `JWT_SECRET` makes the next load log the current values as "first seen" again. The usage counts
keep no address longer than the log (14 days), and the entry of a machine client is dropped once it is no longer
configured. The pending count of a dropped entry is logged first. If one of these records fails its integrity check,
the backend keeps answering requests but logs an `error` plus a `warning` until you empty `cache/`: for the "last
seen" record on every settings load from ChurchTools (about every 5 minutes), for the usage record on every
machine-client request. Check the server for unauthorized access, then empty `cache/`. Unicode control and
format characters (such as bidi overrides) in logged values appear escaped as `\u{XXXX}`.

## Rotating secrets

**[Reconnect](operations.md#reconnect) rotates all four secrets the setup assistant wrote** (the service user's login
token, the OAuth client secret, `JWT_SECRET` and `CLEANUP_TOKEN`) in one go. Use it when `credentials.php` or a copy of
it may have leaked. If it creates a new service user, end the old one's login token too (see there). The table is for a
single secret, and for a backend configured by hand.

| Secret | Where | How to rotate |
| --- | --- | --- |
| Service user's login token | `credentials.php` | [Reconnect](operations.md#reconnect): nobody knows the password of a service user the assistant created. Only for a service user you set up by hand: change its password in ChurchTools (this invalidates the token at once), fetch the new login token (see [Create the service user](#create-the-service-user)), update `credentials.php`. `CT_API_TOKEN` can read the basic data of **every person** (the persons rights, see [Create the service user](#create-the-service-user)), so rotate it at once if it may have leaked. |
| OAuth client secret | `credentials.php` | ChurchTools cannot rotate it. [Reconnect](operations.md#reconnect): it creates a new client and gives both groups the login right. Without the assistant: delete and recreate the OAuth application, update `credentials.php`, `oauthClientId` in the extension's category `settings`, and the users' login right. |
| `JWT_SECRET` | `credentials.php` | Replace it with a generated value, never one you choose: whoever guesses it can make themselves an admin. The command for the [`CLEANUP_TOKEN`](operations.md#set-a-new-cleanup_token-by-hand) works here too. All backend tokens become invalid and users log in again silently. |
| Machine client private key | Only on the machine client | Register a second public key on „Zugriff“, switch the client to the new key, remove the old one. |
| `CLEANUP_TOKEN` | `credentials.php` and the web-cron service | See [Set a new `CLEANUP_TOKEN` by hand](operations.md#set-a-new-cleanup_token-by-hand). Do it if it may have leaked. |

**Keep `<?php` as the very first characters of `credentials.php`.** Without it PHP doesn't run the file, and every
request answers `500 misconfigured` („credentials.php must return an array“). The backend never shows the file's content. If an
earlier version ran with such a file, rotate every secret in it: that version sent the file to anyone who asked.

**Write the values in single quotes**, as in the template. In double quotes PHP replaces `$…`, so the secret is
silently shortened and a part of it ends up in the PHP error log.

**After changing `credentials.php`, reset OPcache or restart PHP.** The backend loads `credentials.php` with
`require`, so OPcache may keep serving the old values. PHP notices a changed file only if OPcache checks timestamps
(`opcache.validate_timestamps=1`, as in `config/php.ini-example`) and the file's modification time changed. An upload
that keeps the old time, or a host that turns the check off, leaves the old secrets in use. So after every change,
and above all when you rotate a secret that may have leaked:

1. Restart PHP (or PHP-FPM), or reset OPcache, in the hosting control panel. If the host offers neither, upload
   `credentials.php` again without keeping its old modification time.
2. Check that `GET /v1/test` passes.
3. Check that the old secret no longer works, for example a call to `POST /v1/cleanup` with the old `CLEANUP_TOKEN`,
   or a backend token issued before a `JWT_SECRET` change, answers `401 invalid-token`.

## Troubleshooting

### Every request answers `502 upstream-unavailable`, and the log says "cURL error 60"

The backend couldn't verify the TLS certificate of your ChurchTools instance. Instances on `church.tools` have valid
certificates; this happens with a self-hosted ChurchTools that uses a self-signed certificate or one from an
internal certificate authority.

The backend never turns certificate verification off: it sends the service user's token and the OAuth secret to
ChurchTools, and without verification anyone on the network path could pose as ChurchTools and capture them. Instead,
add your certificate authority to the trusted certificates of the server the backend runs on (for example with
`update-ca-certificates` on Debian or Ubuntu, or through your hosting provider), or give ChurchTools a certificate
from a public authority such as Let's Encrypt.

### The assistant answers `409 already-configured`

The backend already has a `config/credentials.php`. If „Verbinden“ timed out and you try again **without reloading the
page**, the assistant carries on by itself with the binding check. In every other case (you reloaded the page or came
back later, someone else configured the backend, or you want to start over with new secrets), delete
`config/credentials.php` over SFTP (or FTPS) and run the assistant again **at once**: until then the backend accepts
the first valid setup from anyone. If nobody ran the assistant, first treat it as a
[suspected takeover](../../docs/operator-guide.md#if-you-suspect-that-someone-took-over-the-host). If you took write
permission on `config/` away after the setup, give yourself write permission first (see
[Upload and set permissions](#upload-and-set-permissions)).

### The assistant reports failed checks (`422 setup-check-failed`)

Nothing was written. The assistant lists every check with its message; fix what it names and run the assistant again.
Frequent causes:

- **`Config folder writable` fails:** PHP can't write `config/`, or the folder doesn't support hard links (the
  backend publishes `credentials.php` with a hard link so it never overwrites an existing file). Make `config/`
  writable for the PHP user, or write `credentials.php` by hand (see [Configure `config/credentials.php` by hand](#configure-configcredentialsphp-by-hand)).
- **`Cache folder`, `Log folder`, `File locking`:** `cache/` and `logs/` must be writable and on a local disk.
- **The service user can't log in with a password only:** ChurchTools must not ask it for a second factor. The
  backend can't answer one, so exempt this person from it, or write `credentials.php` by hand.
- **`Service user login` names the login name (`cmsUserId`):** the service user can't see its own login name. Give it
  "Sicherheitslevel eigene Daten sehen" with at least the level of the field "Benutzername" and try again.
- **`Service user write rights` fails:** the service user lacks create, edit or delete rights for `passwordStore`
  (see [Create the service user](#create-the-service-user)). The assistant grants them; check the person's rights if you changed them.

### The assistant can't reach the backend

If the assistant shows a network or CORS error instead of a list of checks, the request never got a proper answer from
the backend:

- **HTTPS or certificate errors:** the backend must be served over HTTPS with a valid certificate, or the browser
  refuses the connection. (A certificate error of the *ChurchTools* side is the first troubleshooting entry.)
- **The web root ignores `.htaccess`:** the backend answers `400 https-required` for plain HTTP, or a request ends in
  an error page of the web server instead of the backend's answer. Check `AllowOverride` (see [Upload and set permissions](#upload-and-set-permissions)) or ask your host.

### A self-hosted ChurchTools that is reachable only internally

The setup refuses an instance whose address resolves to a loopback, private or link-local address (protection against
request forgery), so the assistant can't set such a backend up. Create the service user and the OAuth application as described in
[Create the service user](#create-the-service-user) and [Create the OAuth application](#create-the-oauth-application-and-the-login-right), and write `credentials.php` by hand (see [Configure `config/credentials.php` by hand](#configure-configcredentialsphp-by-hand)).
