# CtPassStore user guide

CtPassStore gives everyone in your ChurchTools a **secondary password**: a password of its own for connected services
such as the Wi-Fi, independent of the ChurchTools password. You open it in ChurchTools under „CtPassStore“ (your
congregation may have named the card differently).

This guide describes the extension version it belongs to; the „Über“ page links to the guide of exactly your version.
The screen texts are quoted in German. The extension follows the languages set in your browser, not ChurchTools'
language setting: it shows German or English, whichever your browser lists first, and English if it lists neither.

**Who sees what:**

- **Users** (members of the users group) see „Mein Passwort“.
- **Admins** (members of the admin group) also manage other people's passwords and see the settings read-only.
- The **operator** is a ChurchTools super admin who has given themselves two rights of the extension („Ansehen“ and
  „Eigene Kategorien erstellen“). Only the operator runs the setup („Einrichtung“), reconnects the backend and changes
  the settings. The operator is always also a member of the admin group. How to become operator and run the setup is
  described in the [setup guide](../../docs/setup.md).

**Versions:** Install backend and extension with the same first two version numbers. (Extension `0.1.x` works with
backend `0.1.x`; the third number may differ.) If they don't match, the extension says so and shows both versions.

## Mein Passwort (everyone)

The card shows whether you have a password („✓ Passwort ist gesetzt“ or „Noch kein Passwort“). For security reasons
the password itself is never shown again; if you forgot it, simply set a new one.

![Mein Passwort, overview](images/password-overview-desktop.png)

1. Click **„Neues Passwort festlegen“** (or „Passwort festlegen“ the first time). Your old password stops working once
   the new one is saved.
2. Choose how the new password comes about:
   - **„Zufällig erzeugen“** (recommended): the extension creates a strong password for you.
   - **„Selbst wählen“** (only if your congregation allows it): type your own. The list below the field ticks off the
     rules as you type: the minimum length (at least 12 characters), at least one letter, one digit and one special
     character of `! @ $ % & * - _ + = ? .`, and no other characters (no umlauts, no spaces).
3. If asked, type your **ChurchTools password** to confirm that it's you.
4. A generated password is shown **once**. Copy it with the icon inside the field („✓ Kopiert“), store it in your
   password manager or write it down, then click **„Fertig“**. After that it can't be shown again.

![Choosing how the password comes about](images/password-choose-desktop.png)
![A chosen password with the rule list](images/password-custom-desktop.png)
![The generated password, shown once](images/password-result-desktop.png)

If your session ran out while you were typing, a banner „Deine Sitzung ist abgelaufen“ appears with a button to renew
it; what you typed is kept.

## Passwörter verwalten (admins)

Admins are the members of the admin group in ChurchTools. They see a sidebar with „Mein Passwort“, „Passwörter
verwalten“, „Einstellungen“ and „Über“.

![Passwörter verwalten, a person selected](images/manage-person-desktop.png)

- Search a person by name, or by their ChurchTools ID (shown small under every name, so two people with the same name
  can be told apart). Only members of the users group are found.
- **„Neues Passwort“** sets a new password for that person, the same way as on „Mein Passwort“. A yellow banner names
  the person, and if they already have a password, a dialog asks before replacing it. If a ChurchTools password is
  asked for, it is **your own**.
- **„Löschen“** deletes the person's password after a confirmation.

![Setting the password of another person](images/manage-flow-desktop.png)
![The confirmation before replacing a password](images/manage-confirm-desktop.png)

## Einstellungen (admins and the operator)

Admins see these pages read-only: the values are shown, the fields are disabled, and a line says which right is needed
to change them. The operator can change them (and so can anyone else with the ChurchTools right to edit the extension's
`settings` or `access` data, normally nobody). Users don't see „Einstellungen“ at all.

![Einstellungen](images/settings-overview-desktop.png)

- **Passwortregeln:** whether the ChurchTools password is asked for before a change, whether people may choose their
  own password, and the password length (12 to 64; generated passwords have exactly this length, chosen ones at least
  this length). Existing passwords keep working when the rules change.
- **Texte:** title and explanation of the password card, per language. An empty field means the default text.
- **Zugriff:** the users group and the admin group (members are managed in ChurchTools) and the machine clients, such
  as a ct-radius server, that may read passwords. Whoever can change things here has access to all passwords: keep
  this circle very small. The operator also sees a status dot per group (whether its rights in ChurchTools are as the
  setup granted them, and who else holds them) and can assign another group with **„Gruppe ändern“**: the new group
  gets the rights, the old one loses them. If a change stops halfway, the page says which old group may still have
  rights, and the operator finishes it there with „Wechsel abschließen“.
- **Backend & Status:** the address of the backend, its version and a self-test, which admins can run too. (The write
  test is only for the operator.) If the login to the backend fails, the page says why and offers „Erneut anmelden“.
  After a failed login or self-test the operator also gets a link to reconnect the backend.
- **Einrichtung** (operator only): the setup assistant. On a running installation it **reconnects** the backend: after
  `config/credentials.php` was deleted on the server, it sets a new password for the service user and creates a new
  OAuth client; key, categories, groups and data stay. When and how: see
  [`backend/docs/operations.md`](../../backend/docs/operations.md).
- **Sicherung** (operator only): downloads one file with everything CtPassStore stores in ChurchTools (settings,
  access, the public key, the encrypted entries), and restores such a file. See [Backup and restore](#backup-and-restore).

![Passwortregeln](images/settings-rules-desktop.png)
![Zugriff](images/settings-access-desktop.png)

Every settings page saves only on „Speichern“ and asks before you leave it with unsaved changes. If someone else
changed the settings in the meantime, the page tells you instead of overwriting their change.

### Backup and restore

„Einstellungen“ → **Sicherung** is for the operator and also opens when the extension is not set up yet (the setup
assistant's first page links to it).

- **Sicherung herunterladen** saves `ctpassstore-backup-<instance>-<date>.json`. It holds the settings, the access
  settings (groups, service user, machine clients), the public key and the encrypted entries, but **no secret**: no
  password and no private key. It does hold person IDs and the machine-client configuration, so keep it in a safe
  place. Download one after every change of the setup and regularly; the private key and its password belong in your
  password manager, not in the backup.
- **Sicherung zurückspielen** reads a file, checks all of it before anything is written, and shows per category what
  exists now and what the file would write. Then you confirm: by typing the instance's name when anything exists, with
  an own confirmation when the file's public key differs from the stored one (the entries written since the backup can
  then no longer be read), and with the usual warning when the backend address changes. A progress bar follows;
  the restore is throttled to stay under ChurchTools' request limit.
- Restore outside the web-cron window of the backend; the backend can't report that a cleanup is running.
- After a **reinstall** of the extension the module has new IDs and no rights: the restore grants the rights of the
  groups and the service user again from the backup. The backend's self-test runs right away only if this browser tab is
  still logged in to that backend; otherwise it runs after you reload the page and open „Backend & Status“. If the login
  or the self-test fails there (e.g. the service user or the OAuth client is gone), that page offers to reconnect the
  backend.
- A backup of the **old CtPassStore** restores as is; the extension then asks for the data migration, and offers „Datenumstellung jetzt starten“ right after the restore (the restored file counts as the backup).
- A restore is not atomic. If it is interrupted, run it again with the same file.
- A backup from a **newer** version is refused: update the extension first.

### Data migration („Datenumstellung“)

An installation of the old CtPassStore is converted by the operator with the migration assistant; everyone else sees
„Die Erweiterung wird gerade eingerichtet“ until it is done. The assistant takes a mandatory backup first (download plus
a ticked confirmation), converts the settings in place, creates the new groups, service user and OAuth client, offers to
remove the old rights and to delete the old API user, and deletes the old marker `setupCompleted` last. The key and the
stored passwords stay. ct-radius stops working until it is updated and registered as a machine client. The steps are
described in the [setup guide](../../docs/setup.md#migrate-an-installation-of-the-old-ctpassstore).

### Who must be trusted with the backend address

**Whoever can change the backend address can obtain the ChurchTools passwords of your users.** Users type their
ChurchTools password into the extension to confirm a change (if the settings ask for it), and the extension sends it,
and every new secondary password, to the backend at that address. Someone who changes the address to a server of their
own receives those passwords from then on, and users see no difference.

The backend address is stored in the extension's settings category in ChurchTools. It can be changed by:

- everyone with the ChurchTools right to edit the data of that category („edit custom data“ on the extension's
  `settings` category). Normally that is only the operator: the setup grants this right to nobody else, not even the
  admin group;
- everyone who can grant that right to someone (ChurchTools administrators who manage rights);
- everyone who can change the members of a group that holds the right, if someone granted it to a group.

All of them must be **as trustworthy as your ChurchTools administrators**. Keep these circles small, and don't give the
right, or control over the admin group's members, to anyone who isn't trusted that much.

„Backend & Status“ warns about exactly this as soon as the address field differs from the stored address, and saving
asks again in a dialog naming the old and the new address. Normal users are not asked: they couldn't judge it. The
new address takes effect when the page is loaded again.

### When an admin leaves

Remove the person from the admin group in ChurchTools; their admin role ends within 15 minutes (when their login to
the backend expires). Then review „Zugriff“: a machine client stays valid when the person who added it leaves. Remove
the clients nobody needs any more, and give a service whose private key the person knew a new key pair (add the new
key, switch the service, remove the old key). Also check that the person no longer holds the ChurchTools rights on the
extension's `settings` and `access` categories.

### Several stored values

ChurchTools can hold more than one value in a category the extension expects once (`settings` or `access`). The
extension then uses none of them, users see „Der Dienst ist gerade nicht erreichbar“, and the settings pages list the
values with their differences so you choose which one stays („Diesen Wert behalten“; the others are deleted). A value
none of you created may have been planted: check its backend address and its machine clients.

If the only value that can be kept is the newest one („zuletzt angelegt“) and nobody recognises it, don't keep it.
Delete it through the ChurchTools REST API instead, with an account that has „delete custom data“ on the category,
and repair the earlier value afterwards:

```
GET    https://<instance>/api/custommodules/ctpassstore                      → the module's id
GET    https://<instance>/api/custommodules/<moduleId>/customdatacategories   → the category's id
DELETE https://<instance>/api/custommodules/<moduleId>/customdatacategories/<categoryId>/customdatavalues/<valueId>
```

The value ID is the number on the value's card („Wert 123“).

### Rights the setup grants

The setup grants exactly these ChurchTools rights and nothing else; „Zugriff“ checks them. Rights are named as
`module:right`; the groups' rights go to every role of the group, the others to one person. Groups never get
`create custom category`, any write right on `encryptionSettings` or any right on `passwordStore`.

| Row | Who | Rights | On | Why |
| --- | --- | --- | --- | --- |
| U1 | users group | `ctpassstore:view` | – | The backend lets in only persons with this right. |
| U2 | users group | `ctpassstore:view custom category`, `ctpassstore:view custom data` | `settings` | The password page reads the rules, the backend address and the texts. |
| U3 | users group | `churchcore:login to external system` | the backend’s OAuth client | The login to the backend („Bei Drittsystem via ChurchTools-Benutzerkonto einloggen“). |
| A1 | admin group | `ctpassstore:view` | – | Admins use their own password page too (as U1). |
| A1 | admin group | `ctpassstore:view custom category`, `ctpassstore:view custom data` | `settings` | As U2. |
| A1 | admin group | `churchcore:login to external system` | the backend’s OAuth client | As U3. |
| A2 | admin group | `ctpassstore:view custom category`, `ctpassstore:view custom data` | `access` | The settings pages (read-only). |
| A5 | admin group | `churchgroup:view group` | the users group | The person search on „Passwörter verwalten“ and the member count on „Zugriff“. |
| S1 | service user | `ctpassstore:view` | – | The backend finds the module. |
| S2 | service user | `ctpassstore:view custom category`, `ctpassstore:view custom data` | `settings`, `access`, `encryptionSettings`, `passwordStore` | The backend reads the rules, the groups, the machine clients, the public key and the passwords. |
| S3 | service user | `ctpassstore:create custom data`, `ctpassstore:edit custom data`, `ctpassstore:delete custom data` | `passwordStore` | Only the backend writes passwords. |
| S4 | service user | `churchdb:view`, `churchdb:view archive`, `churchdb:view hidden persons` | – | The backend checks that a person still exists and removes the passwords of persons who are gone. |
| S4 | service user | `churchdb:view alldata` | every department | As above, for persons of every department. |
| S4 | service user | `churchdb:security level view own data` | level 2 | The service user sees its own login name; without it the backend can’t be connected. |
| O1 | operator | `ctpassstore:view custom category`, `ctpassstore:view custom data`, `ctpassstore:create custom data`, `ctpassstore:edit custom data`, `ctpassstore:delete custom data` | `settings`, `access`, `encryptionSettings`, `passwordStore` | The operator writes the settings and, later, backs them up and restores them. |

Besides O1, the operator also gets `ctpassstore:view custom category` on **all** categories of the extension, also later
ones (selection `-1`), before step 3 lists them: a category an interrupted run created but couldn't grant yet is then
seen and reused, not created a second time. The operator keeps this right after the setup.

## On a phone

The extension works in a phone's browser:

- Everything is one column, buttons take the full width, and fields use a large enough font that the phone doesn't
  zoom in.
- Admins open the pages with the menu button at the top instead of the sidebar.
- The copy icon in the password field copies the generated password, ready to paste into your password manager.

![Mein Passwort on a phone](images/password-overview-phone.png)
![The generated password on a phone](images/password-result-phone.png)
![Passwörter verwalten on a phone, with the menu at the top](images/manage-flow-phone.png)
![Einstellungen on a phone](images/settings-overview-phone.png)

## Über

The „Über“ page (a small link in the card's footer, or in the admin sidebar) shows the versions of the extension and
the backend, and links to this guide and the release notes of your version.

## If something doesn't work

- **„Du hast keinen Zugriff auf diese Erweiterung“:** you don't have the right to use it (usually: you aren't in the
  users group); ask the people responsible in your congregation.
- **„Die Erweiterung wird gerade eingerichtet“:** the extension is being set up or updated; try again later. The
  operator sees the setup assistant instead.
- **„Der Dienst ist gerade nicht erreichbar“:** the backend can't be reached; try again later. Admins find details on
  „Backend & Status“.
- **The versions don't match:** backend and extension need the same first two version numbers (see above); the
  operator updates the extension in ChurchTools, whoever runs the server updates the backend
  ([operations guide](../../backend/docs/operations.md#update)). Whichever is behind needs the update.
