# Archive

This folder contains **59 legacy documents** from the reference Flask application. They are
kept for provenance, not for implementation. Nothing here is authoritative.

The originals were consolidated on 2026-12-05. Files were moved within this documentation
base, not deleted, so the wording is intact; the reference repository still holds their full
history. Paths quoted inside these documents still use the pre-consolidation layout; that is
intentional and should not be “repaired”.

## How to use the archive

- Use it to understand why a decision was made, or to recover a detail that was not carried
  into the canonical model.
- Do not implement from it. If a fact is still needed, port it into
  [`../00-domain/ERP_DOMAIN_MODEL.md`](../00-domain/ERP_DOMAIN_MODEL.md) or an ADR, and cite
  the archived source in that decision.
- If an archived document contradicts the model, the model wins. The known conflicts are
  recorded in model §7.3.

## Path mapping

| Archived path | Original path | Why archived | Replacement / use |
|---|---|---|---|
| `accounting/IMPLEMENTATION_PLAN.md` | `docs/accounting/IMPLEMENTATION_PLAN.md` | WAC at purchase invoice conflicts with receipt WAC; COGS timing and overpayment unresolved | R2R §3; DEC-02, DEC-03, DEC-16, DEC-25 |
| `pricing/IMPLEMENTATION_PLAN.md` | `docs/pricing/IMPLEMENTATION_PLAN.md` | Multiple group price lists and “shortest window wins” conflict with the v1 model | O2C §4.5; DEC-07 |
| `issues/issue01.md` … `issue38.md` | `docs/issues/` | Defects in the reference code, not domain policy | Model §7.3; useful as regression and test examples |
| `handoff/2026-09-04-rpa-wayfinder.md` | `docs/handoff/` | Point-in-time RPA working notes tied to the old repo | `03-integrations/rpa/`; ADR-0002 |
| `inventory-planning/CODEBASE_STATUS_SUMMARY.md` | `docs/Inventory planning/` | Status of the old implementation | P2I §6.9 |
| `inventory-planning/Inventory Planning Dashboard — Complete Element Breakdown.md` | `docs/Inventory planning/` | Dashboard design tied to the old app; still useful UI research | P2I §6; UI/UX review |
| `inventory-planning/REVISED_PLAN_NO_BATCH.md` | `docs/Inventory planning/` | Batch deferred; reorder and forecast rules conflict with the model | P2I §6.4; DEC-08, DEC-12 |
| `inventory-planning/SPRINT1_VERTICAL_SLICE_PLAN.md` | `docs/Inventory planning/` | Old sprint plan | P2I §6; rebuild slices |
| `inventory-planning/Visualizing Stock Levels with a Time Fence — Full Plan.md` | `docs/Inventory planning/` | Time-fence concept is retained, implementation is old | P2I-16; UI/UX review |
| `inventory-planning/Warehousing App — ROP + Batch Sizing Implementation Plan.md` | `docs/Inventory planning/` | Reorder formula double-counts safety stock | P2I-09; DEC-08 |
| `batch_tracking.md` | `docs/batch_tracking.md` | FIFO-only model; decrements balance only when a batch reaches zero | P2I §6.6; DEC-04, DEC-05, DEC-06 |
| `batch-serial-design.md` | `docs/batch-serial-design.md` | FEFO model conflicting with `batch_tracking.md`; different uniqueness rules | P2I §6.6; DEC-04, DEC-05, DEC-06 |
| `business_logic.md` | `docs/business_logic.md` | Stale on WAC, sales confirmation and idempotency | P2I, O2C, X-10; model §7.3 |
| `CONTEXT.md` | `docs/CONTEXT.md` | Documents SYSALL, session timeout and re-auth that the code did not implement; pricing conflict | DEC-07, DEC-26, DEC-27; new root `CONTEXT.md` |
| `integrated_inventory_plan.md` | `docs/integrated_inventory_plan.md` | Old batch/forecast integration plan tied to the reference models | P2I §6 |
| `phase8-plan.md` | `docs/phase8-plan.md` | Old phase roadmap | Whole-system review; `01-requirements/` |
| `refactor_routes.md` | `docs/refactor_routes.md` | Route refactor for the old Flask app | 2026-09-07 architecture review |
| `routes_recovery.md` | `docs/routes_recovery.md` | Recovery notes for old routes | 2026-09-07 architecture review |
| `sales-order-workflow.md` | `docs/sales-order-workflow.md` | Old lifecycle without invoices, returns or credit control | O2C §4; DEC-10, DEC-14, DEC-15 |
| `stock_processor_review.md` | `docs/stock_processor_review.md` | Review of a module that is not being ported | Whole-system review |
| `stock_processor_review1.md` | `docs/stock_processor_review1.md` | Follow-up review of the same module | Whole-system review |
| `todo.md` | `docs/todo.md` | Completed work log for the old app | None |

## What was promoted out of the archive

The canonical decisions that came from these documents are recorded in model §8 and in the
review pack. The most important are:

- Receipt-driven WAC and GRNI/PPV (DEC-02, DEC-25).
- COGS at shipment, revenue at invoice issue (DEC-03).
- Lot master plus per-location balances, FEFO/FIFO per product (DEC-04, DEC-05, DEC-06).
- Reorder point already includes safety stock (DEC-08).
- Count session with submit/approve/post (DEC-13).
- No implicit god mode; MFA and re-authentication for privileged actions (DEC-26, DEC-27).
- Credit limit blocks confirmation by default, override with permission (DEC-31).
