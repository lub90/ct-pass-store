# Running the CtPassStore backend

Read [What operators need to know](../../docs/operator-guide.md) first: the rules for hosting access, the super admin
account and the settings that keep an installation safe.

This guide is for the people who run the backend's server: what to do on an update, when and how to reconnect the
backend, how to clean up the entries of gone persons, what to back up on the server, and how to move the backend to another server. Installing it the first time, and
migrating an installation of the old CtPassStore, is described in [`docs/setup.md`](../../docs/setup.md); configuring
it by hand is in [`configuration.md`](configuration.md). Which logs hold personal data and how to rotate secrets is in
[Logs and personal data](configuration.md#logs-and-personal-data) and [Rotating secrets](configuration.md#rotating-secrets).

Most tasks here need the **operator**: a ChurchTools super admin who has given themselves the extension's rights
„Ansehen“ and „Eigene Kategorien erstellen“ (see the
[setup guide](../../docs/setup.md#give-yourself-the-operators-rights)). Everything on the server is done by SFTP (or
FTPS); no shell is needed.

## Update

An update replaces the backend's code and keeps its configuration.

1. Check the versions first: the backend and the extension need the same first two version numbers (backend `0.1.x`
   with extension `0.1.x`; see [`docs/specs/versioning.md`](../../docs/specs/versioning.md)). When the first two numbers change,
   update both right after each other; in between the extension shows its admins that the versions don't match.
2. Keep the release ZIP of the version that runs now, so you can go back to it.
3. Download the new release ZIP `ctpassstore-backend-x.y.z.zip` and unpack it.
4. Upload its contents by SFTP (or FTPS) over the old ones, but **keep `config/`**: never delete or overwrite
   `config/credentials.php`. `cache/` and `logs/` may stay too (the backend rebuilds the cache if it's gone).
   Delete files of the old version that the new ZIP no longer has. If you took write permission on `config/` away
   after the setup, give yourself write permission first (see [Upload and set permissions](configuration.md#upload-and-set-permissions)) before you upload a changed
   `tuning.php` or new example files, and take it away again afterwards.
5. If your host uses OPcache, reset it or restart PHP in the hosting control panel (see [Rotating secrets](configuration.md#rotating-secrets)), so the new code is served.
6. Open „Backend & Status“ in the extension and run the self-test, or call `GET /v1/test`.

**`config/credentials.php` is gone after the update** (deleted or not uploaded back): the backend is in setup mode
again and **accepts the first valid setup from anyone** who finds its address. Act at once (if `config/` is no longer writable for you, give yourself write permission first, see [Upload and set permissions](configuration.md#upload-and-set-permissions)): upload your copy of
`credentials.php` from the server backup (below), or, without a copy, [reconnect](#reconnect) right away.

**The backend answers `500 misconfigured` after the update.** `config/credentials.php` exists but can't be read or is
broken (overwritten by the upload, wrong file permissions), or files of an older version are still there. Restore
`credentials.php` from your server backup and remove the old files. Without a copy, delete the broken file and
[reconnect](#reconnect) at once.

**Going back.** Upload the contents of the previous release ZIP the same way (keep `config/`), then reset OPcache.
Downgrade the extension in ChurchTools too if you updated it.

## Reconnect

Reconnecting gives the backend new secrets: the service user gets a new password, there is a new OAuth client, and
the backend writes a new `config/credentials.php` with a new `JWT_SECRET` and a new `CLEANUP_TOKEN`. The key,
the categories, the groups and all stored passwords stay. The service user's new password also invalidates its old
login token.

If the assistant creates a **new** service user instead of reusing the stored one (it does so by default for a person it
didn't create itself), the old one keeps its password and its login token stays valid. Change that person's password or
delete the person in ChurchTools.

Reconnect when:

- `config/credentials.php` is lost or broken and you have no copy;
- one of its secrets (the service user's token, the OAuth client secret, `JWT_SECRET`, `CLEANUP_TOKEN`) may have
  leaked, for example with a copy of the file;
- you move the backend to another server (see [Moving the backend](#moving-the-backend-to-another-server)).

How:

1. Delete `config/credentials.php` on the server by SFTP (or FTPS). If you took write permission on `config/` away after
   the setup, give yourself write permission first (see
   [Upload and set permissions](configuration.md#upload-and-set-permissions)). The backend then waits for its setup
   again; until the next step is done, it accepts the first valid setup from anyone, so continue at once.
2. As operator, open „Einstellungen“ → „Einrichtung“ in the extension. The assistant runs the backend part of the
   setup: the backend's address, the service user's new password, a new OAuth client, connecting, the binding check
   and the end. The extension keeps using the old configuration until the last step saves the new one; the old OAuth
   client is deleted right after that.
3. The **new** `CLEANUP_TOKEN` for the web cron is shown once, together with the web-cron address. Change it at your
   web-cron service; the old token no longer works.

Everyone's login to the backend ends with the new `JWT_SECRET`; users have to log in again (usually automatic on the
next page load). If the reconnect is interrupted after the backend was connected but before the last step, delete
`config/credentials.php` again before you repeat it.

## Clean up entries of gone persons (optional)

Entries remain in `passwordStore` after a person has been deleted or archived in ChurchTools. Their password already
stops working within 10 minutes (`GET` and `PUT` answer `404 person-not-found`), but the cleanup removes the entry
itself. It needs the persons rights of the service user (see [Create the service user](configuration.md#create-the-service-user)). It checks every person with an entry in ChurchTools, and it deletes an
entry only after ChurchTools confirmed for that person that they are deleted or archived. An unclear answer never deletes
anything.

**Dry run or apply.** Without `--apply` (CLI) or `?apply=1` (web) the cleanup only reports what it would delete. Try a
dry run first.

### Server cron (CLI)

```bash
php /path/to/backend/bin/cleanup.php            # dry run
php /path/to/backend/bin/cleanup.php --apply    # deletes
```

Cron line, every night at 03:00:

```
0 3 * * * php /path/to/backend/bin/cleanup.php --apply
```

The cron job **must run as the same operating-system user as PHP**. Otherwise the script creates files in `logs/` and
`cache/` (mode `600`) that the web app can't write, and requests start to fail.

Output names person IDs only. Warnings go to stderr, so cron mails them to you. Cron mails stdout and stderr, so the
IDs of gone persons also end up in your mailbox, outside the 14-day log retention (see [Logs and personal data](configuration.md#logs-and-personal-data)):
delete those mails accordingly, or redirect stdout to `/dev/null` to get mail only for warnings. Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Done: nothing to do, or everything was deleted (in a dry run: would have been). |
| 1 | Done, but a delete failed. |
| 2 | Aborted, nothing was deleted: wrong argument, broken `credentials.php`, another cleanup is running, the lock file can't be opened, missing persons rights or a failed ChurchTools lookup. |

### Web cron (no server cron)

If your hosting has no cron, a web-cron service such as [cron-job.org](https://cron-job.org) can call the backend. The
call needs the `CLEANUP_TOKEN` from `credentials.php`; without that key the endpoint is **off**.

1. Take the token the setup assistant showed. It creates one with every setup, migration and [reconnect](#reconnect) and
   shows it **once**, in the step „Verbinden“. Lost it, or it wasn't shown? See
   [Set a new token by hand](#set-a-new-cleanup_token-by-hand).
2. Create a job at the service:

   | Setting | Value |
   | --- | --- |
   | URL | `https://<backend>/v1/cleanup?apply=1` |
   | Method | `POST` |
   | Header | `Authorization: Bearer <token>` |
   | Schedule | no more often than the cooldown (600 seconds by default, or your `CLEANUP_COOLDOWN_SECONDS`), up to once a day |

   Leave out `?apply=1` for a dry run. Never put the token in the URL; the backend refuses it there.

The answer is `200` with counts only (no person IDs; those are in `logs/`):

```json
{"applied": true, "complete": true, "checked": 143, "gone": 1, "deleted": 1, "failedDeletes": 0}
```

| Field | Meaning |
| --- | --- |
| `applied` | `false` for a dry run |
| `complete` | `false` if the time budget (20 seconds unless [tuned](configuration.md#tuning-optional)) ran out; the next call continues |
| `checked` | Persons with entries that were looked at |
| `gone` | Gone persons found |
| `deleted` | Entries deleted (always `0` in a dry run) |
| `failedDeletes` | Deletes that failed; the next run (after the cooldown, 600 seconds unless [tuned](configuration.md#tuning-optional)) retries them |

Problems the service may report: `401 invalid-token` (wrong or missing token), `429 cleanup-too-soon` (a run starts at
most every 600 seconds by default; a call that hits a running cleanup or fails also starts the period), `409 cleanup-running`, and
`500`/`502`/`503` if ChurchTools or the rights are the problem (see [problems.md](problems.md)).

#### Set a new `CLEANUP_TOKEN` by hand

For a token that is lost, was never shown or may have leaked, and for a backend configured without the assistant. A
reconnect would replace it too, but with it every other secret.

1. Generate the token. Do not choose one yourself: the security rests on its randomness. No shell is needed: open the
   developer tools of your browser (F12) on an empty tab (`about:blank`), enter this in the console and copy the result:

   ```js
   Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
   ```

   With a shell, `php -r 'echo bin2hex(random_bytes(32)), PHP_EOL;'` does the same.
2. Download `config/credentials.php` by SFTP (or FTPS), set `'CLEANUP_TOKEN' => '...'` in it (at least 43 characters; a
   shorter one keeps the endpoint off and fails `/v1/test`), upload it again and delete the copy on your computer. Give
   yourself write permission first and set the file's mode again afterwards, see
   [Upload and set permissions](configuration.md#upload-and-set-permissions). If you can't read the file because the
   web server user owns it (`mod_php`), [reconnect](#reconnect) instead.
3. Follow the steps after a change of `credentials.php` in
   [Rotating secrets](configuration.md#rotating-secrets), so the old token really stops working.
4. Change the token at the web-cron service.

**Security notes.**

- The limit per address only throttles noise from wrong tokens. It does not slow down guessing of the right token, and a
  call with the right token passes even from a blocked address (so a shared service address can't be locked out). That
  is why the token must be random and long.
- **Rotate `CLEANUP_TOKEN` if it may have leaked:** see
  [Set a new `CLEANUP_TOKEN` by hand](#set-a-new-cleanup_token-by-hand). A holder of the token can start only the same harmless cleanup, but could keep your `?apply=1` runs from
  running by sending dry runs inside the 10-minute cooldown.

## Backup of the server

The data itself is not on the server: the stored passwords, the key, the settings and the groups are in ChurchTools.
They are backed up in the extension: „Einstellungen“ → „Sicherung“ downloads one JSON file with the settings, the
access settings, the public key and the encrypted entries (no password, no private key), and restores it, also after a
reinstall of the extension (see the extension's [user guide](../../extension/docs/user-guide.md#backup-and-restore)).
Download one regularly and keep it with the private key's own safe copy, apart from the server backup below. Restore
outside the web-cron window: the backend can't report a running cleanup.

On the server there is:

| Path | What | Worth keeping? |
| --- | --- | --- |
| `config/credentials.php` | The service user's login token, the OAuth client secret, `JWT_SECRET`, `CLEANUP_TOKEN` and your instance's address | Yes, the only file worth keeping |
| `cache/` | Caches and signed records, worthless without the `JWT_SECRET` they were signed with | No: rebuilt automatically |
| `logs/` | The backend's logs (IP addresses and person IDs, never passwords or tokens) | Only as long as [Logs and personal data](configuration.md#logs-and-personal-data) allows (14 days) |
| everything else | The backend's code | No: it's in the release ZIP |

`config/credentials.php` holds secrets that give access to ChurchTools data. **Store a copy like a password**: in a
password manager or an encrypted store, never next to the release ZIPs, in a shared folder or in an e-mail. Whoever
has the copy can act as the backend. Without a copy, a lost file is no disaster: [reconnect](#reconnect) and the
backend gets new secrets.

## Moving the backend to another server

1. Upload the backend to the new server as for a new installation ([Upload the backend](../../docs/setup.md#upload-the-backend)), with HTTPS. Don't copy `config/credentials.php` from the old server.
2. [Reconnect](#reconnect) with the new server's address in the assistant's step „Backend“. The reconnect's step 1
   is about the **new** server: it has no `config/credentials.php` yet; if you repeat an interrupted move, delete it
   there, not on the old server. The last step saves the new address together with the new OAuth client, but the old
   server stops working earlier, at the assistant's step „Dienstnutzer“: the service user's new password ends the old
   server's ChurchTools login. So run the steps without a break. Change the web-cron service to the new address and
   token.
3. The last step runs the self-test against the new server. Click „Zur Erweiterung“ (it reloads the extension, which
   then uses the new address) and check „Backend & Status“.
4. Remove the old installation: delete all its files, above all `config/credentials.php`, which still holds the old
   secrets until you delete it.

Machine clients such as a ct-radius server call the backend's address too: change it there as well.
