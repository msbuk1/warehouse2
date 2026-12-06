# Warehouse 2 backend

FastAPI platform skeleton for Warehouse 2, a greenfield ERP. It owns the shared
platform foundation (decimal money and quantities, document numbering and
lineage contracts, audit, transactional outbox, idempotency, jobs and the CSV
import engine) but no business domain slices yet. Domain tables are added by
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
| `WAREHOUSE2_OUTBOX_BATCH_SIZE` | `100` | Outbox dispatcher batch size. |
| `WAREHOUSE2_IMPORT_SYNC_ROW_LIMIT` | `20000` | Maximum rows the CSV engine handles synchronously. |
| `WAREHOUSE2_TEST_DATABASE_URL` | none | Dedicated database for DB-backed tests; never the development database. |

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

## Run

```bat
.venv\Scripts\alembic upgrade head
.venv\Scripts\uvicorn app.main:app --reload
```

## Endpoints

- `GET /api/v1/health` - liveness probe.
- `GET /api/v1/ready` - readiness probe, including the database check.
- `GET /api/v1/jobs/{id}` - progress and result of a long-running job (`202 + /jobs`).
- `GET /api/v1/documents/{type}/{id}/related` - related-documents rail backed by the
  derived `document_chain` view; document slices add their branches later.
- `GET /api/v1/imports/definitions` - registered CSV import definitions.
- `GET /api/v1/imports` - paged import batches.
- `POST /api/v1/imports?definition=...&mode=CREATE&file_name=...&dry_run=false` -
  validate and atomically commit a CSV body (`Content-Type: text/csv`). Writes
  require an `Idempotency-Key` header; `dry_run=true` stores nothing.
- `GET /api/v1/imports/{id}` - one batch with row/field errors.
- `GET /api/v1/imports/{id}/errors.csv` - the batch errors as CSV.
- `GET /docs` - interactive API documentation.
- `GET /openapi.json` - OpenAPI contract used to generate the frontend client.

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

The migration round trip (`upgrade`, `downgrade base`, `upgrade`) must pass
against an empty `warehouse2` database. The platform test suite also needs
`WAREHOUSE2_TEST_DATABASE_URL` (or a `warehouse2_test` database derived from
the development URL) and runs Alembic against that database only.
