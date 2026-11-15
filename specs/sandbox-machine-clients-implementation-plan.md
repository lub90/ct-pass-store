# Contract sandbox accepts a machine client — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `CPS_SANDBOX_MACHINE_CLIENTS` puts a JSON list of machine clients into the sandbox's made-up `access` value, so ct-radius can call `GET /v1/entries/{id}` with an in-memory EdDSA key; the sandbox entry point is declared an interface.

**Architecture:** One more read-side override in `SandboxChurchTools` (test code). The sandbox checks only "is a JSON list"; the backend's `AccessParser` judges the entries. Docs declare `router.php`, `credentials.php` and their variables an interface used by ct-radius.

**Tech Stack:** PHP 8.x (sandbox), Vitest running PHP snippets (`sandbox-overrides.unit.test.ts`).

**Spec:** `specs/sandbox-machine-clients-design.md`

Work in the worktree `../ct-pass-store-sandbox-mc` (branch `feature/sandbox-machine-clients`). Run tests from
`extension/`: `npx vitest run tests/contract/sandbox-overrides.unit.test.ts`.

## Global Constraints

- Changes only in `extension/tests/contract/sandbox/`, its test, `extension/docs/development.md`,
  `extension/CHANGELOG.md`, `docs/threat-model.md`. Nothing in `backend/src` or `backend/public`.
- No write to the instance, no machine-client entry on it, no new credential file, no change to token verification.
- Without `CPS_SANDBOX_MACHINE_CLIENTS` (unset or `''`) behaviour is unchanged.
- Interface note, verbatim: "ct-radius's contract tests start this sandbox; renaming or removing any of these breaks them. Mention such a change in the CHANGELOG."
- No real hostnames of the maintainer in committed files (pre-commit block list).

## Review Focus

- `CPS_SANDBOX_MACHINE_CLIENTS='{}'` must be refused (with `json_decode(…, true)` it would pass as an empty list) → test in Task 1.
- An entry that is an object with nested `{}` (e.g. `"permissions": {}`) must reach the backend as an object, so `AccessParser` reports `invalid-permissions` rather than accepting `[]` → test in Task 1.
- Machine clients set but no admin group: `getCategories` still replaces the instance's `access` and writes to −1 are refused → test in Task 1.
- Both admin group and machine clients set: value carries both → test in Task 1.
- Router with a valid list but one bad entry starts (404), with a non-list refuses (500) → test in Task 1.

---

### Task 1: `CPS_SANDBOX_MACHINE_CLIENTS` override [security-critical]

**Files:**
- Modify: `extension/tests/contract/sandbox/SandboxChurchTools.php` (class doc, constructor, `wrap`, `getCategories`, `getValues`, `refuseOverridden`)
- Test: `extension/tests/contract/sandbox-overrides.unit.test.ts`

**Interfaces:**
- Consumes: `CtPassStore\Infrastructure\Kv\AccessParser::parseJson(?string): ParsedAccess` (`adminGroupId`, `machineClients` keyed by id, `MachineClient->permissions`, `entryReasons`).
- Produces: env var `CPS_SANDBOX_MACHINE_CLIENTS`; `SandboxChurchTools::ACCESS_CATEGORY_ID` unchanged (−1).

- [ ] **Step 1: Write the failing tests** in a new `describe` block (or inside the existing one) using the existing `php()` helper and `WRAP`. The PRELUDE needs no change; tests that parse use `\CtPassStore\Infrastructure\Kv\AccessParser::parseJson($c->getValues(5, -1)[0]['value'])` (autoloaded from `backend/vendor`).

```ts
const KEY = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const KEY2 = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';
const CLIENT = { id: 'ct-radius-test', name: 'ct-radius contract test', publicKeys: [KEY], permissions: ['entries:read'], createdAt: '2026-11-15' };
const PARSE = `$p = \\CtPassStore\\Infrastructure\\Kv\\AccessParser::parseJson($c->getValues(5, SandboxChurchTools::ACCESS_CATEGORY_ID)[0]['value']);`;
```

- `it('with machine clients, the access value the backend reads carries the list, and a client from it is enabled with exactly its permissions')`:
  env `{ CPS_SANDBOX_MACHINE_CLIENTS: JSON.stringify([CLIENT]) }`; code returns
  `[json_decode($c->getValues(5, -1)[0]['value'], true), $p->adminGroupId, array_keys($p->machineClients), $p->machineClients['ct-radius-test']->permissions, array_column($c->getCategories(5), 'name')]`.
  Expect: value `{ machineClients: [CLIENT] }` (`toEqual`, so no `groups` key); adminGroupId `null`; keys `['ct-radius-test']`; permissions `['entries:read']`; categories `['settings', 'passwordStore', 'access']`.
- `it('an entry with an invalid key is disabled by the backend, the sandbox still starts')`: list `[CLIENT, { ...CLIENT, id: 'bad-key', publicKeys: ['not-a-key'] }]`; expect `array_keys($p->machineClients)` = `['ct-radius-test']` and `$p->entryReasons[1]` = `['invalid-key']`.
- `it('hands objects on as objects')`: list `[{ ...CLIENT, permissions: {} }]` → `$p->entryReasons[0]` = `['invalid-permissions']`, no clients enabled.
- `it('with admin group and machine clients, the access value carries both')`: env with `CPS_SANDBOX_ADMIN_GROUP_ID: '7'` too → value `{ groups: { admins: { groupId: 7 } }, machineClients: [CLIENT] }`.
- `[]` accepted: value `{ machineClients: [] }`.
- Extend `'refuses a malformed override…'`: for `CPS_SANDBOX_MACHINE_CLIENTS` each of `'{}'`, `'{"0":{}}'`, `JSON.stringify(CLIENT)`, `'"x"'`, `'true'`, `'1'`, `'null'`, `'not json'` → `'InvalidArgumentException'`.
- Extend `'without an override the real client is used as it is'`: `{ CPS_SANDBOX_MACHINE_CLIENTS: '' }` → `$c === $inner`.
- Extend the write-refusal test: env with only `CPS_SANDBOX_MACHINE_CLIENTS: '[]'` → create/update/delete on −1 give `LogicException`, writes to 12 and 11 give `ok`, inner calls `['create:12', 'update:11:4']` (adapt to the calls made).
- Extend the router test: `{ CPS_SANDBOX_MACHINE_CLIENTS: JSON.stringify([CLIENT, { ...CLIENT, id: 'bad-key', publicKeys: ['not-a-key'] }]) }` → 404 (no admin group set); `{ CPS_SANDBOX_MACHINE_CLIENTS: '{}' }` → 500. Raise that test's timeout factor accordingly.

- [ ] **Step 2: Run, verify the new tests fail** (`npx vitest run tests/contract/sandbox-overrides.unit.test.ts`): the machine-client cases fail (no override yet; `'{}'` not refused).

- [ ] **Step 3: Implement in `SandboxChurchTools.php`**
  - Constructor gets `private readonly ?array $machineClients` (the decoded list, `null` when unset).
  - `wrap`: read `CPS_SANDBOX_MACHINE_CLIENTS` via `present()`; return `$inner` only if all three are absent. Decode with `json_decode($raw, false)` (objects stay `\stdClass`); refuse with `InvalidArgumentException('CPS_SANDBOX_MACHINE_CLIENTS must be a JSON list.')` unless `is_array($decoded) && array_is_list($decoded)` (an `array` from `false`-mode decoding is always a JSON list, but keep both checks explicit).
  - A private `accessOverridden(): bool` = admin group or machine clients set; use it in `getCategories`, `getValues` and `refuseOverridden` instead of `$this->adminGroupId !== null`.
  - `getValues` for −1: build a `\stdClass`/array with `groups.admins.groupId` only if `$adminGroupId !== null`, and `machineClients` = `$this->machineClients ?? []`; `json_encode` with `JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE`.
  - Update the class doc comment: the new variable, "the backend's AccessParser judges the entries", "no admin group when only machine clients are given".

- [ ] **Step 4: Run, verify all tests in the file pass** (same command): all PASS, none skipped (PHP and `backend/vendor` are installed in the worktree). Also `npm run lint` and `npm run typecheck` clean.

- [ ] **Step 5: Commit**

```bash
git add extension/tests/contract/sandbox/SandboxChurchTools.php extension/tests/contract/sandbox-overrides.unit.test.ts
git commit -m "Extension: contract sandbox accepts machine clients from CPS_SANDBOX_MACHINE_CLIENTS"
```

### Task 2: Declare the sandbox entry point an interface

**Files:**
- Modify: `extension/tests/contract/sandbox/router.php` (header comment)
- Modify: `extension/docs/development.md` (contract-tests section, around lines 139–166)
- Modify: `extension/CHANGELOG.md` (`[0.1.0]`, a developer-facing line)
- Modify: `docs/threat-model.md` (section "Extension contract-test harness and the shared test instance", scenarios table)

**Interfaces:**
- Consumes: the variable name `CPS_SANDBOX_MACHINE_CLIENTS` from Task 1.

- [ ] **Step 1: `router.php` header**: add an "Interface" paragraph listing `router.php`, `credentials.php` and the twelve variables of the spec (in the spec's order), then the verbatim note, then: `CPS_SANDBOX_SETUP_MODE` and `CPS_SANDBOX_CONFIG_DIR` are extension-only and not part of it. Update the sentence about `SandboxChurchTools` to mention machine clients.
- [ ] **Step 2: `development.md`**: same list and verbatim note in the contract-tests section; describe `CPS_SANDBOX_MACHINE_CLIENTS` next to `CPS_SANDBOX_ADMIN_GROUP_ID` (format of `access.machineClients`, judged by the backend's `AccessParser`, usable without an admin group, malformed → sandbox doesn't start; ct-radius uses the instance's `backendUrl` as `aud`).
- [ ] **Step 3: `CHANGELOG.md`**: one short line (e.g. under a "For developers" heading if one exists, else "Changed"): the contract sandbox accepts machine clients via `CPS_SANDBOX_MACHINE_CLIENTS`; its entry point and variables are an interface used by ct-radius's contract tests.
- [ ] **Step 4: `threat-model.md`**: a row "**New 2026-11-15.** `CPS_SANDBOX_MACHINE_CLIENTS` lets the sandbox accept a key that isn't registered on the instance" — mitigation: test code only (same containment as the Task 24 row: not under `backend/src`, nothing in `backend/src`/`backend/public` reads `CPS_SANDBOX_*`); read-side only, writes to the made-up `access` refused; entries judged by the backend's `AccessParser`; the keys are whoever starts the sandbox's own, on 127.0.0.1, so they grant nothing beyond what that person's `CT_API_TOKEN` already reads.
- [ ] **Step 5: Verify**: `npx vitest run tests/contract/sandbox-overrides.unit.test.ts` still passes; `php -l extension/tests/contract/sandbox/router.php` clean; `grep -n CPS_SANDBOX_MACHINE_CLIENTS extension/docs/development.md extension/tests/contract/sandbox/router.php` shows both.
- [ ] **Step 6: Commit**

```bash
git add extension/tests/contract/sandbox/router.php extension/docs/development.md extension/CHANGELOG.md docs/threat-model.md
git commit -m "Extension: declare the contract sandbox entry point an interface of ct-radius"
```
