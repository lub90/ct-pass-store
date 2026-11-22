# Running the CtPassStore backend

This guide is for the people who run the backend's server: what to do on an update, when and how to reconnect the
backend, what to back up on the server, and how to move the backend to another server. Installing it the first time is
described in [`setup.md`](setup.md); the extension side in
[`extension/docs/setup.md`](../../extension/docs/setup.md).

Most tasks here need the **operator**: a ChurchTools super admin who has given themselves the extension's rights
„Ansehen“ and „Eigene Kategorien erstellen“ (see the extension setup guide). Everything on the server is done by FTP;
no shell is needed.

## Update

An update replaces the backend's code and keeps its configuration.

1. Check the versions first: the backend and the extension need the same first two version numbers (backend `0.1.x`
   with extension `0.1.x`; see [`docs/specs/versioning.md`](../../docs/specs/versioning.md)). When the first two numbers change,
   update both right after each other; in between the extension shows its admins that the versions don't match.
2. Keep the release ZIP of the version that runs now, so you can go back to it.
3. Download the new release ZIP `ctpassstore-backend-x.y.z.zip` and unpack it.
4. Upload its contents by FTP over the old ones, but **keep `config/`**: never delete or overwrite
   `config/credentials.php`. `cache/` and `logs/` may stay too (the backend rebuilds the cache if it's gone).
   Delete files of the old version that the new ZIP no longer has. If you took write permission on `config/` away
   after the setup, give yourself write permission first (for example `chmod 700 config` if PHP runs as your hosting user; under `mod_php` you can already write and must not, see [step 5](setup.md#5-upload-and-set-permissions)) before you upload a changed
   `tuning.php` or new example files, and take it away again afterwards.
5. If your host uses OPcache, reset it or restart PHP in the hosting control panel (see `setup.md`, „Rotating
   secrets“), so the new code is served.
6. Open „Backend & Status“ in the extension and run the self-test, or call `GET /v1/test`.

**`config/credentials.php` is gone after the update** (deleted or not uploaded back): the backend is in setup mode
again and **accepts the first valid setup from anyone** who finds its address. Act at once (if `config/` is no longer writable for you, give yourself write permission first, for example `chmod 700 config` if PHP runs as your hosting user; under `mod_php` you can already write and must not, see [step 5](setup.md#5-upload-and-set-permissions)): upload your copy of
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
the categories, the groups and all stored passwords stay.

Reconnect when:

- `config/credentials.php` is lost or broken and you have no copy;
- one of its secrets (the service user's token, the OAuth client secret, `JWT_SECRET`, `CLEANUP_TOKEN`) may have
  leaked, for example with a copy of the file;
- you move the backend to another server (see [Moving the backend](#moving-the-backend-to-another-server)).

How:

1. Delete `config/credentials.php` on the server by FTP. If you took write permission on `config/` away after the setup, give yourself write permission first (for example `chmod 700 config` if PHP runs as your hosting user; under `mod_php` you can already write and must not, see [step 5](setup.md#5-upload-and-set-permissions)). The backend then waits for its setup again; until the next
   step is done, it accepts the first valid setup from anyone, so continue at once.
2. As operator, open „Einstellungen“ → „Einrichtung“ in the extension. The assistant runs the backend part of the
   setup: the backend's address, the service user's new password, a new OAuth client, connecting, the binding check
   and the end. The extension keeps using the old configuration until the last step saves the new one; the old OAuth
   client is deleted right after that.
3. The web-cron address for the cleanup is shown once with the **new** `CLEANUP_TOKEN`. Change it at your web-cron
   service; the old token no longer works.

Everyone's login to the backend ends with the new `JWT_SECRET`; users have to log in again (usually automatic on the
next page load). If the reconnect is interrupted after the backend was connected but before the last step, delete
`config/credentials.php` again before you repeat it.

## Migration from the old CtPassStore

The data of an old installation (settings, key, stored passwords) stays in ChurchTools; the **migration assistant** in
the extension moves it to the new layout. Plan it for a time when nobody needs the WiFi: ct-radius stops working from the
moment the old backend is replaced until ct-radius is updated and registered as a machine client.

1. Update the extension in ChurchTools (upload the new ZIP under the key `ctpassstore`; the stored data stays). As
   operator (a super admin with „Ansehen“ and „Eigene Kategorien erstellen“ for CtPassStore) you now see the
   „Datenumstellung“ assistant; everyone else sees „Die Erweiterung wird gerade eingerichtet“. If the assistant isn't
   offered right after the upload (e.g. you get the setup assistant, or the extension runs as if set up), **stop**:
   check what the category `settings` holds and who may write it in ChurchTools; someone may have planted a value.
2. Step 2 creates the backup of everything the old installation stores and offers it for download. Download it and
   tick the confirmation; the assistant continues only then. To undo the migration later, restore this file under
   „Einstellungen“ → „Sicherung“.
3. Step 3: **delete all files of the old backend on the server by FTP** (also `config/credentials.php`), upload the new
   backend ([`setup.md`](setup.md)) and continue right away. The old backend address is prefilled.
4. Steps 4 to 9 create the new category, groups (the admin group is prefilled with the old admins who still exist), move
   the valid machine clients, offer the rights cleanup, create a **new** service user and OAuth client and connect the
   backend. The old `settings` value is converted in place: `adminUsers`, `readAccessUsers` and `machineClients` are
   dropped and `passwordLength` is at least 12. The key and the stored passwords aren't touched. If the extension finds
   no key but stored passwords, the assistant stops: restore the backup.
5. Step 10 saves the backend address and then deletes the old marker `setupCompleted`; only then is the migration
   complete. If you reload before that, the assistant resumes where it stopped. After step 10 a reload doesn't bring
   step 11 back (the extension is no longer in the migration state): then delete the old API user by hand in the
   ChurchTools person administration.
6. Step 11: delete the old API user (type its last name to confirm), or skip it and remove its rights by hand.
7. Update ct-radius to the new version and register it as a machine client („Einstellungen“ → „Zugriff“).
8. The new web-cron address with the **new** `CLEANUP_TOKEN` is shown once; change it at your web-cron service.

Everyone logs in again after the migration (new `JWT_SECRET`). More in the extension's
[setup guide](../../extension/docs/setup.md#migrate-an-installation-of-the-old-ctpassstore).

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
| `logs/` | The backend's logs (IP addresses and person IDs, never passwords or tokens) | Only as long as `setup.md`, „Logs and personal data“, allows (14 days) |
| everything else | The backend's code | No: it's in the release ZIP |

`config/credentials.php` holds secrets that give access to ChurchTools data. **Store a copy like a password**: in a
password manager or an encrypted store, never next to the release ZIPs, in a shared folder or in an e-mail. Whoever
has the copy can act as the backend. Without a copy, a lost file is no disaster: [reconnect](#reconnect) and the
backend gets new secrets.

## Moving the backend to another server

1. Upload the backend to the new server as for a new installation (`setup.md`, „Install with the setup wizard“,
   steps 1–3), with HTTPS. Don't copy `config/credentials.php` from the old server.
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
