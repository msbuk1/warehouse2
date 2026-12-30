# Review Documents

All review artefacts for the reference repository and the Warehouse 2 decision pack live in
this folder. Reviews are point-in-time and reference the commit or revision they examined;
check the header of each document before acting on findings.

| Date | Document | Scope | Status |
|---|---|---|---|
| 2026-09-07 | [Architecture review — warehouse RPA and sales paths](2026-09-07-architecture-review.html) | Deep module review of the RPA assistant slices and duplicated sales-order/approval paths | Reference |
| 2026-12-05 | [Whole-system review](2026-12-05-whole-system-review.md) | Database/ERD, business logic, UI/UX, user tools, security, missing functionality, rebuild guidance | Active evidence base |
| 2026-12-05 | [Technology decision — keep Python](2026-12-05-technology-decision.md) | Stack assessment and the “is Python right for a web ERP?” decision | **Adopted** |
| 2026-12-05 | [API-first approach](2026-12-05-api-first-approach.md) | Target API contract, layering, conventions and migration path | **Adopted** |
| 2026-12-30 | [Open-source ERP research — functional fit](2026-12-30-open-source-erp-research.md) | ERPNext, Odoo, Tryton, Dolibarr, Axelor, metasfresh, OFBiz and iDempiere scored against the canonical model's P2I/P2P/O2C/R2R rules | Reference |

## Reading order

1. **Whole-system review** for current state, findings and priorities.
2. **Technology decision** for why the language stays and what stack should change.
3. **API-first approach** for the target boundary and migration path.
4. **2026-09-07 architecture review** for the detailed RPA/sales duplication analysis
   referenced by the whole-system review.

## How these documents relate to the build

The technology decision and API-first approach are adopted inputs to the new build. The
whole-system review is the evidence base for the rebuild, not a specification: its rules and
recommendations have been rationalised into
[`../00-domain/ERP_DOMAIN_MODEL.md`](../00-domain/ERP_DOMAIN_MODEL.md). Where the review and
the model differ, the model is authoritative.

## Conventions

- File names use `YYYY-MM-DD-topic.ext`.
- Findings cite repository paths and line numbers where useful.
- Reviews are immutable. When a recommendation is adopted, record the decision in the model
  or an ADR; do not rewrite the review.
- Recommendations are proposals unless a document explicitly says “Accepted” (see
  [`../adr/`](../adr/) for accepted decisions).

Return to the [documentation index](../README.md).
