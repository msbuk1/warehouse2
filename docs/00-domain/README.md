# Domain Model — Index

[`ERP_DOMAIN_MODEL.md`](ERP_DOMAIN_MODEL.md) is the canonical requirements baseline for
Warehouse 2. It defines what each domain owns, the rules that must hold, the state machines,
the calculations, and the decisions still open.

Use this page to find the right section. Do not restate rules here; the model is the single
source of truth.

## Domains at a glance

| Domain | Section | Rules | Owns |
|---|---|---|---|
| **Cross-cutting** | [§2](ERP_DOMAIN_MODEL.md#2-cross-cutting-rules) | 32 (`X-01`…`X-32`) | Identity, permissions, audit, numbering, idempotency, document lineage, document charges, bulk import, attachments, events, retention |
| **Record to Report (R2R)** | [§3](ERP_DOMAIN_MODEL.md#3-record-to-report-r2r) | 83 (`R2R-01`…`R2R-83`) | Ledger, fiscal calendar and cutoffs, VAT and return export, periods, AR/AP, write-offs, statements and credit control, payments and payment runs, recurring journals, year-end close, opening balances and cutover, accounting dimensions, budgets, bank reconciliation, valuation, reports |
| **Order to Cash (O2C)** | [§4](ERP_DOMAIN_MODEL.md#4-order-to-cash-o2c) | 37 (`O2C-01`…`O2C-37`) | Customers, pricing, orders, charges, allocation, fulfilment, invoices, returns |
| **Procure to Pay (P2P)** | [§5](ERP_DOMAIN_MODEL.md#5-procure-to-pay-p2p) | 25 (`P2P-01`…`P2P-25`) | Suppliers, purchase orders, charges, receipts, discrepancies, invoice matching, purchase returns |
| **Plan to Inventory (P2I)** | [§6](ERP_DOMAIN_MODEL.md#6-plan-to-inventory-p2i) | 35 (`P2I-01`…`P2I-35`) | Forecast, reorder points, safety stock, planned POs, stock, product weight/volume, lots/serials, counts, transfers |
| **AI assistant** | [§2.7](ERP_DOMAIN_MODEL.md#27-read-only-ai-assistant) | 22 (`AST-01`…`AST-22`) | Provider boundary, read-only tools, permissions, conversations, usage limits, idempotency and the offline golden gate |
| **Decisions** | [§8](ERP_DOMAIN_MODEL.md#8-documentation-conflicts-and-canonical-decisions) | 32 (`DEC-01`…`DEC-32`) | Resolved conflicts and open sign-off items |

The ownership rule is explicit: each business rule has exactly one owning domain. Other
domains call its use case or consume its event; they never re-implement it.

## Reading paths

| Role | Read first | Then |
|---|---|---|
| Product / architecture | §1, §2, §10 | §7 end-to-end flows, §8 decisions |
| Finance / accounting | §3 (R2R) | O2C §4.5–4.8, P2P §5.6, DEC-02/03/15/16/17/25/28/29 |
| Sales / customer service | §4 (O2C) | §2.2 documents, §4.6 credit, R2R §3.5 |
| Buying / warehouse | §5 (P2P), §6 (P2I) | §7.2 procure-to-pay, DEC-04/05/06/09/13/22 |
| Engineering | §2, §10 | Owning domain section, §7 flows, §9 traceability |
| QA / test authoring | §2 rule tags | The owning domain's rule table, §9 |

## Section map

| Section | Contents | Use it for |
|---|---|---|
| [§1 Domain map and ownership](ERP_DOMAIN_MODEL.md#1-domain-map-and-ownership) | Domain boundaries and the ownership rule | Deciding where a new rule belongs |
| [§2 Cross-cutting rules](ERP_DOMAIN_MODEL.md#2-cross-cutting-rules) | Money, documents, identity, audit, integration | Platform and non-functional requirements |
| [§3 Record to Report](ERP_DOMAIN_MODEL.md#3-record-to-report-r2r) | CoA, journals, VAT, invoicing, payments, bank rec, reports | Financial postings and reporting |
| [§4 Order to Cash](ERP_DOMAIN_MODEL.md#4-order-to-cash-o2c) | Customer, pricing, order, allocation, shipment, invoice, returns | The sell-side flow |
| [§5 Procure to Pay](ERP_DOMAIN_MODEL.md#5-procure-to-pay-p2p) | Supplier, PO, receipt, discrepancy, match, payment, return | The buy-side flow |
| [§6 Plan to Inventory](ERP_DOMAIN_MODEL.md#6-plan-to-inventory-p2i) | Forecast, ROP, safety stock, lots, counts, transfers | Stock accuracy and replenishment |
| [§7 End-to-end flows](ERP_DOMAIN_MODEL.md#7-end-to-end-flows) | O2C and P2P sequences across domains | Integration and slice planning |
| [§8 Conflicts and decisions](ERP_DOMAIN_MODEL.md#8-documentation-conflicts-and-canonical-decisions) | Resolved conflicts, canonical choice, impact | Settling disputes between old docs |
| [§9 Traceability](ERP_DOMAIN_MODEL.md#9-traceability-matrix) | Legacy source → domain → what it governs | Tracing a legacy requirement |
| [§10 Guardrails](ERP_DOMAIN_MODEL.md#10-implementation-guardrails-for-the-new-build) | Twelve build rules | Architecture and code review |
| [§11 Decisions required](ERP_DOMAIN_MODEL.md#11-decisions-required-before-build) | Sixteen sign-off items | Pre-build workshops |

## Rule IDs and tags

IDs are stable. Use them in tests, tickets, ADRs and commits — for example
`test_O2C_18_credit_limit_blocks_confirmation` or `implements P2P-09`.

| Tag | Meaning | Enforcement |
|---|---|---|
| `INV` | Invariant | Database constraint where possible; test always |
| `PROC` | Process rule | State machine or use-case guard |
| `CALC` | Calculation | Unit/property test with rounding cases |
| `POL` | Policy | Configuration plus permissioned override |
| `DECISION` | Open choice | Must be signed off before the slice is built |

## Cross-domain seams

These are the places where a change in one domain changes another. They are the highest-risk
integration points and should have explicit tests.

| Seam | Rule | Effect |
|---|---|---|
| Receipt → valuation | DEC-02, P2P-10, P2P-16, P2P-20, R2R-25 | Receipt posts `Dr Inventory / Cr GRNI` at PO cost; invoice clears GRNI and posts PPV |
| Shipment → COGS | DEC-03, O2C-25, R2R-15 | COGS posts at shipment; revenue posts at invoice issue |
| Allocation → stock | O2C-18, O2C-19, O2C-20, P2I-19 | Allocation is a reservation, never a stock movement |
| Receipt → backorders | O2C-32, P2P-10 | Receipts may auto-allocate to open under-allocated orders |
| Count → ledger | DEC-13, P2I-22, P2I-23, P2I-24, R2R-46 | Count approval posts an adjustment; no direct balance edit |
| Master data → documents | X-06, X-21, O2C-05 | Tax rates, prices and terms are snapshotted by document date |
| Domain → integration | X-22 | Events go through the transactional outbox; integrations never read the database |

## Decisions before build

§11 lists sixteen sign-off items. They cluster as follows:

- **Valuation and revenue timing:** DEC-02, DEC-03, DEC-15, DEC-25, DEC-29.
- **Lots and traceability:** DEC-04, DEC-05, DEC-06.
- **Pricing, credit and returns:** DEC-07, DEC-24, DEC-31.
- **Currency and precision:** DEC-18, DEC-19, DEC-28.
- **Security and segregation:** DEC-20, DEC-26, DEC-27.
- **Receiving tolerance and approvals:** DEC-09, DEC-30.
- **Invoice and payment handling:** DEC-16, DEC-17, DEC-23.
- **Stock policy:** DEC-22.

Do not build a slice that depends on an unresolved `DECISION` without a recorded choice.
