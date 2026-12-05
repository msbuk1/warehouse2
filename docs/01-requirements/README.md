# Requirements and v1 Scope

The authoritative requirements are the rule tables in
[`../00-domain/ERP_DOMAIN_MODEL.md`](../00-domain/ERP_DOMAIN_MODEL.md). This page states the
v1 boundary and the status of the two legacy requirement documents. If this page and the
model disagree, the model wins.

## v1 goal

One company, one currency (**GBP**), one or more warehouses, delivered as a web ERP covering
inventory, purchasing, sales and their financial consequences. The build is API-first: the
React SPA and every integration use the same versioned HTTP API.

## In scope

| Domain | v1 outcome | Not in v1 |
|---|---|---|
| **P2I** | Product/location/UoM master; stock in, out, move, adjust; lots and serials; count sessions; transfers; forecasts; reorder points and safety stock; planned POs; planning KPIs | Automated replenishment optimisation, multi-echelon planning, warehouse automation |
| **P2P** | Supplier master; purchase orders; goods receipts and discrepancies; supplier invoice matching; purchase returns; GRNI and price variance postings | Supplier portals, EDI, automated invoice capture (RPA is deferred) |
| **O2C** | Customer master; price lists, customer prices and discounts; sales orders; credit checks; allocation; pick/pack/ship; sales invoices; credit notes; returns; backorders | E-commerce, customer portal, carrier-rate shopping, multi-currency |
| **R2R** | Chart of accounts, journals, VAT, AR/AP, payments, bank reconciliation, periods, trial balance, P&L and aged reports, inventory valuation. **Build-vs-integrate is still open** — see below | Payroll, fixed assets, corporation tax, consolidation |
| **Cross-cutting** | Permission-based RBAC and segregation of duties; audit trail; document numbering; idempotency and ETags; API versioning; asynchronous jobs; transactional outbox | Public API for third parties, partner self-service |

### R2R: build or integrate?

The model specifies a complete R2R domain, but the whole-system review recommends integrating
an established ledger (Xero, QuickBooks or Sage) instead of building one. That decision has
not been made. If Warehouse 2 integrates:

- The external ledger owns the GL, VAT return and statutory reports.
- Warehouse 2 still owns operational AR/AP state, invoice and credit documents, and the
  events/postings defined in R2R.
- The integration consumes the API/outbox, never the database (X-22).

Record the choice as an ADR before the first R2R slice.

## Explicitly out of scope for v1

- Multi-company, multi-currency, FX revaluation and consolidation.
- Payroll, fixed assets and corporation-tax computation.
- Manufacturing, MRP, bills of material and production scheduling.
- E-commerce, EDI, customer/supplier portals and third-party marketplaces.
- Mobile apps and offline operation. Barcode scanning may be added as a UI enhancement; it
  is not a v1 platform requirement.
- Multiple price lists per customer group (DEC-07), per-warehouse WAC (DEC-29) and
  negative stock by default (DEC-22).

## Non-functional baseline

| Area | Baseline |
|---|---|
| API | `/api/v1`, command endpoints, OpenAPI contract, generated TypeScript client |
| Concurrency | Idempotency keys on writes; ETag/version on editable aggregates; row locks on stock and ledger posting |
| Money and quantity | `Decimal` in code, `NUMERIC(18,4)` for money and costs, UoM-defined precision for quantities, `ROUND_HALF_UP` |
| Database | PostgreSQL 17+ native on the development machine; no Docker in development |
| Security | Deny by default; permission-based RBAC; MFA for admin/finance; session timeout; re-authentication for privileged actions; no implicit god mode |
| Audit | Every state change and master-data change audited; stock and journal records append-only |
| Integration | Transactional outbox; consumers are idempotent; no database-level integration |
| Testing | Every rule ID has at least one test; property tests for totals, VAT, allocation and WAC; concurrency tests for posting |
| Reports | Read-only, posted records only, paginated; long exports are asynchronous jobs |

No performance, availability or retention targets have been agreed yet. Set them before the
first production slice; do not infer them from the legacy application.

## Status of the legacy inputs

| Document | What it is | How to use it |
|---|---|---|
| [`brief.md`](brief.md) | Functional specification written for the Flask application | Feature inventory and UI ideas. Its technology and some scope statements are obsolete. |
| [`requirements.md`](requirements.md) | Early high-level requirements, roles and NFRs | Background only. Roles and scope are superseded by the model and §2.3. |

Known contradictions in these and other legacy documents are listed in model §7.3. Do not
copy a requirement from either file without checking the model first.

## Open decisions

The sixteen sign-off items are in model §11. The ones that block the first slices are:

- **DEC-02/03** — receipt-driven WAC and COGS at shipment (blocks P2P, O2C and R2R posting).
- **DEC-04/05/06** — lot master, per-location balances and FEFO/FIFO (blocks P2I stock).
- **DEC-19** — quantity precision by UoM (blocks the schema).
- **DEC-20/26/27** — role model, break-glass access, MFA and session policy (blocks auth).
- **DEC-30/31** — approval thresholds and credit-limit enforcement (blocks order confirmation).
