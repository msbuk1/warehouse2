# Warehouse 2 ERP Core — Domain Slice Plan

- **Initiative:** `warehouse2-erp-core`
- **Status:** Features 01–22, 24–25, 27, 28, 30, 38, 40 and 41 are implemented. Feature 48 is in progress (slice 1 provider plumbing built; slice 2 read-only assistant in progress). Feature 23 is in progress (design agreed 2026-12-30; not built). Feature 26 is not started; 00 go-live is not started and built last.
- **Sources of truth:** [`CONTEXT.md`](../../CONTEXT.md), [`docs/00-domain/ERP_DOMAIN_MODEL.md`](../../docs/00-domain/ERP_DOMAIN_MODEL.md), [`docs/01-requirements/README.md`](../../docs/01-requirements/README.md), ADRs 0001–0047 in [`docs/adr/`](../../docs/adr/).
- **When this plan and the model disagree:** the model wins. When the model and an ADR disagree, the later ADR wins.

## Overview

This plan turns the canonical ERP rules into 32 dependency-ordered vertical slices. Each slice has one owning aggregate, a write path through a use case, its own API, the screens it needs, and tests named after the rule IDs it implements. The slices follow the real business checkpoints — master data, ledger, stock, buying, selling, planning and reporting — rather than technical layers. Feature 30 (bulk sales-chain actions) is an additive worklist slice built on features 15–17 with no new migration.

The ordering is deliberate. Nothing that posts to the ledger starts before the ledger and its account determination exist. Nothing that moves stock starts before the stock engine exists. Nothing that invoices starts before receipts or shipments exist. The dependency table shows what can run in parallel and what must wait.

## Confirmed decisions

These are settled and are not reopened by this plan:

| Decision | Record |
|---|---|
| General ledger is built in-house; there is no external ledger. | ADR-0004 |
| The database is rebuilt from the canonical model; the legacy `warehouse` database is read-only reference. | ADR-0005 |
| Purchase and sales orders share status codes `10 Planned`, `20 Entered`, `30 Confirmed/Acknowledged`, `40–70` fulfilment, `90 Closed`, `99 Cancelled`. `30` means our confirmation has been sent. There is no `25 Released`. | ADR-0006 |
| GRNs, stock movements and adjustments, journals, invoices and payments commit on entry and are immutable. Corrections use reversal, credit note or return. `DRAFT` remains only for planned POs and stock count sessions. Approval applies only to order confirmation, planned PO release and stock counts. | ADR-0007 |
| Planned POs are separate P2I records. Release creates a purchase order at `20 Entered` and links both records; release is idempotent. | ADR-0008 |
| The query report writer is a permissioned, read-only reporting tool for the dedicated reporting role, with a read-only database role, statement timeout, row cap and audit. | ADR-0009 |
| GL accounts are resolved through a central rule table; the effective account is visible on the master record. AR/AP control sits with the customer/supplier, VAT accounts with the VAT code, and GRNI/VAT clearing/year-end clearing are company-level. Non-stock lines can share stock documents and skip stock steps. | ADR-0010 |
| A fiscal year has 12 monthly periods. AR cuts off at month end, AP has a configurable grace window, and cash/GL post until the period closes. Invoices carry a document date and an accounting date; a late purchase invoice posts in the current period with a late flag. Year-end close is user-initiated and posts a flagged closing entry through year-end clearing into retained earnings; TB and P&L exclude closing entries by default. | ADR-0011 |
| Journal templates are reusable line sets. Recurring journals produce calendar suggestions for the user to post and schedule an automatic reversal on a set day of the following period. There is no approval step. | ADR-0012 |
| Every generated document line references its source document line, not just the source header. Links are immutable, parent counters are rollups, and a derived `document_chain` view drives related documents and traceability. | ADR-0013 |
| SO and PO headers support flat, weight and volume charges. Each charge resolves its own account through 06A; purchase charges are expensed and sales charges are income. Landed cost and freight-forwarder amortisation are out of scope for v1. | ADR-0014 |
| Opening balances load through one privileged, audited cutover path. The trial balance posts as one journal excluding the AR, AP and inventory control accounts; opening AR/AP items post their gross outstanding with no VAT posting and are excluded from VAT returns and cutoffs; opening stock posts an `IN` movement. Sign-off requires the detail to equal the control lines and the Opening Balance account to be zero. | ADR-0015 |
| Data loading uses one shared CSV engine with multi-file owner sessions, validator-generated templates, mapping profiles, recipes/aliases, one issue model, dependency-ordered migration sets, atomic master batches and document-atomic transactional loads. Validation may run as an asynchronous job. Two-checksum replay and execution-plan comparison protect commits. Mass-change batches reverse only when their approved plans contain updates and no creates; transactional batches reverse per document through normal compensating commands and refuse progressed documents. Orders load as fully validated Planned without approval bypass. The batch owns committed evidence and history; import never deletes. | ADR-0016, amended 2026-12-30 |
| A payment run proposes due supplier invoices, nets off credits and debit notes, is reviewed and confirmed (no approval), posts one payment per supplier through the feature-12 aggregate, and produces one bank file and remittances. The file format is DEC-32. | ADR-0017 |
| Statements are built from posted records only, stored per version and delivered as PDFs. Reminder policies produce suggestions that a user releases; the scheduler never sends. Paid, disputed, held and promised accounts are excluded, and credit holds block new acknowledgments. | ADR-0018 |
| Accounting dimensions are a generic registry (values flat in v1) captured on journal lines and document lines. Resolution is explicit line → source line → source header → master default → dimension default. Required dimensions can be enforced for all postings or P&L only; reports filter and group by dimension. | ADR-0019 |
| Budgets are versioned per fiscal year, by account, period and dimension, with one active budget per year. Active budgets are read-only; variance is actual minus budget and reconciles to the P&L. Budgets never post. | ADR-0020 |
| The VAT return is exported as a CSV with the period, due date and boxes 1–9 for the accountant or bridging software. v1 does not submit to HMRC and stores no HMRC credentials. | ADR-0021 |
| A write-off is a journal from the AR control to the company write-off account, reconciled to the invoice by an allocation. It is not a payment and not a separate document; a full write-off sets `WRITTEN_OFF`, VAT relief is left to the accountant. | ADR-0022 |
| Document files are stored once, content-addressed, under a configured root with metadata in PostgreSQL. Attachments are append-only, permissioned and superseded with a reason; nothing is hard-deleted. A metadata search returns only files on records the user may view. | ADR-0023 |
| WAC is calculated at goods receipt at PO cost. The purchase invoice clears GRNI and posts price variance; it does not re-blend WAC. | DEC-02, `CONTEXT.md` |
| COGS posts at shipment; revenue posts at invoice issue. | DEC-03, `CONTEXT.md` |
| FEFO where expiry is tracked, FIFO otherwise, configurable per product. Sellable stock excludes virtual locations. | DEC-04, DEC-21, `CONTEXT.md` |
| No implicit god mode; privileged access is explicit, time-bound and audited. MFA and re-authentication apply to administrators and finance users. | DEC-26, DEC-27, `CONTEXT.md` |
| v1 is single-company, GBP only, no FX. | X-01, DEC-18 |
| Money and quantities use `Decimal`, never floats; money is `NUMERIC(18,4)`, UoM precision governs quantities. | X-02, X-04, DEC-19 |
| Close-short (`40 → 90`) requires a reason and audit; it is not an approval. | ADR-0007 |

DEC-02/03/04/26/27 are recorded as decided in `CONTEXT.md`, model §11 and `docs/01-requirements/README.md`; feature 01 reconciled the two records and removed the stale wording. DEC-19 and DEC-20 were likewise listed as open in model §11 and the requirements README until ADR-0025 recorded them as decided (implemented in features 01/04 and 03); those documents no longer list them as open, and their open-gate lists now match the Decision gates table below. No behaviour was changed by those edits.

## Decision gates

Open decisions must be signed off before the affected feature starts. A gate is not a feature; record the sign-off as an ADR or a dated decision note, then start the slice.

| Decision | Status | What it settles | Blocks |
|---|---|---|---|
| DEC-01 | Recorded | R2R naming | — |
| DEC-02 | Recorded | Receipt-driven WAC | — |
| DEC-03 | Recorded | COGS at shipment | — |
| DEC-04 | Recorded | FEFO/FIFO per product | — |
| DEC-05 | Recorded (ADR-0032) | Lot number unique per product; one lot can split across locations, balances per location | 08, 10, 16 |
| DEC-06 | Recorded (ADR-0033) | Always decrement balance and lot balance together | 07, 08 |
| DEC-07 | Recorded | One default price list per customer group in v1 | — |
| DEC-08 | Recorded (ADR-0035) | Reorder point already includes safety stock; never added twice | 18 |
| DEC-09 | Recorded (ADR-0034) | Over-receipt posts; flagged as discrepancy outside a configurable tolerance | 10 |
| DEC-10 | Recorded | Cancel only before shipment | — |
| DEC-11 | Recorded | Planned PO statuses and header/line model | — |
| DEC-12 | Recorded (ADR-0036) | Forecast unique per product + warehouse + period | 18 |
| DEC-13 | Recorded (ADR-0037) | Stock count session: submit, approve, then post; no direct adjustment | 20 |
| DEC-14 | Recorded (ADR-0038) | Invoice per shipment; track `quantity_invoiced`; never over-invoice | 17 |
| DEC-15 | Recorded (ADR-0039) | Operational close after shipped and invoiced; payment separate | 17, 21 |
| DEC-16 | Recorded (ADR-0040) | Overpayments held as unapplied party credit, applied later | 12 |
| DEC-17 | Recorded (ADR-0041) | Credits sit on account; invoices settle only when payment/credit is reconciled to them | 12, 17 |
| DEC-18 | Recorded (ADR-0045) | GBP only in v1; currency fields reserved, no FX | — |
| DEC-19 | Recorded | Decimal quantities with UoM precision | — |
| DEC-20 | Recorded | Multiple roles/permission grants; segregation of duties | — |
| DEC-21 | Recorded | Sellable stock excludes virtual locations | — |
| DEC-22 | Recorded | Negative stock default and override | — |
| DEC-23 | Recorded | Purchase invoice `RECORDED`, sales invoice `ISSUED` | — |
| DEC-24 | Recorded (ADR-0042) | Per-line stocked return with disposition, or non-stocked RMA credit-only on evidence | 17 |
| DEC-25 | Recorded (ADR-0043) | Price variance to PPV; capitalisation only by policy (none in v1) | 11 |
| DEC-26 | Recorded | No implicit god mode | — |
| DEC-27 | Recorded | Session timeout, MFA, re-authentication | — |
| DEC-28 | Recorded (ADR-0044) | Invoice date is the tax point in v1 | 17, 21 |
| DEC-29 | Recorded | Global product WAC in v1 | — |
| DEC-30 | Recorded | Approval applies only to commitments, planned POs and counts; thresholds configured per document type | — |
| DEC-31 | Recorded | Credit limit blocks by default; permissioned override with reason | — |
| DEC-32 | Recorded | Payment-run output: BACS Standard 18 | — |
| DEC-33 | Recorded | VAT default priority: product vs partner default VAT code | — |

ADR-0009, ADR-0010, ADR-0011, ADR-0012, ADR-0013, ADR-0014, ADR-0015, ADR-0016, ADR-0017, ADR-0018, ADR-0019, ADR-0020, ADR-0021, ADR-0022, ADR-0023, ADR-0024, ADR-0025, ADR-0026, ADR-0027, ADR-0028, ADR-0029, ADR-0030, ADR-0031, ADR-0032, ADR-0033, ADR-0034, ADR-0035, ADR-0036, ADR-0037, ADR-0038, ADR-0039, ADR-0040, ADR-0041, ADR-0042, ADR-0043, ADR-0044 and ADR-0045 are recorded policies, not open gates. All DEC-01…DEC-33 gates are now recorded; sequencing is governed purely by feature dependencies.

## Stack

Fixed; do not relitigate.

- **Backend:** Python 3.12+, FastAPI, Pydantic v2, SQLAlchemy 2.0 typed sync sessions, Alembic, psycopg 3.
- **Database:** PostgreSQL 17+ native on the development machine. No Docker. The new `warehouse2` database only; never the legacy `warehouse` database.
- **Frontend:** React + TypeScript + Vite, TanStack Router and TanStack Query, React Hook Form + Zod, Tailwind CSS + shadcn/ui.
- **API:** API-first `/api/v1`; generated TypeScript client from `/openapi.json`.
- **UI contract:** [`DESIGN.md`](../../DESIGN.md). Four themes (light, dark and a colour-blind version of each) and two spacings, chosen by each user; light and comfy are the defaults. Rounded controls and cards, Inter type, plain sentence case (existing screens change area by area), single-open accordion navigation, and no right-click or overflow menus in v1 (ADR-0050, feature 38).

**Implementation note (2026-12-20): two business themes.** COBALT and PETROL replaced MERIDIAN after the user approved both. The theme keys are `cobalt` and `petrol`, with `cobalt` as the default and cookie fallback. `app_user.theme` accepts only NULL, `cobalt` or `petrol`. Migration `20261220_0051` maps existing non-null theme preferences to `cobalt` and applies the constraint. The earlier AS/400, Classic, Nord, Gruvbox and Solarized palettes remain removed.

**Implementation note (2026-12-27): modern look.** Feature 38 replaces COBALT and PETROL with the `standard` and `colour-blind` themes. Migration `20261227_0058` maps existing non-null theme preferences to `standard`.

## Global constraints

1. **One aggregate, one write path.** Routes and integrations call a use case or domain service; nothing writes domain tables directly.
2. **Decimal only.** Money and quantities cross the API as decimal strings or JSON numbers backed by `Decimal`; no binary floats. `ROUND_HALF_UP`; line values rounded to 2 dp, unit prices/costs stored at 4 dp.
3. **Every state change is a named command.** No generic status update. Encode allowed transitions in code and reject invalid transitions with a domain error.
4. **Editable aggregates carry a version/ETag.** Concurrent edits return `409`. Writes carry an `Idempotency-Key`; retries return the original result.
5. **Document numbers are unique and never reused:** `PREFIX-YYYYMMDD-NNN`, generated per type and day.
6. **Audit everything.** Every state change and master-data change records actor, timestamp, source document and before/after values where non-financial. Stock logs, posted journals and audit records are append-only.
7. **Master data is deactivated, not deleted, once referenced.** Codes are immutable after use. Effective-dated reference data is interpreted against the document date, not today.
8. **Deny by default.** Every endpoint declares a permission scope. Roles are bundles of permissions. Segregation of duties is enforced where the policy requires it.
9. **Events go through a transactional outbox.** Cross-domain effects publish events; integrations consume events or the API, never the database.
10. **Reports are read-only and use posted records only.** Long exports are asynchronous jobs (`202` plus `/api/v1/jobs/{id}`). The query builder (feature 22) is the only ad-hoc SQL path and is restricted to the dedicated reporting role, a read-only database role, statement timeout, row cap and audit.
11. **Every rule ID gets a test.** Name it for the rule, for example `test_O2C_18_credit_limit_blocks_confirmation`. Property tests cover totals, VAT, allocation and WAC; concurrency tests cover posting.
12. **Migrations are reversible and reviewed.** Do not edit an applied migration. Test from an empty database and from the previous revision.
13. **UI follows `DESIGN.md`.** Every screen works in all four themes and both spacings. Keep the measured colours, spacing, components and patterns. Do not introduce another visual language.
14. **No v1 scope creep:** no multi-company, FX, payroll, fixed assets, manufacturing/MRP, e-commerce, portals, mobile apps or offline mode.
15. **Every posting resolves its nominal account through the R2R account-determination service.** No posting code hard-codes an account. The resolved account and rule trace are stored with the journal, and the master record shows the effective account.

## Domain and data model

The full entity list and relationships are in the canonical model. This is the aggregate view used by the slices.

| Domain | Aggregates / key tables | Owning feature |
|---|---|---|
| Platform | `document_sequence`, `idempotency_key`, `audit_event`, `outbox_message`, `job`, `document_chain` (read-only view) | 01 |
| Identity | `app_user`, `role`, `permission`, `role_permission`, `user_role`, `session`, `mfa_credential`, `approval` | 03 |
| Master data | `uom`, `product`, `warehouse`, `location`, `supplier`, `customer`, `customer_group`, `payment_term`, `charge_definition`; account overrides are rule-backed, not nominal-code columns | 04, 05, 06A, 06C |
| Ledger | `account`, `journal_entry`, `journal_line`, `fiscal_year`, `accounting_period`, `company_accounting_setting`, `journal_template`, `journal_template_line`, `recurring_journal`, `recurring_journal_run`, `scheduled_reversal`, `vat_code`, `vat_rate`, `account_role`, `account_determination_rule` | 06, 06A, 06B |
| Inventory | `inventory_balance`, `stock_log`, `stock_document`, `stock_document_line`, `inventory_lot`, `inventory_lot_balance`, `stock_count`, `stock_count_line` | 07, 08, 20 |
| Purchasing | `purchase_order`, `purchase_order_line`, `purchase_order_charge`, `goods_receipt`, `goods_receipt_line`, `goods_receipt_charge`, `receiving_discrepancy`, `purchase_invoice`, `purchase_invoice_line`, `purchase_invoice_charge`, `purchase_return`, `purchase_return_line`, `debit_note`, `debit_note_line` | 06C, 09, 10, 11, 12 |
| Sales | `price_list`, `price_list_line`, `customer_price`, `discount`, `sales_order`, `sales_order_line`, `sales_order_charge`, `stock_allocation`, `allocation_line`, `shipment`, `shipment_line`, `shipment_charge`, `package`, `sales_invoice_charge`, `sales_return`, `sales_return_line` | 06C, 14, 15, 16, 17 |
| Finance / AR-AP | `sales_invoice`, `sales_invoice_line`, `payment`, `payment_allocation`, `party_credit`, `bank_account`, `bank_transaction`, `reconciliation` | 12, 13, 17 |
| Planning | `forecast`, `product_warehouse`, `planned_purchase_order`, `planned_purchase_order_line` | 18, 19 |
| Reporting | read models and views over posted documents; no new write tables | 21 |

Key database constraints:

- Unique: `(product_id, location_id)` inventory balance; `(product_id, lot_number)` lot; `(lot_id, location_id)` lot balance; `(supplier_id, invoice_reference)` purchase invoice; `(product_id, warehouse_id, period)` forecast; `(recurring_journal_id, due_date)` recurring run; one scheduled reversal per original journal; one year-end closing journal per fiscal year; all document numbers; all codes.
- Check: status in the allowed set per document; quantity > 0 on demand lines; discount 0–100; exactly one of debit/credit positive on a journal line; no zero journal line; template and recurring lines balanced; at most 12 periods per fiscal year and no overlapping fiscal years; a fiscal year closes only when all 12 periods are closed.
- Append-only: `stock_log`, posted `journal_entry`/`journal_line`, `audit_event`.
- Row locks: inventory balance on stock posting; payment/invoice balance on allocation.
- Account rules: no ambiguous match for the same transaction type, role and effective period; record-level rules are unique per scope.

## API conventions

- Base path `/api/v1`. JSON only. Errors use the existing error envelope.
- Collections: `GET /resource?page=&page_size=&sort=&filter=`. Responses include data and pagination metadata.
- Editable aggregates: `GET` returns `ETag`; `PATCH`/`PUT` requires `If-Match`; mismatch is `409`.
- Commands are explicit: `POST /purchase-orders/{id}/confirm`, `POST /sales-orders/{id}/acknowledge`, `POST /goods-receipts`, `POST /sales-invoices`, `POST /journals`, `POST /stock-counts/{id}/approve`, `POST /planned-purchase-orders/{id}/release`.
- Account determination: `GET/POST/PATCH /api/v1/account-determination/rules`, `POST /api/v1/account-determination/simulate`, and `GET /api/v1/account-determination/effective` for a master record and role.
- Every write accepts `Idempotency-Key`; a replay returns the original status and body.
- Long-running work returns `202 Accepted` with `Location: /api/v1/jobs/{id}`.
- Every endpoint declares a permission scope; the generated client carries the typed request/response models.

## Environment variables

Existing settings are read with the `WAREHOUSE2_` prefix (see `backend/app/core/config.py`).

| Variable | Purpose | Introduced by |
|---|---|---|
| `WAREHOUSE2_ENVIRONMENT` | `local`, `test`, `staging`, `production` | existing |
| `WAREHOUSE2_DATABASE_URL` | `postgresql+psycopg://…/warehouse2` | existing |
| `WAREHOUSE2_SQL_ECHO` | SQL logging | existing |
| `WAREHOUSE2_LOG_LEVEL` | Log level | existing |
| `WAREHOUSE2_CORS_ORIGINS` | Allowed SPA origins | existing |
| `WAREHOUSE2_SECRET_KEY` | Session/token signing | 03 |
| `WAREHOUSE2_SESSION_IDLE_MINUTES` | Idle timeout | 03 |
| `WAREHOUSE2_SESSION_ABSOLUTE_MINUTES` | Absolute session lifetime | 03 |
| `WAREHOUSE2_MFA_ISSUER` | TOTP issuer label | 03 |
| `WAREHOUSE2_FIELD_ENCRYPTION_KEY` | Bank-detail encryption at rest | 05 |
| `WAREHOUSE2_OUTBOX_BATCH_SIZE` | Outbox dispatcher batch size | 01 |
| `WAREHOUSE2_REPORTING_DATABASE_URL` | Read-only reporting role DSN for the query builder | 22 |
| `WAREHOUSE2_QUERY_DEFAULT_LIMIT` | Default query row cap | 22 |
| `WAREHOUSE2_QUERY_MAX_LIMIT` | Hard query row cap | 22 |
| `WAREHOUSE2_QUERY_TIMEOUT_MS` | Statement timeout for query-builder SQL | 22 |
| `WAREHOUSE2_SMTP_HOST` | SMTP host for statements and reminders | 25 |
| `WAREHOUSE2_SMTP_PORT` | SMTP port | 25 |
| `WAREHOUSE2_SMTP_USERNAME` | SMTP username | 25 |
| `WAREHOUSE2_SMTP_PASSWORD` | SMTP password | 25 |
| `WAREHOUSE2_SMTP_FROM` | From address for statements and reminders | 25 |
| `WAREHOUSE2_SMTP_USE_TLS` | Use STARTTLS for SMTP | 25 |
| `WAREHOUSE2_ATTACHMENT_ROOT` | Root directory for attachment files | 27 |
| `WAREHOUSE2_ATTACHMENT_MAX_BYTES` | Maximum attachment file size | 27 |
| `WAREHOUSE2_ATTACHMENT_MAX_PER_RECORD` | Maximum attachments per record | 27 |
| `VITE_API_BASE_URL` | SPA API base URL | 02 |

Secrets live only in the git-ignored `.env`; `.env.example` carries placeholders. Never print or commit secret values.

## Quality gates

Backend (run from `backend/`):

```bat
.venv\Scripts\ruff check .
.venv\Scripts\ruff format --check .
.venv\Scripts\mypy app
.venv\Scripts\pytest
.venv\Scripts\alembic upgrade head
.venv\Scripts\alembic downgrade base
.venv\Scripts\alembic upgrade head
```

Frontend (run from `frontend/`, once feature 02 exists):

```bat
npm run lint
npx tsc --noEmit
npm run build
npx playwright test
```

Also required when the OpenAPI contract changes: regenerate the client, typecheck the SPA, and confirm no breaking changes to existing consumers. A feature is not done until its migration round-trips from empty and from the previous revision.

## Features

| # | Feature | Depends on | Gates | Status | Notes |
|---|---|---|---|---|---|
| 00 | Opening balances and go-live cutover | 03, 04, 05, 06, 06A, 07, 11, 17, 21 | — | Not started | Cutover state, CSV imports for trial balance, AR, AP and stock, reconciliations, sign-off; built last despite its number |
| 01 | Domain foundation and API conventions | — | DEC-19 Recorded | Done | Money, UoM precision, document base, document lineage, audit, numbering, idempotency, outbox, jobs, shared CSV import engine |
| 02 | Frontend shell and generated client | 01 | — | Done | App frame, accordion nav, themes (now feature 38), typed client, auth shell |
| 03 | Identity, permissions and approvals | 01, 02 | DEC-20 Recorded | Done | RBAC, sessions, MFA, re-authentication, break-glass, approval records |
| 04 | Product, UoM and warehouse master | 01, 02, 03 | DEC-19 Recorded | Done | Parallel with 05; unit weight/volume for charges |
| 05 | Supplier and customer master | 01, 02, 03 | — | Done | Parallel with 04; bank details encrypted and permissioned |
| 06 | Ledger core | 01, 03 | — | Done | CoA, fiscal calendar and cutoffs, journals, VAT setup |
| 06A | GL account determination | 01, 03, 04, 05, 06 | — | Done | Rule table, visible accounts, control accounts, VAT-code accounts, non-stock roles |
| 06B | Journal templates and recurring journals | 01, 03, 06 | — | Done | Templates, calendar suggestions, scheduled automatic reversal |
| 06C | Document charges | 04, 06A | — | Done | Charge definitions, flat/weight/volume calculation, shared charges panel |
| 06D | Accounting dimensions | 04, 05, 06, 06A | — | Done | Generic registry, defaults, journal capture, document map; built before 07, 09 and 15 |
| 07 | Stock engine | 04, 06A, 06D | DEC-22 Recorded, DEC-29 Recorded | Done | Balances, movements, WAC, valuation |
| 08 | Lots and serials | 07 | — | Done | Lot master unique per product, paired balance decrements (DEC-05/06 recorded, ADR-0032/0033), per-location balances, FEFO/FIFO, traceability, reconciliation |
| 09 | Purchase orders | 03, 04, 05, 06C, 06D | DEC-30 Recorded | Done | Planned WIP/editable confirmed, on-order at confirm (link must exist), line/order close-short backend; receipts in 10, no approval/email in v1 |
| 10 | Goods receipt and discrepancies | 06A, 06C, 07, 08, 09 | — | Done | GRN, stock IN, GRNI, over/under receipt within tolerance (DEC-09 recorded, ADR-0034), discrepancies, receipt charges, reversal |
| 11 | Purchase invoices and three-way match | 06A, 06C, 09, 10 | — | Done | Invoice recording, match, PPV (DEC-25 recorded, ADR-0043), GRNI/AP/VAT posting, copied charges, void reversal, late flag |
| 12 | Supplier payments, purchase returns and performance | 06A, 11 | — | Done | Shared payment/credit aggregate (DEC-16/17 recorded, ADR-0040/0041), purchase returns + debit notes, derived supplier performance; feature 17 reuses the aggregate, 24 consumes it |
| 13 | Bank accounts and reconciliation | 06, 12 | — | Done | Statement import, matching, reconciliation; party-default bank sourcing (ADR-0047), encrypted/masked account numbers with audited reveal, seeded charge + interest-income roles |
| 14 | Customer pricing | 04, 05 | DEC-07 Recorded | Done | Parallel with 09 |
| 15 | Sales orders, credit and acknowledgment | 03, 05, 06C, 06D, 14 | DEC-30 Recorded, DEC-31 Recorded | Done | SO lifecycle, credit check behind port (real adapter at 17), allocation port stub (real at 16), header charges, customer hold; acknowledgement PDF assembler still to wire in documents |
| 16 | Allocation, picking, packing and shipping | 06A, 06C, 07, 08, 15 | — | Done | Real allocation adapter behind 15's port (sellable lots only), pick/pack/dispatch, COGS at shipment, shipment charges, backorder auto-allocation on receipt, package labels |
| 17 | Sales invoices, receipts, credit notes and returns | 06A, 06C, 12, 16 | — | Done | Invoice per shipment with quantity_invoiced caps, receipts on 12's aggregate, credit notes to balance-then-credit, RMA stock+credit pairing, write-offs, real credit port for 15, AR aging; DEC-14/15/17/24/28 recorded (ADR-0038/0039/0041/0042/0044) |
| 18 | Forecasting and reorder suggestions | 04, 07, 09 | — | Done | Forecast per product + warehouse (DEC-12, ADR-0036), ROP with safety stock included (DEC-08, ADR-0035), suggestions; planned-PO suppression port and convert handoff land with 19 |
| 19 | Planned POs and release | 09, 18 | DEC-30 Recorded | Done | Separate aggregate; release creates a PO; bulk suggestion conversion, feature-03 approval with lazy sync, real suppressor wired, X-27 line source stamps |
| 20 | Stock counts | 03, 06A, 07 | — | Done | Count session, approval before posting (DEC-13 recorded, ADR-0037; DEC-30 recorded, ADR-0029), adjustment posting; blind counts, counted-at expected bound, seeded 5190 adjustment-expense role |
| 21 | Reporting and dashboard | 06, 06A, 07, 11, 12, 13, 17, 18, 19, 20 | — | Done | Read-only; posted records only; async exports; DEC-15/28 recorded (ADR-0039/0044); balance sheet + comparatives added, seven reporting views published for 22 |
| 22 | Query report writer | 01, 03, 21 | — | Done | Dedicated Reporting role (unassigned, MFA); single-view builder + raw SQL over approved views; read-only DB role, 1,000/5,000 row cap, 30s timeout, audit; export re-runs in worker |
| 23 | Data Load Tool | 01, 04, 05, 06C, 07, 09, 14, 15, 41 | — | In progress — design agreed 2026-12-30 (issue #162); not built | Staged: shared engine, v1 master entities and load centre first, including feature-41 supplier items; then stock adjustments, sales orders and purchase orders. Multi-file sessions use async validation jobs, two-checksum batch identity and current-plan commit checks. Mass-change batches reverse only when their approved plans contain updates and no creates; transactional batches reverse per document through normal compensating commands and refuse progressed documents. Orders are fully validated Planned without approval bypass. Other reviewed constraints are batch-owned committed evidence, grouped price-list rows, strict stock target identity, persisted document/row recovery, entity-view-filtered history, post-mapping cleanliness and bounded streaming. DL-01…DL-07, X-29/X-30; journals, opening balances and stock counts stay with their owning features; spec: plans/warehouse2-erp-core/features/23 - bulk master data import.md |
| 24 | Payment runs | 12, 13 | DEC-16, DEC-32 | Done | Proposal, review, confirm, bank file and remittances; reuses the payment aggregate; debit-note allocations net at confirm; BACS 80-char labels / 106-char records |
| 25 | Customer statements and credit control | 17, 21 | — | Done | Statements, reminder policies and suggestions, disputes, promises, credit holds, customer history; download/print delivery in v1 (SMTP deferred to v2) |
| 26 | Budgets and budget-vs-actual | 06, 06D, 21 | — | In progress (slices 1 and 2, server and screens, built) | Versioned budgets by account, period and dimension; spread, copy, import and variance |
| 27 | Attachments and document files | 01, 02, 03 | — | Done | Content-addressed store, allowlisted links, shared panel, supersede, cleanup, metadata search |
| 28 | Document designer | 01, 02, 03, 04, 05, 06C, 09, 27 | — | Done | Company profile/logo, structured block templates (sections, drag canvas), browser print + ReportLab PDF, party-scoped defaults; real SO/package data plugs in at 15/16 |
| 30 | Bulk sales-chain actions | 03, 15, 16, 17 | — | Done | Multi-select bulk acknowledge/allocate/create-shipments on sales orders and dispatch/create-invoices on shipments; per-document savepoint isolation and X-36 results, shared dialog inputs, idempotency; no migration |
| 38 | Modern interface, themes and custom labels | 02, 03 | — | Done | Four themes (standard and colour-blind, light and dark), comfy and compact spacing, plain wording, user menu and User profile page; every on-screen text is a label that administrators can reword or translate, with each user's own language; XLIFF 1.2 translation files out and back in, checked. A colour-blind person has not tried the colour-blind themes yet |
| 39 | Customer billing and delivery addresses | 05, 15, 16 | — | Done | Saved delivery addresses with one default, same as billing, order default, address picker, one-off addresses, update billing address |
| 40 | Record inspector and field catalogue | 03, 21, 22, 38 | — | Done | Field declarations for customers, suppliers, products, sales orders, purchase orders and sales invoices, generated reporting views for the first three, read-only requests for one record and its related records, each user's saved on/off setting, the panel with a record's fields and related records, the Query popup with export, and the order and shipment on the invoice lines view; other record types are separate, later work |
| 41 | Supplier items, delivery terms and goods-in instructions | 04, 05, 09, 28 | — | Done | Supplier item master with purchase price order, Incoterms list, goods-in instructions; copied to purchase orders and printed on them |
| 48 | BYO LLM plumbing and read-only AI assistant | 01, 02, 03, 21, 22, 38 | - | In progress — slice 1 built (provider plumbing, usage accounting, Test connection, Settings); slice 2 not started | v1 (grilled 2026-12-29): env-only OpenAI-compatible provider plumbing + read-only assistant over approved reporting views, SSE panel, conversations (last 50 + 90-day expiry), per-user assistant_context; plugins/writes later; spec: plans/warehouse2-erp-core/features/48 - BYO LLM plumbing and read-only assistant.md |

Feature 02 is the UI prerequisite for every feature that ships screens. Backend work can start before the shell is finished, but a feature is not done until its screens use the shell and the generated client.

## Dependency order

| Stage | Features | Can start when |
|---|---|---|
| 1 | 01 | — |
| 2 | 02, 03 | 01 |
| 3 | 04, 05, 06 | 03 |
| 3a | 06A, 06B, 06C, 06D | 06A needs 04+05+06; 06B needs 06; 06C needs 04+06A; 06D needs 04+05+06A; 06D before 07, 09 and 15 |
| 3b | 27 | 01+02+03; independent of the ledger and master-data chain |
| 3c | 28 | 01+02+03+04+05+06C+09+27; cross-cutting, buildable now (real SO/package data plugs in at 15/16) |
| 4 | 07, 09, 14 | 07 needs 06A+06D; 09 needs 06C+06D; 14 needs 04+05 |
| 5 | 08, 15, 18 | 08 needs 07; 15 needs 14+06C; 18 needs 07+09 |
| 5a | 23 | Master data needs 04+05+06C+14+41; transactional stage needs 07+09+15 as well |
| 6 | 10, 16, 19, 20 | 10 needs 08+09+06A+06C; 16 needs 15+06A+06C; 19 needs 18; 20 needs 07+06A |
| 7 | 11, 12, 17 | 11 needs 10+06A+06C; 12 needs 11+06A; 17 needs 12+16+06A+06C |
| 8 | 13, 21 | 13 needs 12; 21 needs all posting slices |
| 8a | 24 | 12+13; after DEC-32 |
| 8b | 25 | 17+21 |
| 9 | 22 | Needs the reporting views from 21 and the permissions from 03 |
| 9a | 26 | 06+06D+21 |
| 10 | 00 | Every slice it posts through, plus 21 for the reconciliation reports; built last |

Safe parallel groups once stage 3a is complete: P2P (09–13) and O2C pricing/orders (14–17) have disjoint write scopes except the shared `Payment` aggregate. Feature 12 owns that aggregate; feature 17 consumes it and must not add a second write path. Planning (18–20) writes only its own tables and can run alongside the P2P/O2C chains after its dependencies.

## Rule coverage

| Rule range | Feature(s) |
|---|---|
| X-01…X-06 | 01, 04, 06, 06A, 07 |
| X-07…X-12 | 01 |
| X-13…X-18 | 03 |
| X-19…X-24 | 01, 03, 04, 05, 21, 22, 23 |
| X-25 | 01, 03, 09, 15, 19, 20 |
| X-26 | 03, 09, 15, 19, 20 |
| X-27 | 01, 10, 11, 12, 16, 17, 19 |
| X-28 | 06A, 06C, 09, 10, 11, 15, 16, 17 |
| X-29 | 01, 06, 23 |
| X-30 | 23 |
| DL-01…DL-07 | 23 |
| X-31…X-32 | 27 |
| X-33 | 04, 05, 09, 15, 16, 25, 39 |
| X-34 | 03, 06B |
| X-35 | 06, 06A, 15, 24 |
| X-36 | 30 |
| R2R-01…R2R-09 | 06, 06A, 06B |
| R2R-10…R2R-20 | 17 (COGS posting in 16) |
| R2R-21…R2R-25 | 11 |
| R2R-26…R2R-28 | 05, 11, 12 |
| R2R-29…R2R-37 | 12, 13, 17 |
| R2R-38…R2R-45 | 06, 21 |
| R2R-46…R2R-49 | 07, 12, 17, 20 |
| R2R-50…R2R-54 | 06 |
| R2R-55…R2R-58 | 06B |
| R2R-59 | 06, 21 |
| R2R-60…R2R-61 | 00 |
| R2R-62 | 00, 21 |
| R2R-63…R2R-64 | 00 |
| R2R-65 | 00, 06 |
| R2R-66…R2R-70 | 24 |
| R2R-71…R2R-75 | 25 |
| R2R-76…R2R-80 | 26 |
| R2R-81 | 21 |
| R2R-82 | 17 |
| R2R-83 | 17, 25 |
| R2R-84 | 05, 12, 17, 24 |
| R2R-85 | 04, 05, 09, 11, 15, 17 |
| R2R-86 | 06, 06B |
| R2R-87 | 06, 06A, 09, 11, 15, 17 |
| DIM-01…DIM-06 | 06D |
| DIM-07 | 06D, 21 |
| DIM-08 | 06D |
| O2C-01…O2C-06 | 15 |
| O2C-07…O2C-15 | 14 |
| O2C-16…O2C-24 | 15, 16 |
| O2C-25…O2C-32 | 16, 17 |
| O2C-33…O2C-36 | 17 |
| O2C-37 | 06C, 15, 17 |
| O2C-38 | 04, 14, 15, 16, 17, 06C |
| CDA-01…CDA-06 | 39 |
| P2P-01 | 05 |
| P2P-02…P2P-08 | 09 |
| P2P-09…P2P-16 | 10 |
| P2P-17…P2P-20 | 11 |
| P2P-21…P2P-24 | 12 |
| P2P-25 | 06C, 09, 11 |
| P2I-01…P2I-11 | 18 |
| P2I-12…P2I-16 | 18, 19, 21 |
| P2I-17…P2I-21 | 07 |
| P2I-22…P2I-24 | 20 |
| P2I-25, P2I-26 | 04, 07, 10 |
| P2I-27…P2I-34 | 08 |
| P2I-35 | 04, 06C |
| P2I-36 | 04, 18, 19, 23 |
| P2I-37 | 04, 10, 16, 20 |
| P2I-38 | 04, 07 |
| P2I-39 | 04, 10, 16 |
| P2I-40 | 04, 07 |
| GLD-01…GLD-12 | 06A |
| QRY-01…QRY-09 | 22 |
| INS-01…INS-07 | 40 |
| DOC-01…DOC-07 | 28 |
| DEC-01…DEC-31 | Sign-off register above; no rule test needed beyond the feature gates. |

## Out of scope for this plan

- Multi-company, multi-currency, FX and consolidation.
- Payroll, fixed assets and corporation-tax computation.
- Manufacturing, MRP, bills of material and production scheduling.
- E-commerce, EDI, portals and marketplaces.
- Mobile apps, offline mode and warehouse automation.
- RPA ingestion (ADR-0002 is deferred; it can consume the API later).
- Landed-cost allocation, inventory capitalisation of freight, freight-forwarder amortisation, duty and customs allocation.
- A period-close checklist or sign-off workflow. The close guards and the standard reports are the control; the sequence of checks is accounting judgment, not system state.
- Direct MTD VAT submission to HMRC. v1 exports the return for the accountant or bridging software (ADR-0021).
- Recurring sales invoices. Recurring journals are in scope (06B); sales-document schedules are deferred (ADR-0012).
- Write access through the query builder, scheduled/emailed reports and dashboard dashlets; the query builder is read-only in v1.
- Performance, availability and retention targets; they must be agreed before the first production slice and are not inferred from the legacy application.

## How to use this plan

1. Sign off the open gates for the feature you want to start. Record each sign-off as an ADR or a dated decision note, and update the model if the rule changes.
2. Open the feature file. It lists the rules, the data, the write path, the API, the screens and the tests.
3. Implement only that feature. Keep the write scopes disjoint when running features in parallel.
4. Run the quality gates and the rule-named tests before marking the feature done.
5. Update `CONTEXT.md`, the model and the ADRs when behaviour or a decision changes. Supersede; do not delete.
