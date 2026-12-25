# Plan: interrupted group change (#25)

Spec: `docs/superpowers/specs/2026-12-25-interrupted-group-change-design.md`. Each task test-first.

- [ ] 1. Schema: optional `pendingGroupChange` in `AccessSchema`; kept by other saves, removed when omitted, carried by
      backup and restore. Tests: `schemas.test.ts`, `repository.test.ts`.
- [ ] 2. `[security-critical: authorization] (point A)` `group-change.ts`: write the field with the new group, finish
      from the stored field, clear it last; guards. Tests: `group-change.test.ts`, both roles, every step.
- [ ] 3. UI: `PendingGroupChange.vue` on „Zugriff“, panel hands over, texts in German and English.
      Tests: `AccessView.test.ts`.
- [ ] 4. Docs: extension spec 6.1, 4.7, 16.5, threat model, user guide.
- [ ] 5. Ready for review: point B.
