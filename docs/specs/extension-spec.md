# CtPassStore Extension – Specification

> This document describes the ChurchTools extension (`extension/`): the backend API it uses, its design, its
> architecture and its rights model. It is the reference for the extension's tests.
>
> **Setup, migration, backup and restore** are specified in [`wizard-spec.md`](wizard-spec.md) (section 12 here): the
> setup wizard and reconnect (`src/setup/`), the migration from the old installation (v0.0.0) in
> `src/migrations/v0.0.0/`, „Sicherung“ (`src/backup/`), the rights table in code, the rights check and the group change
> (16.3, 16.4, 16.5), the „Einrichtung“ page and the user guide's rights table with its guard test (13.4.6). Parts that
> aren't built yet are marked „*not built yet*“ where they occur.
>
> **Related documents:**
> - [`backend-spec.md`](backend-spec.md): the backend's API. Section 11 of this spec lists what the extension relies
>   on; `backend-spec.md` holds it.
> - [`docs/architecture.md`](../architecture.md): how extension, backend and ChurchTools fit together, and why.
> - [`versioning.md`](versioning.md): versioning and compatibility of backend and extension.
> - [`infoscreen.md`](../reference/infoscreen.md): the reference project for design and structure.
> - [`churchtools-platform.md`](../reference/churchtools-platform.md): measured ChurchTools behavior.
>
> **Not in this spec:** the contents of the setup wizard, the migration wizard and backup/restore. They are in
> [`wizard-spec.md`](wizard-spec.md). This spec defines only their boundary (section 12).
>
> **Section numbers are stable.** Add new rules at the end of a section; never renumber.

---

## 1. Goals and success criteria

1. **Backend API:** the extension uses `/v1/`, logs users in through ChurchTools OAuth and never sends a
   ChurchTools login token to the backend. It understands every problem type of backend spec 4.9.
2. **Native look and clear guidance:** it looks like part of ChurchTools (host tokens, Lato, dark mode for free), and
   each page says in one or two sentences what it's for. It reuses ideas of churchtools-infoscreen, not its size.
3. **Phones:** every page works at 375 px width without horizontal scrolling, with 44 px touch targets.
4. **Clean architecture:** organized by domain, thin views, logic in pure modules with tests, one API layer per
   system, no Vuetify.
5. **Finer rights:** nobody can see who's an admin unless ChurchTools lets them see the admin group; changing the
   password policy doesn't require the same right as deciding who's an admin.
6. **Languages:** German and English, chosen by the browser.
7. **Tested like the backend:** unit and app tests in CI, contract tests against a real ChurchTools instance and the
   real backend that keep the fakes honest.
8. **Reusable:** the design system (`ct-extension-utils`) serves other extensions
   (first: the ct-radius guest management).

## 2. Decisions

| # | Decision | Why |
| --- | --- | --- |
| E1 | **Own design system instead of Vuetify** (`src/ui/`, a small `theme.css` plus about 12 components, icons from `@mdi/js`). | Native look, no collisions with ChurchTools' Tailwind, small bundle, no third-party churn across several extensions. Restyling Vuetify would mean maintaining overrides against its internals. |
| E2 | **`src/ui/` is a strict boundary** and moves to `ct-extension-utils` once a second extension (ct-radius) uses it. It lives in `ct-extension-utils` (prefix `ceu`), see [`docs/architecture.md`](../architecture.md), "Shared libraries by Git tag". | The library's API is shaped by two real users instead of guesses; no `subtree push` for every change while it's young. |
| E3 | **Frame by role:** normal users get one centered card without navigation; admins get a sidebar (a menu button on phones). | Most people only ever see their own password. |
| E4 | **Category `access`** holds the role groups (`groups`) and `machineClients`; `settings` keeps only the policy, `backendUrl` and `texts`. | Users must read `settings`, but not who's an admin; changing the policy doesn't imply controlling access. |
| E5 | **Admin role from a ChurchTools group** (`groups.admins`), checked by the backend at login; replaces `adminUsers` completely. | Membership is managed in ChurchTools, visible only as ChurchTools allows. Answers backend Q22 (backend decision D9). |
| E6 | **No `setupCompleted` category.** "Set up" means: valid `settings` with `backendUrl`, which the wizard writes last. Admins see the real health from `/v1/test`. | A flag can claim what it doesn't check; one category fewer to grant. |
| E7 | **OAuth callback route** `/ccm/ctpassstore/auth/callback` is the only registered redirect URI; it forwards to the page remembered with `state`. | Login logic and app pages stay apart; one fixed URI instead of one per page. |
| E8 | **Backend token in `sessionStorage`** (15 minutes, gone with the tab). Besides the login keys, `sessionStorage` holds only vue-router's scroll positions (`vue-router:scroll`: route paths and offsets, no secrets; threat model #77). A router `scrollBehavior` would make vue-router persist route paths including queries (such as the OAuth callback's `code` and `state`), so adding one means looking at #77 again. | No redirect on every reload. A script on the ChurchTools page could read it, but it could already act through the ChurchTools session. |
| E9 | **Users can't delete their own password in the UI.** The backend still allows it (spec 4.3 matrix unchanged). | The damage is limited to the user's own entry; not worth a backend change. |
| E10 | **`vue-i18n`, language from the browser** (`navigator.languages`, fallback English). German and English, informal "du". | A standard library that grows with more languages. |
| E11 | **Migration runs inside the extension,** one folder per migration, named by the version it starts from (`src/migrations/v0.0.0/` for the old installation), built with the setup wizard and deleted on its own (wizard spec 7). | Updating an extension keeps its data (`churchtools-platform.md` section 2), so data can be migrated in place, with the wizard's own rights code. |
| E12 | **No Pinia.** Local `ref`s and a few composables. | The app is small. |
| E13 | **Versioning:** backend and extension share `MAJOR.MINOR` ([`versioning.md`](versioning.md)). | Compatibility is visible in the version number and checked at release and at runtime. |
| E14 | **Rights model as one table** (section 16): each role maps to a ChurchTools group; the setup creates new groups or uses existing ones; the mapping can be changed later; a check compares the real rights with the table. | Least privilege that's verified, not just described; churches can reuse groups they already have. |
| E15 | **The settings editors (normally only the operator, wizard spec 3.1 rule 4) are trusted with `backendUrl`.** No prompt or display for normal users when it changes. | Whoever can change `backendUrl` can make users' browsers send their ChurchTools password (when `requirePasswordForPasswordChange` is on) and new secondary passwords to another server. Everyone with `edit custom data` on `settings` (with wizard spec W2 normally only the operator, a ChurchTools super admin), everyone who can grant that right, and everyone who controls the membership of a group holding it must therefore be as trustworthy as ChurchTools administrators. |

## 3. Roles and app states

### 3.1 Roles

**Defined in [`wizard-spec.md`](wizard-spec.md) section 3.1:** the roles are user, admin,
settings editor and **operator** (a ChurchTools super admin with the module's `view` and `create custom category`,
wizard spec W3). Admins see every settings page read-only (4.4)
and write no category (W2); „Sicherung“ and „Einrichtung“ are shown to operators only (3.1 rule 3 there). Which
ChurchTools rights each group gets, and why, is section 16 with wizard spec 3.2.

### 3.2 App states

The app computes one state at startup (`src/app/`), in this order. The first match wins.

| # | Condition | State | Shown |
| --- | --- | --- | --- |
| 1 | Still loading | `loading` | Frame with a muted „Lade …“ line |
| 2 | `whoami` is anonymous, or the extension's `view` permission is missing | `no-access` | „Du hast keinen Zugriff auf diese Erweiterung. Wende dich an die Verantwortlichen in deiner Gemeinde.“ |
| 3 | Data of an outdated installation (6.3) | `outdated-installation` | Operators: the migration wizard (wizard spec part B). Others: the waiting text (3.3). Without the migration's folder (wizard spec 7), everyone: „Diese Installation stammt von einer älteren CtPassStore-Version. Installiere zuerst die letzte Version mit Datenumstellung (0.x) und stelle die Daten damit um.“ |
| 4 | Stored data has a newer `schema` than the code (a single value; a newer value among several is row 4a) | `update-needed` | „Bitte aktualisiere die Erweiterung.“ (admins: with the versions) |
| 4a | `settings`, or `access` if the person can read it, holds more than one value (6.2), also when one of them has a newer `schema` (it can't be kept) | `backend-error` | Users: as row 7. Settings editors and admins (below): „In ChurchTools sind mehrere Werte für „{Kategorien}“ gespeichert. Die Erweiterung verwendet keinen davon, bis unter „Einstellungen“ ausgewählt ist, welcher bleibt.“ with a link to „Einstellungen“. No login, nothing is sent to any backend address. |
| 5 | `settings` missing, invalid, or without `backendUrl` or `oauthClientId` | `setup-needed` | Operators: the setup wizard (wizard spec 5, on every path). Others: the waiting text. |
| 6 | Backend login fails with `no-service-access` | `no-access` | As in row 2 |
| 7 | Backend unreachable, or login fails otherwise | `backend-error` | Users: „Der Dienst ist gerade nicht erreichbar. Versuch es später noch einmal.“ Settings editors and admins (below): the problem text plus a link to „Backend & Status“. |
| 8 | Backend `MAJOR.MINOR` differs from the extension's | `version-mismatch` | As in `versioning.md` section 3 |
| 9 | Login answer `admin: false` | `user` | The password card |
| 10 | Login answer `admin: true` | `admin` | The admin frame |

In row 4 („admins: with the versions“) the versions go to settings editors and operators: the app doesn't
log in to the backend in that state, so there is no `admin` answer to go by.

In `backend-error` there is no `admin` answer either. There, whoever has `view custom data` on `access` counts as an
admin for what is shown: the admin group has that right (16.2 A2), the users group doesn't. Once the login works, only
its answer counts.

### 3.3 Waiting text

Shown to people who aren't operators while setup or migration is needed: „Die Erweiterung wird gerade
eingerichtet. Wende dich bei Fragen an die Verantwortlichen in deiner Gemeinde.“

## 4. Pages, routes and flows

### 4.1 Routes

All routes live under `/ccm/ctpassstore/` (Vite `base` and `createWebHistory(import.meta.env.BASE_URL)`). There are
no route guards; each view checks the app state and the rights it needs. In addition, each route names the role in
the „Who“ column (`meta.requires`: admins, or admins and settings editors), and the app draws the missing-rights banner
instead of the page for anyone else (display only, like everything role-derived).

| Path | Page | Who |
| --- | --- | --- |
| `/` | Mein Passwort | everyone with access |
| `/manage`, `/manage/:personId` | Passwörter verwalten; the person stays selected on reload | admins |
| `/settings` | Settings overview | admins, settings editors |
| `/settings/rules` | Passwortregeln | admins, settings editors |
| `/settings/texts` | Texte | admins, settings editors |
| `/settings/access` | Zugriff | admins, settings editors |
| `/settings/access/clients/new`, `/settings/access/clients/:id` | Add or edit a machine client | settings editors of `access` |
| `/settings/backend` | Backend & Status | admins, settings editors |
| `/settings/backup`, `/settings/setup` | Defined by the wizard spec (`/settings/setup`: setup, or reconnect once set up) | operators |
| `/about` | Über | everyone with access (users reach it through a small link in the card's footer) |
| `/auth/callback` | OAuth callback, no visible page (7.1) | – |
| anything else | „Seite nicht gefunden“ with a link back to `/` | – |

A view opened without the right shows a banner naming what's missing, never an empty page or a raw `403`.

### 4.2 Mein Passwort

The card's header shows the **title** and **explanation** from the settings texts (section 10.3) with a key icon.

**State 1, overview:**
- A pill: „✓ Passwort ist gesetzt“ (`GET /v1/entries/{own}` → `200`) or „Noch kein Passwort“ (`404 entry-not-found`).
  Any other answer is an error (section 8), never "no password".
- If set: „Aus Sicherheitsgründen können wir es dir nicht anzeigen. Wenn du es vergessen hast, setz einfach ein
  neues.“
- Button „Neues Passwort festlegen“ (or „Passwort festlegen“ without an entry).
- If an entry exists, a hint below the button: „Dein bisheriges Passwort funktioniert danach nicht mehr.“ No confirm
  dialog for one's own password.
- No delete button (E9).

**The button's target:**
- `allowCustomPassword` is `false` **and** `requirePasswordForPasswordChange` is `false`: the button sends
  `PUT /v1/entries/{own}` with an empty body right away and goes to **state 3**.
- Otherwise: **state 2**.

**State 2, set a new one:**
- `ChoiceCard`s: „Zufällig erzeugen“ (default, „Empfohlen. Wir zeigen es dir einmal an.“) and „Selbst wählen“. The
  second appears **only** if `allowCustomPassword` is `true`; without it there's no choice, only the generate path.
- „Selbst wählen“ shows a `SecretField` (eye on the right edge) and the rule list below it, ticked off live
  (`aria-live="polite"`). Nothing is trimmed or normalized: a space or newline pasted with the password (from a
  password manager or a mail) counts as a forbidden character. The rules mirror backend spec 5.1:
  1. at least `passwordLength` characters (the list also says: at most 128)
  2. at least one letter
  3. at least one digit
  4. at least one special character of `! @ $ % & * - _ + = ? .` (listed)
  5. no other characters (no umlauts, no spaces)
- If `requirePasswordForPasswordChange` is `true`: a field „Dein ChurchTools-Passwort (zur Bestätigung)“ with an eye.
- Buttons: „Passwort erzeugen“ or „Passwort speichern“, and „Abbrechen“.
- The submit button stays disabled until the input is complete; a hint says why.

**State 3, result:**
- Generated (`200`): pill „✓ Gespeichert“, the password in a monospace `SecretField` with a **copy icon inside the
  field** on the right (after a click: „✓ Kopiert“ for 2 seconds), a warning banner „Du siehst es nur jetzt. Notier es
  dir oder speicher es in deinem Passwort-Manager.“, and „Fertig“, which returns to state 1 and drops the plaintext from
  memory.
- Chosen (`204`): „✓ Gespeichert“ inline (`role="status"`), back to state 1.

**Problems:** specific texts at the field or above the button (section 8). If renewing the session needs a popup and
it's blocked, a banner „Deine Sitzung ist abgelaufen. Sitzung erneuern“ appears; everything typed stays. If the request
may have reached the backend but its answer was lost (network error, timeout, an answer that isn't Problem Details), the
outcome is unknown: the page says „Es ist unklar, ob das neue Passwort gespeichert wurde. Leg sicherheitshalber noch
eins fest.“ and reads the status again, so nobody believes the old password still works when a new one may be stored.

### 4.3 Passwörter verwalten (admins)

- Header: „Passwörter verwalten“, „Setz oder lösch das Passwort einer anderen Person, z. B. wenn sie ihres vergessen
  hat.“
- A `PersonPicker` that searches the **members of the users group** (16.1), loaded through the admin's ChurchTools
  session with „view group“ on that group (16.2 A5). Only they can have a password, and admins don't need to see any
  other person. Without the right, a banner names it. A person outside the users group who still has an entry isn't
  found here; the cleanup and the rights check deal with that case.
- The selected person shows avatar, name and status pill (as in 4.2) and the buttons „Neues Passwort“ and „Löschen“.
  The avatar shows initials only, no ChurchTools image, to avoid extra requests.
  Under every name (search list, card, both dialogs) the ChurchTools person ID is shown small, italic and muted
  („ID 123“), so two people with the same name can be told apart. The search also finds a person by ID: each word of
  the query must match: a word matches a name part it starts, and a word of digits also matches the ID exactly or as
  a prefix; so „Anna 12“ finds an Anna whose ID starts with 12.
- „Neues Passwort“ runs the flow of 4.2 (states 2 and 3, or the direct path) for that person, with two differences:
  - A **warning banner** above the flow: „Du legst gerade das Passwort für **{Name}** fest.“
  - A **confirm dialog** before sending, if the person has a password: „Das bisherige Passwort von {Name} funktioniert
    danach nicht mehr. Fortfahren?“
  - The ChurchTools password asked for is the **admin's own** (backend spec 4.6).
- „Löschen“: confirm dialog (danger variant, focus on „Abbrechen“) naming the person, then `DELETE /v1/entries/{id}`
  with the admin's ChurchTools password if required. The password field is part of the dialog in that case. A missing
  or wrong ChurchTools password is shown above the buttons, since the dialog with the field has closed by then.
- An admin selecting themselves gets the normal flow of 4.2.

### 4.4 Settings overview

`LinkCard`s with icon, title, one sentence, status pill and chevron:

| Card | Sentence | Pill |
| --- | --- | --- |
| Passwortregeln | Länge, eigene Passwörter, Bestätigung | – |
| Texte | Titel und Erklärung pro Sprache | – |
| Zugriff | Admin-Gruppe und Maschinen-Clients | number of clients |
| Backend & Status | Adresse und Selbsttest | ✓ or „⚠ n Probleme“ from `GET /v1/test` |
| Sicherung | Daten sichern und wiederherstellen | wizard spec |
| Einrichtung | Einrichten oder das Backend neu verbinden | wizard spec |

Cards the person can't use are shown disabled with the missing right, not hidden, except Sicherung and Einrichtung
(wizard spec 3.1 rule 3): both are shown to operators only. Sub-pages have a „‹ Einstellungen“ back link.

**Read-only:** admins without `edit custom data` on the category see the pages with the stored values, but every field is
disabled, and there is no Save, Discard, repair or choice between several values (6.2). On „Passwortregeln“, „Texte“ and
„Backend & Status“ a line says so and names the missing right. The client form, Sicherung and Einrichtung have no
read-only view.

**Saving on every settings page:** Save and Discard are disabled until something changes; success shows as inline
„Gespeichert“ (`role="status"`). A save compares `revision` (6.1) and reports a conflict instead of overwriting:
„{Name} hat die Einstellungen inzwischen geändert. Lade neu, um die Änderungen zu sehen.“ (or without a name if
unknown). Leaving a page with unsaved changes asks first.

**Stored problems:** parts a read dropped (e.g. invalid `texts`, dropped as a whole) are listed before any save, since a
save removes them. `settings` that are invalid at startup are `setup-needed` (3.2) and no settings page shows; the
repair below covers a value that became invalid during a visit. It's explicit, on „Passwortregeln“: valid fields are
kept, broken rules get a safe value (confirmation on, custom passwords off, length 16, or 64 for a stored length above
64), and the save uses the stored `revision`. No repair is offered there if `backendUrl` or `oauthClientId` is invalid
(the rules and texts pages never write these two fields, E15) or if the value has no `schema` 2 with a usable
`revision` (a safe integer from 0 to 2⁵³ − 2; a stored revision outside that range refuses every save).

### 4.5 Passwortregeln

- Toggle „ChurchTools-Passwort zur Bestätigung verlangen“ (`requirePasswordForPasswordChange`).
- Toggle „Eigene Passwörter erlauben“ (`allowCustomPassword`), with the help text that otherwise passwords are only
  generated.
- Number „Passwortlänge“ (`passwordLength`), 12–64, with the help text: generated passwords have exactly this length,
  chosen ones at least this length.

### 4.6 Texte

One block per supported language (`de`, `en`), each with „Titel“ (at most 60 characters) and „Erklärung“ (one or two
sentences, at most 300 characters). An empty field means the default text, shown below the field; a field holding only
spaces and invisible format characters counts as empty. Bidi control characters (U+202A–U+202E, U+2066–U+2069) are
refused at the field and by the store (stored texts with them are dropped on reading like other invalid texts). Defaults:

| | Title | Explanation |
| --- | --- | --- |
| de | Mein Zweitpasswort | Ein eigenes Passwort für angebundene Dienste wie das WLAN. Es ist unabhängig von deinem ChurchTools-Passwort. |
| en | My secondary password | A separate password for connected services such as Wi-Fi. It’s independent of your ChurchTools password. |

### 4.7 Zugriff

- A warning banner: „Wer hier etwas ändern kann, hat Zugriff auf alle Passwörter. Halt diesen Kreis sehr klein.“
  The same holds for the admin group: whoever controls its membership is admin (16.1). With the rights check (16.4),
  the status dot of „Admins“ also shows the findings of rule 6.
- **Groups:** for the roles „Nutzer“ (users) and „Admins“, the mapped ChurchTools group with name, member count, a
  status dot from the rights check (16.4; for operators only, since only they may read the rights it needs),
  „Mitglieder verwaltest du in ChurchTools“ and a link „In ChurchTools öffnen ↗“. „Gruppe ändern“ (operators only)
  starts the change flow of 16.5. A missing or deleted group is shown as an error with the fix. There is no service
  group (wizard spec W5). A group change that isn't finished (16.5) is shown above the groups to everyone who sees the
  page; operators finish it there.
- **Machine clients:** every stored entry the backend enables, with name (isolated, `<bdi>`), `id`, permissions
  („darf lesen“), number of keys, a fingerprint per key, `createdAt` (and who created it), and „Bearbeiten“ /
  „Entfernen“. A green „+ Client hinzufügen“ button.
- **Key fingerprint:** the first 16 characters (96 bits) of base64url(SHA-256(the 32 key bytes)), the same whichever
  encoding was pasted. An admin compares it with the service's key, e.g. for a key in base64url:
  `printf %s '<key>' | tr '_-' '/+' | base64 -d | openssl dgst -sha256 -binary | base64 | tr '+/' '-_' | cut -c1-16`
  (add the `=` padding first if `base64 -d` asks for it). Look-alike entries (same name, different key) are told
  apart by it.
- **Falsch konfiguriert:** every stored entry the backend disables (backend spec 3.2: e.g. without `name` or
  `createdAt`, a duplicate `id`, a shared key) is listed with its position, its raw `id` (plain text, isolated, cut
  to 40 characters), its name (isolated, cut to 60), permission, `createdAt` (as is if it is a real date, otherwise
  isolated and cut to 60), `createdBy` and key fingerprints as far as present, and the reasons in words, each with
  „Entfernen“ (danger confirm). Names and ids in the dialog's list of entries a removal turns on are cut to 40.
- **Removing** (any entry): the store removes exactly that entry and changes nothing else in `access` (only
  `machineClients` and `revision`; no schema repair). It compares the read's `revision`, the entry's index, its raw
  `id` and the entry itself, and refuses if any of them no longer matches. Before confirming, the dialog names every
  entry the removal would turn on (removing one of two entries with the same `id`, or one of two clients sharing a
  key, enables the other one: name, `id`, permission and fingerprints) and, for a duplicate `id`, suggests removing all
  entries with it.
- **`access` invalid here** (e.g. `groups.admins` broken) while `machineClients` is a list: the backend reads only
  `groups.admins` and `machineClients`, so it may still enable clients. The page lists the active clients (read-only,
  no „Bearbeiten“) and the broken entries, and removing works as above. As on save, a stored `revision` that is no
  integer counts as 0; an integer out of range refuses the removal (nothing can be removed here then). Groups and
  „+ Client hinzufügen“ need a valid value.
- The page and the client form need `edit custom data` on `access`; without it they name the right and read nothing.
- **Client form** (`/settings/access/clients/new` and `/:id`):
  - Name; ID proposed from the name (`^[a-z0-9-]{3,40}$`, unique, fixed after creation). A new or changed name with
    bidi control characters (U+202A–U+202E, U+2066–U+2069) is refused at the field and by the store on save; a stored
    name with them is still read (parity with the backend) and kept unchanged when other things are saved.
  - Public keys: one or more, each pasted as base64 or base64url and checked on the spot (decodes to 32 bytes; not a
    key another client uses, including stored entries the backend disables; backend spec 3.2).
  - The form opens afresh for each client path, asking first if there are unsaved changes.
  - Permission „Passwörter lesen“ (`entries:read`), off for a new client until turned on.
  - A new client gets `createdAt` as the admin's **local** calendar date (`YYYY-MM-DD`; the backend only checks that
    it is a real date) and `createdBy` = the logged-in ChurchTools person (`whoami`). Both are notes only: the client
    stays valid when that person leaves the church or the admin group. „Zugriff“ says so, and clients nobody needs
    any more are removed there. A creator ChurchTools no longer shows is listed by ID. `createdBy` is personal data
    (a person ID kept as long as the client exists; readable by everyone who can read `access`, 6.1); removing the
    client removes it.
- „Entfernen“: confirm dialog with „Wirkt innerhalb von 5 Minuten.“
- The page validates with the same rules as backend spec 3.2, so the backend never disables a client the extension
  saved.

### 4.8 Backend & Status

- Field „Backend-Adresse“ (`backendUrl`): `https://`, no query, fragment or credentials; a trailing slash is removed.
  Changing it shows a warning that machine clients sign tokens for this address (backend spec 4.4a).
  Whoever can change this address can make users' browsers send their ChurchTools password (when
  `requirePasswordForPasswordChange` is on) and new secondary passwords to another server. That is everyone with
  `edit custom data` on the `settings` category (normally only the operator, 16.2), everyone
  who can grant that right, and everyone who can change the members of a group holding it; all of them must therefore
  be as trustworthy as ChurchTools administrators (E15). As soon as the field
  differs from the stored address, the page warns about this, and saving asks in a danger dialog naming the old and the
  new address. The save writes only `backendUrl` into the value as read (revision-guarded). The app keeps using the
  address it started with; the new one takes effect with the next page load (everyone then logs in to the new backend),
  which the page says after saving, with a reload button. The field's rules are the store's (and the backend's
  `parse_url` check): also no empty credentials (`https://:@host`), no missing host, no whitespace, control characters
  or backslashes. A new or changed address must not contain invisible format characters (`\p{Cf}`: zero-width spaces,
  soft hyphens, bidi controls); a stored one is still read and kept, as the backend reads it. A stored trailing slash
  is no change. A new or changed address must also name the host as the browser connects to it: only ASCII, no `%` in
  the host part, and the host as written equals `new URL(…).host` (case aside), so an IDN is entered in its `xn--` form
  and `%2e` or numeric tricks are refused. A stored address whose host the browser rewrites is still read (the backend
  keeps the written host); the page then shows the real host next to it (the tested line and the dialog's „Bisher“).
  Addresses are shown isolated (`<bdi>`). A typed address is never contacted, not even without a token: there is no reachability check before
  saving; the self-test after the reload is that check.
- „Selbsttest“ (admins only, as the backend requires; settings editors who aren't admins see a note): the checks of
  `GET /v1/test` as a list with colored dots and messages (plain text); it runs once when the page opens, and a button
  runs it again. The write test (`?write=1`) is a separate button with a short explanation and never runs on its own.
  The write test is offered only to people who may edit `settings`.
  Both go to the address the app runs with. A read-only run also updates the overview's pill.
- Shows the backend version.
- After a failed backend login there is no token for a self-test and no version to show. The page then says so, says why
  the login failed, and offers „Erneut anmelden“. With several stored values (3.2 row 4a) it says that the self-test
  waits until one is chosen.
- After a failed login or self-test (a failed check or a run that fails) the operator also gets „Backend neu verbinden“,
  a link to the reconnect (wizard spec 6), with a line that says when it helps: the service user or the OAuth client is
  gone, or their credentials are no longer valid; for an unexplained failure it says to rule out a takeover of the
  server first. Nobody else can reconnect, so nobody else sees it.
- **Rights:** changing the address needs `edit custom data` on `settings` (E15), for admins too; without it admins see
  the page read-only (4.4). For anyone else the page names the missing right and reads nothing, and the overview shows
  its card disabled. The self-test needs the admin role (the backend answers it only for admins).

### 4.9 Über

- What the extension does, in two sentences.
- Extension version and, after login, backend version.
- Link „Anleitung für diese Version“ to the user guide on GitHub at the tag `extension-vX.Y.Z` (development builds:
  `main`).
- Link „Neuigkeiten“ to the release notes of that tag.
- „© 2025 Lukas Block · MIT-Lizenz“, linked to `LICENSE` at that tag; a link to the bundled license file of the
  third-party libraries.

## 5. Architecture

### 5.1 Folders

```
extension/src/
  i18n/        vue-i18n setup, de.ts, en.ts, language detection, custom texts
  store/       repositories (repository.ts, new-value.ts)
  model/       valibot schemas, layout detection (6.3)
  backend/     auth.ts (OAuth, PKCE, popup, token), api.ts (entries, test), problems.ts
  password/    rules.ts (mirror of backend spec 5.1), flow.ts (states of 4.2)
  admin/       manage, settings pages logic, machine-clients.ts
  app/         app state (3.2), useSession, role, version check
  views/       route pages only
  setup/       setup wizard and reconnect, provisioning, rights table and check (wizard spec part A)
  wizard/      steps shared by setup and migration (wizard spec 10)
  migrations/  one folder per migration; v0.0.0/: the migration from the old installation (wizard spec part B), with
               its texts, demo scenario and tests; this spec: only the entry point and the hooks (12)
  dev/         demo mode: FakeBackend for the dev server
```

The design system (`ui/` below) comes from `ct-extension-utils`, and the ChurchTools layer
(`ct/` below), the KV store (`kv.ts`, `churchtools-kv.ts`, `memory-kv.ts`) and the fake ChurchTools come from `ct-utils`.
The folders above are the app's own.

1. **Views are thin:** they wire composables and components. Logic lives in `.ts` modules with a `*.test.ts` next to
   each.
2. **`ui/` imports nothing outside `ui/`** (a test checks it, 13.4). It has no texts of its own: labels come in as
   props, so it needs no i18n.
3. **One layer per system:** only `ct/` talks to ChurchTools, only `backend/` to the backend, only `store/` to the KV
   store. Everything else gets them injected, so tests can replace them.
4. **`main.ts`:** configure the ChurchTools client, then `createApp(App).use(i18n).use(router).mount('#app')`. No
   async bootstrap; the app state loads inside the frame.
5. **`App.vue`:** the frame chosen by role plus one global `ConfirmDialog`.
6. **State:** local `ref`s and the composables `useSession` (token, role, versions), `useAppState`, `useConfirm`. No
   Pinia (E12).

### 5.2 What the extension doesn't contain

- Vuetify, `vite-plugin-vuetify`, `@fontsource/roboto`, `@mdi/font`, `angular-route`.
- Copies of the shared libraries (`ct-utils`, `ct-extension-utils`): they come in by Git tag (`docs/architecture.md`).
- Generated ChurchTools types: `ct/types.ts` declares only the fields we read.
- A `setupCompleted` category (E6): `setup-needed` shows operators the setup wizard; `outdated-installation` shows
  operators the migration wizard and everyone else the waiting text, or everyone the fixed notice once the
  migration's folder is deleted (3.2 row 3).
- `VITE_BASE_URL`, `VITE_USERNAME`, `VITE_PASSWORD` (13.6).

## 6. Data model

### 6.1 KV categories (the layout of v0.1.0)

| Category | Value (one per category, except `passwordStore`) | Read by | Written by |
| --- | --- | --- | --- |
| `settings` | `{ schema, revision, requirePasswordForPasswordChange, allowCustomPassword, passwordLength, backendUrl, oauthClientId, texts }` | users, admin group, service user, operator | operator (settings editors) |
| `access` | `{ schema, revision, groups, serviceUser, pendingGroupChange, machineClients }` | admin group, service user, operator | operator |
| `encryptionSettings` | `{ publicKey }` (unchanged) | service user, operator | setup wizard (operator) |
| `passwordStore` | `{ personId, secondaryPwd }` per person (unchanged, so ct-radius isn't affected) | service user | service user |

- `schema`: `2`, the schema version of the layout of v0.1.0. `revision`: an integer raised on every save (4.4).
- `oauthClientId`: the client ID of the backend's OAuth application, written by the setup wizard. It isn't secret; the
  extension needs it for `/oauth/authorize` (7.1). Without it, the state is `setup-needed`.
- `texts`: `{ "de"?: { "title"?: string, "intro"?: string }, "en"?: {…} }`; title ≤ 60, intro ≤ 300 characters.
- `machineClients`: as backend spec 3.2 (`id`, `name`, `publicKeys`, `permissions`, `createdAt`). The extension also
  writes `createdBy` (the ChurchTools person ID of whoever added the client, 4.7; personal data, kept while the
  client exists); the backend ignores it, and an invalid `createdBy` never disables a client (shared fixture).
- `groups`: `{ "users": {…}, "admins": {…} }`, each `{ "groupId": <positive integer>, "createdBySetup": <boolean> }`.
  `createdBySetup` decides what may be deleted later (16.5): the extension never deletes a group it didn't create.
- `serviceUser`: `{ "personId": <positive integer>, "createdBySetup": <boolean> }`, the person the backend logs in as
  (wizard spec 3.3, W5); written by the setup right after it creates the person. No `groups.service`.
- `pendingGroupChange` (only while a group change isn't finished, 16.5): `{ "role": "users" | "admins", "oldGroupId":
  <positive integer>, "deleteOld": <boolean> }`. Written together with the new group, removed when the old one has lost
  its rights and, if chosen, is deleted. The backend ignores it.
- None of our fields is named like the KV metadata (`id`, `dataCategoryId`; `churchtools-platform.md` section 5). Inside
  `machineClients` the `id` is nested, so it doesn't clash.

### 6.2 Reading and writing

- **valibot** schemas in `model/`. Reads are tolerant: unknown fields are ignored and kept on the next write. Writes
  are strict: the value is validated and checked against the 10,000-character limit **before** it's written.
- A `schema` greater than 2 → `update-needed` (3.2.4), never a misread.
- **Duplicates** (several values in `settings` or `access`) are never used, as the backend refuses them (it requires
  exactly one value): no value wins by its value ID. At startup that is row 4a of 3.2 (no backend login, nothing sent
  to any backend address). The read lists every value, oldest (lowest value ID) first, each read on its own, with its
  stored text: the newest value is the one most likely planted, so it is never shown first, and it is labelled
  „zuletzt angelegt“.
  - Every settings page of that category (Passwortregeln, Texte, Backend & Status for `settings`; Zugriff and the client
    form for `access`) shows the values instead of its form (admins without the edit right are only told that there are
    several): value ID, revision, state (valid, invalid with the number
    of problems, newer version), and the fields that decide where passwords go and who may read them, marked where
    they differ between the values (compared on the full stored values, not the cut text): for `settings` the backend
    address with, for every address, the host the browser connects to (4.8; marked as the real host when the browser
    rewrites the written one), shown in full up to 253 characters, longer ones cut from the left so the ending (the
    real domain) stays visible even when the address itself is cut, and a note on invisible characters, the OAuth client ID, the rules (yes/no
    for booleans) and whether custom texts exist; for `access` the three group IDs and every machine client the backend
    would enable with that value (name, `id`, permission, key fingerprints, 4.7; the set is marked when it differs,
    compared in full and in any order) plus the number of disabled entries. The names of other stored fields are
    listed. Everything is plain text, cut (120 characters; client names and ids 40) and isolated (`<bdi>`). A warning
    says that a value nobody created may have been planted. The overview names the categories, with a link to
    Passwortregeln or Zugriff.
  - „Diesen Wert behalten“ is not offered for a value that is no JSON object, has a newer schema or an integer revision
    out of range, nor for `settings` whose `backendUrl` a save would refuse as new (invisible characters or a host the
    browser rewrites, 4.8; the page says why): keeping it would make an address active nobody could type. It asks in a
    danger dialog naming the values to be deleted and, where the values differ, what the kept one makes active: its
    backend address with its host and the other differing fields (`settings`), its differing group IDs and its enabled clients with
    fingerprints, or that it has none (`access`). When the newest value („zuletzt angelegt“) is the only one that can
    be kept, its card and the dialog say so: if nobody recognises it, it shouldn't be kept but deleted in ChurchTools
    (`delete custom data` on the category) and the earlier value repaired. When no value can be kept, the page says
    so: the wrong values have to be deleted, or one repaired, in ChurchTools (`delete custom data` and
    `edit custom data` on the category); the page then shows the remaining value. The store then compares the stored values
    with the ones shown (the same value IDs, each with exactly the same text) and refuses with a conflict, deleting
    nothing, if anything differs (a value appeared, disappeared or changed). Otherwise it writes the kept value as
    stored, with only its `revision` raised above the revision of every value that could be kept (so a page that read
    any of them before gets a conflict instead of overwriting it; values that can't be kept don't count, a page can't
    save over them; if that raise would leave the safe range, the store refuses and names the value), then deletes the others (value first: an interruption leaves
    duplicates, never a lost value). Deleting needs `delete custom data` on the category.
  - Every save and every removal of machine clients is refused as a conflict while a category holds several values: a
    save never deletes a value nobody has seen. Reloading the page shows the values to choose from.
  - After resolving a duplicate found at startup, or keeping a `settings` value whose address isn't the one the app
    runs with, the page says that only a page load makes the extension use the kept value (the app keeps its startup
    state and address, 4.8). If the delete fails after the kept value was written, the error shows and the values stay
    (still not used); the list read before is then stale, and reloading shows the current values.

### 6.3 Detecting an outdated installation

`isOutdatedLayout()` (a pure function in `src/model/layout.ts`, used by the app state, the backup's `layout` and the
migration, so all three agree) is true if any of these holds:
- a category `setupCompleted` exists;
- the newest `settings` value (highest value ID) is an object that holds `adminUsers` or `readAccessUsers`, **with or
  without** a `schema` key (a value with `schema: 2` that still carries one of the old person lists belongs to an
  outdated installation: it needs the backup and the conversion of the migration).

A value counts as the layout of v0.1.0 (`isCurrentLayoutSettings`) only with a numeric `schema` and neither old list.
Both functions and `RETIRED_KEYS` (the old fields `adminUsers`, `readAccessUsers` and `machineClients` of `settings`,
left out of every read and removed on every save) belong to the core, not to a migration's folder: they guard
against old data also once the folder is deleted.

## 7. Login and backend communication

### 7.1 OAuth

1. **Startup** (no valid token in `sessionStorage`): generate `state` and a PKCE verifier (S256), store both together
   with the current path in `sessionStorage`, and redirect the page to
   `https://<instance>/oauth/authorize` (`client_id`, `redirect_uri` = `…/ccm/ctpassstore/auth/callback`,
   `response_type=code`, `scope=api`, `state`, `code_challenge`). The client ID is `settings.oauthClientId` (6.1).
2. **`/auth/callback` as a full page:** check `state`, send `POST /v1/auth/token` with code, verifier and redirect URI,
   store the token, remove `state` and verifier, and replace the URL with the remembered path.
3. **`/auth/callback` as a popup** (`window.opener` present): post `code` and `state` to the opener
   (`postMessage`, target origin = own origin) and close. The opener keeps `state` and verifier in memory, checks
   `event.origin` and `state`, and exchanges the code itself (`sessionStorage` isn't shared between the opener and the
   popup).
4. The login answer gives `accessToken`, `expiresIn`, `admin` and `version` (section 11).

### 7.2 Keeping the session alive

- **Before opening a form and right before sending it,** inside the click handler: if fewer than 2 minutes are left,
  renew through the popup.
- **On `401 token-expired`:** renew through the popup and resend the same request once (safe: backend spec 4.1, no side
  effects before authentication).
- **Popup blocked or closed:** banner „Sitzung erneuern“; everything typed stays in memory.
- No hidden iframe: ChurchTools very likely forbids framing, so a silent renewal in a frame would fail.
- `401 invalid-token` or `missing-token`: drop the token and start a full login (state 1 of 7.1) only if no form has
  unsaved input; otherwise the banner.
- Every renewal is a `POST /v1/auth/token` and counts against its per-address limit (backend spec 6.3: 30 per address
  and minute), which leaves room for a parish behind one address renewing at the same time.

### 7.3 Calls

- `backend/api.ts` has one function per endpoint: `getEntry`, `putEntry`, `deleteEntry`, `selfTest`, `login`.
- The base URL is `settings.backendUrl` without a trailing slash, plus `/v1`.
- Every non-2xx answer is parsed as Problem Details. A body that isn't `application/problem+json` becomes an
  `UnexpectedResponse` error with the status. A network or CORS failure becomes `BackendUnreachable`.
- Timeouts: 15 s per request (`AbortSignal.timeout`).

## 8. Errors and UX states

### 8.1 Rules

- **Loading:** a muted line („Lade …“) inside a frame that's already drawn. No spinners, no full-page loaders.
- **Empty states:** one muted sentence saying what to do next.
- **Errors:** specific red text with `role="alert"`, at the field it concerns (`aria-describedby`) or above the button.
  Never a blank page, never a raw status code alone.
- **Missing rights:** a warning banner naming them; disabled buttons have a hint why.

### 8.2 Backend problem types

`backend/problems.ts` maps each problem `type` slug (backend spec 4.9) to an error class and an i18n key. The
technical `detail` (English) is never shown to users; admins and settings editors can open it under „Details“.

| Slug(s) | Shown |
| --- | --- |
| `entry-not-found` | Not an error on `GET`: „Noch kein Passwort“ |
| `primary-password-required`, `invalid-primary-password` | At the ChurchTools password field: „Bitte gib dein ChurchTools-Passwort ein.“ / „Das ChurchTools-Passwort stimmt nicht.“ |
| `password-invalid` | The rules in `violations` turn red in the rule list |
| `custom-password-not-allowed` | „Eigene Passwörter sind gerade nicht erlaubt.“ and the settings are reloaded |
| `too-many-attempts`, `upstream-rate-limited` | „Zu viele Versuche. Versuch es in {n} Minuten noch einmal.“ (from `retryAfter`, rounded up, 1 to 60; for 1: „… in einer Minute …“) |
| `token-expired` | Handled by 7.2, not shown |
| `missing-token`, `invalid-token` | Handled by 7.2 |
| `no-service-access` | App state `no-access` |
| `forbidden` | „Dafür hast du keine Berechtigung.“ |
| `person-not-found` | „Diese Person gibt es in ChurchTools nicht mehr.“ (4.3) |
| `oauth-code-invalid` | The login is retried once, then „Die Anmeldung hat nicht geklappt. Lade die Seite neu.“ |
| `upstream-unavailable`, `upstream-invalid` | „ChurchTools antwortet gerade nicht. Versuch es gleich noch einmal.“ |
| `misconfigured`, `not-configured` | Users: „Der Dienst ist noch nicht richtig eingerichtet.“ Admins: plus „Details“ and a link to „Backend & Status“ |
| `internal-error` and any unknown slug | „Etwas ist schiefgelaufen ({status}).“ |
| all others (`invalid-id`, `invalid-body`, `not-found`, …) | Programming errors: „Etwas ist schiefgelaufen ({status}).“ and a console entry |

A test parses `backend/docs/problems.md` and fails if a documented slug has no mapping (13.4).

### 8.3 ChurchTools errors

- `403` or a `status: "fail"` answer: missing rights, named from the permission checks (`ct/`).
- `429`: „ChurchTools bremst gerade. Versuch es in {n} Minuten noch einmal.“ (`retryAfterMs`, at least 60 s; for 1: „… in einer
  Minute …“).
- An anonymous `whoami` (`id` −1 or 0) is `no-access`, not a crash.

## 9. Design system (`ct-extension-utils`)

The design system comes from the library `ct-extension-utils`. The rules below apply to it; its CSS prefix is `ceu` (`.ceu`, `ceu-*`, `--ceu-*`; read `cps` below as `ceu`). ct-pass-store's own view classes keep `cps-`.

### 9.1 Styling

- One stylesheet `ui/theme.css`. Everything is scoped under the root class `.cps`. Shared rules use `:where(…)`, so
  their specificity stays at one class and scoped component styles override them. No `@layer`, no `!important`.
- **Tokens** read ChurchTools host variables with the light value as fallback, as in infoscreen
  (`infoscreen.md` section 3): font, text, muted text, surface, panel, divider, accent, danger, create
  (green), warning, radius, base size. Dark mode follows ChurchTools' `.dark` automatically. Re-check infoscreen's
  current `theme.css` for token names before implementing.
- **Spacing** 4/8/12/16/24/32 px; **controls** 40 px high, 44 px on `(pointer: coarse)`.
- **Font:** the host's Lato; weights 400 and 700 only. No bundled UI font.
- **z-index:** menus 1000, dialog 1100 (above ChurchTools' top bar at 1040).
- **Buttons are classes:** `btn` plus `--primary`, `--create`, `--danger`, `--ghost`, `--icon`. Icon buttons have an
  `aria-label`.

### 9.2 Components

| Component | Purpose |
| --- | --- |
| `PageFrame` | The user card or the admin sidebar frame; sidebar becomes a menu button with the same links below 48rem |
| `PageHeader` | Pale icon square, title, one or two sentences, actions on the right |
| `Banner` | `info`, `warning`, `error`: 4 px left border, pale fill |
| `Pill` | Status labels |
| `LinkCard` | Icon, title, sentence, pill, chevron; `disabled` with a reason |
| `ChoiceCard` | Radio cards; the checked one is highlighted via `:has(> input:checked)` |
| `Field`, `Toggle` | Label wrapping the control, help and error text; `Toggle` has `role="switch"` |
| `SecretField` | Eye toggle and/or copy icon inside the field on the right; copy feedback for 2 s |
| `PersonPicker` | Search with debounce, keyboard-accessible listbox; the search function is injected |
| `ConfirmDialog`, `useConfirm` | Promise-based; danger variant focuses „Abbrechen“; optional extra field (4.3) |
| `Icon` | Inline SVG paths from `@mdi/js`, only the ones used |
| `StatusLine` | Loading, empty and error lines |

### 9.3 Phone (below 48rem)

- One column; the password card fills the width; 16 px side gutter.
- The admin navigation is a button at the top that names the current page and opens the links.
- Form buttons stretch to full width.
- Inputs use a 16 px font (prevents iOS zoom).
- No horizontal scrolling at 375 px.
- Touch targets are at least 44 px high on a coarse pointer. Links inside running text are exempt (WCAG 2.5.8 exempts
  inline targets) and keep the line height; a standalone link (alone in its paragraph, list item or footer) gets the
  class `ceu-link`, which makes it 44 px high.

### 9.4 Accessibility

- A global `:focus-visible` outline in the accent color.
- The dialog has `role="alertdialog"`, `aria-modal`, a focus trap; Esc cancels; focus returns where it was.
- Errors are tied to their field with `aria-describedby`; the rule list is `aria-live="polite"`.
- `prefers-reduced-motion` turns off transitions.
- Contrast at least WCAG AA, noted in the token comments. Exception: white text on the green „create“ buttons (3.2:1), so
  that they look the same in all our extensions.

## 10. Languages

### 10.1 Library and detection

- `vue-i18n` in Composition API mode (`legacy: false`). Messages are typed objects in `i18n/de.ts` and `i18n/en.ts`.
- The language is the first entry of `navigator.languages` whose primary subtag is supported (`de-AT` → `de`);
  otherwise `en`. No language switcher.
- Dates and numbers use the same locale (`Intl`).

### 10.2 Wording

- German: informal "du", calm, German quotes „…“. English: just as plain, contractions are fine.
- Each page header has one or two sentences saying what the page is for.
- Texts with parameters use named placeholders (`{name}`, `{n}`).

### 10.3 Custom texts

The title and explanation of „Mein Passwort“ come from `settings.texts[language]`; an empty or missing field falls back
to the default of section 4.6. They're plain text (escaped, never HTML).

## 11. Backend contract the extension relies on

All of it is in [`backend-spec.md`](backend-spec.md), the test catalog and the backend code. Section numbers refer
to `backend-spec.md`.

1. **Section 2, 3.2:** the category `access` holds `groups` (6.1; the backend reads only `groups.admins.groupId`) and
   `machineClients`. `settings` has no `adminUsers` or `machineClients`; it may contain `schema`, `revision`,
   `oauthClientId` and `texts`, which the backend ignores. A missing or invalid `groups.admins.groupId` means no
   admins (fail closed) and is reported by `/v1/test`; it never makes the backend unusable for users.
2. **Section 4.4, 5.5:** at login, with the user's ChurchTools OAuth token, the backend checks whether the person is an
   active member of `groups.admins.groupId`. The answer becomes the token claim `admin` (boolean, required). The login
   answer contains `"admin": true|false` and `"version": "x.y.z"`.
3. **Section 4.3:** the admin role comes from the token claim `admin`, not from the settings. Removing someone
   from the group takes effect when their token expires (15 minutes), like revoking `view`.
4. **Section 4.8:** `/v1/test` checks only that the service user can read `access` and that `groups.admins.groupId` is a
   positive integer (check "access"). Whether the group exists is checked by the extension's rights check (16.4, rule 5),
   so the service user gets no group right. There are no gone-admins checks (no `GoneAdmins`, no `AdminUsersCheck`, no
   gone admins in the cleanup report or the CLI exit code): membership lives in ChurchTools, and a deleted or
   archived person can't log in.
5. **Section 3.3:** the redirect URI is `https://<instance>/ccm/ctpassstore/auth/callback`. The backend checks
   `redirectUri` (scheme, host, port).
6. **Section 6.5:** versioning by [`versioning.md`](versioning.md); tags `backend-v*.*.*`.
7. **Section 7, 8:** Q22 is answered by decision D9: admin role from a ChurchTools group, checked at login.
8. The machine-client permission matrix and everything else of 4.3 follow the backend spec (E9).

## 12. Boundary to setup, migration, backup and restore

**Specified in [`wizard-spec.md`](wizard-spec.md)**; its parts A (setup and reconnect), B (migration) and C (backup and
restore) are built. This spec keeps only the interfaces:

1. The app states `setup-needed` and `outdated-installation` (3.2) and the waiting text (3.3). In
   `outdated-installation` the operator gets the migration wizard (`MigrationView`) on every path; everyone else the
   waiting text; once the migration's folder is deleted, everyone gets the fixed notice of 3.2 row 3. In `user` and
   `admin` the operator also gets a warning banner on every page when `settings` in the layout of v0.1.0 are stored
   but `access` is missing or names no admins group (one extra read, operators only).
2. `isOutdatedLayout()` and `isCurrentLayoutSettings()` (6.3) and the schemas of 6.1 are the shared definitions the
   wizards use.
3. `src/setup/` and `src/migrations/v0.0.0/` each have their own entry view. The pages both need (requirements,
   backend, categories, groups, service user, OAuth, connect, binding) are shared steps in `src/wizard/steps/`; they
   don't import `src/setup/pages/` or `SetupView.vue`, and the migration fills in its parts through their props and
   slots (wizard spec 10). `migrations/` doesn't import from `setup/`'s pages or flow, only from
   `src/setup/provision/` and `src/setup/{rights,check-rights,facts,plan,session,group-change}.ts` (guard test
   `src/guards/import-boundary.test.ts`). The key step (`KeyPage`) is a shared step in `src/wizard/steps/` too (the
   migration's step 4 uses it when the key is missing and no passwords are stored).
4. Routes `/settings/backup` and `/settings/setup` are reserved; `/settings/setup` is the wizard (setup, or reconnect
   once set up), `/settings/backup` is the backup and restore page (part C, operators, every app state).
5. Who may run them: operators (wizard spec 3.1, W3).
6. The setup creates or assigns the role groups and grants their rights **exactly as section 16 and wizard spec 3.2
   say**. The provisioning code (grant, revoke, create group) is in `src/setup/provision/` and `src/setup/rights.ts`;
   the rights check (16.4) and the group change (16.5) use the same code and appear on „Zugriff“.
7. The migration's hooks: only the hook files of wizard spec 7 import from `src/migrations/v0.0.0/`, and every line that
   exists only for the migration carries the comment `migration v0.0.0 hook` (guard test
   `src/guards/migration-hooks.test.ts`). Deleting the folder and those lines must leave a working app that passes
   `npm run check` (wizard spec 7).

## 13. Tests and quality

### 13.1 Layers

| Layer | Tool | Tests | Runs |
| --- | --- | --- | --- |
| **Unit** | Vitest, jsdom | Pure modules (`password/rules`, `password/flow`, `model/`, layout detection, `backend/problems`, language detection, machine-client validation) and single `ui/` components (`@vue/test-utils`) | CI, every push |
| **App** | Vitest, jsdom | The whole app mounted against `FakeChurchTools` and `FakeBackend`: every app state of 3.2, user and admin, every flow of section 4 (direct path, confirm dialogs, warning banner, re-login with retry, blocked popup, conflict on save), every problem type of 8.2 | CI, every push |
| **Contract** | Vitest, Node | Only what a fake can't prove: ChurchTools and the real backend behave as the fakes assume (13.2) | By hand, before each release |
| **Browser** | Playwright, Chromium and WebKit, demo mode | A few flows at desktop width and at 375 px: no horizontal scrolling, 44 px touch targets, 16 px inputs, focus and dialog behavior; also produces the user-guide screenshots | By hand (WebKit pending: not run yet, its system libraries were missing; `extension/docs/development.md`) |

Neither the unit nor the app layer needs network access.

### 13.2 Keeping the fakes honest

- The contract cases are written **once** and run against the real system (contract layer) and against the fake (unit
  layer), as in backend spec 6.6.
- **ChurchTools cases:** KV categories and values (create, read, update, delete; `400` for a missing module key),
  the shape of `permissions/global`, `whoami` (incl. anonymous), person search, group details and member count, group
  membership read with an OAuth token, and the acceptance of the callback URI (14.1).
- **Backend cases:** `POST /v1/auth/token` (answer shape incl. `admin` and `version`), `GET/PUT/DELETE /v1/entries`
  (`200`, `204`, `404 entry-not-found`, `password-invalid` with `violations`, `primary-password-required`,
  `invalid-primary-password`), `GET /v1/test` (shape), and the Problem Details shape and CORS headers of error answers.
- **The password rules** (`password/rules.ts`) run against a shared list of test passwords that the backend's
  `PasswordPolicy` tests also use (`shared/password-policy-cases.json`), so the mirror can't drift.
- Without its configuration (`CT_API_URL` and `CT_API_TOKEN` as in the backend's `phpunit.xml`, the backend's test-user
  fixtures; the backend itself runs as a local sandbox, see `extension/docs/development.md`), the contract layer aborts with a message
  naming what's missing; it's never reported as passed. Recorded responses come only from the test instance, are
  stripped of personal data and tokens, and are gitignored; tests that need them are skipped visibly.

### 13.3 Code quality

- TypeScript `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, `verbatimModuleSyntax`;
  `vue-tsc` for templates.
- ESLint with `eslint-plugin-vue` and `@vue/eslint-config-typescript`.

### 13.4 Guard tests

1. No hard-coded text in `.vue` templates (`no-bare-text`).
2. `de.ts` and `en.ts` have the same keys.
3. No class name in the app's views matches a Tailwind utility (`collapse`, `hidden`, `flex`, …); the check comes from
   `ct-extension-utils` and covers `src` (`design-system.test.ts`).
4. Views use the motion token, and no file of the app keeps a design-system class or token under the old prefix `cps`
   (`design-system.test.ts`).
5. Every slug in `backend/docs/problems.md` has a mapping in `backend/problems.ts`.
6. Every right in the rights table (16.2, as code in `setup/rights.ts`) appears in the user guide's rights table, and
   the other way round (as infoscreen's `rights-doc.test.ts`): `src/setup/rights-doc.test.ts` against
   `docs/user-guide.md` „Rights the setup grants“.
7. Only the migration's hook files import from its folder, on marked lines (12.7).

### 13.5 Build check (`scripts/check-dist.js`, after every build)

- exactly one JS bundle and no inline `<script>` (ChurchTools' CSP)
- no instance host (`*.church.tools` except `example.church.tools`), no dev credentials in `dist/`
- no external fonts, no demo code (every file below a `dev/` folder, `src/dev/` and `src/migrations/<version>/dev/`,
  carries the marker `__DEMO__`) and no demo data string (`DEMO_STRINGS` of `src/dev/demo-data.ts` and of every
  `src/migrations/<version>/dev/demo-strings.ts`; a missing or empty list fails the check)
- the third-party license file is present

### 13.6 Development setup

- `.env` has `CT_BASE_URL` and `CT_LOGIN_TOKEN`, **without** the `VITE_` prefix, so they never reach the bundle. A Vite
  dev proxy forwards `/api` to the instance and adds `Authorization: Login <token>`.
- **Demo mode is the default** for `npm run dev`: `FakeChurchTools` and `FakeBackend` with invented data, so
  development never writes into a real instance. `--mode real` uses the real instance instead, for the ChurchTools
  side only (see below).
  - Selected in `main.ts` by `import.meta.env.DEV && import.meta.env.MODE !== 'real'`, which a production build
    replaces with `false`. The guard is the build check, not that source line: `vite.config.ts` builds only in mode
    `production` (13.7), `check-dist` fails on demo code and demo data (13.5), and `scripts/build.test.ts` proves that
    a production build which starts the demo fails it.
    A floating switch picks the scenario (user, admin, setup missing, reconnect, backup, no access, ChurchTools error,
    version mismatch, then the scenarios of the migration folders: `migration`); the demo state lives in
    `localStorage` (development only; the production app never uses it).
  - `npm run dev -- --mode real` covers the **ChurchTools side only** (KV values, persons, groups, rights) through the
    dev proxy for `/api`. There is no backend login on the dev server: its origin serves no `/oauth/authorize`, and
    proxying `/oauth` with the login token would authorize as the token's user without asking, so it isn't done. The
    app refuses the login there (`LoginUnavailable`: „Die Anmeldung hat nicht geklappt“) instead of leaving for a
    404. Backend flows (login, entries, self-test) are tested in the build hosted on the test instance and in the
    contract and browser checks. The backend client accepts `https://` only, in every mode. `envPrefix` is not
    `VITE_`, so no `.env` value can be inlined into a build; `vite preview` gets no proxy.
  - The real-mode proxy adds the login token only to requests from the dev server's own page (loopback `Host`,
    `Sec-Fetch-Site: same-origin` or none, `Origin` the dev server or none; anything else gets a 404) and drops
    `Cookie` and `Origin`. The dev server refuses mode `real` on a non-loopback host (`--host`).
- `__APP_VERSION__` from `git describe` (`x.y.z`, `x.y.z+sha`, `x.y.z+sha-dirty`).
- `modulePreload.polyfill: false` (CSP).
- Credential files (`.env`, recorded fixtures) are created with mode `600`; the testing docs say so.

### 13.7 CI and releases

- One GitHub Actions job `extension` (`.github/workflows/extension.yml`), `permissions: contents: read`: `npm ci` →
  PHP 8.3 with the backend's runtime dependencies (`composer install --no-dev`, for the PHP cross-check in
  `keypair.test.ts`) → lint → typecheck → unit and app tests (with `CPS_PHP_CROSS_CHECK=1`: a missing PHP or
  `backend/vendor` fails the cross-check there instead of skipping it) → build → build check →
  `npm audit --audit-level=high`. The checks run for pushes and pull requests that change `extension/`, `shared/`
  (the cases its tests read), `backend/docs/problems.md` or `backend/docs/operations.md` (the extension's
  `problem-coverage.test.ts` and `keys.test.ts` read them) or the
  backend files that cross-check loads (`backend/src/Infrastructure/Crypto/`, `backend/composer.json`,
  `backend/composer.lock`, `backend/src/Application/Exception/ConfigurationException.php`), and on a weekly schedule,
  so the audit also runs without changes. The workflow itself starts on every pull request: its closing job
  `extension ok` is a required check and reports green when the checks passed or weren't needed.
- The scan of the whole git history with gitleaks (pinned version and checksum; default rules plus path-scoped
  test-file exceptions in `.gitleaks.toml`) and the privacy check run in `.github/workflows/repository.yml` on every
  push and pull request, whichever part of the repository changed.
- Release on tags `extension-v*.*.*` (`versioning.md`): a release check verifies tag = `package.json` =
  `package-lock.json` = a dated section in `extension/CHANGELOG.md`, and `MAJOR.MINOR` = `backend/VERSION`; it builds
  the ZIP and publishes a GitHub release with the CHANGELOG section as notes.
  The release build (`extension-release.yml`, `npm run check`) sets no `CPS_PHP_CROSS_CHECK` and installs no backend
  (no Composer code runs in the job that produces the ZIP), so it skips the PHP cross-check and relies on the one in
  `extension.yml`; a tagged commit on which `extension.yml` didn't run or failed isn't cross-checked.
- CHANGELOG in Keep a Changelog format, written for users, no "Unreleased" section on a release.
- Only production builds: `vite.config.ts` refuses a build in another mode than `production` or with `NODE_ENV` other
  than production (`import.meta.env.DEV` true); only the build tests pass it, with `CPS_ALLOW_NON_PRODUCTION_BUILD=1`.
  CI runs `npm run build` (with its check), never a bare `vite build`.
- `check-dist` fails when the value of a `CT_*` variable (or a `VITE_PASSWORD`/`VITE_BASE_URL`) of `.env` or `.env.*` appears
  in `dist/`, naming the variable, never the value.
- Not in CI: the contract tests (they need the shared test instance and its credentials) and the browser tests (run by
  hand before a release and after UI changes; their popup-activation tests depend on timing).

## 14. Measured ChurchTools behavior

Measured on the test instance, recorded in `churchtools-platform.md` and as contract cases:

1. ChurchTools accepts `https://<instance>/ccm/ctpassstore/auth/callback` as an OAuth redirect URI and redirects
   there (contract case AG-11).
2. ChurchTools serves the extension's `index.html` for that deep path (history routing under `/ccm/<key>/`): `200`
   for `/ccm/ctpassstore/`, `/settings/rules` and `/auth/callback` (`churchtools-platform.md` section 2).
3. With a user's OAuth token (`scope=api`), `GET /api/persons/{id}/groups` lists the person's groups including the
   admin group, and shows whether the membership is active: `200`, the same active memberships as with a session,
   `group.domainIdentifier` a string (contract case AG-10).
4. The admin's `PersonPicker` needs „view group“ on the users group (item 8, 16.2 A5).
5. A group's members can read its name and member count; the member count of the users group needs „view group“
   (item 8, 16.2 A4, A5).
6. Reading all holders of a right is possible and complete through `getMasterData` (the rights check reads them from
   REST instead, 16.4 rule 4).
7. Both category rights are needed, to find a category by name (16.2 U2).
8. Rights for searching persons and reading the admin group: „view group“ on the users group; the admin group is
   readable by membership (16.2 A4, A5).

## 15. Reference: infoscreen patterns

**Adopted:** host-token mapping, `:where()` scoping and the Tailwind class test, `PageHeader` with explanatory
sentence, settings as link cards with status pills, calm banners, promise-based confirm dialog, loading/empty/error
rules, `no-bare-text`, the KV backend interface with an in-memory fake, tolerant reads and strict writes, `revision`
conflicts, the dev proxy without `VITE_` credentials, `check-dist`, the release check, contract fixtures handled as in
the backend.

**Not adopted:** its size and large single components (`SetupView.vue`); Pinia; module lookup by listing all modules
(we use `GET /custommodules/{key}`); item numbers of a plan in code comments; the in-app changelog (we link to GitHub);
hand-written i18n objects without a library (E10).

## 16. Rights model

### 16.1 Roles and groups

Each role is a ChurchTools group, stored in `access.groups` (6.1):

| Role key | Default group name (created by the setup) | Members |
| --- | --- | --- |
| `users` | „CtPassStore Nutzer“ | everyone who may have a secondary password |
| `admins` | „CtPassStore Admins“ | the few people who manage other people's passwords and the settings |

1. Rights are granted to **every role of the group** (ChurchTools grants per group role). Membership in any role
   counts.
2. The person running the setup, the operator, isn't a role. They grant themselves `view` and `create custom
   category` by hand; the setup grants them O1 (wizard spec 3.2). There is no service group: the service user's rights
   S1–S4 go to the person (`access.serviceUser`, wizard spec W5).
3. Instead of a group, a church might want to grant the user rights by person status (e.g. all members). That's out of
   scope; the user group can contain whoever the church wants.
4. **Controlling the membership of the admin group equals the admin role.** The backend reads the role from the
   membership at login (backend spec 4.4, D9). Anyone who can add themselves or others to that group is admin at the
   next login. Rule 6 of 16.4 checks who can.

### 16.2 The rights table

Module rights refer to the `ctpassstore` module and its categories (`churchtools-platform.md` section 6). Every row says
why it's needed. Nothing else is granted.

| # | Role | Right | On | Why |
| --- | --- | --- | --- | --- |
| U1 | users | `view` (module) | – | The backend lets in only persons with `ctpassstore.view` (backend spec 4.4). |
| U2 | users | `view custom category`, `view custom data` | `settings` | The password page needs the policy, `backendUrl`, `oauthClientId` and the texts. Both are needed: without `view custom category` the category can't be found by name (measured). |
| U3 | users | „Bei Drittsystem via ChurchTools-Benutzerkonto einloggen“ (churchcore) | the backend's OAuth client | OAuth login (backend spec 3.3). |
| A1 | admins | U1–U3 | | Admins use their own password page too. |
| A2 | admins | `view custom category`, `view custom data` | `settings` (via A1), `access` | Settings pages (read-only). No `encryptionSettings` (wizard spec 3.2). |
| A4 | admins | none: members can read their own group | the admin group | „Zugriff“ page (4.7) shows its name and member count. Measured. |
| A5 | admins | `churchgroup` „view group“ | the users group | `PersonPicker` on „Passwörter verwalten“ (4.3) and the member count on „Zugriff“. It shows exactly the users group's members, and makes them findable; `view alldata` would show every person's data. Measured. |
| S1 | service user (person) | `view` (module) | – | The module lookup (backend spec 4.10). |
| S2 | service user (person) | `view custom category`, `view custom data` | `settings`, `access`, `encryptionSettings`, `passwordStore` | The backend reads policy, groups, machine clients, the public key and the entries. |
| S3 | service user (person) | `create custom data`, `edit custom data`, `delete custom data` | `passwordStore` | Only the backend writes entries (backend spec 2). |
| S4 | service user (person) | `churchdb` `view`, `view alldata` (every department), `view archive`, `view hidden persons` | – | Existence checks and the cleanup of gone persons (backend spec 4.8, decision D7). |
| S4 | service user (person) | `churchdb` `security level view own data` | level 2 | Its own login name (`cmsUserId`) in `whoami`, which the backend's setup reads. Some statuses give no level (measured), and ChurchTools then hides it. |
| O1 | operator (person) | `view custom category`, `view custom data`, `create custom data`, `edit custom data`, `delete custom data` | `settings`, `access`, `encryptionSettings`, `passwordStore` | Wizard spec 3.2: writing the settings; backup and restore. Granted by the setup right after the categories. |

A3 is unused: admins don't write `settings` and `access` (wizard spec W2); only the operator writes them.

**Never granted to any role:** `create custom category`, `edit custom category`, `delete custom category`; any write
right on `encryptionSettings` (only the setup writes it, with the operator's rights); any right on `passwordStore` for
`users` or `admins`; administrative rights (`administer settings`, `administer persons`, `administer custom modules`)
for the service user.

### 16.3 Where the table lives

- In code, once: `src/setup/rights.ts`, as data. The setup, the check and the group change read it.
- In the user guide, as a table generated from or checked against the code (13.4.6).
- The backend's own check of the service user (backend spec 4.8) must agree with rows S1–S4; a contract case runs both
  against the test instance. One deliberate exception: only the extension asks for the level for own data (S4),
  because a running backend doesn't need it.

### 16.4 Rights check

Wizard spec section 3.4 describes the loading. „Zugriff“ shows the status dots to operators (4.7). Not built
yet: the full list and the repair buttons on „Einrichtung“ (that page is the reconnect for a running installation).

`checkRights(table, loadedRights)` is a pure function; the loading code lives in `setup/` and `ct/`. It reports
per group and role, with the traffic-light levels ok / warn / fail:

1. **Missing:** a right of the table is missing → **fail**, naming the right and what stops working.
   **Own login name:** members of both groups also need `churchdb` `security level view own data`, from any origin, or
   ChurchTools hides their login name and the backend refuses their login. The check reads the group's roles and every
   person status (`GET /permissions/status/{id}`), not each member. Ok: every role or every status gives a level. No
   role and no status gives one → **warn**. Otherwise → **warn**, naming the statuses without a level, because the
   members' statuses aren't read. Unreadable statuses → it says it couldn't verify. Any level from 1 up passes: which
   one is enough depends on the instance.
2. **Too many extension rights:** a group has a `ctpassstore` right the table doesn't give its role → **warn**.
3. **Too many other rights:** a group **created by the setup** has rights outside the table → **warn**, except
   `security level view own data` (rule 1). Existing groups the church assigned keep their other rights; the check
   ignores them.
   **The service user** (a person, wizard spec 3.4): its **effective** rights (all origins) are checked with the
   backend's rules (backend spec 4.8): a missing S1–S4 right, a `ctpassstore` right beyond S1–S3, administrative
   rights, the backend's `churchdb` deny-list and `security level person` above 1 are **fail**. For `security level view
   own data` any level from 1 up passes: which one is enough depends on the instance, and the backend's setup finds out.
   The shared cases in
   `shared/service-user-rights-cases.json` keep both checks in step. Rule 6 doesn't apply to it.
4. **Others with access:** any group role, group-type role, status or person outside the mapped groups that can write
   `settings`, `access` or `passwordStore`, or read `access` → **warn**, naming them. The list is complete: the holders come from REST
   (`GET /api/permissions/global/auths/{authId}/persons?include=origins`, wizard spec 3.4 rule 2), which names every
   holder; system admins get no module rights implicitly. If they can't be
   loaded, the check says it couldn't verify this instead of reporting ok. O1 on the operator isn't reported.
5. **Mapping problems:** a mapped group is missing, deleted or inactive → **fail**.
6. **Who controls the admin group's membership:** whoever can change the members of the admin group becomes admin at
   their next login (16.1). The check **warns** about each of these, naming them:
   - (a) a group role of the admin group whose rights let its holders edit memberships of that group (for example a
     leader role with `+edit basic group memberships` or `+remove from group`-style rights);
   - (b) an admin group that is open, has sign-up, accepts requests automatically, or is dynamic or filled
     automatically;
   - (c) persons, statuses and group roles holding a right to edit memberships of that group or of its group type:
     `edit group memberships`, `edit group memberships of group`, `edit group memberships of grouptype`,
     `administer groups`, `administer persons`.

   It reads (a) to (c) from the group data and from the REST holders list (wizard spec 3.4). If any of this can't be
   determined, the check says so instead of reporting ok. (a) is reported as "couldn't verify" until the group-internal
   rights of leader roles are measured (`TODO.md`). Like rule 4, these findings are only reported, never changed automatically.

It runs on „Einrichtung“ (full list) and feeds the status pills of „Zugriff“ and the settings overview. Repairing:
„Fehlende Rechte ergänzen“ grants rule-1 rights. Removing rule-2 or rule-3 rights is offered per right, with a
confirmation; rule-4 findings are only reported, never changed automatically.

### 16.5 Changing a group later

For operators on „Zugriff“ (users, admins; there is no service group, W5).

„Gruppe ändern“ lets the operator pick an **existing group** or
**create a new one**. Before anything is written, a plan shows:

1. the rights the new group gets (16.2);
2. the extension rights and the OAuth login right that are removed from the old group (only those of 16.2; never
   other rights);
3. for an old group with `createdBySetup: true`: whether to delete it (default: keep);
4. warnings:
   - **admins:** if the person making the change isn't a member of the new group: „Du verlierst damit deine
     Admin-Rechte.“ They must confirm by typing the group name.
   - **users:** if the new group has fewer members than the old: the number of people who lose access.
   - The operator running it can't be removed from the admin group (wizard spec W11).

Order of writes: grant on the new group → `access` (the new group and `pendingGroupChange`, 6.1) → revoke on the old
group → delete the old group (if chosen) → `access` without `pendingGroupChange`. The revoke uses `replace` with each role's current selection minus the table's IDs, so a selection the
church added itself on the same right stays (wizard spec 3.2). The setup uses the same plan and order for the first assignment, with "no old group".

An interruption leaves too many rights, never too few:

- **After the `access` write** the open change stays in `access`. „Zugriff“ names the old group in every session, and an
  operator finishes from there. Finishing reads everything fresh and can be repeated. It asks before a delete (group,
  ID, member count) and can also keep the group; without that question nothing is deleted. A restore (12) that would drop
  the open change, or brings one, says so in its confirmation. A group that has its role again loses nothing, and a group either role
  uses is never deleted. Until it is finished, „Gruppe ändern“ is disabled for both roles.
- **Before the `access` write** the old group is still the assigned one, and the new group may already have rights. Only
  the open panel says so; repeating the change with the same group completes it. The check (16.4) looks at the assigned
  groups, so it doesn't show a new group that was given up.
