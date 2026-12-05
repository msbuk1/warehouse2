# Issue 04: Query Builder API Endpoints Have No Authentication

**Severity:** 🟡 Moderate
**Reported:** 2026-05-29
**Resolved:** 2026-05-29
**Component:** Auth / API

---

**STATUS: ✅ FIXED**

- Added `@bp.before_request` hook in `routes.py` that checks `current_user.is_authenticated`
- Added `render_template` import for `_coming_soon()` placeholder helper
- Re-added `_coming_soon()` function (was accidentally removed during route conflict fix)

---

## Description

All CRUD API endpoints in `app/routes.py` are missing the `@login_required` decorator. Any unauthenticated user can read, create, update, and delete data.

## Affected Endpoints

| Method | Route | Operations |
|---|---|---|
| GET/POST | `/categories` | List / Create categories |
| PUT/DELETE | `/categories/<id>` | Update / Delete categories |
| GET/POST | `/product-types` | List / Create product types |
| PUT/DELETE | `/product-types/<id>` | Update / Delete product types |
| GET/POST | `/warehouses` | List / Create warehouses |
| GET/POST | `/locations` | List / Create stock locations |
| GET/POST | `/api/products` | List / Create products |
| PUT/DELETE | `/api/products/<id>` | Update / Delete products |
| GET/POST | `/api/barcodes` | List / Create barcodes |
| DELETE | `/api/barcodes/<id>` | Delete barcodes |
| GET/POST | `/api/configs` | List / Create warehouse configs |
| PUT/DELETE | `/api/configs/<id>` | Update / Delete warehouse configs |
| GET | `/api/balances` | Read inventory balances |

## Impact

- Any visitor to the site (not logged in) can freely read, modify, or delete data via direct API calls.
- No rate limiting or audit logging on these endpoints either.
- Contrast: `main.py` routes (dashboard, products page) all have `@login_required`.

## Recommended Fix

Add `from flask_login import login_required` to `routes.py` imports and add `@login_required` decorator to every endpoint function. There are 16+ endpoints — bulk-add via a module-level wrapper or add decorators individually.

A clean approach: create a shared decorator configuration block since all routes in `routes.py` should require auth:

```python
# At the top of routes.py, wrap the Blueprint
from flask_login import login_required

# Or use a before_request hook on the blueprint:
@bp.before_request
def require_login():
    from flask_login import current_user
    if not current_user.is_authenticated:
        return jsonify({'error': 'Authentication required'}), 401
```

The `before_request` hook approach is safest — it covers all current and future endpoints on this blueprint in one shot.