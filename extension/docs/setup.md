# CtPassStore Extension Setup

> **State of version 0.1.0:** the **setup assistant** for a new installation, the **migration assistant** for an
> installation of the old CtPassStore and **backup and restore** are built. Version 0.1.0 is not released yet.

A new installation takes four steps, in this order: upload the extension, upload the backend, give yourself two
rights in ChurchTools, then run the setup assistant. The assistant creates everything else in ChurchTools and connects
the backend; nobody copies a secret.

## Get the extension package

**From a release** (once one is published): the GitHub release `extension-vX.Y.Z` of
[lub90/ct-pass-store](https://github.com/lub90/ct-pass-store/releases) has `ctpassstore-extension-X.Y.Z.zip` and its
checksum `ctpassstore-extension-X.Y.Z.zip.sha256`. Check the download before uploading it:

```sh
sha256sum --check ctpassstore-extension-X.Y.Z.zip.sha256
# Stronger: proves the ZIP was built by the release workflow from that tag (GitHub CLI, logged in).
gh attestation verify ctpassstore-extension-X.Y.Z.zip --repo lub90/ct-pass-store \
  --signer-workflow lub90/ct-pass-store/.github/workflows/extension-release.yml \
  --source-ref refs/tags/extension-vX.Y.Z
```

**Built yourself** (development and test instances): with Node.js 24 and npm,

```sh
git clone https://github.com/lub90/ct-pass-store
cd ct-pass-store/extension/
npm ci
npm run deploy
```

`npm run deploy` builds the extension, checks the build (`scripts/check-dist.js`) and writes the ZIP to
`extension/releases/`.

Install backend and extension with the same first two version numbers (extension `0.1.x` with backend `0.1.x`; see
[`docs/specs/versioning.md`](../../docs/specs/versioning.md)). The backend is uploaded right before the assistant runs, see
[Upload the backend](#upload-the-backend) below.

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

## Upload the backend

Upload the backend right before the assistant, as described in
[`backend/docs/setup.md`, „Install with the setup wizard“](../../backend/docs/setup.md#install-with-the-setup-wizard):
download the release ZIP, upload it by FTP, make `public/` the web root (HTTPS). Then **continue with the assistant
without a break**: until it has run, the backend accepts the first valid setup from anyone who finds its address. Such
a person can only block your setup; the assistant notices that the backend isn't yours (step 9) and tells you.

## Who runs the setup: the operator

Only an **operator** may run the setup: a ChurchTools **super admin** who has also given themselves two rights of the
extension. A super admin's ChurchTools rights don't include the rights of an extension, so you grant them by hand:

1. In ChurchTools open **Persons & groups → your person → Permissions → CtPassStore**.
2. Tick **„Ansehen“** (view) and **„Eigene Kategorien erstellen“** (create custom category) and save.

The assistant never grants these two rights itself. Super admins are set by another super admin in the ChurchTools
administration.

## Run the setup assistant

Open the extension from the toolbar. As operator you see the assistant („Einrichtung“); everyone else sees „Die
Erweiterung wird gerade eingerichtet“ until it is done. Each step is saved in ChurchTools before the next one starts,
so you can reload the page or come back later: the assistant carries on where you stopped and reuses what exists.
One exception: if you stop after „Verbinden“ (step 8) and before „Fertig“ (step 10), the backend is already set up,
and step 2 says so when you come back. Delete `config/credentials.php` on the server (by FTP), check again in step 2
and carry on.

| # | Step | What happens |
| --- | --- | --- |
| 1 | Voraussetzungen | Checks that you are an operator. Missing rights are named, with the path in ChurchTools. |
| 2 | Backend | Enter the backend's address. The assistant checks that a CtPassStore backend of the matching version waits there for its setup; the address is saved only in step 10. |
| 3 | Kategorien | Creates the extension's four categories and gives you the rights on them. |
| 4 | Schlüssel | Generates the key pair in your browser (this can take a minute). Download both files and store the private key and its password safely and **separately**; the password is shown only once. An existing key always stays. |
| 5 | Gruppen | Creates the users group and the admin group („CtPassStore Nutzer“, „CtPassStore Admins“) or uses existing ones, adds the members you pick and grants the groups their rights. You stay a member of the admin group. |
| 6 | Dienstnutzer | Creates the person the backend logs in as („CtPassStore API“, login `ctpassstore-api`), grants it only the rights it needs and sets a random password. If ChurchTools doesn't take the password, the assistant shows it once and you set it on the person yourself. |
| 7 | OAuth-Client | Creates the OAuth client „CtPassStore <date> <time>“ (e.g. „CtPassStore 2026-11-15 10:42“; ChurchTools allows each name only once, so a taken name gets „ (2)“ … „ (9)“) that users log in to the backend with, and lets both groups use it. |
| 8 | Verbinden | Sends the service user's login and the OAuth client to the backend, which checks everything with ChurchTools and writes its configuration itself. The web-cron address for the cleanup is shown **once**: save it right away (see `backend/docs/setup.md`, step 7). If the backend's first answer got lost and the retry finds it set up already, the address isn't shown; the last page says so, and you set `CLEANUP_TOKEN` by hand. |
| 9 | Bindungsprüfung | You log in once in a popup: the assistant checks that the backend really belongs to this ChurchTools. If it doesn't, it stops and says so; nothing points to that backend. |
| 10 | Fertig | Saves the backend address (the last write), shows the backend's self-test and the list of everything it created. |

If you abandon the setup, the list „In ChurchTools angelegt“ names what was created, so you can remove it by hand.
The page „Einstellungen“ → „Sicherung“ downloads a backup and restores it (see `user-guide.md`, „Backup and restore“).

After the setup, the settings start with these password rules: the ChurchTools password is asked for before a change,
generated passwords only, length 12. Change them on „Einstellungen“ → „Passwortregeln“.

## Later: update, reconnect, move

Updating the extension in ChurchTools keeps its data. Updating the backend, reconnecting it (new secrets, a lost
`config/credentials.php`) and moving it to another server are described in
[`backend/docs/operations.md`](../../backend/docs/operations.md).

What the extension's pages do once it is set up is described in the [user guide](user-guide.md).

## Migrate an installation of the old CtPassStore

If the extension finds the old data layout, the operator sees the migration assistant („Datenumstellung“, 11 steps)
instead of the setup assistant; everyone else sees „Die Erweiterung wird gerade eingerichtet“. The operator needs the
same two rights as for the setup (see above). Plan a short WiFi outage: **ct-radius stops working** once the old backend
is replaced, until ct-radius is updated and registered as a machine client.

If the migration assistant isn't offered right after you uploaded the new version on an old installation (you get the
setup assistant, or the extension runs as if it were set up), **stop**: check what the category `settings` holds and who
may write it in ChurchTools. Someone may have planted a value there; as operator you also see a warning on every page
when the settings have no access configuration.

1. **Backup (step 2):** the assistant creates the backup of everything the old installation stores and you download
   it. „Weiter“ is enabled only after the download and the ticked confirmation. It undoes the migration if needed:
   restore it under „Einstellungen“ → „Sicherung“.
2. **Backend (step 3):** delete all files of the old backend on the server (also `config/credentials.php`), upload the
   new one ([`backend/docs/setup.md`](../../backend/docs/setup.md)) and continue right away.
3. **Categories, groups, machine clients (steps 4 to 6):** the assistant creates `access` and gives you the rights on all
   categories, creates the groups (the admin group is prefilled with the old admins who still exist) and moves the
   valid machine clients; invalid ones are listed and dropped. The key and the stored passwords stay. Without a key but
   with stored passwords the assistant stops: restore the backup.
4. **Rights (step 7):** it lists the rights for CtPassStore from the old installation. Write rights and all rights on
   the key and the stored passwords are preselected for removal; view rights are listed, not selected. Your own
   rights and the two groups' stay (the new service user is created later, in step 8). Rights the assistant can't change, or that nobody holds
   right now (e.g. a status nobody has), are not found: check them in ChurchTools. If ChurchTools refuses to list
   them, you can skip the step and remove the rights by hand.
5. **Service user, OAuth client, connecting (steps 8 and 9):** as in the setup, always with a **new** service user. The
   old settings are converted in place; the minimum password length becomes 12, stored passwords stay valid.
6. **Done (step 10):** the backend address is saved, then the old marker `setupCompleted` is deleted. Only now is the
   migration complete; if you stop earlier, the assistant resumes where it stopped. Once step 10 is done, a reload
   doesn't bring step 11 back: delete the old API user by hand in the ChurchTools person administration then.
7. **Old API user (step 11):** search for it, check name, login and ID, and type its last name to delete the person. The
   assistant refuses yourself, the new service user, group members, and anyone while the members can't be read. You
   can skip it and remove its rights by hand.

Afterwards update ct-radius and register it under „Einstellungen“ → „Zugriff“.
