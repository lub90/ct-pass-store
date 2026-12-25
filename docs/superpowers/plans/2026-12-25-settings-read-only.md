# Plan: settings read-only for admins (#39)

Design: `docs/superpowers/specs/2026-12-25-settings-read-only-design.md`. Each task test-first.

1. `[security-critical: authorization] (point A)` `app-state.ts`, `useAppState.ts`, `App.vue`, `StateView.vue`:
   `settingsReader`; `frameFor`, `routeView` and the failure text use it in `backend-error`.
2. `SettingsFormPage`: `readonly` (disabled fieldset, note, no actions, no chooser, no repair); `RulesView`, `TextsView`.
3. `BackendView`: read-only address, self-test for readers, write test for editors only, failed login.
4. `SettingsView`: cards open for readers. `AccessView`: open for readers in `backend-error`.
5. Specs, README, guides, changelog, threat model say the same.
