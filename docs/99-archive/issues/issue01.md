# Issue 01: Route Conflict — `/stock/*` Defined in Two Blueprints

**Severity:** 🔴 Critical
**Reported:** 2026-05-29
**Resolved:** 2026-05-29
**Component:** Routing / Blueprint Registration

---

**STATUS: ✅ FIXED**

Removed the duplicate stock placeholder routes from `app/routes.py` (lines 128-151). The real routes in `main.py` now serve `/stock/in`, `/stock/out`, `/stock/transfer`, `/stock/adjust`, `/stock/count` correctly.

---

## Description

Routes `/stock/in`, `/stock/out`, `/stock/transfer`, `/stock/adjust`, `/stock/count` are defined in **two separate blueprints** — `routes.py` and `main.py` — with different behaviour.

In `__init__.py` (line 29), `routes.bp` is registered **before** `main.bp` (line 31). Flask serves the first matching route, so the `routes.py` placeholders always win. The real templates in `main.py` are never reached.

## Affected Routes

| Route | `routes.py` behaviour | `main.py` behaviour | Winner |
|---|---|---|---|
| `/stock/in` | Returns `"Coming Soon"` (plain text, 200) | Renders `pages/stock_in.html` | ❌ routes.py (wrong) |
| `/stock/out` | Returns `"Coming Soon"` | Renders "Coming Soon" HTML page | ❌ routes.py |
| `/stock/transfer` | Returns `"Coming Soon"` | Renders "Coming Soon" HTML page | ❌ routes.py |
| `/stock/adjust` | Returns `"Coming Soon"` | Renders "Coming Soon" HTML page | ❌ routes.py |
| `/stock/count` | Returns `"Coming Soon"` | Renders "Coming Soon" HTML page | ❌ routes.py |

## Root Cause

`app/routes.py` lines 133–152 define `@bp.route('/stock/in')` etc. as simple `_coming_soon()` stubs. These stub routes were never removed when `app/main.py` was later added with real template rendering for the same paths.

## Recommended Fix

Two options:

a) **Remove the stock placeholder routes from `routes.py`** — delete lines 133–152. The real routes in `main.py` will take over. Simplest fix, zero side effects since the stubs serve no purpose.

b) **Remove `routes.py` entirely** — its remaining routes (categories, product-types, warehouses, locations) are also duplicated in `main.py` routes or served via JS API calls. Verify all consumers before deleting.

Prefer option (a) as it's minimal and safe.