# Warehouse System Review — Schema, Business Logic, UI and Technology

- **Date:** 2026-12-05
- **Revision reviewed:** `main` @ `3263266` (refactor: deepen sales ordering — one module for construction + allocation, ADR 0003)
- **Scope:** database schema and ERD, business domains and logic, UI/UX, user tools, technology stack, security/operations, missing functional areas, lessons and rebuild guidance.
- **Method:** static review of the repository (models, routes, services, templates, migrations, docs, tests). The live database was **not** inspected and the test suite was **not** executed; schema statements are based on SQLAlchemy models and Alembic migrations, and where the two disagree that is called out explicitly.
- **Companion review:** `docs/reviews/2026-09-07-architecture-review.html` covers the RPA/sales-order seam duplication in depth. This report does not repeat that analysis; it refers to it where relevant.
- **Companion documents produced alongside this review:** [Technology decision — keep Python](2026-12-05-technology-decision.md) and [API-first approach](2026-12-05-api-first-approach.md). All review artifacts are indexed in [docs/reviews/README.md](README.md).

---

## 1. Executive summary

Warehouse is a capable inventory and order-management application with an unusually solid transaction core for its size: a document model shared by IN/OUT/MOVE/ADJUST, pessimistic locking, an immutable stock log, WAC valuation, stock allocation, planning suggestions, a working analytics surface, and 429 pytest tests against PostgreSQL. The engineering instincts are good — ADRs, snapshots on transaction lines, idempotency keys, and a deliberate one-rule sales module all show the right reflexes.

The problems are not "Python is too slow" or "the ORM cannot scale". They are:

1. **Security gaps that would block production use.** The accounting API and the batch/allocation API have no authentication at all, and several stock-transaction endpoints are anonymously reachable. There is no CSRF protection, the default `SECRET_KEY` is used when the environment is unset, and the production entry point is Flask's development server.
2. **An accounting module that is a sketch, not a module.** Chart of accounts and manual journals exist, but there are no invoices, payments, credit notes, AR/AP subledgers, automatic postings, VAT returns, or financial statements — although permissions and document prefixes were already created for them.
3. **Batch/serial tracking is non-functional end-to-end.** The model and table disagree about a `warehouse_id` column, the API writes a field that does not exist, batch creation on receipt is silently swallowed, and OUT/MOVE/ADJUST never consume batches. The `/batches` page template is orphaned with no route.
4. **The commercial layer is thin.** No price lists, customer prices, customer groups, discount rules, returns, picking/packing, shipments, or carrier integration. Sales VAT fields are never populated, so the stored net/VAT/gross columns are dead.
5. **Data-integrity and financial-arithmetic shortcuts.** Money is converted to `float` in several write paths and reports; journal entries store `created_by = 1` with a TODO; journal creator/poster columns are not foreign keys; there are almost no CHECK constraints; and indexing is sparse for the reporting workload.
6. **UI/UX is desktop-only and template-heavy.** AdminLTE 3 + jQuery + DataTables is consistent but dated; 47 templates contain large inline scripts; there is no scanner-first or offline workflow despite the requirements explicitly demanding mobile scanners and offline mode.

**Technology verdict:** Python is a perfectly reasonable backend language for a primarily web-based ERP at this scale, and it is not the limiting factor. If this were rebuilt tomorrow, **Python + Django** (or **Python + FastAPI + SQLAlchemy 2.0 typed + React/TypeScript**) would be better fits than the current Flask/jQuery composition, mainly because of batteries-included auth/CSRF/forms/admin and stronger API contracts — not because of runtime performance. The single most important rebuild decision is **buy/integrate accounting** (or adopt an ERP such as ERPNext/Odoo) rather than re-implement it.

### Scorecard

| Area | Rating | One-line assessment |
|---|---|---|
| Transaction engine (stock documents) | B | Genuinely good: atomic, logged, reversed, locked; needs reason codes/approvals and batch integration. |
| Master data | B− | Broad and practical; natural-key hazards, no contacts/addresses, SKU generation and product versioning are stubs. |
| Sales | C+ | Order lifecycle and allocation work; no pricing engine, credit control, picking/packing, shipping, returns or invoicing. |
| Purchasing | B− | Planned PO → PO → receipt works; no requisitions, supplier invoices, 3-way match, over-receipt or supplier performance. |
| Planning | C | Reorder-point suggestions exist; `on_order_qty`/`committed_qty` are never maintained and there is no forecasting. |
| Accounting | D | Chart of accounts + manual journals only; no subledgers, automatic postings, VAT return or statements; unauthenticated. |
| Batch/serial | D− | Broken and unused; batch pages orphaned. |
| Reporting/analytics | B− | Useful stock/operational reporting; no financial, sales/purchase or supplier reporting; one report is inaccessible. |
| UI/UX | C+ | Consistent and compact; desktop-only, permission-blind navigation, dead placeholders, large duplicated scripts. |
| Security | D | Unauthenticated sensitive APIs, no CSRF, default secret, no session hardening/MFA, in-memory approval state. |
| Operations/quality | C | Real tests and migrations, but no CI, no typed API schemas, no background jobs, dev server deployment. |
| Documentation | C+ | Strong ADRs/specs; several core docs are materially out of date. |

---

## 2. System architecture

### 2.1 Runtime composition

```mermaid
flowchart LR
  B[Browser<br/>AdminLTE + jQuery + DataTables] -->|session cookie| F[Flask 3 monolith<br/>18 blueprints]
  F --> ORM[SQLAlchemy 2.0 + Flask-SQLAlchemy]
  ORM --> PG[(PostgreSQL)]
  F --> CHAT[Chat engine<br/>OpenRouter / Ollama]
  CHAT --> S4[Sema4.ai Action Server<br/>Python 3.12]
  S4 -->|Bearer service token| F
  F --> RPA[Approvals panel<br/>notifications table]
  F --> QB[Query builder<br/>read-only SQL]
  QB --> PG
```

### 2.2 Stack inventory

| Layer | Choice | Version / notes |
|---|---|---|
| Language | Python | 3.11 for the Flask app (`Dockerfile.warehouse`), 3.12 for the Sema4 action server |
| Web framework | Flask | 3.0.3, app factory in `app/__init__.py` |
| ORM | SQLAlchemy / Flask-SQLAlchemy | 2.0.51 / 3.1.1; legacy `Column` and `Model.query` style, not SQLAlchemy 2.0 typed mappings |
| Migrations | Alembic via Flask-Migrate | 1.19.0; 25 revisions |
| Database | PostgreSQL | `psycopg2-binary` 2.9.9; default DSN in `app/__init__.py` |
| UI | Jinja2 + AdminLTE 3 | Bootstrap 4, jQuery, DataTables, Select2, Chart.js, Toastr; 47 templates |
| Auth | Flask-Login + custom RBAC | Role → permission slugs; no Flask-Security/WTF |
| Validation | Hand-written helpers | `app/utils/schemas.py`; no Pydantic/Marshmallow |
| AI/RPA | Chat engine + Sema4 action server | OpenRouter/Ollama provider, in-memory pending-write store |
| Tests | pytest | 429 test functions, real PostgreSQL database, no CI workflow |
| Deployment | Docker Compose / shell | `server.py` calls `app.run(host='0.0.0.0', port=5000)`; host networking; no reverse proxy/TLS |

### 2.3 Codebase shape

- 37 SQLAlchemy models, 25 Alembic migrations.
- 18 registered blueprints, 174 HTTP route decorators, ~5,550 lines of route/query code.
- 47 HTML templates; several are 500–770 lines with embedded JavaScript.
- 429 test functions across 20 files; concurrency, WAC, allocation, approvals, query compiler and HTTP admin paths are represented.
- No `.github/workflows`, no lint/type/format configuration in the repo, no coverage gate.

### 2.4 Architectural assessment

**Strengths**

- **One transaction engine.** `StockProcessor` owns posting and reversal for all four stock document types (`app/stock_processor.py`), with row locks on `InventoryBalance` and document-number conflict handling.
- **Document layer.** `WhsTransHead`/`WhsTransLine` plus immutable `StockLog` is the right shape for a WMS: drafts, posting, cancellation and audit are explicit.
- **Snapshots.** Lines copy `stock_uom`, `warehouse_code`, VAT percentage and cost, so historical documents do not mutate when master data changes.
- **Domain extraction precedent.** ADR 0003 and `app/sales_ordering.py` show the team can consolidate duplicated policy into a module; the previous review documents why this matters.
- **Operational analytics.** Dashboard, analytics endpoints, stock-level/transaction/valuation reports and a query builder cover day-to-day questions.

**Weaknesses**

- **Blueprint sprawl without domain boundaries.** Product, sales, purchasing, accounting, inventory, stock, planning and reports all talk to models directly; policy (pricing, credit, VAT, posting) has no single owner.
- **Two outbound paths.** Manual Stock OUT and Sales Order fulfilment both decrement stock, with different rules and no shared picking model.
- **No service/application layer.** Routes perform validation, transaction orchestration, arithmetic and serialization; business rules are reachable only through HTTP.
- **Stringly typed statuses.** A mix of PostgreSQL enums, `String` columns and Python constants; no shared state machine.
- **No background execution.** No queue/worker for reports, emails, RPA retries, reorder recalculation or long imports.
- **No API contract.** Ad-hoc JSON parsing and response shapes; no OpenAPI for the internal API (only Sema4 generates one).
- **Documentation drift.** `docs/business_logic.md` still says WAC is not calculated and confirmation does not allocate; `docs/DESIGN.md` describes MOVE/ADJUST as unfinished; `docs/batch-serial-design.md` describes routes as missing that now exist but are broken.

---

## 3. Technology stack: is Python the right choice?

### 3.1 Short answer

**Yes, Python is a sound choice for this ERP — but Flask is now under-powered for the job, and the front end is the bigger liability.** For 500 transactions/day (the stated requirement) and even 10× that, Python and PostgreSQL are nowhere near a bottleneck. ERP cost lives in domain complexity, financial correctness, integration and UI ergonomics, not in interpreter throughput.

### 3.2 What Python buys and costs here

| Dimension | Assessment |
|---|---|
| Developer velocity | Strong. The team shipped a broad system with a small dependency set. |
| Ecosystem fit | Strong for ERP: SQLAlchemy, Alembic, pandas for imports/reporting, Odoo/ERPNext as reference or integration targets. |
| Performance | Adequate. WMS transactions are I/O- and lock-bound; Python is fine. Reporting should move to SQL/materialized views, not a different language. |
| Type safety | Weaker than TypeScript/C#/Java/Kotlin; this codebase shows it (string statuses, ad-hoc dict payloads, late failures). Pydantic + mypy would recover most of it. |
| Long-term maintainability | Good if structured as a modular monolith with typed domain services; poor if business rules stay in routes. |
| Hiring | Usually easier than niche stacks; Django/Flask developers are common. |
| Accounting ecosystem | Python has no dominant accounting framework; this is a build-vs-integrate question, not a language one. |

### 3.3 Alternative stacks considered

| Option | Fit for this product | Notes |
|---|---|---|
| **Python + Django** | **Best like-for-like rebuild** | Batteries-included auth, CSRF, forms, admin, migrations, permissions; would have prevented several current security gaps. ORM is weaker than SQLAlchemy for complex reporting but adequate. |
| **Python + FastAPI + SQLAlchemy 2.0 + React/TS** | **Best if API-first / multiple clients** | Typed schemas (Pydantic), OpenAPI, clean SPA; more moving parts and a second language for the team. |
| **TypeScript end-to-end (NestJS + React)** | Strong if the team is JS-centric | One language, excellent UI ecosystem; weaker ERP/finance libraries, more ORM/transaction sharp edges. |
| **C# / .NET + Blazor or React** | Strong enterprise ERP fit | Excellent typing, tooling, background services, reporting; higher ceremony, licensing/ecosystem considerations. |
| **Java / Kotlin + Spring Boot** | Strong for large, integration-heavy ERP | Mature transactions and messaging; heavier development and deployment. |
| **Go** | Not a good fit for this domain | Fast, but weak ORM/reporting/UI ecosystem for ERP; development cost outweighs runtime gains. |
| **Adopt ERPNext/Odoo** | Strong if accounting/procurement scope is real | Mature accounting, purchasing, manufacturing, multi-currency; customise the warehouse layer. Python-based, so skills transfer. |

### 3.4 Recommendation

1. **Keep Python** for the backend.
2. If rebuilding from scratch, choose **Django** for a server-rendered app (lowest risk, fastest to a secure baseline) or **FastAPI + SQLAlchemy 2.0 + React/TypeScript** for an API-first product.
3. Use **PostgreSQL** unchanged; add Redis + a worker (Celery/RQ/Dramatiq) for email, RPA, imports and scheduled reports.
4. Use **Pydantic** (or Marshmallow) for every request/response, **Decimal** for all money, and **mypy** in CI.
5. **Do not build accounting from scratch unless it is the product.** Integrate Xero/QuickBooks/Sage or adopt an ERP's finance module; focus bespoke effort on warehouse execution, which is the actual differentiator.

See [Technology decision — keep Python](2026-12-05-technology-decision.md) for the full comparison and conditions that would change this recommendation.

---

## 4. Database model review

### 4.1 Entity catalog

The schema has 37 tables in six natural groups:

| Domain | Tables |
|---|---|
| Catalog | `categories`, `product_types`, `products`, `product_barcodes`, `product_warehouses`, `product_batches` |
| Network / partners | `warehouses`, `stock_locations`, `suppliers`, `customers`, `payment_methods` |
| Inventory / transactions | `inventory_balances`, `stock_allocations`, `stock_logs`, `whs_trans_head`, `whs_trans_line`, `doc_sequences` |
| Sales / purchasing / planning | `sales_orders`, `sales_order_lines`, `purchase_orders`, `purchase_order_lines`, `planned_purchase_orders`, `planned_purchase_order_lines` |
| Accounting / tax | `vat_codes`, `vat_rates`, `accounts`, `journal_entries`, `journal_lines` |
| System / tools | `users`, `roles`, `permissions`, `role_permissions`, `system_config`, `saved_queries`, `idempotency_keys`, `settings_audit_log`, `notifications` |

The ERDs below are derived from the models; the live database may differ where migrations drifted (see §4.4).

### 4.2 ERD — catalog, partners and network

```mermaid
erDiagram
    CATEGORIES {
        string prefix PK
        string name UK
    }
    PRODUCT_TYPES {
        string name PK
        boolean requires_refrigeration
    }
    PRODUCTS {
        int id PK
        string sku UK
        string name
        string category_id FK
        string type_id FK
        string vat_code_id FK
        int vat_rate_id FK
        int default_supplier_id FK
        int parent_product_id FK
        numeric moving_average_cost
        numeric retail_price
        string tracking_type
        boolean is_active
    }
    PRODUCT_BARCODES {
        int id PK
        int product_id FK
        string barcode UK
    }
    PRODUCT_WAREHOUSES {
        int id PK
        int product_id FK
        int warehouse_id FK
        int reorder_level
        int moq
        int order_multiple
        int safety_stock_qty
        int default_location_id FK
        int on_order_qty
        int committed_qty
        boolean allow_negative_stock
    }
    PRODUCT_BATCHES {
        int id PK
        string batch_number
        int product_id FK
        int location_id FK
        int head_id FK
        int line_id FK
        int quantity_on_hand
        numeric unit_cost
        date expiry_date
        string status
    }
    WAREHOUSES {
        int id PK
        string code
        string name
    }
    STOCK_LOCATIONS {
        int id PK
        int warehouse_id FK
        string zone
        string rack
        string shelf
        string location_type
    }
    SUPPLIERS {
        int id PK
        string code UK
        string payment_method_id FK
        string vat_code_id FK
        int payment_terms_days
    }
    CUSTOMERS {
        int id PK
        string code UK
        string payment_method_id FK
        string vat_code_id FK
        int payment_terms_days
        numeric credit_limit
    }
    PAYMENT_METHODS {
        string code PK
        string name
    }
    VAT_CODES {
        string code PK
        string name
    }
    VAT_RATES {
        int id PK
        string vat_code_id FK
        numeric rate
        date effective_from
        date effective_to
    }

    CATEGORIES ||--o{ PRODUCTS : classifies
    PRODUCT_TYPES ||--o{ PRODUCTS : types
    PRODUCTS ||--o{ PRODUCTS : version_of
    PRODUCTS ||--o{ PRODUCT_BARCODES : has
    PRODUCTS ||--o{ PRODUCT_WAREHOUSES : configured_in
    WAREHOUSES ||--o{ PRODUCT_WAREHOUSES : carries
    WAREHOUSES ||--o{ STOCK_LOCATIONS : contains
    STOCK_LOCATIONS ||--o{ PRODUCT_WAREHOUSES : default_location
    PRODUCTS ||--o{ PRODUCT_BATCHES : tracked_as
    STOCK_LOCATIONS ||--o{ PRODUCT_BATCHES : stored_at
    SUPPLIERS ||--o{ PRODUCTS : default_supplier
    PAYMENT_METHODS ||--o{ SUPPLIERS : used_by
    PAYMENT_METHODS ||--o{ CUSTOMERS : used_by
    VAT_CODES ||--o{ VAT_RATES : rates
    VAT_CODES ||--o{ PRODUCTS : default_tax
    VAT_CODES ||--o{ CUSTOMERS : default_tax
    VAT_CODES ||--o{ SUPPLIERS : default_tax
    PRODUCTS }o--o| VAT_RATES : snapshots
```

### 4.3 ERD — inventory, documents and allocation

```mermaid
erDiagram
    WHS_TRANS_HEAD {
        int id PK
        string doc_type
        string doc_number UK
        date doc_date
        int warehouse_id FK
        int supplier_id FK
        int customer_id FK
        int sales_order_id FK
        string status
        int created_by FK
        int posted_by FK
        string idempotency_key
    }
    WHS_TRANS_LINE {
        int id PK
        int head_id FK
        int product_id FK
        int source_location_id FK
        int dest_location_id FK
        int quantity
        string stock_uom
        string warehouse_code
        numeric unit_cost
        string batch_number
    }
    INVENTORY_BALANCES {
        int id PK
        int product_id FK
        int location_id FK
        int quantity_on_hand
        int quantity_allocated
    }
    STOCK_ALLOCATIONS {
        int id PK
        int product_id FK
        int location_id FK
        int quantity_allocated
        int quantity_released
        int quantity_fulfilled
        string reference
        int source_head_id FK
        int sales_order_line_id FK
        string status
        int created_by FK
    }
    STOCK_LOGS {
        int id PK
        string doc_number
        int product_id FK
        int location_id FK
        int quantity
        string log_type
        numeric purchase_price
        numeric resulting_avg_cost
        datetime timestamp
        int user_id FK
        int head_id FK
        int line_id FK
        int batch_id FK
        int warehouse_id FK
    }
    DOC_SEQUENCES {
        int id PK
        string doc_type
        datetime doc_date
        int counter
    }

    WAREHOUSES ||--o{ WHS_TRANS_HEAD : posts_in
    SUPPLIERS ||--o{ WHS_TRANS_HEAD : supplies
    CUSTOMERS ||--o{ WHS_TRANS_HEAD : receives
    SALES_ORDERS ||--o{ WHS_TRANS_HEAD : fulfilled_by
    WHS_TRANS_HEAD ||--|{ WHS_TRANS_LINE : contains
    PRODUCTS ||--o{ WHS_TRANS_LINE : moves
    STOCK_LOCATIONS ||--o{ WHS_TRANS_LINE : source_or_dest
    WHS_TRANS_HEAD ||--o{ PRODUCT_BATCHES : creates
    WHS_TRANS_LINE ||--o{ PRODUCT_BATCHES : batch_source
    PRODUCTS ||--o{ INVENTORY_BALANCES : balanced_at
    STOCK_LOCATIONS ||--o{ INVENTORY_BALANCES : holds
    PRODUCTS ||--o{ STOCK_ALLOCATIONS : reserves
    STOCK_LOCATIONS ||--o{ STOCK_ALLOCATIONS : reserved_at
    WHS_TRANS_HEAD ||--o{ STOCK_ALLOCATIONS : sourced_from
    SALES_ORDER_LINES ||--o{ STOCK_ALLOCATIONS : reserves_for
    PRODUCTS ||--o{ STOCK_LOGS : logged
    STOCK_LOCATIONS ||--o{ STOCK_LOGS : logged_at
    WHS_TRANS_HEAD ||--o{ STOCK_LOGS : audit_of
    WHS_TRANS_LINE ||--o{ STOCK_LOGS : audit_line
    PRODUCT_BATCHES ||--o{ STOCK_LOGS : batch_audit
    WAREHOUSES ||--o{ STOCK_LOGS : denormalized
    USERS ||--o{ STOCK_LOGS : actor
    USERS ||--o{ STOCK_ALLOCATIONS : actor
```

### 4.4 ERD — sales, purchasing and planning

```mermaid
erDiagram
    SALES_ORDERS {
        int id PK
        string order_number UK
        int customer_id FK
        int warehouse_id FK
        date order_date
        date required_date
        string status
        numeric total_net
        numeric total_vat
        numeric total_gross
        int created_by FK
        int confirmed_by FK
        int shipped_by FK
    }
    SALES_ORDER_LINES {
        int id PK
        int order_id FK
        int line_number
        int product_id FK
        int warehouse_id FK
        string warehouse_code
        int quantity_ordered
        int quantity_allocated
        int quantity_fulfilled
        int quantity_shipped
        numeric unit_price
        numeric discount_pct
        numeric line_total
        int vat_rate_id FK
        numeric vat_rate_pct
        numeric net_amount
        numeric vat_amount
        numeric gross_amount
        int source_location_id FK
    }
    PURCHASE_ORDERS {
        int id PK
        string po_number UK
        int supplier_id FK
        int warehouse_id FK
        date order_date
        string status
        numeric total_net
        numeric total_vat
        numeric total_gross
        int created_by FK
        int confirmed_by FK
    }
    PURCHASE_ORDER_LINES {
        int id PK
        int head_id FK
        int line_number
        int product_id FK
        int quantity
        int quantity_received
        numeric unit_cost
        numeric line_total
        int vat_rate_id FK
        numeric vat_rate_pct
        numeric net_amount
        numeric vat_amount
        numeric gross_amount
    }
    PLANNED_PURCHASE_ORDERS {
        int id PK
        string order_number UK
        int product_id FK
        int warehouse_id FK
        int supplier_id FK
        int quantity_recommended
        int quantity_approved
        date required_by
        string status
        int created_by FK
        int approved_by FK
    }
    PLANNED_PURCHASE_ORDER_LINES {
        int id PK
        int head_id FK
        int product_id FK
        int quantity_recommended
        int quantity_approved
        numeric unit_cost
    }

    CUSTOMERS ||--o{ SALES_ORDERS : places
    WAREHOUSES ||--o{ SALES_ORDERS : fulfils_from
    SALES_ORDERS ||--|{ SALES_ORDER_LINES : contains
    PRODUCTS ||--o{ SALES_ORDER_LINES : sells
    WAREHOUSES ||--o{ SALES_ORDER_LINES : line_warehouse
    VAT_RATES ||--o{ SALES_ORDER_LINES : snapshots
    STOCK_LOCATIONS ||--o{ SALES_ORDER_LINES : source
    USERS ||--o{ SALES_ORDERS : actor
    SUPPLIERS ||--o{ PURCHASE_ORDERS : receives
    WAREHOUSES ||--o{ PURCHASE_ORDERS : delivers_to
    PURCHASE_ORDERS ||--|{ PURCHASE_ORDER_LINES : contains
    PRODUCTS ||--o{ PURCHASE_ORDER_LINES : buys
    VAT_RATES ||--o{ PURCHASE_ORDER_LINES : snapshots
    WAREHOUSES ||--o{ PLANNED_PURCHASE_ORDERS : planned_for
    PRODUCTS ||--o{ PLANNED_PURCHASE_ORDERS : plans
    SUPPLIERS ||--o{ PLANNED_PURCHASE_ORDERS : sourced_from
    PLANNED_PURCHASE_ORDERS ||--|{ PLANNED_PURCHASE_ORDER_LINES : contains
    PRODUCTS ||--o{ PLANNED_PURCHASE_ORDER_LINES : plans
    USERS ||--o{ PLANNED_PURCHASE_ORDERS : actor
```

### 4.5 ERD — accounting and tax

```mermaid
erDiagram
    ACCOUNTS {
        string acctcode PK
        string external_code
        string name
        string account_type
        string parent_code FK
        boolean is_header
        boolean is_control
        boolean block_manual
        string currency
        boolean active
    }
    JOURNAL_ENTRIES {
        int id PK
        string entry_number UK
        date entry_date
        string description
        string status
        string currency
        numeric total_debit
        numeric total_credit
        datetime posted_at
        int posted_by
        int created_by
    }
    JOURNAL_LINES {
        int id PK
        int entry_id FK
        int line_number
        string account_id FK
        numeric debit
        numeric credit
        string description
        boolean reconciled
        int reconciled_by FK
    }
    VAT_CODES {
        string code PK
        string name
        string applies_to
    }
    VAT_RATES {
        int id PK
        string vat_code_id FK
        numeric rate
        date effective_from
        date effective_to
    }

    ACCOUNTS ||--o{ ACCOUNTS : parent
    JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : contains
    ACCOUNTS ||--o{ JOURNAL_LINES : posted_to
    VAT_CODES ||--o{ VAT_RATES : rates
```

### 4.6 ERD — system, RBAC and tools

```mermaid
erDiagram
    USERS {
        int id PK
        string name
        string email UK
        string password_hash
        boolean is_active
        int role_id FK
    }
    ROLES {
        int id PK
        string name UK
    }
    PERMISSIONS {
        int id PK
        string slug UK
    }
    ROLE_PERMISSIONS {
        int id PK
        int role_id FK
        int permission_id FK
    }
    SYSTEM_CONFIG {
        int id PK
        string key UK
        json value
        string value_type
        boolean is_public
        int updated_by FK
    }
    SAVED_QUERIES {
        int id PK
        string name
        string mode
        json query_json
        int created_by FK
    }
    IDEMPOTENCY_KEYS {
        int id PK
        string key UK
        int user_id FK
        string method
        string path
        int response_status
        json response_body
    }
    SETTINGS_AUDIT_LOG {
        int id PK
        string config_key
        json old_value
        json new_value
        int changed_by FK
    }
    NOTIFICATIONS {
        int id PK
        int created_by FK
        string kind
        string status
        string severity
        json payload
        string idempotency_key UK
    }

    ROLES ||--o{ USERS : assigned
    ROLES ||--o{ ROLE_PERMISSIONS : has
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : granted
    USERS ||--o{ SAVED_QUERIES : owns
    USERS ||--o{ IDEMPOTENCY_KEYS : issues
    USERS ||--o{ SETTINGS_AUDIT_LOG : changes
    USERS ||--o{ NOTIFICATIONS : receives
```

### 4.7 Primary keys and identity

This connects directly to the proposed primary-key standards.

- **32 of 37 models use `Integer` primary keys**, which Alembic renders as `SERIAL` in PostgreSQL. There is no `BIGINT`, no `Identity()` and no `UUID` primary key anywhere in the models or migrations. The high-volume candidates (`stock_logs`, `whs_trans_line`, `journal_lines`) will realistically stay under 2.1B rows for a single-company WMS, but the standard should still be stated and applied to new tables.
- **Natural keys are used where the domain is genuinely static:** `vat_codes.code`, `payment_methods.code`, `accounts.acctcode`, `categories.prefix`. These are good choices and map cleanly to external systems.
- **`product_types.name` is a mutable display name used as a primary key** (`app/models/product.py:18`). Renaming a product type either fails or silently orphans/requires cascading changes. This is the clearest violation of the "codes, not names" rule.
- **`product_batches` has a composite uniqueness rule `(batch_number, product_id)`** but also stores `location_id`. That means the same lot cannot exist in two locations, which directly contradicts the MOVE story and standard batch tracking. Serial numbers are not globally unique either.
- **`journal_entries.created_by` and `posted_by` are plain integers, not foreign keys** (`app/models/accounting.py:169-171`), and the create route hardcodes `created_by=1` with a TODO. This is both a data-integrity and an audit defect.
- Suggested target: `BIGINT GENERATED ALWAYS AS IDENTITY` for transactional tables, `SMALLINT` + unique code for mutable reference data, immutable short codes for static standards, and a secondary `public_id uuid` only where external exposure is needed.

### 4.8 Integrity and constraint findings

| Finding | Evidence | Impact |
|---|---|---|
| `product_batches.warehouse_id` is written and read but does not exist on the model or table | `app/models/product.py:89-119`; `app/routes/inventory_routes.py:23,60,75,89`; `app/stock_processor.py:908-916`; migration `f1a2b3c4d5e6`, lines 22–37 | Batch API GET/POST returns 500; batch creation on Stock IN throws `TypeError` and is swallowed, so **batches are never created**. |
| Batch uniqueness does not include location | `app/models/product.py:117-119` | A lot cannot be split across bins/warehouses; MOVE cannot model lots correctly. |
| `journal_entries.created_by`/`posted_by` not FKs; creator hardcoded | `accounting.py:169-171`; `accounting_routes.py:231-233, 342-343` | Journals cannot be reliably attributed; orphan IDs possible; audit is false. |

| `JournalEntry` status transitions validated ad hoc | `accounting_routes.py:300-356` | No reversal link, no period lock, no immutable posted entries (though update is blocked by status). |
| No CHECK constraints for quantities, discounts, debit/credit signs, date ranges | models and migrations | Negative discounts (>100 or <0), negative allocation/release quantities and invalid date windows can be persisted via direct API/ORM paths. |
| `DocumentSequence(doc_type, doc_date)` unique on a `DateTime`; lookup filters `func.date(doc_date)` | `stock.py:342-352, 374-379` | The unique index cannot serve the date-filtered lookup; first insert for a new day races (no `ON CONFLICT`). A unique violation is possible under concurrent first-of-day saves. |
| Migration refers to `whs_trans_lines` (plural) while the model/table is `whs_trans_line` (singular) | migration `f1a2b3c4d5e6`, lines 151–156; `stock.py:433` | Indicates migration/schema drift; verify the live database and repair the revision history. |
| `Account.calculate_balance` compares `JournalLine.account_id == self.id`, but `Account` has no `id` and `account_id` is a string code | `accounting.py:125-131` | Dead code that would raise `AttributeError` if called; the working logic lives in the balance endpoint. |
| Soft-delete/immutability is inconsistent | `is_active` on products/partners; hard deletes on drafts, batches, drafts journals | Historical references can be broken; "immutable" stock log is only append-only by convention. |
| Dead lifecycle flags | `Product.auto_inactive` and `Product.version_policy` are stored and shown in the UI but never acted on (`product.py:53-54`); no trigger, no version-transition workflow | Users can configure behaviour that does not exist. |
| Bin capacity limits not enforced | `StockLocation.weight_limit` / `volume_limit` are stored (`stock.py:27-28`) but never checked on putaway or receipt | Overloaded locations are possible. |

### 4.9 Financial data types and arithmetic

- **Database types are correct** — `Numeric(15,2)` / `Numeric(15,4)` — but **Python code converts to `float`** in the core write/read paths:
  - `_line_total` uses `float(unit_price)` (`sales_ordering.py:68-70`).
  - WAC blending converts to `float` (`stock_processor.py:139-150`).
  - Account balances and valuation reports use floats (`accounting_routes.py:112-119`, `report_routes.py`).
- Rounding is inconsistent: WAC rounds to 4dp, sales lines to 2dp, VAT is stored but never computed, and `round()` uses banker's rounding on binary floats.
- **Recommendation:** use `Decimal` end-to-end; define one rounding policy per document type; store currency minor units or `Numeric` and never let floats cross the service boundary.

### 4.10 Indexing and performance

Only 12 explicit indexes exist. Missing indexes on high-traffic access paths:

- `stock_logs(product_id)`, `stock_logs(timestamp)`, `stock_logs(warehouse_id)`, `stock_logs(log_type)` — used by product history, turnover, aging and monthly trends.
- `inventory_balances(location_id)` (the unique `(product_id, location_id)` covers product-first lookups but not location-first aggregation).
- `stock_allocations(sales_order_line_id)`, `stock_allocations(reference, status)`.
- `sales_orders(customer_id)`, `sales_orders(status)`, `sales_orders(order_date)`.
- `purchase_orders(supplier_id, status)`.
- `whs_trans_head(warehouse_id, doc_date)`, `whs_trans_head(status)`.
- `journal_lines(account_id)`, `journal_entries(entry_date, status)` (the latter two exist; keep).
- `product_batches` has product/status/expiry indexes from the sync migration; confirm they exist in the live DB.

Reporting currently runs aggregate scans on `stock_logs`, `inventory_balances` and sales tables. At the stated 500 tx/day this is fine for years; at 10× or with 50k+ SKUs it will not be. Add indexes and, for analytics, daily/monthly aggregate tables or materialized views refreshed by a worker.

### 4.11 Schema verdict

The core inventory model is well conceived: balances per product/location, immutable log, document/lines, allocation ledger, snapshots. The weak points are **reference-data identity**, **accounting integration**, **batch modeling**, **constraint coverage** and **migration hygiene**. The target model should add the missing commercial and financial tables rather than redesign the transaction core.

---

## 5. Business logic review

### 5.1 Stock document engine

**What works**

- DRAFT → POSTED → CANCELLED with one shared table and type discriminator.
- Posting uses `SELECT ... FOR UPDATE` on balances; draft doc numbers are consumed atomically; conflicts are retried with a fresh number.
- WAC is blended on Stock IN and on positive adjustments; the resulting average cost is snapshotted on `StockLog` (`stock_processor.py:139-161`, `408-431`).
- Outbound checks sellable quantity per location, with a warehouse-level floor when negative stock is allowed.
- Cancellation of a posted document creates reversing log entries and adjusts balances. It does **not** restore the previous WAC (`_reverse_in`/`_reverse_adjust` never touch `Product.moving_average_cost`), so reversing a receipt or a positive adjustment leaves valuation overstated.
- Idempotency keys are applied to stock document writes (create/update/delete/post).

**What is missing or fragile**

- **No reason codes or approval workflow** for adjustments, despite the requirements calling for mandatory reasons and supervisor approval. `WhsTransHead` has only free-text `notes`.
- **No batch/serial consumption** on OUT, MOVE or ADJUST; `StockLog.batch_id` is never populated by outbound posting.
- **Bin capacity limits** (weight/volume) are stored on locations but not enforced during putaway, receipt or transfer.
- **Reversal is a manual inverse posting**, not a linked reversal document. There is no `reversed_by`/`reversal_of` relationship, so audit reconstruction depends on document numbers and notes.
- **Document edit after posting is forbidden** and there is no amendment workflow; users must cancel and re-enter.
- **No attachment/document store** for supplier delivery notes, signed GRNs or adjustment evidence.
- **Stock OUT is a second outbound path** alongside Sales Order fulfilment; they do not share picking, batch selection or shipment records.

### 5.2 Sales orders and allocation

**What works**

- A clear lifecycle and a single construction/allocation module (`app/sales_ordering.py`) after ADR 0003.
- Allocation is lenient and reports shortfalls; confirmation is not blocked by stock.
- Editing preserves allocated/fulfilled quantities where possible; lines are detached from allocations before replacement.
- Fulfilment creates a real OUT document through `StockProcessor`, so the audit trail is consistent.

**Defects and design gaps**

- **Fulfilment matches allocations to order lines by `product_id` only** (`sales_routes.py:251-301, 360-364`). Two lines with the same product will double-count `quantity_fulfilled` and consume each other's allocations. `sales_order_line_id` exists on `StockAllocation` and should be the join key.
- **Allocation is per location but not per batch**, so FEFO/expiry cannot be honoured.
- **No credit-limit check** even though `Customer.credit_limit` is stored and editable.
- **No ATP/availability promise** beyond stock allocation; no backorder allocation on receipt (deferred in ADR 0003).
- **No pricing resolution**: `unit_price` defaults to retail or a manual override; `CONTEXT.md` specifies a five-level price chain that has no tables or code.
- **VAT is not calculated** on sales lines; `vat_rate_id`/`net_amount`/`vat_amount`/`gross_amount` stay null/zero. Header totals are net only.
- **No discounts beyond line percentage**, no customer-specific discounts, no price list validity windows.
- **Ship is a status flip** (`sales_routes.py:386-400`), not a shipment with packages, carrier, tracking or proof of delivery.
- **Returns/credit notes do not exist**, so the only way to reverse a sale is a manual Stock IN plus a manual journal.

### 5.3 Purchasing and receiving

**What works**

- Planned PO → approval → release to PO → confirm/cancel → receive is implemented.
- Receiving creates and posts a Stock IN document, updating `quantity_received` and PO status; WAC is updated through the same engine.
- PO lines store UoM and placeholder VAT fields (VAT values are currently never populated).

**Gaps**

- **Receiving rejects over-receipt** (`purchase_routes.py` validates `planned <= outstanding`), while the requirements describe PO-flexible receiving with discrepancies. There is no discrepancy/approval record.
- **No supplier invoice or 3-way match** (PO ↔ GRN ↔ invoice), no payment terms application.
- **No requisitions**, no RFQ, no supplier price lists/contracts.
- **VAT columns are dead**: line creation does not set `vat_rate_id`, `vat_rate_pct`, `net_amount`, `vat_amount` or `gross_amount`, and `recalc_totals` only recomputes `quantity` and `unit_cost × quantity`.
- **No batch/expiry capture** at receipt; the auto-batch path is broken as described above.
- **`on_order_qty` is never maintained** when POs are created, received or cancelled; planning reads a permanently zero field.
- **No supplier performance** tracking (price, lead-time variance, fill rate), despite a chat tool named `get_supplier_performance`.

### 5.4 Planning

- Reorder suggestions are reorder-point based: `available = on_hand + on_order_qty`, recommended = ceil((gap + safety)/multiple) × multiple (`planning_routes.py:47-96`).
- Because `on_order_qty` and `committed_qty` are never written, suggestions ignore open purchase orders and reservations. This can cause duplicate orders or under-ordering.
- Planned POs are single-product headers with an optional multi-line child table; the head still carries backward-compatible product/quantity fields, so there are two representations of the same thing.
- There is no forecast model, no demand history weighting, no seasonality, no safety-stock service level, no MRP/BOM explosion.
- `Product.procurement_method` supports `MAKE`, but there is no manufacturing module.

### 5.5 Accounting and VAT

- Chart of accounts supports hierarchy, control/header flags, block-manual and per-account currency; balances are derived from posted journal lines.
- Journal posting validates that debit equals credit and that no header accounts are used.
- **Critical:** the whole accounting blueprint has **no authentication or permission decorators** (`accounting_routes.py` has 15 routes, zero auth). Anyone who can reach the app can create, post, reverse or delete journals and chart-of-accounts records. `created_by` is hardcoded to `1`.
- **No automatic postings** from stock, sales or purchasing. `JournalEntry` is only created by the manual API; grep shows no other constructor.
- **No invoices, payments, credit notes, AR/AP, aging, statements, bank reconciliation, trial balance, P&L, balance sheet, VAT return or period close.** Permissions such as `accounting:invoices:*` and document prefixes such as `SI`, `PI`, `CN` exist as placeholders.
- `JournalLine.reconciled` fields exist but there is no reconciliation workflow.
- No multi-currency: `currency` fields are labels only; there are no FX rates, base/foreign amounts, or revaluation.

### 5.6 Batch and serial tracking

Intended design (`docs/batch-serial-design.md`) is good: one table for batch/serial, FEFO consumption, traceability. Current state:

- The model/table omit `warehouse_id`, but the API and receipt path use it. Batch GET/POST is broken; batch creation on receipt fails silently (`stock_processor.py:894-921` catches and logs).
- `_auto_create_batch_from_in` also omits the required `location_id`, so even without the invalid keyword it would fail.
- OUT/MOVE/ADJUST never decrement batches; `StockLog.batch_id` is never set by posting.
- The unique constraint prevents a batch from existing in two locations.
- `/batches` has no route in `main.py`; the template is orphaned.
- There is no FEFO picker, no expiry block on sale, no serial uniqueness enforcement, no batch traceability report.
- Analytics "aging" uses the latest IN log per product, not batch age (`docs/DESIGN.md:290-291`).

**Conclusion: treat batch/serial as not implemented.** Either complete it or remove the UI/API and the misleading docs until it is real.

### 5.7 Units of measure

- One alternate sales UoM with an integer conversion factor per product; a helper `convert_uom_qty` exists but is not called anywhere.
- Transaction lines store `transaction_uom`/`transaction_qty` snapshots, but posting uses `quantity` directly.
- No UoM table, no purchase UoM, no rounding rules, no conversions between stocking/sales/purchase units. The requirements call for conversions; this is a stub.

### 5.8 RBAC, sessions and approvals

- User → one Role → permissions; `@permission_required` checks slugs and returns 403 for API, redirect for pages.
- Admin seed grants all permissions; Viewer gets `:list` slugs; new permissions are auto-granted to Admin.
- **`query:run` is never seeded**, so the query builder is inaccessible to every role, including Admin (`query_builder.py:67,85`; `system.py:233-294`).
- **`SYSALL` is described in `CONTEXT.md` but does not exist in code**; no bypass logic exists. The docs describe a security model the code does not implement.
- **Session timeout, critical-permission re-auth, MFA and per-warehouse scoping are absent** despite being described in the glossary/specs.
- Sidebar links are not permission-filtered; unauthorized users see admin/accounting links and get a flash/redirect on click.
- Two approval mechanisms exist: chat `pending.py` (in-memory, 30-min TTL, single-process only) and DB-backed `Notification` cards. The previous architecture review documents the permission/idempotency gap in the chat path.

### 5.9 Idempotency and concurrency

- `Idempotency-Key` is enforced on stock document create/update/delete/post and several admin/batch routes.
- It is **not** applied uniformly to sales orders, purchase receiving, accounting journals or approvals' document creation (the Notification table has its own unique key).
- Balance row locking is good; document-header posting is not locked, so two concurrent post attempts on the same draft can still race (the second sees status already POSTED only if the first committed; otherwise both may proceed).
- `pending.py` is explicitly single-process; deploying multiple workers breaks confirmation state.
- `DocumentSequence` first-insert race described in §4.8.

### 5.10 Documentation drift

| Document | Claim | Reality |
|---|---|---|
| `docs/business_logic.md` | WAC is not automatically calculated | WAC is blended in `post_in` and positive ADJUST |
| `docs/business_logic.md` | Confirm only updates status | Confirm now allocates (ADR 0003) |
| `docs/business_logic.md` | Idempotency not used by MOVE/ADJUST/SO | Stock routes apply it broadly |
| `docs/DESIGN.md` | MOVE/ADJUST engine needs wiring | Implemented in `StockProcessor` |
| `docs/batch-serial-design.md` | Batch routes missing | Routes exist but are broken |
| `docs/CONTEXT.md` | SYSALL, session timeout, critical permission | Not implemented |
| `docs/CONTEXT.md` | Price lists/customer prices specified | Pending, no models |

---

## 6. UI/UX review

### 6.1 Layout and navigation

- AdminLTE 3 shell: fixed dark sidebar, white navbar with approvals bell, AI assistant robot, user menu; content pages use AdminLTE cards, info boxes, DataTables and Chart.js.
- Sidebar groups: Dashboards, Operations (Stock IN/OUT/Transfer/Adjustment/Count/Transactions/Planning), Sales, Purchasing, Master Data, Accounting (VAT, Payment Methods, Chart of Accounts, Journal Entries), Reports (Stock Levels, Transaction History, Item Price Analysis, Query Builder), Analytics, Admin (Users & Roles, Settings).
- **Not permission-aware.** All authenticated users see every group; access failures happen after navigation.
- **Dead ends:** `/stock/count` returns a raw "Coming Soon" HTML string (`main.py:145-149`); `/products/list` does the same (`main.py:157-161`); `stock_in_backup_20260529.html` and `...b.html` are dead templates; `batches.html` has no route.
- **Naming inconsistency:** "/stock/transfer" page vs `MOVE` API/doc type; "Item Price Analysis" is the valuation report; "Transaction List" and "Transaction History" are different pages.
- Duplicate route aliases (`/products` vs `/products/list`, `/locations/stock` redirecting to warehouses) increase cognitive load and maintenance.

### 6.2 Forms and grids

- Consistent, compact master-detail pattern: select-then-act toolbar, DataTables with AJAX, Select2 product pickers filtered by warehouse, auto-default location/cost, draft save/load, toast feedback, native delete confirm.
- Sales order and stock document forms are powerful but **576–773 lines each with embedded JavaScript**, duplicated between IN/OUT/MOVE/ADJUST and between create/edit. High regression risk and hard to test.
- No unsaved-changes guard; navigating away loses edits.
- No inline field-level validation summary; server errors surface as toasts.
- No keyboard-first/scanner-first flow: product selection is a Select2 search, not "scan barcode → add line"; no quantity keypad pattern; no focus management for high-throughput receiving/picking.
- Printing uses `window.print()`; no print-specific templates, packing slips, GRNs or labels.

### 6.3 Responsiveness, mobile and offline

- AdminLTE/Bootstrap is nominally responsive, but the interaction design assumes a mouse and a wide screen: dense DataTables, small fonts (0.85rem), modals, side panels.
- **No offline capability** (no service worker, local queue or sync) despite the requirements requiring scanner offline mode.
- **No mobile scanner support** (camera or hardware), no scan-to-location/scan-to-product workflow.
- External dependencies (Google Fonts, CDN DataTables in `analytics.html`) mean the UI degrades on an isolated warehouse network; no SRI.

### 6.4 Accessibility and feedback

- Colour is the primary status signal (badges and info-box colours); no icon/label redundancy review.
- Modals and DataTables have no documented ARIA/keyboard audit; native `confirm()` dialogs are used for destructive actions.
- Approvals and chat are both fixed right-side panels at the same z-index (`base.html:46-52, 172-179`), so opening one over the other will overlap; the bell badge is the only discovery affordance.
- Loading/error states are inconsistent; several AJAX failures only log to console.

### 6.5 UX verdict

The UI is **good for an internal desktop tool built by a small team**, and the consistency of the document form pattern is a real asset. It is **not adequate for a warehouse-floor product**: no scanning, no mobile/offline, no pick/pack flow, weak permission-aware navigation, and growing inline-JS complexity.

**Recommendations (incremental, no big-bang rewrite):**
1. Make navigation permission-aware and remove dead links/pages.
2. Add a scan-first line entry mode to Stock IN/OUT/MOVE/ADJUST and a barcode lookup endpoint.
3. Extract form JS into modules (one document-form controller parameterised by type) and add Playwright tests for the five critical flows.
4. Add unsaved-changes guards and a shared error/validation renderer.
5. Replace native confirm with a consistent modal; add accessible labels and focus states.
6. If offline is truly required, plan a PWA/scanner client with a local queue and idempotent sync (the existing idempotency keys help).

---

## 7. User tools

| Tool | What exists | Assessment / gaps |
|---|---|---|
| **Dashboard** | KPI tiles, auto-refresh controls, charts, low-stock alerts, turnover and aging detail | Good operational view; low-stock query compares per-location balances to a per-warehouse reorder level, so counts can be duplicated/incorrect. Overlaps with Analytics and Planning. |
| **Analytics** | Summary, low-stock, monthly trend, category/warehouse split, aging, turnover | Useful and reasonably fast for small data; aging is product-level (latest IN), not batch-level; no sales/margin analytics. |
| **Reports** | Stock levels, transaction history, valuation/price analysis, backorders; CSV export via query builder | No financial statements, sales/purchase registers, customer statements, supplier scorecards, VAT return, stock-count variance, or scheduled/email reports. |
| **Query builder** | Visual wizard + raw SELECT, saved queries with parameters, CSV export, 100k row cap | Powerful; **permission slug `query:run` is never seeded**, so the page is inaccessible. Raw mode is SELECT/WITH-only with blocked tokens, but a privileged user can still run expensive queries. |
| **Chat assistant** | Read tools (stock, products, orders, partners, analytics) and write tools with confirmation; entity-aware side panel | Useful; write confirmation state is in-memory/single-process, and the previous review found missing execution-time permission and idempotency in the chat write path. |
| **RPA approvals** | Sema4 parses PO PDF/Word/text or adjust files; DB-backed notification cards; approve/fix/retry/cancel; idempotent; permissioned | Best-designed integration in the app. Needs durable job/queue semantics, email/notification delivery and a spec update for the double-registration issue documented previously. |
| **Admin** | RBAC matrix, users, VAT codes/rates, payment methods, accounts, journals, settings with audit log | Solid CRUD surface; no MFA, no password policy beyond 6 chars, no session management, no per-warehouse scoping, no data-retention controls. |
| **Batch screen** | Template and API | Orphaned/broken (see §5.6). |
| **Imports** | RPA file ingestion; query CSVs | No master-data import/export (products, prices, opening balances), no EDI/API for partners. |

---

## 8. Security, operations and quality

### 8.1 Authentication and authorization findings (fix before anything else)

| Severity | Finding | Evidence |
|---|---|---|
| **Critical** | Accounting API has no login or permission checks: accounts CRUD, journal CRUD, posting and reversal are anonymously reachable; journal creator is hardcoded to user 1 | `app/routes/accounting_routes.py` (15 routes, 0 auth decorators), lines 203–358 |
| **Critical** | Batch and allocation API has no auth: list/create/update/delete batches and create/release/fulfil allocations | `app/routes/inventory_routes.py` (11 routes, 0 auth decorators) |
| **Critical** | `/api/stock-transactions` list and delete are unauthenticated | `app/routes/stock_routes.py:253-284` |
| **High** | No CSRF protection anywhere; cookie-authenticated forms and JSON endpoints accept cross-site requests; Flask-WTF is not installed | `requirements.txt`, all templates |
| **High** | Default `SECRET_KEY` when env is unset; no secure/httponly/samesite cookie configuration | `app/__init__.py:20` |
| **High** | Production entry point is `app.run` (Werkzeug dev server) on `0.0.0.0` | `server.py` |
| **High** | Query builder permission never seeded; role model is one-role-per-user; no MFA, session timeout or critical-action re-auth despite docs | `system.py:233-294`, `auth.py`, `CONTEXT.md` |
| **Medium** | Service-token comparison in RPA lookup is not constant-time; token is a plain env string | `rpa_lookup_routes.py:17-24` |
| **Medium** | Customer/supplier bank details stored in plaintext; access only via RBAC slugs | `partner.py:28-33, 79-84` |
| **Medium** | Chat pending writes are in-memory and not shared across workers; confirmation path lacks execution-time permission/idempotency | `app/chat/pending.py`, previous architecture review |
| **Medium** | No rate limiting outside chat; no login throttling | `chat_routes.py` has a limiter; auth does not |

**Immediate hardening checklist**
1. Add a blueprint-level `before_request` requiring login (and a service-token exception where intended) to every API blueprint; then add explicit permission decorators to accounting, inventory and stock transaction routes.
2. Add Flask-WTF/CSRF protection (or a token check for JSON writes) and secure cookie flags.
3. Remove the default secret; fail startup if `SECRET_KEY` is missing in non-test environments.
4. Replace `app.run` with Gunicorn/Waitress behind Nginx/Caddy with TLS.
5. Seed `query:run` and decide who may use the query builder; add a query timeout/statement timeout.
6. Fix journal attribution and add an audit event for master-data changes.

### 8.2 Operations

- Docker Compose uses `network_mode: host` because of a host iptables constraint; there is no reverse proxy, TLS termination, health check or log aggregation.
- `server.py` contains an absolute Linux path and is not portable; `start.sh` assumes `uv` and a Linux venv.
- No CI pipeline; no automated lint, type check, migration check or test gate.
- No structured logging or metrics; only ad-hoc `current_app.logger` in one batch path.
- No background worker or scheduler; reports, backups, notifications and RPA retries are synchronous or absent.
- `backups/` and `check_db.py` exist as manual utilities; there is no documented backup/restore or retention policy.

### 8.3 Testing and quality

- 429 tests, including concurrency/locking, WAC, allocation, approvals, admin HTTP, query compiler and RPA flow — a strong base.
- Tests run against a real PostgreSQL database; this gives fidelity but makes CI harder and risks cross-test contamination.
- No front-end tests; no test for the accounting blueprint (which would have caught the auth and `created_by` issue), no test for batch routes, no migration round-trip test.
- No coverage measurement, no mutation/property tests for financial arithmetic.

---

## 9. Missing functional areas (obviously absent)

Priorities reflect production risk and business impact.

### P0 — production blockers

| Area | Why it matters | Evidence |
|---|---|---|
| Authentication on accounting/inventory/stock-transaction APIs | Financial and operational data is otherwise public | §8.1 |
| CSRF/session/deployment hardening | Standard web ERP baseline | §8.1 |
| Batch/serial repair or removal | Current UI/API promises a feature that silently does nothing | §5.6 |
| Query builder permission | Feature is dead for all roles | `system.py`, `query_builder.py` |
| Correct journal attribution | Audit and financial control | `accounting_routes.py:231` |

### P1 — core ERP capabilities

| Area | Missing pieces |
|---|---|
| **Accounts receivable / payable** | Sales invoices, purchase invoices, payments, allocations, credit notes, customer/supplier statements, aging, dunning. Permissions/prefixes already exist but no models/routes. |
| **Automatic accounting** | Postings from stock receipts/issues/adjustments, sales confirmation/shipment and purchase receipt; COGS/inventory valuation postings; period close and locked periods. |
| **Financial reporting** | Trial balance, P&L, balance sheet, cash flow, VAT return, account drill-down (account balance endpoint exists but is public). |
| **Pricing** | Price lists, price list lines with quantity breaks, customer groups, customer prices, validity windows, discount rules, price resolution audit. `CONTEXT.md` specifies all of it; none is implemented. |
| **Outbound execution** | Pick lists/waves, pack confirmation, shipments/packages, carrier and tracking, packing slips/labels, proof of delivery, sales returns/RMA, credit notes. |
| **Credit control** | Credit-limit enforcement, blocked customers, overdue hold, promise-to-pay. |
| **Batch/serial + FEFO** | Working receipt/issue/transfer/adjust integration, expiry blocking, serial uniqueness, traceability report, batch label printing. |
| **Stock counting** | Count sessions, count sheets, variance approval, cycle-count scheduling, count history (currently a "Coming Soon" page). |
| **Procurement depth** | Requisitions, RFQ/quote comparison, supplier price lists/contracts, over-receipt/discrepancy handling, 3-way match, supplier performance/OTIF. |
| **Planning** | Forecast tables and UI, safety-stock service levels, demand-driven replenishment, MRP/BOM if manufacturing is in scope. |
| **Units of measure** | UoM table, purchase/sales/stock conversions, rounding rules, conversion-aware receipts and issues. |
| **Attachments** | Generic document store (PO PDFs, GRNs, invoices, count sheets, adjustment evidence) linked to business records. |

### P2 — scale, safety and usability

| Area | Missing pieces |
|---|---|
| **Mobile/offline/scanner UX** | PWA or scanner client, barcode-first workflows, offline queue and sync, label printing. |
| **Notifications** | Email/SMTP configuration, external notifications, approval escalation, scheduled digests; only in-app cards exist. |
| **Master-data import/export** | CSV/Excel import for products, partners, opening stock, prices, charts of accounts; export templates. |
| **Audit** | Master-data change audit (products/prices/customers/suppliers), login/access audit, generic event log, before/after values. |
| **Reporting platform** | Saved reports, scheduled email delivery, dashboards per role, drill-through from KPI to transaction. |
| **Security admin** | MFA, session timeout, critical-action re-auth, password policy, per-warehouse data scoping, API tokens/webhooks, rate limiting. |
| **Background jobs** | Queue/worker, retries, dead-letter handling, scheduled tasks (reorder recalculation, aging snapshots, email, backups). |
| **Data integrity** | CHECK constraints, immutable posted documents, reversal links, soft-delete policy, period locks. |

### P3 — future scope

Multi-currency/FX and revaluation; multi-company/tenant; landed costs; consignment; quality management/QC holds beyond virtual locations; manufacturing/BOM; EDI; customer/supplier portals; localization (tax, language, date/currency); contract pricing; asset management.

---

## 10. Lessons learned

1. **A good transaction core is not enough; finance is the hard part.** The stock engine is the strongest part of the system, yet an ERP is judged by invoices, cash, tax and reporting — all missing.
2. **Authentication must be default-on, not per-route.** Two public blueprints and public stock-transaction reads are a direct consequence of opt-in decorators. Use a deny-by-default blueprint guard.
3. **Do not model a feature you do not finish.** Batch/serial has models, API, templates and docs, but the write path fails silently. Partial features are more dangerous than absent ones because users trust them.
4. **One aggregate, one write path.** ADR 0003 fixed sales allocation; the same consolidation is still needed for purchase receiving, credit checking, VAT calculation, pricing and journal postings.
5. **Snapshots and immutable logs are the right call.** Keep and extend them; add reversal links and reason codes.
6. **Natural keys need a rule, not a habit.** Static codes are good; names and mutable codes as keys are not. Apply the proposed PK standard consistently.
7. **Money must be Decimal.** Floats in WAC, line totals and balances are an audit finding waiting to happen.
8. **Database constraints are cheaper than route validation.** CHECK constraints and proper FKs would have caught several defects at write time.
9. **The UI stack is a strategic choice.** jQuery/AdminLTE got the product to demo, but scanner/offline/rich-grid requirements need a component framework or a deliberate HTMX/Alpine investment.
10. **Documentation without enforcement drifts.** SYSALL, session timeout, critical permissions, price lists and batch routes are all documented as if real. Treat docs as tests or mark them as proposals.
11. **Boring operational basics matter.** CI, typed schemas, background jobs, reverse proxy, secrets and backups are not optional for an ERP.
12. **Buy or integrate accounting.** Building double-entry, AR/AP, VAT and statements from scratch is a multi-year product. The bespoke value is warehouse execution.

---

## 11. Rebuild blueprint and recommendations

### 11.1 Target architecture

```mermaid
flowchart TB
  subgraph Client
    WEB[Web app<br/>React + TypeScript or Django templates]
    SCAN[Scanner/PWA client]
  end
  subgraph Backend["Modular monolith (Python)"]
    API[Typed API layer<br/>Pydantic/OpenAPI]
    IAM[Identity & access<br/>MFA, RBAC, audit]
    CAT[Catalog & pricing]
    INV[Inventory & batches]
    ORD[Sales & purchasing]
    FIN[Finance integration<br/>invoices, payments, GL]
    PLAN[Planning & forecasting]
    REP[Reporting & analytics]
    INT[Integrations<br/>RPA, EDI, email]
  end
  DB[(PostgreSQL)]
  REDIS[(Redis)]
  WORKER[Workers / scheduler]
  GL[External accounting<br/>Xero/QuickBooks/Sage or ERP module]

  WEB --> API
  SCAN --> API
  API --> IAM
  API --> CAT
  API --> INV
  API --> ORD
  API --> FIN
  API --> PLAN
  API --> REP
  CAT --> DB
  INV --> DB
  ORD --> DB
  FIN --> DB
  PLAN --> DB
  REP --> DB
  API --> REDIS
  REDIS --> WORKER
  FIN --> GL
  INT --> WORKER
```

### 11.2 Phased roadmap

**Phase 0 — security and correctness (days/weeks)**
- Deny-by-default auth guard on all API blueprints; add permission decorators to accounting/inventory/stock-transaction routes.
- CSRF, secure cookies, required secret; replace dev server.
- Fix `created_by` and add FKs on journal entries.
- Seed `query:run`; remove or guard dead routes.
- Repair or remove batch features; do not leave silent failures.
- Add CHECK constraints and move money math to `Decimal`.

**Phase 1 — finish the committed core (weeks)**
- Sales: VAT calculation, price resolution (start with retail + customer price), credit check, line-linked fulfilment, pick/pack/ship records, returns.
- Purchasing: maintain `on_order_qty`, allow over-receipt with discrepancy approval, batch/expiry capture, supplier invoice stub.
- Accounting: automatic postings for inventory and sales/purchase events; AR/AP invoice/payment tables; trial balance and VAT report. Strongly consider integrating an external ledger instead.
- Inventory: stock count/cycle count with variance approval and reason codes; FEFO batch consumption; barcode lookup and scan-first UI.
- Planning: forecast table + UI; fix on-order/committed.

**Phase 2 — scale and experience (months)**
- API-first client (React/TS or HTMX) with permission-aware navigation, shared form controllers, Playwright tests.
- Background workers for email, reports, RPA, backups; observability and CI gates.
- Reporting platform with scheduled exports and role-based dashboards.
- Mobile/offline scanner client if the warehouse floor requires it.

### 11.3 Decision guidance for "build a better system"

- **If the goal is a warehouse differentiator:** keep a bespoke WMS in Python, integrate accounting (Xero/QuickBooks/Sage), and invest in scanning/picking/offline UX and inventory accuracy. This is the lowest-risk path.
- **If the goal is a full ERP:** adopt ERPNext/Odoo (Python) or a commercial ERP and customise the warehouse workflows. Building finance, tax, multi-currency and compliance from scratch is rarely justified.
- **If rebuilding the current app:** Django + PostgreSQL + HTMX/Alpine (small team, server-rendered) or FastAPI + SQLAlchemy 2.0 + React/TS (API-first, richer UI). Use Pydantic, Decimal, Celery/RQ, pytest + Playwright, and CI from day one. The target API contract and migration path are detailed in [API-first approach](2026-12-05-api-first-approach.md).

---

## Appendix A — page inventory (main blueprint)

Dashboard; Products; Product detail; Stock IN/OUT/Transfer/Adjustment/Count (stub); Planning; Barcodes; Warehouses; Stock report pages (levels, transactions, valuation, backorders); Admin (settings, users, roles, permissions, VAT rates, payment methods, accounts, journal entries); Master customers/suppliers; Stock transactions; Sales orders list/new; Purchase orders list/new; Analytics; Query builder; Login/profile. See `app/main.py` and `app/templates/pages/`.

## Appendix B — test inventory

20 test modules, 429 test functions: accounting master data, admin HTTP, approvals/approvals panel, concurrency locking, document transactions, inventory balance, query builder/compiler, RPA upload/flow, sales ordering/orders, sellable inventory, stock allocation, stock out, stock processor create, warehouse query. Tests use the real PostgreSQL `warehouse` database (`tests/conftest.py`); there is no front-end or migration test.

## Appendix C — evidence index

- App factory/blueprints/config: `app/__init__.py`
- Models: `app/models/{accounting,order,partner,product,stock,system}.py`
- Transaction engine: `app/stock_processor.py`
- Sales policy: `app/sales_ordering.py`; ADR 0003
- Unauthenticated routes: `app/routes/accounting_routes.py`, `app/routes/inventory_routes.py`, `app/routes/stock_routes.py:253-284`
- Batch defects: `app/models/product.py:89-119`; `app/routes/inventory_routes.py:16-105`; `app/stock_processor.py:894-921`; migration `f1a2b3c4d5e6`
- Query builder gate: `app/query_builder.py:64-119`; `app/models/system.py:231-330`
- UI shell: `app/templates/layouts/base.html`; `app/templates/includes/sidebar.html`; `app/templates/pages/*`
- Deployment: `server.py`, `start.sh`, `docker-compose.yml`, `Dockerfile.warehouse`
- Prior review: `docs/reviews/2026-09-07-architecture-review.html`

---

*This review is intentionally critical. The transaction core and test coverage are genuine assets; the recommendations are about turning a promising inventory application into a trustworthy ERP.*
