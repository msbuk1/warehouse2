# Issue 02: Triple LoginManager Instances

**Severity:** 🔴 Critical
**Reported:** 2026-05-29
**Resolved:** 2026-05-29
**Component:** Authentication / Flask-Login

---

**STATUS: ✅ FIXED**

- Removed orphan LoginManager from `app/auth.py` (lines 6-10) + trimmed unused `LoginManager` import
- Deleted dead code `app/auth_loader.py`

---

## Description

`LoginManager` is instantiated **three times** across three files. Only one is correctly wired up to the Flask app. The other two are orphans with their own `@login_manager.user_loader` decorators that are never registered.

## Locations

| File | Line | Status |
|---|---|---|
| `app/__init__.py` | 8 | ✅ **Working** — registered to app at line 23 (`login_manager.init_app(app)`) |
| `app/auth.py` | 7 | ❌ Orphan — never registered via `init_app()` |
| `app/auth_loader.py` | 4 | ❌ Dead code — file is **imported nowhere** in the entire project |

## Impact

- Currently **no runtime failure** because `__init__.py`'s LoginManager is the one actually used by Flask-Login.
- The orphan in `auth.py` is misleading — a developer reading `auth.py` might think it handles auth setup, but it doesn't.
- The orphan in `auth_loader.py` is dead weight.
- If someone later tries to refactor auth and imports from `auth.py`'s login_manager, they'll be using the wrong instance.

## Recommended Fix

a) **Remove orphan in `auth.py`** — delete lines 6–10 (the LoginManager and its `user_loader`). The import on line 2 (`from flask_login import ... LoginManager`) can be trimmed too since it's only used for the orphan.

b) **Delete `auth_loader.py`** — the entire file is dead code (verified: zero import references in the codebase).

Prefer applying both a + b. Total cleanup: remove ~12 lines across two files.