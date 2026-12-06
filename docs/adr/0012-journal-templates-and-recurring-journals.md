# ADR 0012: Journal Templates and Recurring Journals

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Product owner
- **Related:** `docs/00-domain/ERP_DOMAIN_MODEL.md` R2R-06, R2R-55…R2R-58; `plans/warehouse2-erp-core/features/06 - ledger core.md` and `06B - journal templates and recurring journals.md`

## Context

Manual journals cover one-off adjustments. Recurring entries such as rent, subscriptions, depreciation and accruals are currently retyped each period. The product owner wants reusable templates and a scheduled process that suggests a journal on a calendar, lets the user review and post it, and reverses it automatically on a set day of the following period.

Journals post on entry and have no approval workflow (ADR-0007, R2R-06). The product owner confirmed that recurring journals keep that rule: the user's post action is the control.

## Decision

- A **journal template** is a named, reusable line set with no accounting effect and no schedule. It can prefill a manual journal and is deactivated, not deleted, once referenced.
- A **recurring journal** combines lines or a template with a schedule: frequency (monthly, quarterly or annual), posting day, start and end dates, and next run date. It also carries a reversal rule: a set day of the following period.
- On its due date a recurring journal creates a **suggestion** on a calendar or workbench. It never posts automatically.
- The user reviews or edits the suggestion and posts it. Posting records the run, advances the schedule and creates one linked **scheduled reversal**.
- The scheduled reversal posts automatically on its due date when the target period is open. If the period is closed it becomes an exception and does not post; the original journal remains posted.
- A run is idempotent and cannot produce two journals.
- Missed suggestions carry forward and are flagged. They never auto-post silently.
- There is no approval step. The posted suggestion is the control, consistent with R2R-06.
- Templates, schedules and runs are audited. Permissions are `accounting:template:view/edit` and `accounting:recurring:view/edit/post/skip`.

## Consequences

- New aggregate: `JournalTemplate`/`JournalTemplateLine`, `RecurringJournal`/`RecurringJournalRun`, and `ScheduledReversal`.
- A new slice, feature 06B, owns these models; feature 06 keeps the journal engine and period calendar.
- The journal entry screen gains a template picker. A calendar/workbench screen shows due, overdue and exception items.
- A scheduled reversal is a plan, not a posted journal until its date arrives. Posting still goes through the single journal write path.
- If the original journal is reversed manually before the scheduled reversal posts, the scheduled reversal is cancelled.
- Recurring journals do not create a second posting path or a second reversal mechanism.

## Alternatives considered

- **Auto-post recurring journals without user confirmation** — rejected: too easy to post a stale amount, and it conflicts with the journal control model.
- **Require approval for recurring journals** — rejected: would be an exception to R2R-06 and adds little for an entry that can be reversed.
- **Treat recurring journals as templates only** — rejected: the product owner wants a calendar-driven suggestion and automatic reversal.
- **Create the reversal journal at the same time as the original** — rejected: a posted journal is immutable; the reversal is scheduled and posted on its date.
- **Recurring sales invoices in this slice** — deferred: journal schedules and sales-document schedules are different aggregates with different posting paths. A dedicated slice can be added later if recurring billing is needed.
