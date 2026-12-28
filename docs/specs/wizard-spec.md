# CtPassStore – Setup, migration, backup and restore (wizard spec)

> This is the "wizard spec" that [`extension-spec.md`](extension-spec.md) (sections 3.1, 12, 16) refers to. It has
> three parts: **A** setup (with the backend's `/v1/setup`, backend spec 4.10) and reconnect, **B** migration,
> **C** backup and restore. Part B reuses A's provisioning modules; C reuses A's and B's.
>
> Threat model: [`docs/threat-model.md`](../threat-model.md), section „Setup, migration, backup and restore“.
> This spec is authoritative for these wizards and pages; section 12 lists where other documents point here.

## 1. Terms

| Term | German UI | Meaning | Where | How often |
| --- | --- | --- | --- | --- |
| **Setup** | Einrichtung | First installation: categories, key pair, groups, rights, service user, OAuth client, connecting the backend | wizard, `src/setup/` | once |
| **Migration** | Datenumstellung | From the old installation (v0.0.0), the earlier CtPassStore (extension spec 6.3), to the layout of v0.1.0, including the current backend | wizard, `src/migrations/v0.0.0/` | once per old installation |
| **Update** | Aktualisierung | Installing a newer version of the extension (ChurchTools custom modules) or the backend (replace the code by SFTP (or FTPS), keep `config/`) | outside the extension | each release |
| **Backup** | Sicherung | Download one file with all categories | page `/settings/backup` | any time |
| **Restore** | Wiederherstellung | Load a backup file back into ChurchTools | page `/settings/backup` | rarely |
| **Reconnect** | Backend neu verbinden | Delete `config/credentials.php` by SFTP (or FTPS), then run the backend part of the setup again: new service-user password, new OAuth client; key and data stay | wizard, `src/setup/` | rarely |

If a later version changes the data layout, values are converted on read and written in the new layout on the next
save (extension spec 6.2). That is not a migration in the sense above.

## 2. Decisions

| # | Decision | Why |
| --- | --- | --- |
| W1 | **Two kinds of admin.** Extension admins (admin group) manage other people's passwords and see status read-only. Setup, migration, backup, restore and reconnecting belong to the **operator**: a ChurchTools super admin. | Whoever can change `backendUrl` or the groups must be as trusted as a ChurchTools admin (E15). Keeping that power with ChurchTools admins means an extension admin can't redirect passwords. |
| W2 | **Only the operator writes `settings` and `access`.** There is no row A3; admins get no write right on any category. Password rules and texts are operator tasks too. | KV rights are per category, and `settings` holds both the rules and `backendUrl`. Splitting the category would change the schema in extension and backend for little gain: rules rarely change. |
| W3 | **Operator check over REST:** `superAdmin` among the origins in `GET /api/permissions/origins/global/persons/{me}`, plus `ctpassstore` `view` and `create custom category`, which the operator grants themselves by hand. | ChurchTools admin rights don't include module rights (`churchtools-platform.md` 6). ChurchTools will switch off the legacy AJAX functions, so no `getMasterData`. |
| W4 | **REST only for rights:** `GET /api/permissions/definitions` (catalog, auth IDs by module and key), `POST /api/permissions/bulk` (atomic grants and removals), `GET /api/permissions/global/auths/{authId}/persons` (holders, with origins). | Measured on the test instance; no `getMasterData`. `bulk` makes each rights change all-or-nothing. |
| W5 | **No service group.** S1–S4 are granted directly to the service user as a person. The service user is `access.serviceUser: {personId, createdBySetup}`, not a group. | There is only ever one backend and one service user. Person rights are measured. |
| W6 | **The key pair is generated in the browser with node-forge** (RSA 4096). The private key is encrypted as PKCS#8 (`ENCRYPTED PRIVATE KEY`, AES-256) with a random 24-byte password shown once. No "use my own key" option. | Easy for churches without a technical operator; the operator is a ChurchTools super admin and trusted with the key. Slow generation and library size are accepted. |
| W7 | **An existing key always stays** during setup, reconnect and migration. A restore writes the backup's key only when it differs from the stored one and the operator confirms that separate warning (`keyChange`, section 8.2); it never generates one. Generating a new key is a separate wizard (`TODO.md`, „No key-rotation story“), not part of this spec. | A new key makes every stored entry undecryptable; bringing back the backup's own key is what a restore is for. |
| W8 | **Service-user password with `setPersonPassword`, manual step as fallback.** Success only on a JSON answer with `status` `success`; anything else shows the generated password, a copy button and the person's link, and the operator sets it in ChurchTools. | No REST call sets another person's password (measured: `PUT /persons/{id}/password` ignores the ID and is forbidden while simulating). `setPersonPassword` is the last AJAX call; it goes when ChurchTools switches AJAX off. |
| W9 | **Backup and restore entirely in the extension, with the operator's own rights** (O1, section 3.2), including the `passwordStore` ciphertexts. The backend stays out of scope for backup and restore. | No new bulk-read endpoint on the backend. The operator can already plant entries as a super admin. |
| W10 | **Migration: delete all old backend files, upload the new version, run the wizard.** No in-place conversion of the old `credentials.php`. The migration always creates a new service user and offers to delete the old one. | The backend holds no state besides config (rewritten), caches and the security store (both signed with the old `JWT_SECRET`, so worthless after setup) and logs. The old API user often had admin rights, and its token was in the old file. |
| W11 | **The operator is always a member of the admin group.** The setup adds them and doesn't let them be removed there; the group change (16.5) and „Zugriff“ refuse to remove the operator running it. | `GET /v1/test` and the binding-check login need an admin; this avoids a new backend role. |
| W12 | **`CLEANUP_TOKEN` is generated by the backend during `POST /v1/setup`** and returned once in the 201 answer. The wizard shows the token once, with the web-cron URL. | The admin has no shell; editing `credentials.php` over SFTP (or FTPS) for it would undo the "upload and click" goal. |
| W13 | **Both languages** (German, informal „du“; English) for every text of the wizards and pages, through `vue-i18n` (E10). | Same as the rest of the frontend. |

## 3. Roles and rights

### 3.1 Roles (extension spec 3.1)

| Role | Determined by | Sees and does |
| --- | --- | --- |
| **User** | Backend login succeeds (`ctpassstore.view`) | „Mein Passwort“ |
| **Admin** | Backend login answers `admin: true` (member of the admin group, E5) | „Passwörter verwalten“; all settings pages read-only, „Backend & Status“ with the self-test |
| **Settings editor** | ChurchTools rights: `edit custom data` on `settings` and/or `access` | The settings pages they may change. Normally only the operator; the wizard grants these rights to nobody else. |
| **Operator** | W3 | Setup, migration, backup, restore, reconnect; as settings editor all settings pages |

1. A person can hold several roles. The operator running a wizard is always also an admin (W11).
2. „Einstellungen“ stays visible to admins and settings editors even when the backend login fails. Without a
   login answer, `view custom data` on `access` (A2) tells who is an admin. Admins see read-only pages there; a broken `backendUrl` is fixed by a settings editor (normally the operator).
3. „Sicherung“ and „Einrichtung“ are shown to operators only, whether or not they are admins.
4. E15: whoever has edit rights on `settings` is trusted with `backendUrl`; with W2 that is normally only the
   operator, a ChurchTools super admin.
5. The operator check runs at the start of every wizard and page of this spec, and again before each write step
   (rights can change while the wizard is open). ChurchTools enforces the rights anyway; the check keeps the UI honest.

### 3.2 Rights table (extension spec 16.2)

| # | Holder | Right | On | Note |
| --- | --- | --- | --- | --- |
| U1–U3 | users group | as 16.2 | | |
| A1 | admins group | U1–U3 | | |
| A2 | admins group | `view custom category`, `view custom data` | `settings` (via A1), `access` | no `encryptionSettings` |
| A3 | – | – | – | unused (W2) |
| A4, A5 | admins group | as 16.2 | | |
| S1–S4 | **service user (person)** | as 16.2 | | granted to the person, not a group (W5) |
| O1 | **operator (person)** | `view custom category`, `view custom data`, `create custom data`, `edit custom data`, `delete custom data` | `settings`, `access`, `encryptionSettings`, `passwordStore` | granted by the wizard right after it creates the categories; needed to write the settings and for backup and restore |

"Never granted to any role" (16.2) applies. The operator isn't a role; O1 is listed so the rights check (16.4) doesn't
report it. `create custom category` and `view` (module) are granted by the operator to themselves by hand, never by
the extension.

Before step 3 lists the categories, the operator also gets `view custom category` with `dataId` `-1` (all current and
future categories of the module): a category an interrupted run created but couldn't grant yet is then seen and
reused, not created a second time. The operator keeps this right after the setup (an accepted risk, threat model).

Removing a group's rights (the group change, extension spec 16.5) uses `replace` with the role's current selection
minus the table's IDs, never `delete` of the whole right: a selection the church added itself on the same right stays.

### 3.3 `access` schema (extension spec 6.1)

```json
{ "schema": 2, "revision": 1,
  "groups": { "users":  { "groupId": 12, "createdBySetup": true },
              "admins": { "groupId": 13, "createdBySetup": true } },
  "serviceUser": { "personId": 2900, "createdBySetup": true },
  "machineClients": [] }
```

The backend reads only
`groups.admins.groupId` and `machineClients` (backend spec 3.2) and ignores unknown keys; it needs no change.

### 3.4 Rights check (extension spec 16.4)

1. Rows for `service` check the service user's **person** rights; rule 6 (membership control) doesn't apply to it.
2. Rules 4 and 6 read the holders from `GET /api/permissions/global/auths/{authId}/persons` with `include=origins`
   (and the `data_id` of each category), not from `getMasterData`. The endpoint combines direct, status, group-role,
   public-user, logged-in and super-admin contributions, so the list is complete. If it can't be loaded, the check
   says it couldn't verify this instead of reporting ok.
3. O1 on the operator (any person who passes W3) isn't reported as "others with access".
4. The service-user check matches the backend's rules (backend spec 4.8): it reads the service user's **effective**
   rights (`effectiveValue` of `GET /api/permissions/origins/global/persons/{id}`, all origins), and the `churchdb`
   deny-list and `churchdb` `security level person` ≤ 1 are **fail**, like the administrative rights. The shared
   cases in `shared/service-user-rights-cases.json` pin that both checks agree. Only this check also needs `security
   level view own data` (S4, any level from 1 up).

## 4. ChurchTools calls

All calls go through the extension's ChurchTools client with the CSRF token (`setLoadCSRFForAPI`). REST only, except
`setPersonPassword` (W8).

| Purpose | Call | Notes |
| --- | --- | --- |
| Operator check | `GET /api/permissions/origins/global/persons/{id}` | needs `administer persons`; origin type `superAdmin` (measured) |
| Rights catalog | `GET /api/permissions/definitions?scope=global` | `modules[].key` = `ctpassstore`, `permissions[].key` → `authId` (on the test instance 2050–2058); never hard-code IDs |
| Grant / remove rights | `POST /api/permissions/bulk` | atomic; `domainType` `person` or `group_role`; one call per logical step |
| Holders of a right | `GET /api/permissions/global/auths/{authId}/persons?include=origins` | paginated with `include`; `data_id` required for category rights |
| Categories | `POST`/`GET …/custommodules/{moduleId}/customdatacategories` | as `churchtools-platform.md` 5 |
| Groups | `POST /api/groups` (`force: true`), `PUT /groups/{id}/members/{personId}` with the default role (`GET /group/roles`, `isDefault`), `GET /groups/{id}/roles` | as the contract helpers in `extension/tests/contract/instance.ts` |
| Person | `GET /api/person/masterdata`, `GET /api/config` (`privacy_policy_fields_mandatory`), `POST /api/persons`, `DELETE /api/persons/{id}` | step 6 of section 5; `churchtools-platform.md` 6 („The service user“) |
| Service-user password | `setPersonPassword` through the ChurchTools client's legacy call (`oldApi`: JSON to `/?q=churchdb/ajax`), not a form post to `/index.php` | W8; never `PUT /persons/{id}/password` |
| OAuth client | `POST /api/oauthclients`, `DELETE /api/oauthclients/{identifier}` | secret only in the create answer |

## 5. Setup (part A)

Starts when the state is `setup-needed` (extension spec 3.2 row 5) and the person is an operator; everyone else sees
the waiting text (3.3). Route `/settings/setup`. Each page writes its result to ChurchTools before the next one
starts; the OAuth secret and the service-user password exist only in memory.

| # | Page | What happens | On failure |
| --- | --- | --- | --- |
| 1 | Voraussetzungen | Operator check (W3). Missing rights are named, each with the path in the ChurchTools admin area. | stop; „Erneut prüfen“ |
| 2 | Backend | Enter the backend URL (https; `newBackendUrlProblem`). `GET /v1/setup`: certificate, a CtPassStore answer, `version` with the extension's `MAJOR.MINOR`, all `tests` passed. | stop, with its own text for: certificate, not a CtPassStore backend, other version (both named), `409` (already set up → reconnect, section 6), `500 misconfigured` (delete `config/credentials.php` and any old files), a failed pre-check (named, with the backend's message) |
| 3 | Kategorien | Create the missing ones of `settings`, `access`, `encryptionSettings`, `passwordStore`; grant O1 to the operator. | stop; resuming reuses what exists |
| 4 | Schlüssel | Existing `publicKey`: keep it (W7) and skip. Otherwise generate (W6; needs WebCrypto, `crypto.subtle.generateKey` and `exportKey` and `crypto.getRandomValues`, so a secure context, else a clear error instead of forge's slow or weakly seeded fallbacks; PKCS#8 with PBES2: PBKDF2-HMAC-SHA1, 2048 iterations, 8-byte salt, AES-256-CBC); offer both PEM files for download; show the password once with a copy button; tell the operator to store the password separately from the file and that a synced Downloads folder copies the key to the cloud. The page says that machine clients need the private key and its password, and that a lost key can't be recovered. Continue only after the private key was downloaded **and** the checkbox „Ich habe den privaten Schlüssel und das Passwort sicher und getrennt gespeichert.“ is ticked; the checkbox is disabled until that download, with the reason next to it, and a new pair resets both. The browser doesn't tell whether the file was really saved, so the checkbox stays the operator's word. Then write `publicKey`; when it is already stored as the only value (an earlier try whose answer got lost), the step counts as done. | not written; the page can be repeated (a new pair) |
| 5 | Gruppen | For `users` and `admins` each: create a new group (default names „CtPassStore Nutzer“, „CtPassStore Admins“) or pick an existing one, then pick members (admins: the operator is always a member and can't be removed, W11). `access` (both groups) is written as soon as both groups are resolved, before any right is granted; then U1, U2, A1, A2, A4, A5 with one `bulk` per group. A group counts as done only when its rights read back. | `bulk` is atomic; repeatable; a group whose rights didn't read back is granted again, never created again |
| 6 | Dienstnutzer | Create the person: first name `CtPassStore`, last name `API`, `cmsUserId` `ctpassstore-api` (`-2`, `-3` … if taken), no email; status chosen by the operator (no preselection); department and campus chosen automatically when there is only one, otherwise by the operator; privacy fields only if required (first `validOptions`, today's date). `access.serviceUser` is written right after the person exists. Grant S1–S4 with one `bulk`. Generate a password (32 characters; ASCII upper and lower case and digits always present; no part of the name) and set it (W8). | an existing `access.serviceUser` is reused (new password) under rule 8: only when it is ours, otherwise after confirmation; `bulk` repeatable |
| 7 | OAuth-Client | `POST /api/oauthclients` with the name „CtPassStore <YYYY-MM-DD HH:MM>“ (local time of the operator’s browser; ChurchTools refuses a name that exists with 400 (measured), so on a 400 the name gets „ (2)“ … „ (9)“, then the step fails; a client is never looked up or deleted by name), confidential, redirect `https://<instance>/ccm/ctpassstore/auth/callback`; grant U3 for that client to the users group and the admins group (A1). | – |
| 8 | Verbinden | Setup: write `settings` (policy defaults, `oauthClientId`, **no** `backendUrl`); `access` exists already (steps 5, 6). Reconnect writes nothing here (section 6). The page shows the typed backend host first (rule 11); then `POST /v1/setup` with `serviceLogin`, `servicePassword`, `oauthClientId`, `oauthClientSecret`. On 201: show the web-cron URL and, once only, the header with `CLEANUP_TOKEN` (W12), each with a copy button, and „Der Token wird nur jetzt angezeigt.“ „Weiter“ needs the ticked checkbox „Ich habe den Token gespeichert oder brauche keinen Web-Cron.“ If the 201 got lost (`409` on the retry), the last page says that the token wasn't shown and links to the operations guide. | `422`: list the failed tests, fix, retry with the same values. Another problem: the backend's `detail` under „Details“, retry. Network error: retry. Every `409` goes to the login of step 9 and is never trusted by itself; only that login decides whether the setup was ours. |
| 9 | Bindungsprüfung | The page shows the typed backend host (rule 11). Compare `instanceUrl` and `oauthClientId` of the 201 answer with the wizard's values; then one OAuth login of the operator in a popup, expecting `admin: true`. | mismatch or failed login: „Jemand anderes hat dieses Backend eingerichtet. Lösche `config/credentials.php` auf dem Server und beginne mit Schritt 2.“ `backendUrl` is not written |
| 10 | Fertig | The page shows the typed backend host (rule 11). Write `backendUrl` (E6: last). Show the self-check (`GET /v1/test`, if admin). The backup download is on `/settings/backup` (part C). Show the list of created objects. | – |

**Rules**

1. **Resuming:** every page first checks whether its object exists and reuses it: categories by name; groups and the
   service user by the IDs stored in `access` (written in step 5 as soon as both groups exist, and in step 6 right
   after the person exists). Nothing is created twice.
2. **Tab closed after step 7:** the secret and the password are lost. Resuming creates a new OAuth client and sets a
   new password. A client created before `settings` names it (step 8 in setup, step 10 in reconnect) is orphaned:
   nothing stored names it, and the created-objects list shows it only in the same session (threat model #62), so the
   operator deletes it by hand. A
   client `settings` already names is deleted by its `identifier` (before the new one is created; with a `backendUrl`,
   only after the binding check).
3. **Created-objects list:** every page notes what it created (type, name, ID). The list is shown at the end and after
   any abort, so a half-finished setup can be removed by hand. Once step 10 has written `settings`, its note says
   instead that CtPassStore needs these objects and they must stay (setup, reconnect and migration). The entry for O1
   says in words who got which rights. There is no automatic full rollback.
4. **Login before `backendUrl` exists (step 9):** the callback route accepts a login for the backend address and
   client the wizard passes in (`auth.configure({backendUrl, clientId})` with the values of steps 2 and 8), not only
   one from `settings`. The login record (`sessionStorage`) is bound to that address as for every login.
5. **Secrets:** the OAuth secret, the service-user password and the cron token are never logged, never stored in KV,
   `sessionStorage` or `localStorage`, and dropped from memory when the wizard ends.
6. **The operator stays in the admin group** (W11): the binding check (step 9) needs their own admin login.
7. **`settings` defaults:** `requirePasswordForPasswordChange: true`, `allowCustomPassword: false`, `passwordLength:
   12`, no `texts`. The operator changes them later on
   „Passwortregeln“.
8. **A stored service user is reused only when it is ours.** `access` may be written by others, so a stored
   `access.serviceUser` would otherwise turn any person into a grant of S1–S4 and a password reset. It is reused
   automatically only when its login is one the wizard creates (`ctpassstore-api`, `ctpassstore-api-2` …
   `ctpassstore-api-9`). Any other person is shown with name, login and ID and reused only after the operator
   confirms it; the default is to create a new one. A person that already holds rights the backend refuses (backend
   spec 4.8) is refused before any grant or password change. The restore (8.2, step 6) follows the same rule.
9. **A stored object that is gone is created again:** a group or service user whose stored ID ChurchTools no longer
   knows leads back to its step, which creates it anew.
10. **Rights are written only with `POST /api/permissions/bulk`,** at most 100 changes per call, and are read back
    before a step counts as done; right after a grant ChurchTools may still answer `403` for a few seconds, so the
    read-back waits and retries instead of reporting a missing right.
11. **Steps 8–10 show the typed backend host** (`URL.host`, an IDN as `xn--`) above the page, before step 8 sends
    anything there (setup and reconnect; on the reconnect's last page when the address changes). The binding check
    proves only that the backend at that address is set up for this instance and client, not that the address is the
    one the operator meant; that choice is E15 trust held by the operator.
12. **A failed step says why** (`wizard/failure.ts`, shared by setup, reconnect, migration, backup and restore). An
    error without a text of its own shows the general text with the error's class and, if known, the HTTP status,
    e.g. „(CtHttpError, HTTP 500)“; never a message, a response body or a secret. A rate limit (`429`) and a missing
    right (`403`) have their own texts. A stored `settings` or `access` value that stops a step (missing, unreadable,
    of a newer version, stored several times, without a service user, changed meanwhile) says what is wrong and what
    to do, without „Versuch es noch einmal“, since a retry can't succeed.

## 6. Reconnect (part A)

`/settings/setup` when the state isn't `setup-needed`, for operators. For a lost `credentials.php`, a moved backend,
or a suspected leak of the service-user token or the OAuth secret.

1. Guide: delete `config/credentials.php` on the server. A reconnect repeated after an interruption (the backend was
   connected, step 10 not done) needs the file deleted again.
2. Steps 2 and 6–10 of the setup. Step 6 reuses `access.serviceUser` (new password); step 7 creates a new OAuth client.
   `settings` stays untouched until step 10, which writes the new `oauthClientId` and, if it changed, `backendUrl` in
   one save; the old OAuth client is deleted right after that write. Until then the app keeps the login state of the
   configured backend: the step-9 login to a new address is the wizard's, not the app's, so no state page
   (e.g. `version-mismatch`) replaces the wizard. Leaving the wizard before step 10 gives the app its own login
   configuration back (the wizard's `auth.configure` is undone).
3. Key, categories, groups and data stay. The backend writes a new `JWT_SECRET`, so all backend tokens end.

## 7. Migration (part B)

Starts when the state is `outdated-installation` (`isOutdatedLayout()`, extension spec 6.3) and the person is an
operator; everyone else sees the waiting text. `src/migrations/v0.0.0/` reuses the setup's provisioning modules, not
its pages (extension spec 12).

The old installation has: `settings` (`adminUsers`, `readAccessUsers`, maybe `machineClients`, `passwordLength`,
`backendUrl`, the two booleans), `encryptionSettings` (`publicKey`), `setupCompleted`, `passwordStore`, rights granted
by hand, and an old API user, often with administrative rights.

| # | Page | What happens |
| --- | --- | --- |
| 1 | Voraussetzungen | As setup step 1 |
| 2 | Sicherung | Mandatory backup before any write: the page creates the backup of every existing category in the backup format (section 8) with `layout: "old"` and offers it for download. Continue only after the download **and** a ticked checkbox „Ich habe die Sicherung heruntergeladen und sicher abgelegt.“ |
| 3 | Backend | Guide: delete **all** files of the old backend, upload the new version, continue right away. Then as setup step 2, with the old `backendUrl` prefilled. |
| 4 | Kategorien | Create `access`; grant O1. If `setupCompleted` doesn't exist (an old installation detected by `adminUsers`/`readAccessUsers` only), create it with `{setupCompleted: true}` as a marker, so the state stays `outdated-installation` after step 9 writes `settings` in the layout of v0.1.0. `encryptionSettings` must hold a key, which stays. If it's missing while `passwordStore` has entries: stop („Ohne den Schlüssel sind die gespeicherten Passwörter nicht nutzbar. Stelle die Sicherung wieder her.“). If both are empty: as setup step 4. |
| 5 | Gruppen | As setup step 5; the admin group is prefilled with the old `adminUsers` who still exist; missing ones are listed. |
| 6 | Maschinen-Clients | Valid entries of the old `settings.machineClients` go into `access.machineClients`; invalid ones are listed and dropped. Each valid client is shown with name, ID, permission and key fingerprints, as on the restore page. `readAccessUsers` is dropped, with a note that ct-radius must be registered as a machine client (needs the new ct-radius version). |
| 7 | Rechte aufräumen | Rights check (section 3.4) over all holders of a `ctpassstore` right. Preselected for removal: every write right and every right on `encryptionSettings` or `passwordStore`, except O1 and S1–S4. View rights are listed, not preselected. One `bulk` call after confirmation. |
| 8 | Dienstnutzer, OAuth | As setup steps 6 and 7; always a new service user (W10). |
| 9 | Verbinden | Write `settings` in the layout of v0.1.0: drop `adminUsers`, `readAccessUsers`, `machineClients`; `passwordLength` at least 12 and at most 64 (stored passwords stay valid; the changelog says so); add `schema`, `revision`; no `backendUrl`. Then as setup steps 8 and 9. |
| 10 | Fertig | Write `backendUrl`, **then delete `setupCompleted`.** Until then the state stays `outdated-installation`. |
| 11 | Alter API-Nutzer | Pick the old API user (person picker); the dialog shows first name, last name, login and ID; confirm by typing the last name; `DELETE /api/persons/{id}`. Refused for the operator, the new service user and members of the users or admins group. Skippable; then a hint to remove its rights. |

**Details beyond the table**

- `MigrationStep` has two more members than the table's pages: `key` (after `categories`; both `encryptionSettings`
  and `passwordStore` empty: as setup step 4, shown only when `passwordStore` is known to be empty) and `keyLost` (the
  terminal stop of step 4).
- Step 2: the page creates the backup, offers the download, and „Weiter“ needs the download **and** the ticked checkbox
  (flags `backupDownloaded` and `backupConfirmed` of the in-memory session). A `settings` value in the layout of v0.1.0
  already counts as backed up (step 2 precedes every write); after a restore of a backup of the old installation the
  restored file counts as the backup.
- Step 7 can be skipped only when ChurchTools refuses to list the holders (403); any other error offers a retry. The
  operator's own temporary rights on `setupCompleted` (from the backup and step 4) aren't listed: step 10 deletes the
  category with them. The keep set is wider than „O1 and S1–S4“: it also holds the table rows (3.2) of the two groups'
  roles, which step 5 has just granted, and the operator's own W3 rights (`view`, `create custom category`, `view custom
  category` on all). Removal is `replace` with the current selection minus the removed IDs, never a whole
  assignment (a selection the church added itself on the same right stays, 3.2). Accepted limit: holders are found through the persons that hold a right now, so a grant to a status
  nobody has, or to a group role of an empty group, isn't listed (threat model; TODO).
- Step 11 refuses the person when the members of the users and admins groups can't be read (nobody is deleted without
  that check); the refusal and the operator check run again right before the delete.
- The steps both wizards share live in `src/wizard/steps/` (including `KeyPage` and `CategoriesPage`), and
  the login rules of both in `src/wizard/useWizardAuth.ts`: after the final `settings` write (`backendUrl`) nothing
  restores the login of the startup state, and secrets (service password, OAuth secret) stay in memory.
- Demo: scenario `migration` in `src/migrations/v0.0.0/dev/`, last in the demo switch (an old installation with an
  invalid machine client, a short `passwordLength`, a gone admin, two stored passwords and an old API user with write
  rights); browser test `e2e/migrations/v0.0.0.spec.ts` runs the migration end to end in German and English.
- `settingsTampered`: a terminal stop before the backup when `settings` is in the layout of v0.1.0 while
  `setupCompleted` exists but without what this wizard writes before step 9 (`access` with both groups and the service
  user, and `oauthClientId`). Someone wrote the value outside the migration; the page points to the restore. When
  `access` exists but the operator's rights on it aren't effective yet, the wizard shows a retry banner instead
  (`unreadable`): what can't be read is never taken as missing. Besides the retry it offers to grant the
  operator's own rights on the four categories (step 4's add-only grant, after the operator check) and links to the
  restore.
- Resuming step 9 with old duplicates left: the newest value in the layout of v0.1.0 counts as the migration's own
  only when it equals step 9's exact conversion of the older values plus `oauthClientId`.
- The rights step (7) is shown again on every resume: only the in-memory session marks it done, never `settings` in
  the layout of v0.1.0. Confirming with nothing ticked continues.
- Step 9 writes `oauthClientId` with the conversion (one write, same value ID), so there is no moment with `settings` in
  the layout of v0.1.0 but without the client. Identical duplicate old `settings` values (same content, any key order)
  are converted together: the newest is replaced, the others deleted afterwards (value first, deletions last; a resume
  deletes what is left). Differing duplicates stop the wizard before any write, like a value that can't be converted;
  both stops link to the restore.
- Step 10 confirms a stored `backendUrl` that this session's binding check didn't pass for (same address **and** client)
  in the backend-address dialog, with the host shown first; declining deletes nothing. Once step 10 is done, a reload
  doesn't bring step 11 back (the state is no longer `outdated-installation`): the done page says to delete the old API
  user by hand then.
- A `settings` value with a `schema` key that still carries `adminUsers` or `readAccessUsers` belongs to the old
  installation (extension spec 6.3): the migration runs again on it, with the backup first.
- Backups of the old installation (`layout: "old"`) leave `access` out (the old installation has none; restoring such a
  backup deletes it), also when taken in the middle of the migration. A backup of a half-migrated instance (step 9 done,
  marker still there) isn't offered: the restore would refuse it; finish the migration or restore the backup of step 2.
- The setup's backend step tells whoever updates an old installation to stop and check `settings` if the setup shows
  instead of the migration; operators get a warning banner in `user` and `admin` when `settings` in the layout of v0.1.0
  have no access configuration (extension spec 12).

**Rules**

1. `passwordStore` isn't touched: same key, same value format. Entries of gone persons are removed later by the
   backend cleanup (backend spec 4.11).
2. Resuming as in setup rule 1; a page checks what's done (e.g. `access` exists, `settings` has `schema`).
3. Undoing: the backup of step 2 restores the old installation (section 8.3), which brings back
   `outdated-installation`.
4. ct-radius stops working from step 3 until it is updated and registered. The guide (both languages) says to plan a
   short WiFi outage and to run the migration right after the upload.
5. Brute-force counters and the replay cache start empty after the migration (new `JWT_SECRET`), as on a fresh
   install.

**Folder, hooks and deletion**

Everything that exists only for this migration lives in `extension/src/migrations/v0.0.0/` (named by the version it
starts from: the old installation is `v0.0.0`): its pages and `MigrationView.vue`, its planner, conversion and rights
cleanup, the old schemas, its support for „Sicherung“ (`backup.ts`, `marker.ts`), its texts (namespace `migration`),
its demo scenario (`dev/`) and its tests. Its browser test is `e2e/migrations/v0.0.0.spec.ts`. A later migration gets
a folder of its own.

Outside the folder, only these hook files import from it, and every line that exists only for the migration carries
the comment `migration v0.0.0 hook`:

| File | Marked lines |
| --- | --- |
| `src/App.vue` | the import of `MigrationView`; the `migrationWizard` computed and its doc comment; `<MigrationView v-else-if="migrationWizard" />`; `<WaitingView v-else-if="state === 'outdated-installation'" />` |
| `src/backup/outdated.ts` | the import of `V000_BACKUP`; its entry in `SUPPORT` (`OUTDATED_BACKUP`; `SUPPORT` holds at most one entry, a second fails at module load) |
| `src/setup/SetupView.vue` | the import of `SetupHint`; the `<SetupHint … />` element (the hint on the backend step) |
| `src/i18n/index.ts` | the import of the migration's texts; their entry in the merged messages |
| `src/dev/services.ts` (dev code, never built) | the import of `V000_DEMO`; its entry in `EXTRA_SCENARIOS` |
| `e2e/demo.ts` (not built) | the `'migration'` member of `Scenario`; the `migration` screenshot row |

The guard test `src/guards/migration-hooks.test.ts` keeps it so: only the files of its list `HOOKS` import from the
folder (tests and dev code included), at most eight of them production files; every such import and every use of an
imported name sits on a marked line; outside the folder the marker appears only in the hook files, `e2e/demo.ts` (list
`MARKED_ELSEWHERE`) and the guard itself; no other path string points into the folder; and no file outside the folder
names a key of the migration's texts.

The tests outside the folder pass with and without it: a case that holds only while the migration exists lives in
the folder (`app.test.ts` for what app state row 3 shows, `hooks.test.ts` for what its support adds to „Sicherung“
and the setup), and the self-checks of the guards and of the build check (`check-dist`) cover every migration folder
there is, none once it is gone.

Without the folder, the core falls back on its own: an outdated installation shows everyone the fixed notice
(extension spec 3.2 row 3), „Sicherung“ on an outdated installation refuses with the same notice and offers no file
(8.1), and a backup file of the old installation is refused with „Dateiformat wird nicht mehr unterstützt“ (8.2,
8.3). `isOutdatedLayout()`, `isCurrentLayoutSettings()` and `RETIRED_KEYS` stay in the core (extension spec 6.3).

Deleting the migration, from `extension/`:

1. Delete `src/migrations/v0.0.0/` and `e2e/migrations/v0.0.0.spec.ts`.
2. Delete every line that `git grep -n "migration v0.0.0 hook" -- src e2e ':!src/guards/migration-hooks.test.ts'`
   lists. These are the paths the guard checks; the guard itself is left out, since its comment, its `MARKER` and its
   self-check samples spell out the marker.
3. Empty `HOOKS` and `MARKED_ELSEWHERE` in `src/guards/migration-hooks.test.ts`.
4. Run `npm run check`; it must pass.

What deleting costs: backups made before the migration (`layout: "old"`) can no longer be restored, since restoring
one always ends in the migration. A `v2` restore onto an instance that still has the `setupCompleted` marker leaves the
marker: the instance stays `outdated-installation` and shows the notice, and the restore page gives no extra hint.

## 8. Backup and restore (part C)

Page `/settings/backup`, operators only.

### 8.1 Backup file

`ctpassstore-backup-<instance host>-<YYYY-MM-DD>.json`:

```json
{ "format": "ctpassstore-backup", "formatVersion": 1, "layout": "v2",
  "createdAt": "2026-11-15T10:00:00Z", "instance": "https://example.church.tools",
  "extensionVersion": "0.1.0",
  "categories": { "settings": [ … ], "access": [ … ], "encryptionSettings": [ … ], "passwordStore": [ … ] } }
```

1. Each category holds its values as stored (the parsed JSON value, without ChurchTools IDs), duplicates included.
   `layout: "old"` backups also hold `setupCompleted`.
2. Reading only; allowed in every app state for operators. An outdated installation is backed up only through the
   migration's support (section 7, „Folder, hooks and deletion“); without it, the page refuses with the fixed notice
   of extension spec 3.2 row 3 and offers no file.
3. The page says that the file holds only ciphertexts and the public key, but also person IDs and the machine-client
   configuration, and belongs in a safe place.

### 8.2 Restore

| # | Step | What happens |
| --- | --- | --- |
| 1 | Datei lesen | Check `format`, `formatVersion`, the size (at most 20 MB, checked on the file size before reading and on the text length), and every value against its schema (the values of a `layout: "old"` file against the old installation's schemas, which only the migration's folder supplies; without it, such a file is refused right after the header check with „Dateiformat wird nicht mehr unterstützt“ (`unsupported-format`), before any value is read): `settings` and `access` against the extension's schemas, `encryptionSettings` as `{publicKey}` with the backend's RSA rule, `passwordStore` as `{personId: positive safe integer, secondaryPwd: non-empty base64}`, and every value's JSON text at most 10,000 characters. Anything invalid stops the restore before any write. |
| 2 | Vergleich | Show, per category, what exists now and what the file would write, and whether values are converted (8.3). Warn if `instance` differs from the current instance. |
| 3 | Bestätigen | If anything exists: confirm by typing the instance host. A changed `backendUrl` goes through the existing warning dialog. A `publicKey` different from the stored one needs its own confirmation: every entry written since the backup can no longer be decrypted. |
| 4 | Vorbereiten | Create missing categories (after a reinstall) and grant O1. |
| 5 | Schreiben | `encryptionSettings` and `passwordStore` (only both or neither), then `access`, then `settings` (with `backendUrl` last). Each category: delete the existing values, then write the file's. A progress bar; at most 9 ChurchTools calls start per second, under the rate limit of about 600 requests per minute. |
| 6 | Rechte, Verbindung | After a reinstall the module has new IDs and no module rights; groups, persons, the OAuth client and its login right (churchcore) survive, and the backend is still configured. The page grants the rights of section 3.2 again (groups and service user from the restored `access`, one `bulk` each) and runs the self-check. Only if that fails (e.g. the service user or OAuth client is gone) it offers a reconnect (section 6). |

**Rules**

1. The writes aren't atomic. The order keeps references from dangling, and an interrupted restore can be run again
   from the file.
2. The page tells the operator to restore outside the web-cron window; the backend can't report a running cleanup.

**Further rules of the restore:**

1. Operators reach `/settings/backup` in **every** app state, including `setup-needed` (a reinstall), with a link from
   the setup wizard's first page („Sicherung wiederherstellen“); the other routes keep their state rules.
2. The restore's self-check (step 6) runs only with a backend login for the restored address; otherwise it runs after
   the page reload (the page says so and points to „Backend & Status“). A changed address is never contacted before
   the reload.
3. Restoring a backup of the old installation also deletes the existing `access` value(s) (the old installation has
   none), so the restored state is the file's.
4. An empty `access` category may be created by the restore's preparation (step 4) when the module lacks it.
5. The comparison shows what changes in `access` (groups and service user with
   ID and name, machine clients added, removed or changed), and the restore starts only once those names are looked up
   or known to be unknown.
6. Every collected backup is checked by the restore's own reader before it is offered (on „Sicherung“ and in migration
   step 2): a file the restore would refuse (a half-migrated instance, differing duplicates, a key that isn't RSA
   4096 with exponent 65537, a value above the store's limit) is never handed out; the page names the reason.
7. A `v2` restore (the layout of v0.1.0) into an instance that still has `setupCompleted` deletes the whole category
   after `settings`, but only when the restored `settings` hold `backendUrl` (as migration step 10); otherwise the
   category stays, the instance stays `outdated-installation`, and the comparison says so. Without the migration's
   folder the marker is neither read nor deleted: the instance stays `outdated-installation` (section 7, „Folder,
   hooks and deletion“). Identical duplicate values of `settings`,
   `access` and `encryptionSettings` collapse into one; differing ones are refused.

### 8.3 Versions

| Backup from | Restored into | What happens |
| --- | --- | --- |
| the same version | the same | written as is |
| an older `schema` (`layout: "v2"`) | a newer extension | converted during the restore with the same read conversion the extension uses, checked against the current schema, written in the current version; step 2 says „umgewandelt von Version n“ |
| a backup of the old installation (`layout: "old"`) | the extension, with the migration's folder | restored as is → `outdated-installation`; the page then offers „Datenumstellung jetzt starten“ and opens the migration with step 2 marked done |
| a backup of the old installation (`layout: "old"`) | the extension, without the migration's folder | refused before any value is read, compared or written: „Dateiformat wird nicht mehr unterstützt“ |
| a newer `schema` or `formatVersion` | an older extension | refused before any write: „Diese Sicherung stammt von einer neueren Version. Aktualisiere zuerst die Erweiterung.“ |

Every older `formatVersion` stays readable. The backend isn't touched; a backend older than the extension shows the
existing `version-mismatch` state.

## 9. Languages and texts

1. Every text of sections 5–8 is an i18n key with `de` (informal „du“) and `en` (W13). The German quotes in this spec
   are examples; `extension/src/i18n/de.ts` and `en.ts` hold the keys.
2. The guard test `no-bare-text` covers every `.vue` file below `src/`; the key parity check covers the core message
   files (`src/i18n/keys.test.ts`) and the migration's own (`src/migrations/v0.0.0/i18n/keys.test.ts`).
3. Guide texts in the wizard (upload steps on the server, the manual password step, ct-radius) come in both languages;
   the user guides (`docs/setup.md`, `backend/docs/configuration.md`, `extension/docs/user-guide.md`) stay in English.

## 10. Architecture (extension)

| Folder / file | Content |
| --- | --- |
| `src/setup/rights.ts` | The rights table of section 3.2 as data; read by the setup, the check and the group change |
| `src/setup/provision/` | Provisioning modules without UI: `categories`, `rights` (catalog, `bulk`), `groups`, `service-user` (create, password with fallback), `oauth-client`, `operator` (W3), `connect` (`GET`/`POST /v1/setup`, binding check) |
| `src/wizard/steps/` | Steps shared by setup and migration: `RequirementsPage`, `BackendPage`, `CategoriesPage`, `KeyPage`, `GroupsPage`, `ServiceUserPage`, `OAuthPage`, `ConnectPage`, `BindingPage`; import no `src/setup/pages/` or `SetupView.vue`. The migration adds its parts through their extension points: `BackendPage` slot `guide`; `CategoriesPage` props `texts` and `finish` (the `setupCompleted` marker) and slot `note`; `GroupsPage` props `prefillAdmins` and `adminsNote`; `ServiceUserPage` prop `reuseOnlyOwn` (never take over a person the wizard didn't create); `ConnectPage` prop `prepare` (the conversion of step 9). `WizardMode` (`src/wizard/mode.ts`) has only the setup's modes, `setup` and `reconnect` |
| `src/setup/` | Setup and reconnect pages that only the setup uses (`DonePage`), `SetupView.vue` as entry |
| `src/migrations/v0.0.0/` | Migration pages, `MigrationView.vue` as entry (section 7, „Folder, hooks and deletion“); imports from `src/setup/` only `provision/` and `rights`, `check-rights`, `facts`, `plan`, `session`, `group-change`, never `pages/` or `SetupView.vue` (guard test `src/guards/import-boundary.test.ts`) |
| `src/backup/` | Backup format, reader per `formatVersion`, restore planner (pure) and writer; `BackupView.vue` |
| `src/crypto/keypair.ts` | node-forge key generation and PKCS#8 encryption |
| `src/backend/api.ts` | `getSetup()`, `postSetup()` |
| `src/app/app-state.ts` | The operator check of W3 decides who gets the wizards |

The overview shows the „Einrichtung“ and „Sicherung“ cards to operators; „Gruppe ändern“ (16.5) and the status dots
on „Zugriff“ (16.4) are available.

## 11. Backend behavior the wizards rely on

1. **`POST /v1/setup` generates `CLEANUP_TOKEN`** (43+ characters, base64url of 32 random bytes) and returns it once in
   the 201 answer as `cleanupToken`. This is the one exception to backend spec 4.10 rule 8 ("neither the token nor the
   password"). It is never logged. Whoever loses it sets a new one by hand (`backend/docs/operations.md`, „Set a new
   `CLEANUP_TOKEN` by hand“) or reconnects.
2. **Pre-check PHP extensions:** `curl`, `json`, `mbstring`, `openssl`, `sodium` (mbstring is required by
   `composer.json` and used by `JsonBody` and `EscapeControlCharacters`).
3. The rights check of 4.8 checks the service user's effective rights (including the persons right of S4);
   they are granted to a person, not a group, which changes nothing there. The setup's order (section 5) grants S1–S4
   before `POST /v1/setup`, so the check can pass.
4. Backup and restore stay out of the backend's scope (backend spec 1).

## 12. Where other documents point here

1. `extension-spec.md`: 3.1 → section 3.1 here; 3.2 rows 3 and 5 name operators; 6.1 `access` → section 3.3; 12 points
   here; 16.1 without `service`; 16.2 → section 3.2; 16.4 → section 3.4; 16.5 without the `service` warning; E15 as
   section 3.1 rule 4.
2. `backend-spec.md`: 4.10 rule 8 (`cleanupToken`), the pre-check list (mbstring); 3.1 and 6.5 upload-only install and
   update (keep `config/` on update); 6.3 accepted risk.
3. The setup order, the rights (no service group; admins write no category) and the service-user password with its
   fallback (W8) are section 5 and 3.2 here.
4. `/v1/setup` checks mbstring and returns `CLEANUP_TOKEN` (section 11); `backend/docs/configuration.md` names the redirect URI
   `/ccm/ctpassstore/auth/callback`.
5. `churchtools-platform.md` 6: the REST rights endpoints of W4; `getMasterData` is legacy.
6. `extension/tests/contract/instance.ts`: `loginAuthId` uses `permissions/definitions`.
7. `TODO.md`: the items for setup, provisioning, backup and the over-privileged old service user point here.
8. `backend/docs/operations.md` (English, for the people who run the server; the README and `docs/setup.md`
   link to it) holds, for these wizards:
   - **Update:** replace the code by SFTP (or FTPS) and keep `config/` (and optionally `cache/` and `logs/`); check
     `MAJOR.MINOR` against the extension (versioning); what to do if the backend answers `500 misconfigured` after an
     update; how to roll back to the previous release ZIP.
   - **Reconnect:** when to do it (lost or leaked credentials, moved server), deleting `config/credentials.php`, then
     the wizard; the web-cron URL changes.
   - **Migration from the old CtPassStore:** back up first, delete all old backend files, upload the current version,
     run the migration right away; the ct-radius outage.
   - **Backup of the server:** what's on the server (`config/credentials.php`, `cache/`, `logs/`) and why only
     `credentials.php` is worth keeping; it holds the service token, the OAuth secret, `JWT_SECRET` and
     `CLEANUP_TOKEN`, so a copy must be stored like a password; without a copy, a reconnect replaces it. The data
     itself is backed up in the extension („Sicherung“).
   - **Moving the backend to another server:** reconnect with the new server's address (step 10 saves it with the new
     OAuth client; changing `backendUrl` by hand would leave `oauthClientId` naming the old client), then remove the
     old installation.

## 13. Tests

| Layer | Covers |
| --- | --- |
| Unit (Vitest) | `rights.ts` against section 3.2; `checkRights`; the operator check from an `origins` answer; the setup and migration step planners (what exists → what's next); `settings` conversion old → v2; backup reader per `formatVersion`; restore planner (order, conversion, refusal of newer versions); password generator (ChurchTools rules); `setPersonPassword` result → success or fallback |
| Fake contract cases | Every ChurchTools call of section 4 in `src/ct/contract-cases.ts`, run against the fake and the test instance; `GET`/`POST /v1/setup` in `src/backend/contract-cases.ts` |
| Contract (test instance) | One full setup run on throwaway objects (undone last-in first-out); `permissions/bulk` atomicity (one bad entry → nothing changed); the S1–S4 shared case run by the extension's `checkRights` and the backend's 4.8 check (extension spec 16.3) |
| View tests | Each page: failures, resuming, the manual password step, the binding-check mismatch, the typed confirmations |
| Guards | i18n parity (core and migration texts) and `no-bare-text` over every `.vue` file; `src/migrations/` imports no setup views; the migration's hooks (section 7, `migration-hooks.test.ts`); `rights.ts` matches the user-guide table (13.4.6) |
| Browser (Playwright, demo) | Setup, migration, backup and restore in the demo mode, including the key download and the confirmation dialogs |
| Manual | One end-to-end setup on a real HTTPS host (backend spec 4.10) |

## 14. Measured behavior

Measured on the test instance; the results are in `churchtools-platform.md` (items 1–3 and 5) and in the contract cases:

1. Which permissions carry the `superAdmin` origin for a super admin, and that a person without `administer persons`
   gets `403`, not an answer without `superAdmin` (W3: how the operator check reads the answer).
2. `POST /api/permissions/bulk` with `domainType` `group_role` and `person` for category rights (`dataId` lists).
3. `GET /api/permissions/global/auths/{authId}/persons?include=origins` for a category right: `data_id` handling and
   how group-role origins are reported.
4. node-forge PKCS#8 output is read by `openssl pkcs8` (verified in `src/crypto/keypair.test.ts`). That ct-radius' key loader reads it is open: it can't be tested in this repository (`TODO.md`, „Key loader for the setup's key pair“).
5. The answer of `setPersonPassword` for a refused password (to tell "refused" from "switched off" in the text).
