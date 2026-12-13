# ADR 0037: Stock Counts Post Only After Approval

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-13), P2I-22, P2I-23, P2I-24; ADR-0007, ADR-0029; `plans/warehouse2-erp-core/features/20 - stock counts.md`

## Context

DEC-13 gated feature 20. The planning plan allowed a count to adjust balances directly; the requirements wanted a controlled workflow. Direct adjustment lets one user change stock figures — and the inventory valuation that follows from them — on their own say-so.

## Decision

- **DEC-13 — a stock count is an approved session, never a direct adjustment.** The session flows `DRAFT → COUNTING → SUBMITTED → APPROVED → POSTED` (plus `CANCELLED`), holding a scope, a snapshot of system quantities, counted quantities and the variance (P2I-22, P2I-23). Approval follows the per-document-type thresholds of DEC-30 (ADR-0029).
- **Counter and approver should be different users** (P2I-23 segregation), and variances cannot post without approval (P2I-24).
- **Posting goes through the stock engine.** Approval posts one ADJUST document per location/warehouse linked to the session (P2I-24); nobody edits balances directly.

## Consequences

- The DEC-13 block is removed for feature 20, which then has no remaining decision gates.
- Every stock figure change from counting is attributable: who counted, who approved, what varied, and when it posted.

## Alternatives considered

- **Direct adjustment by the counter** — rejected: unaudited balance changes, no second pair of eyes on shrinkage or miscounts, and no record separating a genuine variance from an error (or worse).
