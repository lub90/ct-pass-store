# Install CtPassStore

This guide takes you from the download to a working installation: upload the extension, give yourself two rights in
ChurchTools, upload the backend, then run the setup assistant. The assistant creates everything else in ChurchTools and
connects the backend; nobody copies a secret. If you already run the old CtPassStore, see
[Migrate an installation of the old CtPassStore](#migrate-an-installation-of-the-old-ctpassstore). Before you start,
read [What operators need to know](operator-guide.md): a few rules for the hosting and the super admin account.

## What you need

- A ChurchTools instance and a ChurchTools **super admin** (the operator, see [below](#give-yourself-the-operators-rights)).
- Web hosting for the backend with upload access by SFTP (or FTPS, never plain FTP); no shell is needed. It needs
  PHP 8.3 or newer with the extensions `curl`, `json`, `mbstring`, `openssl` and `sodium` (all are part of most hosting
  PHPs), a way to make the folder `public/` the web root, and HTTPS. How to secure the upload access:
  [What operators need to know](operator-guide.md#hosting-the-backend).

**Where to host it.** Every request calls ChurchTools at least once, so the backend's network path to ChurchTools
decides how fast it is. Run it on a web server in a data centre, ideally close to your ChurchTools instance (for a
German instance, a German host). On such a host a password read takes about 0.1–0.2 s even with 500 users. Behind a
home or mobile internet connection, the same read took 1–2.5 s in tests.

**Turn on OPcache if your host offers it.** Without it, PHP compiles the backend's files on every request, which adds
roughly 30–40 ms. How to turn it on is described in [`configuration.md`](../backend/docs/configuration.md#opcache).

**What every user needs in ChurchTools:** a login name (field „Benutzername“) they may see themselves. ChurchTools
hides it from a person whose right „Sicherheitslevel eigene Daten sehen“ is missing or too low, and then they can't
log in to the backend. See [Users must see their own login
name](operator-guide.md#users-must-see-their-own-login-name).

## Get the packages

**From a release:** the GitHub release `extension-vX.Y.Z` of
[wirsindcgks/ct-pass-store](https://github.com/wirsindcgks/ct-pass-store/releases) has `ctpassstore-extension-X.Y.Z.zip` and its
checksum `ctpassstore-extension-X.Y.Z.zip.sha256`. Check the download before uploading it:

```sh
sha256sum --check ctpassstore-extension-X.Y.Z.zip.sha256
# Stronger: proves the ZIP was built by the release workflow from that tag (GitHub CLI, logged in).
gh attestation verify ctpassstore-extension-X.Y.Z.zip --repo wirsindcgks/ct-pass-store \
  --signer-workflow wirsindcgks/ct-pass-store/.github/workflows/extension-release.yml \
  --source-ref refs/tags/extension-vX.Y.Z
```

The backend is the release `backend-vX.Y.Z` on the same
[releases page](https://github.com/wirsindcgks/ct-pass-store/releases), with `ctpassstore-backend-X.Y.Z.zip` and its
checksum `ctpassstore-backend-X.Y.Z.zip.sha256`. It contains everything the backend needs, including its libraries,
and no `credentials.php`. Check it the same way, then unpack it:

```sh
sha256sum --check ctpassstore-backend-X.Y.Z.zip.sha256
gh attestation verify ctpassstore-backend-X.Y.Z.zip --repo wirsindcgks/ct-pass-store \
  --signer-workflow wirsindcgks/ct-pass-store/.github/workflows/backend-release.yml \
  --source-ref refs/tags/backend-vX.Y.Z
```

**Built yourself** (development and test instances): with Node.js 24 and npm,

```sh
git clone https://github.com/wirsindcgks/ct-pass-store
cd ct-pass-store/extension/
npm ci
npm run deploy
```

`npm run deploy` builds the extension, checks the build (`scripts/check-dist.js`) and writes
`extension/releases/ctpassstore-extension-X.Y.Z.zip`, the same ZIP the release workflow builds. To build the
backend's upload folder yourself, see "Building the backend" in
[`backend/docs/development.md`](../backend/docs/development.md#building-the-backend).

Install backend and extension with the same first two version numbers (extension `0.1.x` with backend `0.1.x`; see
[`specs/versioning.md`](specs/versioning.md)).

## Upload the extension to ChurchTools

1. In ChurchTools, open **Extensions** from the system settings menu in the toolbar (tools icon) and click **Add
   extension** (or open the existing CtPassStore extension to update it).
2. Name the extension as you like; everyone sees the name in the toolbar.
3. Set the short identifier to **`ctpassstore`**. The extension works only under this key (its pages live under
   `/ccm/ctpassstore/`).
4. Optionally add a description, for example: "Your secondary password for services connected to ChurchTools, such as
   the Wi-Fi."
5. Drop the ZIP into the upload area and click **Save**.

Updating an extension in ChurchTools keeps its stored data.

## Give yourself the operator's rights

Only an **operator** may run the setup: a ChurchTools **super admin** who has also given themselves two rights of the
extension. A super admin's ChurchTools rights don't include the rights of an extension, so you grant them by hand:

1. In ChurchTools open **Persons & groups → your person → Permissions → CtPassStore**.
2. Tick **„Ansehen“** (view) and **„Eigene Kategorien erstellen“** (create custom category) and save.

The assistant never grants these two rights itself. Super admins are set by another super admin in the ChurchTools
administration.

## Upload the backend

Upload the backend right before the assistant:

1. **Upload** the unpacked contents of the backend ZIP to your web hosting by SFTP (or FTPS).
2. **Make `public/` the web root.** The backend must be served over HTTPS. What the web server must allow, and the
   file modes to set, are in [`configuration.md`](../backend/docs/configuration.md#upload-and-set-permissions); put no
   other files into `public/`, because everything there can be served.
3. **Continue with the setup assistant right after the upload, without a break.** Until the assistant has run, the
   backend is in setup mode and accepts the first valid setup from anyone who finds its address. Such a person can only
   block your setup (they can't take it over unnoticed: the assistant checks that the backend belongs to your instance
   and tells you otherwise), but you avoid even that by running the assistant at once.

## Run the setup assistant

(The specs call the setup assistant the "setup wizard".)

Open the extension from the toolbar. As operator you see the assistant („Einrichtung“); everyone else sees „Die
Erweiterung wird gerade eingerichtet“ until it is done. Each step is saved in ChurchTools before the next one starts,
so you can reload the page or come back later: the assistant carries on where you stopped and reuses what exists.
One exception: if you stop after „Verbinden“ (step 8) and before „Fertig“ (step 10), the backend is already set up,
and step 2 says so when you come back. Delete `config/credentials.php` on the server by SFTP (or FTPS), check again
in step 2 and carry on.

The assistant checks the server first (PHP 8.3 or newer with the extensions `curl`, `json`, `mbstring`, `openssl` and
`sodium`; the `config/`, `cache/` and `logs/` folders; file locking). The backend checks everything against
ChurchTools, generates `JWT_SECRET` and the `CLEANUP_TOKEN` and writes `config/credentials.php` itself, with mode
`600`, and creates `cache/` and `logs/` with mode `700`.

| # | Step | What happens |
| --- | --- | --- |
| 1 | Voraussetzungen | Checks that you are an operator. Missing rights are named, with the path in ChurchTools. |
| 2 | Backend | Enter the backend's address. The assistant checks that a CtPassStore backend of the matching version waits there for its setup; the address is saved only in step 10. |
| 3 | Kategorien | Creates the extension's four categories and gives you the rights on them. |
| 4 | Schlüssel | Generates the key pair in your browser (this can take a minute). Download both files (you can only go on after downloading the private key) and store the private key and its password safely and **separately**; the password is shown only once. An existing key always stays. |
| 5 | Gruppen | Creates the users group and the admin group („CtPassStore Nutzer“, „CtPassStore Admins“) or uses existing ones, adds the members you pick and grants the groups their rights. You stay a member of the admin group. |
| 6 | Dienstnutzer | Creates the person the backend logs in as („CtPassStore API“, login `ctpassstore-api`), grants it only the rights it needs and sets a random password. If ChurchTools doesn't take the password, the assistant shows it once and you set it on the person yourself. |
| 7 | OAuth-Client | Creates the OAuth client „CtPassStore <date> <time>“ (e.g. „CtPassStore 2026-11-15 10:42“; ChurchTools allows each name only once, so a taken name gets „ (2)“ … „ (9)“) that users log in to the backend with, and lets both groups use it. |
| 8 | Verbinden | Sends the service user's login and the OAuth client to the backend, which checks everything with ChurchTools and writes its configuration itself. The token of the web cron for the cleanup is shown **once**, with the address: save it right away; you go on only after confirming that you did or need no web cron (see [Clean up entries of gone persons](../backend/docs/operations.md#clean-up-entries-of-gone-persons-optional)). If the backend's first answer got lost and the retry finds it set up already, the token isn't shown; the last page says so, and you set `CLEANUP_TOKEN` by hand. |
| 9 | Bindungsprüfung | You log in once in a popup: the assistant checks that the backend really belongs to this ChurchTools. If it doesn't, it stops and says so; nothing points to that backend. |
| 10 | Fertig | Saves the backend address (the last write), shows the backend's self-test and the list of everything it created. |

If you abandon the setup, the list „In ChurchTools angelegt“ names what was created, so you can remove it by hand.
Once the setup is finished, CtPassStore needs everything on the list: don't delete any of it.
The page „Einstellungen“ → „Sicherung“ downloads a backup and restores it (see the
[user guide](../extension/docs/user-guide.md#backup-and-restore)).

After the setup, the settings start with these password rules: the ChurchTools password is asked for before a change,
generated passwords only, length 12. Change them on „Einstellungen“ → „Passwortregeln“.

If the assistant can't finish because of the backend (a failed check, a network or certificate error, a self-hosted
ChurchTools that is reachable only internally), see the troubleshooting in
[`configuration.md`](../backend/docs/configuration.md#troubleshooting). That page also describes the configuration
without the assistant.

## Check the installation

The last page of the assistant shows the backend's self-test. You or any admin can run it again any time: open „Backend & Status“ in
the extension, or call `GET /v1/test` as an admin (see
[`configuration.md`](../backend/docs/configuration.md#test-the-backend)).

Whoever controls the membership of the admin group is an admin. Check that only the intended people can change it (see
[Choose the admin group](../backend/docs/configuration.md#choose-the-admin-group)).

Take the write permission on `config/` away again now that the setup is done (see
[Upload and set permissions](../backend/docs/configuration.md#upload-and-set-permissions); under `mod_php` the
caveat described there applies).

## Later: use, update, operate

- The rules for running it safely (hosting access, the super admin account, the settings to keep, the admin group)
  are in [What operators need to know](operator-guide.md).
- What the extension's pages do once it is set up is described in the [user guide](../extension/docs/user-guide.md).
- Updating the extension in ChurchTools keeps its data. Updating the backend, reconnecting it (new secrets, a lost
  `config/credentials.php`), the cleanup of gone persons, what to back up on the server and moving it to another
  server are described in [`backend/docs/operations.md`](../backend/docs/operations.md).

## Migrate an installation of the old CtPassStore

The data of an old installation (settings, key, stored passwords) stays in ChurchTools; the **migration assistant** in
the extension moves it to the new layout. If the extension finds the old data layout, the operator sees the migration
assistant („Datenumstellung“, 11 steps) instead of the setup assistant; everyone else sees „Die Erweiterung wird gerade
eingerichtet“. The operator needs the same two rights as for the setup (see
[above](#give-yourself-the-operators-rights)). Plan it for a time when nobody needs the WiFi: **ct-radius stops
working** once the old backend is replaced, until ct-radius is updated and registered as a machine client.

Start by uploading the new extension ZIP under the key `ctpassstore` (see
[Upload the extension to ChurchTools](#upload-the-extension-to-churchtools); the stored data stays). If the migration
assistant isn't offered right after you uploaded the new version on an old installation (you get the setup assistant,
or the extension runs as if it were set up), **stop**: check what the category `settings` holds and who may write it
in ChurchTools. Someone may have planted a value there; as operator you also see a warning on every page when the
settings have no access configuration.

1. **Backup (step 2):** the assistant creates the backup of everything the old installation stores and you download
   it. „Weiter“ is enabled only after the download and the ticked confirmation. It undoes the migration if needed:
   restore it under „Einstellungen“ → „Sicherung“.
2. **Backend (step 3):** delete all files of the old backend on the server by SFTP (or FTPS), also
   `config/credentials.php`, upload the new one (see [Upload the backend](#upload-the-backend)) and continue right
   away. The old backend address is prefilled.
3. **Categories, groups, machine clients (steps 4 to 6):** the assistant creates `access` and gives you the rights on all
   categories, creates the groups (the admin group is prefilled with the old admins who still exist) and moves the
   valid machine clients; invalid ones are listed and dropped. The key and the stored passwords stay. Without a key but
   with stored passwords the assistant stops: restore the backup.
4. **Rights (step 7):** it lists the rights for CtPassStore from the old installation. Write rights and all rights on
   the key and the stored passwords are preselected for removal; view rights are listed, not selected. Your own
   rights and the two groups' stay (the new service user is created later, in step 8). Rights the assistant can't change,
   or that nobody holds right now (e.g. a status nobody has), are not found: check them in ChurchTools. If ChurchTools
   refuses to list them, you can skip the step and remove the rights by hand.
5. **Service user, OAuth client, connecting (steps 8 and 9):** as in the setup, always with a **new** service user and
   OAuth client. The old `settings` value is converted in place: `adminUsers`, `readAccessUsers` and `machineClients`
   are dropped, the minimum password length becomes at least 12, and stored passwords stay valid.
6. **Done (step 10):** the backend address is saved, then the old marker `setupCompleted` is deleted. Only now is the
   migration complete; if you stop earlier, the assistant resumes where it stopped. Once step 10 is done, a reload
   doesn't bring step 11 back (the extension is no longer in the migration state): delete the old API user by hand in
   the ChurchTools person administration then.
7. **Old API user (step 11):** search for it, check name, login and ID, and type its last name to delete the person. The
   assistant refuses yourself, the new service user, group members, and anyone while the members can't be read. You
   can skip it and remove its rights by hand.

Afterwards update ct-radius to the new version and register it under „Einstellungen“ → „Zugriff“. The **new**
`CLEANUP_TOKEN` of the web cron is shown once; change it at your web-cron service. Everyone logs in again after
the migration (new `JWT_SECRET`).
