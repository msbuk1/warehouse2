# ADR 0021: VAT Return Export Instead of Direct MTD Submission

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-38…R2R-40, R2R-81; `plans/warehouse2-erp-core/features/21 - reporting and dashboard.md`

## Context

Feature 21 calculates the nine UK VAT return boxes from posted records, including the opening-balance exclusion and per-line rounding. Nothing sends the return to HMRC.

Making Tax Digital for VAT requires an API connection: HMRC OAuth, the obligations API, the return submission, fraud-prevention headers and stored receipts, plus developer credentials and sandbox testing. That is meaningful work and ongoing maintenance.

The product owner files VAT through an accountant, not by pressing submit in the ERP. Direct submission would therefore be built, tested and then unused, while an export is needed either way to hand the figures over.

## Decision

- **v1 exports the VAT return; it does not submit it.** The export is a CSV containing the VAT period, the filing due date, boxes 1–9 and the figures behind them (output VAT, input VAT, net sales, net purchases).
- The export is built from posted records only, uses the same calculation as the on-screen return, is reproducible and is audited.
- The system holds **no HMRC credentials** in v1 and calls no HMRC API.
- The accountant or bridging software takes the file and files the return.
- Direct MTD submission is **deferred, not rejected**: the box calculation already follows HMRC's definitions, so an API slice can be added later without changing the figures.

## Consequences

- New rule R2R-81 is added to the canonical model.
- Feature 21 gains the export endpoint, the export screen action and the audit record. No new slice is created.
- The on-screen return and the export share one calculation service; the export cannot drift from the screen.
- The export includes the period and due date so it is self-describing when it reaches the accountant.
- Tests are named for the rule, for example `test_R2R_81_vat_return_export_matches_boxes`.

## Alternatives considered

- **Direct MTD submission in v1** — deferred: costs an OAuth integration, credentials and ongoing API maintenance for a step the business does not perform.
- **Rekey the figures from the screen into HMRC or a spreadsheet** — rejected: error-prone and gives no audit trail of what was filed.
- **Bridging software only, with no export** — rejected: the figures still have to leave the system in a usable form.
- **Store a filed-return flag without the file** — rejected: it proves nothing about what was submitted.
