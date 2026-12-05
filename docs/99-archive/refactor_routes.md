# Refactoring Plan: Monolithic `routes.py` to Domain-Driven Blueprints

## 1. Objective
The original `app/routes.py` had grown to ~2,400 lines, creating a "God File" that was difficult to maintain, prone to merge conflicts, and hard to navigate. This plan outlines the completed decomposition into smaller, manageable, domain-specific Blueprints.

## 2. Final Architecture
The monolithic `routes.py` has been fully decomposed into a `routes/` package. Each module represents a specific business domain.

### Blueprint Mapping (all complete):

| Domain | Blueprint File | Blueprint Name | Status |
| :--- | :--- | :--- | :--- |
| **Product Master** | `app/routes/product_routes.py` | `product_routes` | ✅ Done |
| **Stock Documents** | `app/routes/stock_routes.py` | `stock_routes` | ✅ Done |
| **Inventory** | `app/routes/inventory_routes.py` | `inventory_routes` | ✅ Done |
| **Sales Orders** | `app/routes/sales_routes.py` | `sales_routes` | ✅ Done |
| **Partner** | `app/routes/partner_routes.py` | `partner_routes` | ✅ Done |
| **Admin/RBAC** | `app/routes/admin_routes.py` | `admin_routes` | ✅ Done |
| **Reports** | `app/routes/report_routes.py` | `report_routes` | ✅ Done |
| **Reference** | `app/routes/reference_routes.py` | `reference_routes` | ✅ Done |

### Legacy file
`app/routes_legacy.py` — **Deleted**. All routes have been migrated.

**Final stats**: 11 blueprints (including `auth`, `main`, `query_builder`), 141 URL rules, zero duplicate endpoints.

## 3. Execution Strategy (Vertical Slice Approach)

For each domain:
1. **Create Module**: Create `app/routes/{domain}.py`.
2. **Identify & Extract**: Copy the relevant `@bp.route` functions from `routes.py` to the new module.
3. **Resolve Imports**: Fix imports within the new module.
4. **Register Blueprint**: Add the new Blueprint to `app/__init__.py`.
5. **Verify**: Run the application and test the specific endpoints.
6. **Clean up**: Delete the extracted code from the old `routes.py`.

## 4. Risk Mitigation

| Risk | Mitigation |
| :--- | :--- |
| **Circular Imports** | Strict rule: Routes may import Models and Services, but Models/Services **must never** import Routes. |
| **URL Breakage** | All Blueprints must maintain their current `url_prefix` or full route paths. |
| **Complexity Spikes** | If a route requires logic from two domains, move to a "Service" layer. |

## 5. Validation Helper
Created `app/utils/schemas.py` with lightweight validation functions:
- `validate_required(data, fields)` — checks all required fields present and truthy
- `validate_int(value, field_name)` — validates positive integer
- `validate_number(value, field_name)` — validates positive number
- `json_error(message, status)` — creates JSON error response

Applied across all 8 route files, replacing ~30 instances of inline `if not data: return jsonify(...)` boilerplate. No external dependencies added.

## 6. Transaction Safety
All multi-step database writes have been wrapped in `db.session.begin()` transactions to prevent half-written objects:

| File | Endpoint | What's wrapped |
| :--- | :--- | :--- |
| `product_routes.py` | `POST /api/products` | Product + ProductWarehouse rows |
| `product_routes.py` | `PUT /api/products/<id>` | Product update + ProductWarehouse delete/insert |
| `stock_routes.py` | `POST /api/stock/<doc_type>` | WhsTransHead + WhsTransLine rows |
| `stock_routes.py` | `PUT /api/stock/<doc_type>/<id>` | Head update + line delete/insert |
| `sales_routes.py` | `POST /api/sales/orders` | SalesOrder + SalesOrderLine rows (create & update) |
| `sales_routes.py` | `POST /api/sales/orders/<id>/copy` | SalesOrder + copied lines |
| `sales_routes.py` | `POST /api/sales/orders/<id>/fulfill` | Allocation updates + OUT document creation |

Each transaction uses `try/except IntegrityError` with explicit `db.session.rollback()` on failure.

## 7. Success Criteria
- [x] `app/routes.py` removed (fully decomposed)
- [x] No circular dependency errors on startup
- [x] All 8 domain blueprints created and verified
- [x] `routes_legacy.py` deleted
- [x] Lightweight validation helper created and applied
- [x] Multi-step writes wrapped in single DB transactions
- [x] 141 URL rules, zero duplicates
