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
| **R2R** | Chart of accounts, journals, VAT, AR/AP, payments, bank reconciliation, periods, trial balance, P&L and aged reports, inventory valuation. **Built in-house (ADR-0004)** — see below | Payroll, fixed assets, corporation tax, consolidation |
| **Cross-cutting** | Permission-based RBAC and segregation of duties; audit trail; document numbering; idempotency and ETags; API versioning; asynchronous jobs; transactional outbox | Public API for third parties, partner self-service |

### R2R: built in-house

The general ledger is built in-house as part of the R2R domain (ADR-0004). The whole-system
review recommended integrating an established ledger; that option was rejected because v1
scope includes the complete R2R domain and Warehouse 2 is the system of record for stock,
purchasing, sales and their financial consequences. An external ledger would add a second
system of record, reconciliation work and vendor dependency.

Warehouse 2 owns the GL, VAT, statutory reports and the operational AR/AP documents and
postings defined in R2R. If an external ledger is added later, it consumes the API/outbox,
never the database (X-22).

The R2R rules in the canonical model are the build baseline. The remaining policy decisions listed in
§11 still need sign-off before their affected slices.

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
| Database | PostgreSQL 17+ native on the development machine; new database from the canonical model; existing `warehouse` DB reference only (ADR-0005); no Docker in development |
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

## Decided and open decisions

DEC-02 (receipt-driven WAC), DEC-03 (COGS at shipment, revenue at invoice issue),
DEC-04 (FEFO/FIFO per product), DEC-26 (no implicit god mode) and DEC-27
(session timeout, MFA and re-authentication) are recorded as decided in
[`CONTEXT.md`](../../CONTEXT.md) and in model §8 and §11. DEC-19 (decimal
quantities with UoM precision) and DEC-20 (multiple roles, explicit permission
grants and segregation of duties) are likewise recorded as decided in ADR-0025,
implemented in features 01/04 and 03 respectively. They are no longer open
gates.

The remaining sign-off items are listed once in model §11. Architectural decisions
already taken are in `docs/adr/`: the GL is built in-house (ADR-0004), the database
is rebuilt from the model (ADR-0005), purchase and sales orders share status codes
(ADR-0006), event documents commit on entry (ADR-0007), and planned POs stay
separate from purchase orders (ADR-0008). The open items that block the first
slices are:

- **DEC-06** — paired inventory/lot balance decrements (blocks P2I stock). DEC-05 (lot unique per product, balances per location) is recorded in ADR-0032.
- **DEC-15** — operational close after shipped and invoiced (blocks O2C and R2R).
- **DEC-30/31** — order/count approval thresholds and credit-limit enforcement (blocks order acknowledgment and confirmation).
