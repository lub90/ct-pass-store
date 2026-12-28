# CtPassStore – What operators need to know

The rules that keep an installation safe, for the church's operator and its admins. Each rule says why it exists and
what to do; the link at its end leads to the risk in the [threat model](threat-model.md). How to install CtPassStore is
in the [setup guide](setup.md), how to run the backend in the [operations guide](../backend/docs/operations.md).

## Who is who

- **The operator** is a ChurchTools super admin who has given themselves the extension's rights „Ansehen“ and „Eigene
  Kategorien erstellen“. Only the operator runs the setup, reconnects the backend, makes backups and changes the
  settings. See [Give yourself the operator's rights](setup.md#give-yourself-the-operators-rights).
- **The extension's admins** are the members of the admin group („CtPassStore Admins“). They set or delete other
  people's secondary passwords and see the settings read-only.
- **Users** are the members of the users group („CtPassStore Nutzer“). They set their own secondary password on „Mein
  Passwort“.

## Hosting the backend

**Upload only over an encrypted connection: SFTP, or FTPS (FTP over TLS) if your hoster offers nothing else. Never
use plain, unencrypted FTP.** Use a dedicated account for it, with two-factor login at the hoster where it is offered.
Don't share accounts, and keep the list of people with access short. No shell is needed.

Why: whoever can run code on the backend's web host gets:

- the ChurchTools login of everyone who opens the extension, and so all of ChurchTools once a super admin logs in;
- the ChurchTools passwords typed to confirm a change, and every new secondary password;
- the backend's own secrets: it acts as the backend's service user in ChurchTools, which writes the stored passwords.
  It can store passwords of its choice for anyone, or delete every entry, and these stay after the host is cleaned;
- the new secrets of a reconnect: it can delete `config/credentials.php` so that you reconnect on the still hostile
  host, and the setup assistant then sends it the new service-user password and OAuth client secret;
- with a super admin's login, lasting changes in ChurchTools: the settings (backend address), „Zugriff“ (machine
  clients, admin group), the public key, ChurchTools rights and OAuth clients.

No code can defend against that, so the hosting account is the lock. Now and then compare the deployed files with the
release ZIP; a checksum list in the release ZIP for this is planned.
([#78](threat-model.md#backend-hosting-and-deploy-configuration))

**Watch for a backend that forgot its setup.** If the backend unexpectedly waits for its setup, or says it is already
set up when nobody ran the assistant, treat it as a suspected takeover (next section) before you reconnect.
([#78](threat-model.md#backend-hosting-and-deploy-configuration))

### If you suspect that someone took over the host

Do these steps in this order:

1. **Lock the hosting account:** set a new password, turn on two-factor login, and check who else has access.
2. **Replace the backend:** remove the deployed backend completely, `config/credentials.php` included. Check the whole
   hosting account for unknown files and scheduled jobs (cron) at the hoster; if you suspect the hoster itself, move
   to another host. Then upload a clean release. Don't reconnect yet.
3. **Restore or check the data in ChurchTools, before the reconnect.**
   - First write down every OAuth client of the instance (in ChurchTools under „Administration → OAuth-Clients“),
     or at least the client ID the settings name now (`oauthClientId`). A restore replaces the settings and with them
     that client ID, and the reconnect deletes only the client the settings name then. The client that was in use
     during the takeover can be another one, for example after a reconnect between the backup and the takeover, or
     after one the attacker forced; step 4 deletes it by hand.
   - If you have a backup from before the takeover, restore it now („Einstellungen“ → „Sicherung“). It brings back the
     stored passwords, the settings, „Zugriff“ and the public key; if the public key differs, the page asks you to
     confirm it separately. Restore before the reconnect: the backup's settings name the old OAuth client, which the
     reconnect then replaces. If you restore after a reconnect, reconnect again afterwards.
   - Without such a backup, check the settings and „Zugriff“ (backend address, machine clients, admin group) by hand.
   - Either way, check the admin group's members and the rights and OAuth clients in ChurchTools.
   - Check the public key: the restore page shows the stored key's fingerprint („Fingerabdruck des öffentlichen
     Schlüssels“) next to the backup's. Without a backup, compare it with the public key from the setup download:
     `openssl pkey -pubin -in <public key file> -outform DER | sha256sum` prints 64 characters; its first 16 are the
     fingerprint the extension shows in groups of four. If they differ and you have no backup with the original key,
     there is no supported way to write the original key back (see „No key-rotation story“ in the project's
     `TODO.md`); don't let users set new passwords under a key you don't hold.
4. **Reconnect and rotate every secret** („Einstellungen“ → „Einrichtung“, after steps 1 to 3;
   [Rotating secrets](../backend/docs/configuration.md#rotating-secrets)). The reconnect gives the service user a new
   password and replaces the OAuth client the settings name.
   **Then delete in ChurchTools („Administration → OAuth-Clients“) every OAuth client of the backend except the new
   one, and every client nobody knows**: the ones you wrote down in step 3, and one the wizard reports it could not
   delete. Leave clients of other integrations alone. The new one is the client the reconnect just created: the
   wizard lists its ID under „In ChurchTools angelegt“. If you no longer have that list, it is `OAUTH_CLIENT_ID` in
   the new `config/credentials.php`; read it on the server and keep no copy, because the file holds every backend
   secret. Deleting a client revokes every OAuth token issued for it at once, which cuts off the
   logins the attacker kept; a password reset by an admin does not (both measured on a test instance). Also have the
   users who logged in to the extension meanwhile change their ChurchTools password, because the attacker may have it.
5. **Have the users set new secondary passwords.** The attacker could have stored passwords of its choice for anyone,
   so in practice all users must, unless you restored the stored passwords from a backup made before the takeover.
6. **Treat it as a personal-data breach:** assess whether it must be reported under the applicable data-protection
   law (e.g. GDPR Art. 33, within 72 hours; churches may fall under church data-protection law instead).

([#78](threat-model.md#backend-hosting-and-deploy-configuration))

**Put nothing else into `public/`.** Everything there can be downloaded: no probes, no backups, no extra `php.ini`.
See [Upload and set permissions](../backend/docs/configuration.md#upload-and-set-permissions).
([#49](threat-model.md#backend-hosting-and-deploy-configuration))

**Keep `config/credentials.php` like a password.** It holds the secrets that let the backend act in ChurchTools and
sign admin logins. Store a copy only in a password manager or an encrypted store, see
[Backup of the server](../backend/docs/operations.md#backup-of-the-server). If it may have leaked, rotate every secret
in it ([Rotating secrets](../backend/docs/configuration.md#rotating-secrets)).
([#4](threat-model.md#backend-authentication-admin-role-and-audit-log))

## The super admin account

**Use the operator account only for operator tasks:** the setup, a migration, backup and restore, reconnecting the
backend and changing the settings. For „Mein Passwort“ and „Passwörter verwalten“ use a separate, normal ChurchTools
account without super admin rights, and put that account into the admin group if you need admin work.

Why: every time the extension logs a person in to the backend, the backend receives that person's ChurchTools login
for its checks. The backend discards it, but someone who has taken over the backend's web host could keep it and act
in ChurchTools as that person. For a normal account that is bad; for a super admin it is all of ChurchTools. The
fewer times a super admin logs in, the smaller this window.
([#78](threat-model.md#backend-hosting-and-deploy-configuration))

## Settings to keep

Both are the defaults after the setup, on „Einstellungen“ → „Passwortregeln“.

**Keep „ChurchTools-Passwort zur Bestätigung verlangen“ (`requirePasswordForPasswordChange`) on.** With it off,
anyone at an unlocked, logged-in screen can replace that person's secondary password with one click and see the new
one. With it on, the ChurchTools password passes through the backend, which matters only if the backend's host is
taken over, and then the logins passing through are exposed anyway. The first danger needs no attack at all, so it
stays on.
([#21](threat-model.md#password-policy-and-secondary-passwords),
[#78](threat-model.md#backend-hosting-and-deploy-configuration))

**Keep „Eigene Passwörter erlauben“ (`allowCustomPassword`) off.** Generated passwords are strong; a chosen one only
has to pass the length and character rules, and there is no check against common passwords such as `Password2024!`.
([#18](threat-model.md#password-policy-and-secondary-passwords))

## The admin group

**Keep the admin group small.** An admin can set a new secondary password for any ChurchTools person, not only for
members of the users group, and so log into the WiFi as them. An admin can also delete entries, which locks the person
out. An admin can't read stored passwords: they are encrypted, and the private key to read them is only on the
machine clients such as ct-radius and with you, the operator, from the setup download. Keep that download offline or
in a password manager, and its password separately.
([#27](threat-model.md#extension-passwörter-verwalten-an-admin-acting-for-another-person))

**Every role in the admin group counts as admin**, also an observer role you add for other reasons. Whoever can change
the group's members is an admin too, see
[Choose the admin group](../backend/docs/configuration.md#choose-the-admin-group).
([#5](threat-model.md#backend-authentication-admin-role-and-audit-log))

**Removing an admin isn't instant.** A removed admin keeps their role for up to 15 minutes, until their login to the
backend expires, also when they log out of ChurchTools. Switching to another admin group takes up to 20 minutes. In
an emergency, replace `JWT_SECRET` (see [Rotating secrets](../backend/docs/configuration.md#rotating-secrets)): every
login to the backend ends at once. ([#1](threat-model.md#backend-authentication-admin-role-and-audit-log),
[#2](threat-model.md#backend-authentication-admin-role-and-audit-log),
[#15](threat-model.md#extension-login-token-and-session))

## Users must see their own login name

At every login the backend asks ChurchTools for the person's login name (field „Benutzername“). ChurchTools shows people
only those fields of their own record that their right „Sicherheitslevel eigene Daten sehen“ covers. If the right is
missing or lower than the field's level, that person can't log in to the backend („ChurchTools antwortet gerade
nicht.“); the backend log then says `user <ID> has no cmsUserId`.

- **Check before you invite people:** every status (person type) of the members of the users group and the admin group
  needs the right with at least the level of the field „Benutzername“. A status may have no level at all.
- **To fix it,** give the right to the status, or to the roles of the users group and the admin group, and only the
  level you need: everyone there then sees all fields of their own record up to that level.
- **„Zugriff“ helps to find gaps:** it warns when no status and no role of the group gives the right. When only some
  statuses give it, the warning names those without it, because it can't tell which members have them. It doesn't know
  which level your instance needs, so check a level that is too low yourself, and ignore a named status if no member of
  the groups has it.
- The service user gets level 2 for its own record from the setup assistant. If your field „Benutzername“ has a higher
  level, „Verbinden“ says so; raise the service user's level by hand and try again.

## Who may write `settings` and `access`

**Normally only the operator.** Whoever can write the extension's `settings` or `access` data in ChurchTools controls
where passwords are sent (the backend address), who may read them (the machine clients) and who may set them (the
admin group). Don't grant these rights to anyone else, see the user guide on
[who must be trusted](../extension/docs/user-guide.md#who-must-be-trusted-with-the-backend-address).
([#10](threat-model.md#extension-churchtools-layer-and-kv-store),
[#34](threat-model.md#extension-zugriff-and-machine-clients), [#74](threat-model.md#extension-backend-channel))

**Check „Zugriff“ and its rights check now and then**: the machine clients listed, and the status dot per group. A
machine client stays valid when the person who added it leaves. Changes of the machine clients, the admin group and
the backend address appear as `notice` lines in the backend log
([Logs and personal data](../backend/docs/configuration.md#logs-and-personal-data)).
([#34](threat-model.md#extension-zugriff-and-machine-clients))

## The cleanup of gone persons

**There is no cap on how many entries one cleanup run deletes.** If someone archives many persons in ChurchTools by
mistake, stop the web cron or the server cron at once, before its next `apply` run, and fix ChurchTools first. Deleted
entries are gone: those persons must set new secondary passwords. See
[Clean up entries of gone persons](../backend/docs/operations.md#clean-up-entries-of-gone-persons-optional).
([#51](threat-model.md#gone-persons-cleanup-bincleanupphp-post-v1cleanup))

**The IDs of deleted persons stay in the backend log for up to 14 days.** Mention this in the church's record of
processing activities. ([#52](threat-model.md#gone-persons-cleanup-bincleanupphp-post-v1cleanup))

## Known limits worth knowing

- **Concurrent edits:** two people saving the settings at the same moment can overwrite each other; an admin's change
  can replace a password someone set a moment earlier without the usual question; a write that lands after leaving
  the page replaces the password unseen. Set a new one if in doubt.
  ([#9](threat-model.md#extension-churchtools-layer-and-kv-store),
  [#28](threat-model.md#extension-passwörter-verwalten-an-admin-acting-for-another-person),
  [#24](threat-model.md#password-policy-and-secondary-passwords))
- **Clipboard:** a copied password stays in the clipboard after „Fertig“; clear it or copy something else.
  ([#20](threat-model.md#password-policy-and-secondary-passwords))
- **Shown in clear:** a generated password is shown in clear once, so it can be noted; mind who sees the screen.
  ([#22](threat-model.md#password-policy-and-secondary-passwords))
