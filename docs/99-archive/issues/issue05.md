# Issue 05: alembic.ini Missing `script_location`

**Severity:** 🟡 Moderate
**Reported:** 2026-05-29
**Resolved:** 2026-05-29
**Component:** Config / Migrations

---

**STATUS: ✅ FIXED**

- Added `script_location = migrations` to [alembic] section in `migrations/alembic.ini`

---

## Description

`migrations/alembic.ini` is missing the `script_location` key required for Alembic CLI commands.

## Current State

```
[alembic]
# template used to generate migration files
# file_template = %%(rev)s_%%(slug)s
#
# set to 'true' to run the environment during
# the 'revison' command, regardless of autogenerate
# revision_environment = false
```

**Missing:** `script_location = migrations`

## Impact

- `flask db upgrade` from the CLI fails with: `No 'script_location' key found in configuration`
- `flask db migrate` / `flask db history` etc. also fail
- Database migrations can only be applied at app startup via `db.create_all()`, which means:
  - Migration history is not tracked in the DB (`alembic_version` table is never created)
  - Can't roll back schema changes
  - Can't generate new migrations from model changes
  - Developers new to the project can't `flask db upgrade` to set up their DB

## How It Works Despite This Bug

- `app/__init__.py` calls `db.create_all()` implicitly via `migrate.init_app(app, db)`, which creates tables from model definitions
- This works at runtime, so the app functions — but the migration system is effectively broken

## Recommended Fix

Add the missing line to `migrations/alembic.ini` under the `[alembic]` section:

```ini
[alembic]
script_location = migrations
```

Then run `flask db stamp head` to record current state in `alembic_version` table.