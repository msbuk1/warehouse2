# ADR 0034: Over-Receipt Accepted, Flagged Outside Tolerance

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` §8 (DEC-09), P2P-11, P2P-12, P2P-14; ADR-0007; `plans/warehouse2-erp-core/features/10 - goods receipt and discrepancies.md`

## Context

DEC-09 blocked feature 10. The requirements wanted over-receipts accepted; the legacy code rejected them outright, forcing paperwork whenever a supplier delivered more than ordered — including deliveries the business is happy to keep and pay for.

## Decision

- **DEC-09 — over-receipt is accepted and posts; outside tolerance it is flagged.** Receipts post on entry against confirmed POs. Over a configurable tolerance (percentage and/or absolute quantity, per P2P-11), the receipt still posts and a `ReceivingDiscrepancy` is recorded for review. There is no approval gate (ADR-0007: event documents commit on entry).
- **Tolerance is configuration, not code.** The percentage/absolute values are settings applied at receipt time (feature 10 owns the setting's home and default); changing them never rewrites past receipts or discrepancies.
- **Received status uses the same tolerance.** A PO line is fully received when received quantity meets or exceeds ordered quantity within tolerance (P2P-12); under-receipt simply leaves the line open.

## Consequences

- The DEC-09 block is removed for feature 10 (which still depends on feature 08 landing first).
- Discrepancies are informational (P2P-14): they do not block posting or later invoicing, and corrections use returns or reversals.
- Unexpected items received without a PO line are also recorded with a discrepancy rather than rejected.

## Alternatives considered

- **Reject over-receipts outright** — rejected: it blocks receiving genuine stock the business wants, and pushes staff toward workarounds outside the system.
- **Flag any amount over (zero default tolerance)** — not taken as the standing rule: the tolerance is configurable precisely so the business chooses how much over-delivery is unremarkable; a zero tolerance remains available as a setting.
