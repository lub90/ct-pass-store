# Design: the service user sees its own login name (#7)

**Why:** `GET /whoami` leaves out `cmsUserId` for a person whose `churchdb` right `security level view own data` is too
low. The setup then stops with `502 upstream-invalid`, and a user's login fails the same way, both without naming the
cause.

**Goals:** the wizard grants the service user what it needs; whoever hits the cause reads its name; the operator guide
says what users need. **Non-goals:** a check of the users' level on „Zugriff“ (follow-up); a new problem type; changing
ct-utils.

## Approaches

- **Grant the right as part of S4 (chosen).** Level 2, a constant, on the service user's own record only.
- Read the level of the field „Benutzername“ and grant exactly that: no measured API for it.
- Only a better message, the operator grants by hand: leaves the wizard broken on such instances.

## Decisions

1. **Row S4** gets `churchdb` `security level view own data` with level 2. The rights check accepts any level from 1 up,
   because a level of 1 is measured as enough on the test instance. It fails closed for anything that is not a list
   with such a level.
2. **The grant is a call of its own** after the other rights. `permissions/bulk` is atomic and a grant of this right is
   not measured, so a `400` for it must not take S1–S4 down. Only a `400` is tolerated; the read-back decides.
3. **Backend:** `whoami` with a positive integer `id` whose `cmsUserId` is missing or `null` is
   `UsernameHiddenException`, reason `upstream-invalid` as before (`502`), with a public detail that names the right. The
   setup reports it as the failed check `Service user login` (`422`). Every other malformed answer stays as it is. No
   token is issued in any of these cases.
4. **The backend's self-check (4.8) doesn't ask for the level:** a running backend never calls `whoami` as the service
   user, so an installation set up by hand keeps passing.
5. **Wizard pages:** „Backend“ shows the message of each failed check next to its name; „Verbinden“ shows the backend's
   detail under „Details“ for any other problem. Both are plain text from the backend.
6. **Tests and demo:** ct-utils' fake doesn't know the right. `src/dev/fake-own-data.ts` adds it to a fake, never to a
   production build.
