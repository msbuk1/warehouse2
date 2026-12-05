# Issue 06: Dead Code — `auth_loader.py`

**Severity:** 🟢 Low
**Reported:** 2026-05-29
**Resolved:** 2026-05-29
**Component:** Auth / Cleanup

---

**STATUS: ✅ FIXED**

Deleted `app/auth_loader.py`.

---

## Description

`app/auth_loader.py` is a 8-line file that creates an orphan `LoginManager` instance with its own `user_loader` callback. The file is **imported nowhere** in the entire project.

```python
from flask_login import LoginManager
from app.models import User

login_manager = LoginManager()

@login_manager.user_loader
def load_user(user_id):
    return User.query.get(int(user_id))
```

## Evidence of Dead Code

- `grep -r "auth_loader" /home/matt/Documents/warehouse/app/` — zero results
- `grep -r "auth_loader" /home/matt/Documents/warehouse/` (excluding venv/.git) — zero results
- No `import` statement referencing `auth_loader` exists anywhere in the codebase

## Impact

- Minimal — no runtime impact, it's never loaded
- Adds confusion for anyone reading the auth system ("which LoginManager is the real one?")
- Could be mistaken as required during debugging, wasting time

## Recommended Fix

Delete `app/auth_loader.py`. No imports need updating because none exist.

```bash
rm /home/matt/Documents/warehouse/app/auth_loader.py
```