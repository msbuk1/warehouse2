# API-First Approach

- **Date:** 2026-12-05
- **Status:** Recommendation (target design; not yet implemented)
- **Related:** [Whole-system review](2026-12-05-whole-system-review.md) §11; [Technology decision](2026-12-05-technology-decision.md); [Architecture review, 2026-09-07](2026-09-07-architecture-review.html)
- **Reviewed revision:** `main` @ `3263266`

## What API-first means here

API-first does **not** mean "the app returns JSON" or "split into microservices". It means:

1. The **API contract is the product boundary**. It is designed and reviewed before implementation.
2. **Every client uses the same use cases** — web UI, chat assistant, Sema4 RPA, scanner/PWA and future partner integrations.
3. Backend code is organized around **application use cases**, not around database tables or HTTP routes.

It is a way to ensure each business rule has exactly one owner and one invocation path.

## Why this project needs it

- **Clients are already plural.** The browser, chat engine, Sema4 action server and query builder all access the same domain. Today they do so through different routes and, historically, through duplicated implementations.
- **Duplication is proven, not hypothetical.** The 2026-09-07 review found Sales Order construction and allocation implemented three times with drifted shortfall semantics. A single confirm use case behind one contract prevents that class of defect.
- **Finance integration is inevitable.** Invoices, payments and accounting sync need stable commands and events, not screen-driven database writes.
- **A scanner/PWA or partner API will arrive.** Designing the boundary now avoids a second hidden API later.
- **The current surface is already large but untyped.** 174 route decorators exist with no OpenAPI contract, inconsistent errors and manual JSON parsing.

## Target layering

```mermaid
flowchart LR
  WEB[Web UI] --> API
  SCAN[Scanner / PWA] --> API
  CHAT[Chat + RPA] --> API
  PARTNER[Partners / EDI] --> API
  API[Versioned API<br/>OpenAPI contract] --> UC[Application use cases]
  UC --> DOM[Domain modules<br/>inventory, sales, purchasing, finance]
  DOM --> DB[(PostgreSQL)]
  UC --> OUTBOX[Outbox]
  OUTBOX --> WORK[Workers]
  WORK --> EXT[Accounting, email, webhooks]
```

| Layer | Responsibility | Must not |
|---|---|---|
| **Transport (HTTP)** | Auth, request parsing, DTO validation, status codes, serialization | Contain business rules or query the ORM |
| **Application use cases** | Transaction boundary, orchestration, permission checks, audit | Know HTTP request objects |
| **Domain modules** | Pricing, allocation, VAT, WAC, credit, state transitions | Depend on Flask/HTTP |
| **Infrastructure** | SQLAlchemy repositories, PostgreSQL, queues, external services | Leak persistence models into API payloads |

The key rule: **routes never talk to models directly.** That is the central difference from `accounting_routes.py`, `sales_routes.py` and `stock_routes.py` today.

## Contract standards

### 1. OpenAPI is the source of truth

- Author/review the OpenAPI 3.1 document before implementation.
- Generate server stubs and client SDKs (especially a TypeScript client for the UI/scanner).
- CI validates that the implementation still matches the spec.
- Suggested tooling on the current stack: FastAPI/Pydantic, Django Ninja, or `flask-smorest`/`flask-openapi3`. For a rebuild: FastAPI or Django Ninja.

### 2. Use-case endpoints, not generic CRUD for documents

```text
POST /api/v1/stock-documents
POST /api/v1/stock-documents/{id}/post
POST /api/v1/stock-documents/{id}/reverse

POST /api/v1/sales-orders
POST /api/v1/sales-orders/{id}/confirm
POST /api/v1/sales-orders/{id}/allocations
POST /api/v1/sales-orders/{id}/fulfilments

POST /api/v1/purchase-orders/{id}/receipts
POST /api/v1/stock-counts/{id}/approve
```

Avoid `PUT /sales-orders/{id}` with `{"status": "CONFIRMED"}`. That hides allocation, validation and audit rules inside a generic update. CRUD remains appropriate for genuinely simple master data (categories, barcodes, payment methods).

### 3. DTOs and value formats

- No ORM objects in payloads.
- Money as decimal strings: `"unit_price": "12.50"`.
- Timestamps as ISO-8601 UTC.
- Explicit enums, not free-text status.
- Stable IDs; expose `public_id` only where external enumeration is a concern.
- Reject unknown fields by default; validate lengths, ranges and cross-field rules.

### 4. One error envelope

Prefer RFC 9457 problem details:

```json
{
  "type": "https://warehouse/errors/insufficient-stock",
  "title": "Insufficient stock",
  "status": 409,
  "code": "INSUFFICIENT_STOCK",
  "detail": "Product SKU-101 has 4 sellable units at A-01-02; 10 requested.",
  "errors": [
    {"field": "lines[0].quantity", "message": "exceeds available stock"}
  ],
  "request_id": "req_01J..."
}
```

Rules:

- 400 = malformed/validation, 401 = unauthenticated, 403 = forbidden, 404 = not found, 409 = state conflict, 422 = semantic validation, 429 = rate limited.
- Never return HTML or stack traces from API routes.
- Include a request ID and log it.

### 5. Idempotency and concurrency are contract features

- Require `Idempotency-Key` on all state-changing requests; store key + user + method + path + response (the `idempotency_keys` table already exists).
- Use `If-Match` with an aggregate version for edits to headers and master data.
- State-transition endpoints must fail cleanly on wrong state (`409 ORDER_NOT_DRAFT`), not duplicate allocations.
- Lock the document header as well as balance rows during posting, or use a version/status check with `UPDATE ... WHERE status = 'DRAFT'`.

### 6. Long-running work returns `202 Accepted`

Imports, report generation, RPA retries, bulk reorder calculation and accounting sync must not hold an HTTP request open:

```text
POST /api/v1/imports            -> 202 { "job_id": "...", "status_url": "/api/v1/jobs/..." }
GET  /api/v1/jobs/{id}          -> 200 { "status": "running|succeeded|failed", "result": {...} }
```

### 7. Events for integration

Use a transactional outbox written in the same transaction as the state change, then publish with a worker:

- `stock.posted`, `stock.reversed`
- `sales_order.confirmed`, `sales_order.fulfilled`
- `purchase_order.received`
- `invoice.issued`, `payment.received`
- `stock_count.approved`

Accounting sync, email and external webhooks subscribe to events instead of polling tables.

### 8. Authentication and authorization

- Web: session cookie with CSRF protection.
- Service clients (RPA, EDI): OAuth2 client credentials or scoped bearer tokens.
- Every endpoint declares its required permission slug; map to the existing RBAC model.
- Warehouse/location scoping belongs in the token/claims and repository filters, not in ad-hoc route code.
- Audit every command: actor, request ID, aggregate ID, before/after state where appropriate.

### 9. Versioning and compatibility

- `/api/v1` from day one.
- Additive changes are preferred; breaking changes get a new version.
- Deprecation windows are documented and announced in the OpenAPI spec.
- Keep the old `/api/*` routes as compatibility adapters until clients migrate, but do not add new business logic there.

### 10. Read models and reporting

- Operational reads (order detail, stock availability) can be endpoint-per-view.
- Reporting should be an explicit read-model API (`/reports/stock-valuation`, `/reports/sales-register`) or job-based export.
- Do not expose arbitrary SQL through the product API. The current query builder should be restricted to a dedicated reporting role, with a statement timeout and row cap, or replaced by curated report endpoints.

## Domain surface

| Domain | API-first shape |
|---|---|
| Catalog | `/products`, `/categories`, `/product-types`, `/barcodes`, `/price-lists` — CRUD acceptable |
| Inventory | `/stock-documents` + `/post`, `/reverse`; `/stock-counts` + `/approve`; `/batches` read/issue |
| Sales | `/sales-orders` + `/confirm`, `/allocations`, `/fulfilments`, `/invoices` |
| Purchasing | `/purchase-orders` + `/confirm`, `/receipts`; `/supplier-invoices` |
| Finance | `/invoices`, `/payments`, `/credit-notes`, `/journals`; external ledger sync via events |
| Planning | `/reorder-suggestions`, `/forecasts`; recommendations are read models, approval is a command |
| Reporting | `/reports/...` and `/jobs` for exports |
| Admin | `/users`, `/roles`, `/settings`; never expose raw config secrets |

## Client strategy

| Client | How it uses the API |
|---|---|
| Web UI | React/TypeScript consuming the OpenAPI client, or Jinja views calling the same application services in-process (pragmatic interim) |
| Scanner/PWA | Typed client, offline queue, idempotent sync of stock movements |
| Chat assistant | Tools call application use cases/API, not ORM models |
| Sema4 RPA | Service token; parse actions remain stateless; approvals invoke the same create/confirm use cases |
| Partners/EDI | Versioned endpoints or webhooks; no screen-scraping |

The web UI must not bypass the API/use-case layer to write business state, even if it renders on the server. Reading through the ORM for a page is acceptable; writing must go through the use case.

## Testing strategy

- **Contract tests** — Schemathesis/Dredd against the OpenAPI spec.
- **Authorization matrix** — for every endpoint, assert 401/403/200 per role; this would have caught the current public accounting API.
- **Idempotency/concurrency** — retry the same key; post the same document twice; race two allocations.
- **Domain tests** — pricing, VAT, WAC reversal, allocation, credit control, state machines.
- **Front-end tests** — Playwright for the five critical flows (receive, move, adjust, sell, ship).
- **Migration checks** — apply migrations from empty and from the previous release in CI.

## Migration path (incremental)

1. **Extract application services.** Move `sales_ordering`, `stock_processor`, receiving and journal posting behind use-case functions. Routes become adapters. This alone removes duplication.
2. **Add typed DTOs and OpenAPI** on new endpoints. Wrap existing `/api/*` responses as legacy adapters under `/api/v1`.
3. **Guard everything.** Add deny-by-default auth plus explicit permissions before exposing v1.
4. **Converge clients.** Chat/RPA call the same services; Jinja pages call services in-process initially; new UI consumes the contract.
5. **Add contract tests and generate a TypeScript client** before building a new front end.
6. **Retire legacy routes** domain by domain once callers have moved.

## Anti-patterns to avoid

- Exposing ORM models or database columns directly.
- Generic `PUT` that changes workflow state.
- One endpoint per screen, with the screen composing business rules.
- Duplicating the API per client (web vs chat vs RPA).
- Returning different error shapes per module.
- Putting business logic in Jinja, JavaScript or chat tools.
- Using API-first as a justification to split into microservices.
- Launching a public/partner API before auth, versioning and idempotency are in place.

## Trade-offs

- Upfront contract design and versioning discipline.
- Temporary duplication while legacy routes and v1 coexist.
- More layers than "route → model", which feels slower for trivial CRUD.
- Requires client-side handling of async jobs and conflicts.

For Warehouse, the benefits outweigh these costs because the clients are already plural and the domain has proven duplication. API-first is primarily a **governance mechanism** for business rules, not a transport technology.

## Adoption checklist

- [ ] Pick the implementation tool (FastAPI/Django Ninja/flask-smorest) and generate the first OpenAPI spec.
- [ ] Define the error envelope, money format, ID policy and pagination conventions.
- [ ] Extract sales confirm/allocate/fulfil and stock post/reverse into use cases.
- [ ] Add deny-by-default authorization and an endpoint permission matrix.
- [ ] Require idempotency keys on every write; add `If-Match` for edits.
- [ ] Add an outbox and one worker for async jobs/events.
- [ ] Add contract, authorization and concurrency tests to CI.
- [ ] Migrate one client (chat/RPA) to the use cases; then the web UI.

## References

- [Whole-system review](2026-12-05-whole-system-review.md) — current-state evidence and priorities.
- [Technology decision](2026-12-05-technology-decision.md) — stack choice and rationale.
- [Architecture review, 2026-09-07](2026-09-07-architecture-review.html) — duplicated sales/RPA paths and approval gaps.
- ADR 0003 — sales ordering construction/allocation consolidation.
- OpenAPI 3.1, RFC 9457 (Problem Details), RFC 9110 (HTTP semantics/conditional requests).
