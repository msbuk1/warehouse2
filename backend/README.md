# Warehouse 2 backend

FastAPI backend for Warehouse 2, a greenfield ERP. It owns the shared platform
foundation (decimal money and quantities, document numbering and lineage
contracts, audit, transactional outbox, idempotency, jobs and the CSV import
engine) and the identity slice: users, roles, permissions, server-side sessions,
MFA, approvals and break-glass access. Business document tables are added by
their own features through Alembic.

Stack: Python 3.12+, FastAPI, Pydantic v2, pydantic-settings, SQLAlchemy 2.0
typed sync sessions, Alembic, psycopg 3 and PostgreSQL 17+.

## Prerequisites

- Python 3.12 or later on `PATH`.
- PostgreSQL 17 or later running natively on your machine. No Docker.
- The legacy `warehouse` database is reference only. Do not point this
  application at it (ADR-0005).
- A dedicated `warehouse2_test` database for DB-backed platform tests. The test
  suite never uses the development `warehouse2` database.

## Setup

Run these commands from this `backend` directory in PowerShell or Command
Prompt:

```bat
python -m venv .venv
.venv\Scripts\activate
.venv\Scripts\python -m pip install --upgrade pip
.venv\Scripts\python -m pip install -e ".[dev]"
copy .env.example .env
```

Then edit `.env` and set `WAREHOUSE2_DATABASE_URL` so it points at the new
`warehouse2` database. The default in `.env.example` is:

```text
postgresql+psycopg://warehouse2:change-me@localhost:5432/warehouse2
```

Also set `WAREHOUSE2_TEST_DATABASE_URL` to a separate database (normally
`warehouse2_test`) with the same credentials:

```text
postgresql+psycopg://warehouse2:change-me@localhost:5432/warehouse2_test
```

New platform settings:

| Variable | Default | Purpose |
|---|---|---|
| `WAREHOUSE2_OUTBOX_BATCH_SIZE` | `100` | Outbox dispatcher batch size used by the worker. |
| `WAREHOUSE2_IMPORT_SYNC_ROW_LIMIT` | `20000` | Rows the CSV engine handles synchronously; a larger file is queued as a job. |
| `WAREHOUSE2_TEST_DATABASE_URL` | none | Dedicated database for DB-backed tests; never the development database. |
| `WAREHOUSE2_SECRET_KEY` | local placeholder | Keyed hash for session tokens and the local/test field-encryption key derivation. Replace it outside local development. |
| `WAREHOUSE2_FIELD_ENCRYPTION_KEY` | derived locally | Fernet-compatible key that encrypts TOTP secrets at rest. Required in staging and production. |
| `WAREHOUSE2_SESSION_IDLE_MINUTES` | `30` | Sliding idle timeout. |
| `WAREHOUSE2_SESSION_ABSOLUTE_MINUTES` | `480` | Absolute session lifetime. |
| `WAREHOUSE2_SESSION_COOKIE_NAME` | `warehouse2_session` | HttpOnly session cookie name. |
| `WAREHOUSE2_SESSION_COOKIE_SECURE` | `false` | Must be `true` in staging and production. |
| `WAREHOUSE2_REAUTHENTICATION_MINUTES` | `5` | Window for privileged actions after re-authentication. |
| `WAREHOUSE2_MFA_CHALLENGE_MINUTES` | `5` | A pending MFA sign-in must verify within this window. |
| `WAREHOUSE2_MFA_PENDING_MINUTES` | `15` | A staged TOTP rotation must be verified within this window. |
| `WAREHOUSE2_BREAK_GLASS_MAX_MINUTES` | `120` | Longest permitted break-glass grant. |
| `WAREHOUSE2_MFA_ISSUER` | `Warehouse 2` | Label shown in authenticator apps. |
| `WAREHOUSE2_PASSWORD_MIN_LENGTH` | `12` | Minimum password length. |
| `WAREHOUSE2_AUTH_MAX_ATTEMPTS` | `5` | Failed password or TOTP attempts before the account locks. |
| `WAREHOUSE2_AUTH_LOCK_MINUTES` | `15` | Lockout window after too many failed attempts. |
| `WAREHOUSE2_SCRYPT_N` | `32768` | scrypt CPU/memory factor. Staging and production require at least `131072`. |
| `WAREHOUSE2_SCRYPT_R` | `8` | scrypt block-size factor. |
| `WAREHOUSE2_SCRYPT_P` | `1` | scrypt parallelisation factor. |
| `WAREHOUSE2_SEED_ADMIN_PASSWORD` | none | Password used only when the seed creates the initial administrator. |

## Database

Create a new, empty PostgreSQL database named `warehouse2` and a role that can
own it. Alembic migrations for this project must run only against that new
database. The legacy `warehouse` database and its data are reference material
and must not receive these migrations (ADR-0005).

Create the test database as well (or let the test fixtures derive
`warehouse2_test` from the development URL when the variable is not set):

```bat
"C:\Program Files\PostgreSQL\19\bin\createdb.exe" -h localhost -U warehouse2 warehouse2_test
```

The test fixtures migrate the test database from `base` to `head` once per
session. They will fail rather than fall back to the development database.

Alembic configuration lives in `alembic/` and the Python package is `app/`, both
under this `backend` directory.

## Seed the identity catalogue

Feature 03 owns the permission catalogue, system roles and the initial
administrator. Seed them with the versioned command; it is idempotent and does
not reset an existing password or MFA credential:

```bat
.venv\Scripts\python -m app.domains.identity.seed --admin-login admin --admin-password "replace-with-a-strong-password"
```

Alternatively set `WAREHOUSE2_SEED_ADMIN_PASSWORD` and omit `--admin-password`.
The first sign-in for an MFA-required user (administrator or finance) returns an
otpauth URI so the user can enrol an authenticator; an administrator can reset a
credential from the user screen or `POST /api/v1/admin/users/{id}/mfa/reset`.

## Run

```bat
.venv\Scripts\alembic upgrade head
.venv\Scripts\python -m app.domains.identity.seed
.venv\Scripts\uvicorn app.main:app --reload
```

Run the background worker in a second terminal. It processes queued import
jobs over `WAREHOUSE2_IMPORT_SYNC_ROW_LIMIT` and dispatches the transactional
outbox in `WAREHOUSE2_OUTBOX_BATCH_SIZE` batches:

```bat
.venv\Scripts\python -m app.worker
```

`app.worker.process_once` performs one pass and returns counts, so tests can
drive it without the polling loop.

The API refuses to start in `staging` or `production` while
`WAREHOUSE2_SECRET_KEY` is a development/example placeholder (including the
built-in default and any `replace-with`/`change-me` value) or is shorter than 32
characters, while `WAREHOUSE2_SESSION_COOKIE_SECURE` is false, while
`WAREHOUSE2_FIELD_ENCRYPTION_KEY` is missing, or while `WAREHOUSE2_SCRYPT_N` is
below `131072`. Set all four before deploying. Local development and tests may
keep the defaults; local and test derive the field key from
`WAREHOUSE2_SECRET_KEY` with HMAC-SHA256 over the fixed context
`warehouse2:field-encryption:v1`.

MFA secrets are stored encrypted. A verified factor is required not only by
the administrator and finance role flags but by any session holding a sensitive
scope: identity administration (`identity:users:manage`, `identity:roles:manage`,
`identity:grants:*`, `identity:mfa:*`, `identity:sessions:*`,
`identity:break_glass:*`, `system:admin`), approval-threshold management, period
close or bank details (`partners:banking:*`). The set lives in
`app/domains/identity/policy.py`. Self-service enrolment and replacement require
a fresh re-authentication (and therefore the current TOTP when a factor is
already confirmed); a replacement is staged in `pending_secret` and the old
factor stays valid until the new one is verified. A staged rotation expires
from `pending_expires_at` and must be restarted. Administrator resets require
`identity:mfa:reset` plus re-authentication and are audited. Accepted TOTP time
steps cannot be replayed, failed-factor counters increment atomically, and a
password, grant, role-bundle or MFA change revokes affected sessions.

Break-glass access is time-bound and audited. Its bundle deliberately excludes
user, role, grant, MFA-reset, session and system administration scopes, and the
identity routes and services reject those mutations while break-glass is active,
so an emergency session cannot mint permanent access.

## Endpoints

- `GET /api/v1/health` - liveness probe (public).
- `GET /api/v1/ready` - readiness probe, including the database check (public).
- `POST /api/v1/auth/sign-in` - sign in; returns an authenticated session or an MFA challenge.
- `GET /api/v1/auth/session` - current session state.
- `POST /api/v1/auth/mfa/verify` - verify a TOTP challenge.
- `POST /api/v1/auth/sign-out` - revoke the session and clear the cookie.
- `POST /api/v1/auth/mfa/enrol`, `POST /api/v1/auth/mfa/enrol/verify` - self-service TOTP enrolment.
- `POST /api/v1/auth/reauthenticate` - refresh the privileged-action window.
- `PATCH /api/v1/auth/preferences` - persist the theme preference.
- `GET/POST/PATCH /api/v1/admin/users` and `PUT /users/{id}/roles`, `/permissions`,
  `POST /users/{id}/mfa/reset`, `POST /users/{id}/sessions/revoke` - user administration.
- `GET/POST/PATCH /api/v1/admin/roles`, `PUT /roles/{id}/permissions`,
  `GET /api/v1/admin/permissions` - roles and the permission catalogue.
- `GET/PUT /api/v1/admin/approval-thresholds` - per-document approval configuration.
- `GET /api/v1/admin/approvals`, `POST /api/v1/admin/approvals/{id}/decide` -
  the approval aggregate and inbox (also `?inbox=true`). Approvals are created
  by the owning document use case through the approval service, not by a route.
- `GET/POST/DELETE /api/v1/admin/break-glass` - explicit, time-bound emergency access.
- `GET /api/v1/audit` - gated, paginated audit trail.
- `GET /api/v1/jobs/{id}` - progress and result of a long-running job (`202 + /jobs`).
- `GET /api/v1/documents/{type}/{id}/related` - related-documents rail backed by the
  derived `document_chain` view; document slices add their branches later.
- `GET /api/v1/imports/definitions` - registered CSV import definitions.
- `GET /api/v1/imports` - paged import batches.
- `POST /api/v1/imports?definition=...&mode=CREATE&file_name=...&dry_run=false` -
  validate and atomically commit a CSV body (`Content-Type: text/csv`). Writes
  require an `Idempotency-Key` header; `dry_run=true` commits no domain rows. A
  file over `WAREHOUSE2_IMPORT_SYNC_ROW_LIMIT` returns `202` with a `Location`
  header pointing at `/api/v1/jobs/{id}`; the worker finishes it.
- `GET /api/v1/imports/{id}` - one batch with row/field errors.
- `GET /api/v1/imports/{id}/errors.csv` - the batch errors as CSV.
- `GET /docs` - interactive API documentation (local environment only).
- `GET /openapi.json` - OpenAPI contract used to generate the frontend client
  (local environment only); the test suite reads `app.openapi()` directly.

## Quality gates

Run all of these from this `backend` directory before committing:

```bat
.venv\Scripts\ruff check .
.venv\Scripts\ruff format --check .
.venv\Scripts\mypy app
.venv\Scripts\pytest
.venv\Scripts\pytest --cov=app --cov-report=term-missing
.venv\Scripts\alembic upgrade head
.venv\Scripts\alembic downgrade base
.venv\Scripts\alembic upgrade head
```

The migration round trip (`upgrade`, `downgrade base`, `upgrade`) must run
against the dedicated `warehouse2_test` database, **never the development
`warehouse2` database** — downgrading to base drops every table and the seeded
administrator. The test suite uses `WAREHOUSE2_TEST_DATABASE_URL` (or a
`warehouse2_test` database derived from the development URL) and runs Alembic
against that database only. To run the manual round trip, point
`WAREHOUSE2_DATABASE_URL` at the test database for the command.
