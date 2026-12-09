# ADR 0029: Approval Thresholds

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` X-25, X-26 and §8 (DEC-30); `docs/adr/0007-commit-event-documents-on-entry.md`; `plans/warehouse2-erp-core/features/03 - identity permissions and approvals.md`; features 09, 15, 19, 20; `backend/app/domains/identity/seed.py`

## Context

DEC-30 (approval thresholds for order confirmation, planned PO release and stock counts) blocked features 09, 15, 19 and 20. ADR-0007 and X-26 had already settled where approval applies — it is a separate record, not a document status, and only commitments are approved — but no policy said what monetary value triggers an approval, or whether those values belong in code. Feature 03 has since built the mechanism: approval records, segregation of duties, and a per-document-type threshold table. Separately, `backend/app/domains/identity/seed.py` seeds that table: for every document type in `APPROVAL_DOCUMENT_POLICIES` (`PURCHASE_ORDER`, `SALES_ORDER`, `PLANNED_PURCHASE_ORDER`, `STOCK_COUNT`) it creates an `ApprovalThreshold` of `Decimal("0.0000")` GBP with `requires_approval=True` when none exists, so every such document requires approval until an administrator raises the value. That seeded behaviour is the starting configuration this decision now records as policy.

## Decision

- **DEC-30 — approval applies only where X-26/ADR-0007 already puts it.** Approval gates order confirmation (purchase-order and sales-order confirmation), planned-PO release, and stock-count approval. Event documents — receipts, stock movements, journals, invoices, payments and the other ADR-0007 types — post on entry and are corrected by reversal; there is no approval gate for them.

- **Thresholds are per-document-type configuration, seeded at zero.** Each approval document type has its own threshold row in feature 03's threshold table, seeded at `Decimal("0.0000")` — approve everything — with `requires_approval=True`. Administrators tune each value through the thresholds administration permission; raising or lowering a threshold is a data change, not a code change, and needs no migration.

- **The policy is the mechanism, not the monetary values.** What this ADR fixes is that thresholds exist per document type, are configurable data, and that approvals are permissioned, reason-required and audited, with the creator unable to approve their own document unless explicitly granted both permissions (X-15, DEC-20/ADR-0025). The actual monetary values are administrator configuration. Bespoke values for a document type belong in its threshold row, never as constants in a confirmation, release or count-approval code path.

## Consequences

- The DEC-30 block is removed for features 09, 15, 19 and 20 threshold wiring: each feature reads its document type's threshold row from feature 03 and records an approval through the one approval aggregate when the document meets or exceeds it. At the seeded zero, every such document is approved.
- Because the values are data, a later decision to require approval only above, say, a given amount for one document type is an administrator change with an audit trail, not a superseding ADR. Superseding this ADR is only needed if the approval scope itself changes — for example if an event document gains an approval gate, or approval stops being a separate audited record.
- Approval records remain separate from document status (X-26): reaching a threshold never rewrites a status code, and a threshold of zero must not be misread as "no approval" — it means approval is always required.

## Alternatives considered

- **Hard-coded monetary thresholds in code** — rejected: a value change would need a code change and redeploy for what is a routine control setting, and different document types would drift into per-feature constants. The requirements asked for configuration per document type.
- **One shared threshold for every document type** — rejected: order confirmation, planned-PO release and stock counts carry different risk, which is why DEC-30 posed the thresholds per document type and feature 03 seeds one row per type.
- **No approvals; rely on segregation of duties alone** — rejected: X-26 and ADR-0007 deliberately keep approval for commitments, and the seeded zero-threshold rows make the fail-closed default explicit until administrators choose otherwise.
- **An approval gate on event documents as well** — rejected: ADR-0007 settled that event documents commit on entry and are corrected by reversal; extending approval to them would reopen that decision.
