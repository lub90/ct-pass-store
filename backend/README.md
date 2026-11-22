# CtPassStore PHP Backend

Stores encrypted secondary passwords for ChurchTools users. Built with PHP and Slim. The specification
([docs/specs/backend-spec.md](../docs/specs/backend-spec.md)) is the reference; this page is an overview. See
[CHANGELOG.md](./CHANGELOG.md) for what changed from the old backend.

## API

All routes live under `/v1/` and need HTTPS. Bodies are JSON (`Content-Type: application/json`).

| Route | Who | Purpose |
| --- | --- | --- |
| `POST /v1/auth/token` | anyone with an OAuth code | Exchanges a ChurchTools OAuth code for a backend token: `{"accessToken", "tokenType": "Bearer", "expiresIn": 900, "admin", "version"}`. `admin` is `true` for active members of the admin group (`access` category); `version` is the backend version |
| `GET /v1/entries/{id}` | the person, admins, machine clients with read permission | Returns the encrypted secondary password: `{"secondaryPwd": "..."}`. `404 person-not-found` if the person is deleted or archived |
| `PUT /v1/entries/{id}` | the person, admins | Sets the password. Body (all optional): `primaryPwd`, `secondaryPwd`. `204` for a custom password; `200` with the generated one if `secondaryPwd` is omitted. `404 person-not-found` if the person is deleted or archived |
| `DELETE /v1/entries/{id}` | the person, admins | Deletes the entry, `204` |
| `GET /v1/test` | admins | Self-check, `200` or `207`; `?write=1` also tests writing to `passwordStore` |
| `GET /v1/setup`, `POST /v1/setup` | the extension's setup wizard | First configuration: only while `config/credentials.php` doesn't exist. `GET` is the pre-check, `POST` checks everything against ChurchTools and writes `credentials.php` (`201`, with the one-time `cleanupToken`). All other routes answer `503 not-configured` until then; a configured backend answers `409 already-configured` (spec 4.10) |
| `POST /v1/cleanup` | a web-cron service with `CLEANUP_TOKEN` | Deletes the entries of deleted and archived persons (`?apply=1`; a dry run without). Counts only in the answer. Off unless `CLEANUP_TOKEN` is set (spec 4.12) |

`{id}` is the ChurchTools person ID. `PUT` and `DELETE` need the caller's own `primaryPwd` when
`requirePasswordForPasswordChange` is set. Other paths answer `404 not-found`, other methods `405`.

### Cleanup of gone persons

Entries of deleted and archived persons are removed by `php bin/cleanup.php [--apply]` (server cron; a dry run without
`--apply`) or by a web-cron service calling `POST /v1/cleanup?apply=1` with the header
`Authorization: Bearer <CLEANUP_TOKEN>`. Until then, `GET` and `PUT` already refuse such persons. The service user needs
the persons right for this. See [Clean up entries of gone persons](./docs/operations.md#clean-up-entries-of-gone-persons-optional) and spec 4.11 and 4.12.

### Authentication

- **Users** log in with the ChurchTools OAuth authorization code flow (PKCE). The extension sends the code, the PKCE
  verifier and the redirect URI to `POST /v1/auth/token` and receives a backend token valid for 15 minutes. It sends it
  as `Authorization: Bearer <token>`. The backend never sees the user's permanent ChurchTools login token (spec 4.4).
- **Machine clients** (ct-radius) don't log in. They sign a short-lived EdDSA (Ed25519) JWT for every request, with a
  unique `jti`, and send it as `Authorization: Bearer <jwt>`. They are registered with their public key in the
  extension's settings (spec 4.4a).

### Errors

Every error is an RFC 9457 problem details object (`application/problem+json`). Clients switch on `type`; all types are
listed in [docs/problems.md](./docs/problems.md).

### Limits

- Primary password: 5 wrong attempts per person within 15 minutes, then `429 too-many-attempts`.
- Per address (`REMOTE_ADDR` only, IPv6 per `/64`): 30 `POST /v1/auth/token` and 60 rejected tokens per minute, and
  100 logins per minute across all addresses. Details in spec 6.3.

## Setup

Setting up the backend is tied to configuring the CtPassStore extension in ChurchTools; see the
[setup guide](../docs/setup.md). The manual configuration of the backend is in
[docs/configuration.md](./docs/configuration.md). Tests are described in [docs/development.md](./docs/development.md).
