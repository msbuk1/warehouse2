# Feature 06B — Journal Templates and Recurring Journals

**Depends on:** 01, 03, 06
**Goal:** Reuse journal lines through templates and turn scheduled recurring journals into reviewable suggestions with a scheduled automatic reversal.

**Rules:** R2R-55…R2R-58; R2R-06
**Gates:** none. ADR-0012 records the policy.

## Requirements

- **Template.** A journal template is a named, reusable line set: account, description, debit/credit and any supported dimensions. It has no accounting effect and no schedule. It can prefill a manual journal or back a recurring schedule. It is deactivated, not deleted, once referenced. Template lines must satisfy the journal rules (at least two lines, one-sided amounts, balanced to 2 dp).
- **Recurring schedule.** A recurring journal combines lines or a template with a frequency (`MONTHLY`, `QUARTERLY`, `ANNUAL`), a posting day, a start date, an optional end date and a next run date. It also carries a reversal rule: a set day of the following period. The default reversal day is the first day of the next period.
- **Suggestion only.** On its due date the schedule creates a `SUGGESTED` run on a calendar/workbench. It never posts automatically. The user may edit the suggested lines before posting; edits do not change the template or the schedule.
- **Posting.** Posting a suggestion calls the feature-06 journal write path, records the run, advances the next run date and creates one linked `ScheduledReversal`. A run is idempotent and cannot produce two journals. The original journal stores the schedule and run reference.
- **Automatic reversal.** The scheduled reversal posts on its due date when the target period is `OPEN`, with the debit and credit sides swapped and a link to the original. If the period is `CLOSED`, it becomes an `EXCEPTION`, does not post and raises an alert. The original journal remains posted.
- **Exception alert.** The R2R-58 alert is an email to holders of `accounting:recurring:post` plus a workbench item (X-34). Manual-path validation follows R2R-86.
- **Cancellation.** If the original journal is reversed manually before the scheduled reversal posts, the scheduled reversal is cancelled and audited. An exception may be cancelled with a reason.
- **Missed runs.** A suggestion not posted by its due date is flagged overdue and carried forward. It is never auto-posted. Skipping a run requires a reason and is audited.
- **No approval.** Recurring journals keep the R2R-06 rule: the user's post action is the control. There is no approval record.
- **Permissions.** `accounting:template:view/edit` and `accounting:recurring:view/edit/post/skip`. Scheduled reversal exceptions use `accounting:recurring:post` or `accounting:period:reopen`.
- **UI:** template list and form, recurring schedule list and form, calendar/workbench showing due, overdue and exception items, run history and the scheduled reversal on the journal view. Use the journal-entry and transactional-document patterns in `DESIGN.md`.

## Technical Implementation Steps

1. Add models: `JournalTemplate` and `JournalTemplateLine`; `RecurringJournal` (lines or template link, frequency, posting day, start/end, next run, reversal day, active flag, audit); `RecurringJournalRun` (schedule, due date, status `SUGGESTED`/`POSTED`/`SKIPPED`, journal link, edited lines or snapshot, actor, timestamps); `ScheduledReversal` (original journal, run, due date, status `SCHEDULED`/`POSTED`/`EXCEPTION`/`CANCELLED`, posted journal, audit). Add a unique key per schedule and due date, and checks for balanced lines and positive amounts.
2. Add one Alembic revision; keep it reversible. Do not create a second journal or reversal table; reference `JournalEntry`.
3. Implement `JournalTemplateService`: create, update, deactivate, list. Reject unbalanced or invalid lines. Templates are never hard-deleted once used.
4. Implement `RecurringJournalService`: create/update schedule, compute next run, generate suggestions idempotently, edit a suggestion, skip with reason, and post. Posting runs inside one transaction: call the feature-06 `JournalPostingService.post()`, create the run record, advance the schedule, create the `ScheduledReversal` and write audit/outbox.
5. Implement the scheduler job: create due suggestions once per schedule/due date and post due scheduled reversals. Use idempotency keys and row locks. A closed period produces an `EXCEPTION` and an alert, never a silent post.
6. Subscribe to journal reversal: if the original is reversed before the scheduled reversal posts, cancel the scheduled reversal.
7. Add permission scopes and audit for template changes, schedule changes, posts, skips, cancellations and reversal exceptions.
8. Build the frontend template and schedule screens, the calendar/workbench and the run history. Show the scheduled reversal on the journal view with its date and status.
9. Add tests:
   - `test_R2R_55_template_has_no_accounting_effect`
   - `test_R2R_55_template_requires_balanced_lines`
   - `test_R2R_55_template_is_deactivated_not_deleted`
   - `test_R2R_56_due_recurring_journal_creates_suggestion_only`
   - `test_R2R_56_recurring_suggestion_is_not_auto_posted`
   - `test_R2R_56_suggestion_can_be_edited_without_changing_template`
   - `test_R2R_56_missed_suggestion_carries_forward_and_is_flagged`
   - `test_R2R_57_posting_suggestion_records_run_and_advances_schedule`
   - `test_R2R_57_posting_is_idempotent`
   - `test_R2R_57_posting_creates_one_scheduled_reversal`
   - `test_R2R_58_scheduled_reversal_posts_on_due_date`
   - `test_R2R_58_scheduled_reversal_uses_swapped_lines`
   - `test_R2R_58_closed_period_creates_exception_not_posting`
   - `test_R2R_58_reopened_period_allows_exception_to_post`
   - `test_R2R_58_manual_reversal_cancels_scheduled_reversal`
   - `test_R2R_06_recurring_journal_has_no_approval_record`
10. Add a scheduler test with a fixed clock and a browser check of the calendar, suggestion and exception screens.

## Acceptance Criteria

- [x] Templates are reusable, balanced, have no posting effect and are deactivated rather than deleted.
- [x] Template lines carry a validated dimension map (feature 06D); loading a template into a manual journal prefills its dimensions.
- [x] A due recurring journal creates a suggestion and never posts automatically.
- [x] A suggestion can be edited, skipped with a reason, or posted; missed suggestions are flagged and carried forward.
- [x] Posting creates one journal, records the run, advances the schedule and creates one scheduled reversal.
- [x] The scheduled reversal posts automatically when its period is open and becomes an exception when the period is closed.
- [x] Manually reversing the original cancels the pending scheduled reversal.
- [x] Recurring journals have no approval workflow.
- [x] Template, schedule, run and reversal actions are permissioned and audited.
- [x] UI matches `DESIGN.md`; backend and frontend quality gates pass, including the migration round trip.
