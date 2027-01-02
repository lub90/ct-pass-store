# Changelog

All notable changes to the extension are documented here, in the style of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - Unreleased

A rework from the ground up. Install backend and extension with the same first two version numbers: this extension
works with backend `0.1.x`.

### Changed

- **New design** that fits into ChurchTools: one card for your own password, a sidebar for admins (a menu button at the
  top on a phone), white cards on a grey ground, light and dark mode as in ChurchTools, and every page works on a phone.
  Buttons that create something new have the green of the "Dienstplan" app.
- **Login through ChurchTools.** The extension logs in to the backend with your ChurchTools account (OAuth). It no
  longer hands your ChurchTools login token to the backend.
- **Admins through a group.** Whoever is a member of the admin group in ChurchTools is an admin of the extension; the
  list of admin users in the settings is gone. Admins set or delete the passwords of other people („Passwörter
  verwalten“) and see the settings read-only, with the backend's self-test; the operator changes them.
- **Both languages.** The extension speaks German and English, following the languages set in your browser (English if
  it lists neither). Title and explanation of the password card can be set per language („Einstellungen“ →
  „Texte“).
- **Settings on pages of their own:** password rules, texts, access (admin group and machine clients such as
  ct-radius), and backend & status with a self-test.
- **The minimum password length is now 12 characters.** Existing passwords keep working, shorter ones too: nobody has
  to do anything. If your password is shorter than 12 characters, you may want to set a new one („Mein Passwort“ →
  „Neues Passwort festlegen“).
- **Setup assistant.** A new installation is set up by an operator (a super admin) in the extension: the assistant
  creates the categories, groups, service user and OAuth client in ChurchTools and connects the backend; nobody copies
  a secret.
- **Backup and restore** („Einstellungen“ → „Sicherung“): one JSON file with the settings, the access settings, the
  public key and the encrypted entries (no password, no private key), and a restore with a preview, also after a
  reinstall of the extension.
- **The setup assistant gives the service user the level to see its own login name** („Sicherheitslevel eigene Daten
  sehen“, 2). Without it connecting the backend failed on instances whose person status gives no such level. The
  assistant also shows the backend's own messages when a check or connecting fails.
- **Data migration assistant** („Datenumstellung“) for an installation of the old CtPassStore, run by an operator. It
  takes a mandatory backup first (download and a ticked confirmation), then moves the settings to the new layout in
  place, creates `access`, moves valid machine clients, optionally removes the old rights for CtPassStore and sets up
  a new service user and OAuth client. The old API user can be deleted at the end. The key and the stored passwords stay
  as they are. The old marker `setupCompleted` is deleted last, so an interrupted migration can be resumed.
- **The public key must use the exponent 65537** (RSA, at least 4096 bits), as the backend now requires. An installation
  with another exponent fails closed after the update (backups refuse the key too); every key made by the setup
  assistant and by the old setup uses 65537.
- **Errors of failed ChurchTools writes no longer contain the written values or the CSRF token.** A write that gets no
  answer (a dropped connection, a timeout) used to leave the request body (settings texts, encrypted password entries
  on restore) and the token in the error object, and with that in logs and the console.
- **Security update of the crypto library** (node-forge 1.6.0). A manipulated public key, in the key settings or in a backup file
  opened for restore, can no longer freeze the browser tab while it is read. Keys already stored keep working with the same fingerprint.
- **Security updates of dependencies:** vue-i18n 11.4.29 and axios 1.22.0, and the development tools (typescript-eslint,
  minimatch, glob, editorconfig). `npm audit` reports nothing.
- **For developers:** node-forge is pinned to 1.6.0 (advisories in all versions before 1.6.0); the `package-lock.json` entry is edited by
  hand. `src/crypto/forge-upgrade.test.ts` checks stored keys, the PEM ReDoS, nested and sibling BIT STRINGs, and truncated keys.
- **For developers:** the ChurchTools layer, the KV store, the fake ChurchTools and the design system now come from the
  libraries `ct-utils` and `ct-extension-utils` (`ct-utils` v0.1.3, `ct-extension-utils` v0.2.2, pinned by tag) instead of `src/ct/`, `src/store/` and
  `src/ui/`. The design system's CSS prefix changed from `cps-` to `ceu-`; the extension's own view classes keep
  `cps-`. See `docs/development.md`.
- **For developers:** the contract sandbox accepts machine clients through `CPS_SANDBOX_MACHINE_CLIENTS`. Its entry
  point and variables are an interface used by ct-radius's contract tests (see `backend/docs/development.md`). The entry
  point moved to `backend/tests/Sandbox/router.php`; `CPS_SANDBOX_BACKEND_DIR` is dropped (derived from the router's
  location).

### Updating from an earlier version

- Update the backend to `0.1.x` as well; its CHANGELOG lists what changes there. **Delete all files of the old backend
  on the server first** (including `config/credentials.php`), then upload the new version.
- The extension stores its data in a new layout. An operator moves the existing data with the migration assistant
  („Datenumstellung“, opened by the extension when it finds the old layout); until then everyone else sees „Die
  Erweiterung wird gerade eingerichtet“. Download the backup the assistant asks for and keep it.
- **`passwordLength` is raised to at least 12** by the migration (stored passwords stay valid; nobody has to set a new
  one).
- **ct-radius stops working during the migration** (the backend is replaced and the old `readAccessUsers` list is
  gone) until ct-radius is updated to the new version and registered as a machine client („Einstellungen“ →
  „Zugriff“). Plan a short WiFi outage and run the migration right after uploading the new backend.
- The old API user is no longer needed; the assistant offers to delete it. Rights it held stay in ChurchTools until
  you remove them (the assistant offers to clean up the rights for CtPassStore).
