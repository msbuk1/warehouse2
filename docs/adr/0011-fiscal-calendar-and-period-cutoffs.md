# ADR 0011: Fiscal Calendar and Period Cutoffs

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-08, R2R-12, R2R-45, R2R-50…R2R-59; `plans/warehouse2-erp-core/features/06 - ledger core.md`; features 11, 12 and 17

## Context

Monthly accounting periods already exist, but the model did not define the fiscal year, the month-end close window, or what happens when a document dated in one month is entered after the next month has started.

The product owner wants sales invoicing to stop at month end, supplier invoices to remain postable for a few days afterwards, and cash and general-ledger entries to remain postable until the period is closed.

## Decision

- A fiscal year contains 12 monthly accounting periods. The fiscal year start month is a company setting; the default is April.
- Periods are `OPEN` or `CLOSED`. They close in order, and close and reopen are audited.
- Cutoffs test the **accounting date**, not when the record was keyed.
- **AR cutoff is the period end (0 days).** Sales invoices, credit notes and returns whose accounting date falls in the period are rejected from the first day of the next period.
- **AP cutoff is a company setting**, default 5 calendar days after period end. Purchase invoices, debit notes and purchase returns whose accounting date falls in the period are accepted until the cutoff, then rejected from that period.
- **Cash and GL postings have no day cutoff.** They are accepted while the period is `OPEN` and rejected when it is `CLOSED`. A period cannot close before its AP cutoff.
- Financial documents carry a **document date** and an **accounting date**. The document date is the tax point and drives effective-dated reference data. The accounting date determines the period and cutoffs.
- A purchase invoice dated in a period whose AP cutoff has passed **posts in the current open period**, keeps its document date and is flagged late.
- There are no per-period cutoff overrides in v1. The AP window is a company-level setting.
- **Year-end close is user-initiated.** After all 12 periods are closed, a user with the fiscal-year close permission runs the close. The system posts one closing journal, flagged as a closing entry, in the final period of the old fiscal year through a privileged closing path; the period stays closed to ordinary postings. The journal zeroes the revenue and expense accounts through the year-end clearing account and moves the net to retained earnings. The command then locks the old fiscal year and opens the next. It is idempotent and audited.
- **Closing entries are excluded from normal reports.** The P&L and the standard trial balance exclude closing entries by default. A separate post-closing trial balance includes them. The flag and the closing fiscal year are stored on the journal and are immutable.

## Consequences

- Feature 06 gains `FiscalYear`, a company accounting setting for the fiscal year start and AP cutoff days, and cutoff fields on `AccountingPeriod`.
- Every posting service checks the period status and the cutoff for its document family. The check lives in one place, not in each route.
- Invoices and payments store both dates. Reports use the accounting period; effective-dated master data uses the document date.
- Late purchase invoices need a visible flag and a report so they can be reviewed.
- Closing a period is refused until the AP cutoff has passed. Reopening remains admin-only, reason-required and audited.
- Period close ordering must be enforced; a later period cannot close while an earlier one is open.
- The chart of accounts gains a system Retained Earnings account and a default Year-End Clearing account. The clearing account is configurable in company accounting settings.
- Year-end close has its own permission and audit event. It is never scheduled or automatic.
- Journals gain `is_closing` and `closing_fiscal_year_id`. The closing command is the only path allowed to post into a closed period, and only for that one flagged journal.
- Report code must exclude closing entries by default and expose a post-closing trial balance.

## Alternatives considered

- **Post the closing entry in the first period of the new year** — rejected: the new year's trial balance then depends on including the closing entry, which makes the default report filter ambiguous.
- **No posted closing entry (NetSuite automatic close)** — rejected: the product owner wants a posted, auditable closing journal.
- **Strict month-end for everything** — rejected: supplier invoices routinely arrive after month end and would post into the wrong period or be held outside the system.
- **A single grace window for all document types** — rejected: sales would be backdated, which the product owner explicitly does not want.
- **Per-period cutoff overrides** — deferred: more administrative surface than v1 needs. The company setting can be changed, and year-end close can be delayed.
- **Period-close checklist and sign-off workflow** — deferred: the close guards (AP cutoff passed, all journals posted, periods in order) plus the standard reports are the control. Deciding what to review before closing is accounting judgment; a task list with owners and sign-off adds administration without new enforcement.
- **Treat the AP cutoff as advisory** — rejected: then the month-end control does not exist.
