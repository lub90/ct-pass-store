# Plan: the service user sees its own login name (#7)

Carried out inline, test-first, one commit or more per task.

1. **Backend: name the hidden login name** `[security-critical: auth]` (point A). `WhoAmI`, `UsernameHiddenException`,
   `FileInstaller::serviceLogin`; catalog AX-19, SU-14; `backend/docs/problems.md`, `configuration.md`.
2. **Extension: S4 with the own-data level** `[security-critical: authorization]` (point A). `rights.ts`,
   `check-rights.ts`, `provision/service-user.ts`, `dev/fake-own-data.ts`, contract case, shared cases, user guide table.
3. **Extension: the backend's messages in the wizard** `[security-critical: untrusted input]`. `connect.ts`,
   `BackendPage.vue`, `ConnectPage.vue`.
4. **Docs:** specs, operator guide, setup guide, platform facts, threat model, changelogs.
5. **Point B**, then delete this plan and the design.
