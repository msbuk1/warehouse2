# Warehouse 2 backend

FastAPI platform skeleton for Warehouse 2, a greenfield ERP. This is the
platform only: there are no domain tables, routes or business rules yet. The
first domain slice starts only after the canonical model's open decisions are
signed off (see `docs/00-domain/ERP_DOMAIN_MODEL.md` and `CONTEXT.md`).

Stack: Python 3.12+, FastAPI, Pydantic v2, pydantic-settings, SQLAlchemy 2.0
typed sync sessions, Alembic, psycopg 3 and PostgreSQL 17+.

## Prerequisites

- Python 3.12 or later on `PATH`.
- PostgreSQL 17 or later running natively on your machine. No Docker.
- The legacy `warehouse` database is reference only. Do not point this
  application at it (ADR-0005).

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

## Database

Create a new, empty PostgreSQL database named `warehouse2` and a role that can
own it. Alembic migrations for this project must run only against that new
database. The legacy `warehouse` database and its data are reference material
and must not receive these migrations (ADR-0005).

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
against an empty `warehouse2` database.
