# An interrupted group change can be seen and finished (#25)

**Why:** „Gruppe ändern“ writes the new group to `access`, then revokes the old group's rights and may delete it. If it
stops in between, only the open panel knows what is left. After a reload nothing shows that the members of an old users
group still have the rights the login needs.

**Goal:** after any interruption past the `access` write, „Zugriff“ names the old group and lets an operator finish, in
any session.

**Non-goals:** an interruption *before* the `access` write (the new group may hold rights while the old one is still
in use; „Gruppe ändern“ says so and can be repeated). A list of several open changes.

## Approaches

1. **Keep the open change in `access` (chosen).** The old group is stored in the same write as the new one and removed
   at the end. Nothing can be missed, and it also covers "only the delete is left".
2. **Find leftovers by reading who holds the rights.** No new field, but it can't know the wish to delete, can't tell a
   leftover from a right the church granted itself, and needs many requests.
3. **Let the operator name the old group again** (as ct-radius does). Nothing would point them to it.

## Design

- `access.pendingGroupChange` (optional): `{ role: 'users' | 'admins', oldGroupId, deleteOld }`. The backend ignores
  unknown fields of `access`; an older extension keeps them on a save.
- Order: grant → read back → `access` (new group **and** `pendingGroupChange`) → revoke → delete → `access` without
  `pendingGroupChange`.
- `finishGroupChange` always works from the stored field and reads everything fresh, also right after the change
  itself: one code path. Every step can be repeated: a right that is gone isn't sent, a deleted group is fine.
- Guards: nothing is revoked from a group that is the role's current group again; a group either role uses is never
  deleted; the operator check runs before each write; a stored change other than the one shown stops it.
- One open change at a time: „Gruppe ändern“ is disabled for both roles until it is finished, and `changeGroup` refuses.
- „Zugriff“ shows a warning with the old group's name and ID to everyone who may open the page. Operators get „Wechsel
  abschließen“. If the group is to be deleted, a danger dialog names it and its member count first (the value may come
  from a restored backup), and „Abschließen, Gruppe behalten“ skips the delete.
- The panel hands over to this warning when a change stops after the `access` write.
- A finish deletes only what the page asked about, whatever `access` says by then.
- Backup and restore carry the field like the rest of `access`. The restore's confirmation names an open change it would
  drop or bring; the duplicates chooser compares the field.
- Known limit: after the revoke the admins may lack „view group“ on the old group. If ChurchTools then refuses to show
  its roles (not measured), the page names the missing right.
