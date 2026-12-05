# Technology Decision — Keep Python for the ERP Backend

- **Date:** 2026-12-05
- **Status:** Recommendation (derived from the whole-system review)
- **Related:** [Whole-system review](2026-12-05-whole-system-review.md), §3 and §11; [API-first approach](2026-12-05-api-first-approach.md)
- **Reviewed revision:** `main` @ `3263266`

## Question

> Is Python the best option for an ERP system that is primarily web based?

## Decision

**Yes — keep Python for the backend.** The language is not the limiting factor for this product at its stated scale, and the defects found in the review are architectural, procedural and security-related rather than runtime-related.

The changes worth making are **inside** the Python ecosystem:

1. Replace the minimal Flask composition with a stack that supplies security and structure by default — **Django** for a server-rendered application, or **FastAPI + SQLAlchemy 2.0 + React/TypeScript** for an API-first application.
2. Put finance behind a clear boundary: **integrate an accounting system or adopt an ERP finance module** instead of building AR/AP, VAT, statements and period close from scratch.
3. Add the missing engineering baseline: typed schemas (Pydantic/Marshmallow), `Decimal` money, background workers, CI, and observability.

## Why Python is not the constraint

### Volume

The stated requirement is approximately 500 transactions/day, with a 10× growth target over five years. That is a very small load for Python + PostgreSQL. ERP transaction latency is dominated by database round-trips, row locks and I/O — not interpreter throughput. The current concurrency mechanism (`SELECT ... FOR UPDATE` on inventory balances) is implemented in the database, where it belongs.

### Nature of the defects

The review's P0/P1 findings are not performance problems:

- unauthenticated accounting/batch APIs,
- missing CSRF and production hardening,
- broken batch write paths,
- absent pricing, invoicing and returns modules,
- float arithmetic for money,
- no CI or background jobs.

None of those are fixed by choosing TypeScript, Java, C# or Go. A rewrite in another language with the same design would reproduce the same gaps later.

### Ecosystem fit

Python is a good ERP language:

- SQLAlchemy/Alembic provide mature transactional persistence and migrations.
- pandas/openpyxl are convenient for imports, reconciliations and ad-hoc reporting.
- Odoo and ERPNext are Python-based reference implementations and potential integration/replacement targets.
- Hiring and long-term maintainability are generally easier than with niche stacks.

### Where Python is genuinely weaker

- **Static typing**: less compile-time protection unless mypy/Pydantic are used consistently. The current codebase shows the symptom: stringly typed statuses, ad-hoc dict payloads, late failures.
- **Front-end**: Python does not solve the scanner/mobile/rich-grid requirements; that is a separate front-end decision.
- **Accounting frameworks**: there is no dominant Python accounting library, which is why the build-vs-integrate decision matters more than the language.

## Alternatives and when they win

| Option | When it is the better choice | Trade-offs for this product |
|---|---|---|
| **Python + Django** | Rebuilding the current server-rendered application; small team; want auth, CSRF, forms, admin, migrations and permissions built in | ORM is less expressive than SQLAlchemy for complex reporting; still need Pydantic/service discipline for API-first |
| **Python + FastAPI + SQLAlchemy 2.0 + React/TS** | API-first product with multiple clients (web, scanner, partners) | Two languages, more moving parts, requires strong front-end skills |
| **TypeScript end-to-end (NestJS + React)** | Team is already TypeScript-native; one language across the stack | Weaker ERP/finance libraries; ORM/transaction sharp edges; full rewrite cost |
| **C# / .NET + React or Blazor** | Enterprise integration, strong typing, long-lived product with Microsoft ecosystem | Higher ceremony; licensing/ecosystem considerations; rewrite cost |
| **Java / Kotlin + Spring Boot** | Large integration-heavy ERP with dedicated platform team | Heaviest development and deployment overhead |
| **Go** | High-throughput infrastructure services | Poor fit for ERP domain, reporting and UI; development cost outweighs runtime gains |
| **Adopt ERPNext/Odoo** | The business needs full ERP finance/procurement/manufacturing | Customisation effort moves to the ERP framework; warehouse differentiation may be constrained |

## Recommendation

### Keep

- Python as the backend language.
- PostgreSQL as the system of record.
- A modular monolith — **not** microservices.
- The existing transaction-core concepts: document model, immutable stock log, snapshots, pessimistic locking, idempotency keys.

### Change

| Area | From | To |
|---|---|---|
| Web framework | Flask with hand-rolled auth/validation | Django, or FastAPI + typed DTOs |
| API | Ad-hoc JSON and 174 route decorators | Versioned OpenAPI contract + application use cases ([API-first](2026-12-05-api-first-approach.md)) |
| Front end | AdminLTE + jQuery + inline scripts | React/TypeScript, or HTMX/Alpine if staying server-rendered |
| Money | `float` in WAC, totals and reports | `Decimal` end-to-end with one rounding policy |
| Async work | Synchronous requests only | Redis + Celery/RQ/Dramatiq for email, imports, reports, RPA and accounting sync |
| Finance | Manual journals only | Integrate Xero/QuickBooks/Sage, or adopt an ERP finance module |
| Quality | No CI | CI with pytest, mypy, lint, migrations and contract tests |
| Deployment | `app.run` + host networking | Gunicorn/Waitress behind Nginx/Caddy with TLS and secrets |

### Conditions that would change the decision

- If the team is already TypeScript-native and hiring Python is harder than keeping one language, **TypeScript end-to-end** becomes credible.
- If the product must integrate deeply with a Microsoft or Java enterprise estate, **.NET or Spring** may be justified.
- If the scope is a full ERP rather than a warehouse-centric system, **adopt an ERP** and customise; do not rebuild finance in any language.

## Consequences

- The current investment in Python models, tests and domain knowledge is preserved.
- The security and structure gaps are addressed by framework and process choices, not by a language migration.
- The rebuild effort focuses on missing domain capabilities (pricing, finance, outbound execution, batch/serial) and UX rather than on translating code.

## References

- [Whole-system review](2026-12-05-whole-system-review.md) — §3 (technology), §4 (data model), §9 (missing areas), §11 (rebuild blueprint).
- [API-first approach](2026-12-05-api-first-approach.md) — target API and migration path.
- [Architecture review, 2026-09-07](2026-09-07-architecture-review.html) — duplicated sales/RPA paths that motivate a single use-case boundary.
