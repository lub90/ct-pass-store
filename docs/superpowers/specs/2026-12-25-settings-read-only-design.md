# Admins see the settings pages read-only (#39)

**Why:** the guides promise admins the settings read-only, but the app disables „Passwortregeln“, „Texte“ and „Backend &
Status“ for them. Admins are the first ones asked when something doesn't work.

**Goal:** admins without `edit custom data` on `settings` see all four settings pages, with nothing to change on them.
„Backend & Status“ shows the address, the version and the self-test, and still helps when the backend login failed.

**Non-goals:** new rights in ChurchTools (admins already hold `view custom data` on `settings` and `access`, A1 and A2);
the client form, „Einrichtung“ and „Sicherung“ (nothing to look at without the right to change).

## Approaches

1. **The same pages, with their fields disabled (chosen).** One page per setting, so what admins see is always what the
   operator edits. A native `<fieldset disabled>` switches off every control inside, also the library's switches.
2. **Separate read-only pages** (a list of values). Nicer to read, but every new setting would have to be added twice.
3. **Give admins the right to edit.** Contradicts W1: whoever changes `backendUrl` can collect ChurchTools passwords.

## Design

- **Who:** `settingsReader` in the app state. In `admin` everyone; in `backend-error`, where no login says who is an
  admin, whoever has `view custom data` on `access` in ChurchTools: the rights table gives it to the admin group, not to
  users. In every other state nobody. Display only, like `settingsEditor`: ChurchTools decides each read.
- **`backend-error`:** readers get „Einstellungen“ in the navigation, the settings pages, and the problem's text and
  details with the link to „Backend & Status“, like settings editors.
- **The pages:** a note names the right that is needed to change something. Fields are disabled, there is no Save or
  Discard, and no text about saving. Several stored values: the page says so, without the choice. An invalid stored
  value: its problems, never the repair's replacement values as if they were stored.
- **„Backend & Status“:** the read-only test runs on open and on „Erneut prüfen“. The write test stays with people who
  may edit `settings`, since it writes. After a failed login the backend answers no self-test (it needs the admin's
  token); the page shows the address, says the version is unknown, why the login failed, and offers „Erneut anmelden“.
  With several stored values it says that the self-test waits until one is chosen.
- People who are neither admin nor settings editor see none of this, as before.
