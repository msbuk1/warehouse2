"""Journal templates and recurring journals (feature 06B, R2R-55..58).

``JournalTemplateService`` owns reusable line sets with no accounting effect;
templates are deactivated, never deleted. ``RecurringJournalService`` owns
schedules, the due suggestions they generate, posting a suggestion through
the single journal write path (``JournalPostingService.post``) and the
scheduled automatic reversals that follow.

Snapshot rule: a schedule always carries its own lines (copied from the
template at save time when ``template_id`` is set; the template link is
provenance only), and a generated run carries its own snapshot of the
schedule lines, so editing a suggestion never changes the schedule or the
template (R2R-56).

``next_run_date`` is advanced when a suggestion is generated, not again when
the suggestion is posted: generation is the once-per-due-date step (unique
run per schedule/due date), so posting only records the run, posts the
journal and creates the one ``ScheduledReversal`` (R2R-57).

Services flush without committing so routes complete the idempotency record
in the same transaction (X-10). ``today`` is an explicit parameter
throughout so the scheduler can be tested with a fixed clock; the worker
passes ``date.today()``.
"""

from __future__ import annotations

import calendar
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.dimensions.models import read_dimension_map
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.models import (
    RECURRING_FREQUENCIES,
    RECURRING_RUN_STATUSES,
    SCHEDULED_REVERSAL_STATUSES,
    JournalEntry,
    JournalTemplate,
    JournalTemplateLine,
    RecurringJournal,
    RecurringJournalLine,
    RecurringJournalRun,
    RecurringJournalRunLine,
    ScheduledReversal,
)
from app.domains.finance.ledger.service import (
    UNSET,
    FiscalCalendarService,
    JournalPostingService,
    _line_field,
    _optional_text,
    _text,
    _Unset,
    _ValidatedLine,
)
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_sort
from app.domains.platform.money import round_line_money
from app.domains.platform.outbox import OutboxService

RECURRING_JOURNALS_JOB_TYPE = "recurring_journals.tick"

_FREQUENCY_MONTHS = {"MONTHLY": 1, "QUARTERLY": 3, "ANNUAL": 12}

_TEMPLATE_SORT_COLUMNS: dict[str, Any] = {
    "name": JournalTemplate.name,
    "created_at": JournalTemplate.created_at,
}
_SCHEDULE_SORT_COLUMNS: dict[str, Any] = {
    "name": RecurringJournal.name,
    "next_run_date": RecurringJournal.next_run_date,
    "start_date": RecurringJournal.start_date,
    "created_at": RecurringJournal.created_at,
}
_RUN_SORT_COLUMNS: dict[str, Any] = {
    "due_date": RecurringJournalRun.due_date,
    "created_at": RecurringJournalRun.created_at,
}
_REVERSAL_SORT_COLUMNS: dict[str, Any] = {
    "due_date": ScheduledReversal.due_date,
    "created_at": ScheduledReversal.created_at,
}


@dataclass(frozen=True)
class RecurringGenerationResult:
    """What one suggestion-generation pass did."""

    suggestions_created: int
    schedules_advanced: int


@dataclass(frozen=True)
class ReversalProcessingResult:
    """What one scheduled-reversal pass did."""

    posted: int
    exceptions: int


@dataclass(frozen=True)
class RecurringTickResult:
    """Combined counts for one ``recurring_journals.tick`` job."""

    suggestions_created: int
    schedules_advanced: int
    reversals_posted: int
    reversal_exceptions: int


def _normalise_dimension_entries(raw: Any) -> list[dict[str, str]]:
    """Normalise any accepted dimension shape to the stored canonical list.

    Accepts the canonical ``[{dimension_id, value_id}]`` list (dicts or
    objects), the legacy ``{dimension_id: value_id}`` mapping and ``None``
    (tolerant read, via ``read_dimension_map``); output is a fresh list of
    ``{"dimension_id": str, "value_id": str}`` sorted by dimension id, so
    stored snapshots never alias the caller's structures.
    """

    mapping = read_dimension_map(SimpleNamespace(dimensions=raw))
    return [
        {"dimension_id": dimension_id, "value_id": value_id}
        for dimension_id, value_id in sorted(mapping.items())
    ]


def _stored_dimensions(line: _ValidatedLine) -> list[dict[str, str]]:
    """The validated line's normalised dimension list, ready to persist."""

    return _normalise_dimension_entries(line.raw_dimensions)


def _validate_manual_lines(session: Session, lines: Iterable[Any]) -> list[_ValidatedLine]:
    """Validate lines exactly like a manual journal (R2R-04/05/86).

    Delegates to ``JournalPostingService._validate_lines`` so templates,
    schedules and suggestion edits share the one manual-path validator:
    at least two lines, exactly one side positive, at most 2 dp, balanced,
    existing active non-header non-control non-system accounts.

    Dimension maps are validated here for *correctness* (06D):
    ``DimensionValidationService.validate_map`` rejects unknown/inactive
    dimensions and values, cross-dimension values and duplicate dimensions
    per line with a 422 naming the line and field, and an explicit PL_ONLY
    value on a non-P&L account rejects here exactly as at posting
    (DIM-03). A missing applicable dimension never blocks — dimension
    defaults fill gaps at journal posting
    (``JournalPostingService._resolve_line_dimensions``) and a still-missing
    applicable dimension is simply not captured.
    """

    service = JournalPostingService(session)
    validated = service._validate_lines(lines, allow_control=False, allow_system=False)
    validation = DimensionValidationService(session)
    normalised: list[_ValidatedLine] = []
    for index, line in enumerate(validated, start=1):
        pairs = validation.validate_map(line.raw_dimensions, line_label=f"Line {index}")
        # DIM-03: same explicit-applicability rule as journal posting, so a
        # template/schedule cannot save a value the posting would reject.
        validation.check_applicable(pairs, account_type=line.account.account_type, line=index)
        dimensions = [
            {"dimension_id": str(dimension.id), "value_id": str(value.id)}
            for dimension, value in sorted(pairs, key=lambda pair: str(pair[0].id))
        ]
        normalised.append(
            _ValidatedLine(
                account=line.account,
                debit=line.debit,
                credit=line.credit,
                description=line.description,
                raw_dimensions=dimensions,
            )
        )
    return normalised


def _snapshot_dicts(lines: Iterable[Any]) -> list[dict[str, Any]]:
    """Plain dicts for a line set, for re-validation or for posting.

    Amounts are normalised to line precision (2 dp): stored ``Money``
    values come back at the 4 dp storage scale, which the manual validator
    would otherwise reject as more than 2 decimal places.
    """

    def amount(value: Any) -> Any:
        if value is None:
            return None
        return round_line_money(value)

    return [
        {
            "account_id": _line_field(line, "account_id"),
            "debit": amount(_line_field(line, "debit")),
            "credit": amount(_line_field(line, "credit")),
            "description": _line_field(line, "description"),
            # Feature 06D: snapshot the stored dimension map so posting a
            # run captures it like a manual journal would.
            "dimensions": _line_field(line, "dimensions"),
        }
        for line in lines
    ]


def _clamped_day(year: int, month: int, day: int) -> date:
    return date(year, month, min(day, calendar.monthrange(year, month)[1]))


def _add_months(year: int, month: int, months: int) -> tuple[int, int]:
    index = month - 1 + months
    return year + index // 12, index % 12 + 1


def _first_occurrence(start_date: date, frequency: str, posting_day: int) -> date:
    """First posting-day occurrence on or after ``start_date``."""

    candidate = _clamped_day(start_date.year, start_date.month, posting_day)
    if candidate >= start_date:
        return candidate
    year, month = _add_months(start_date.year, start_date.month, _FREQUENCY_MONTHS[frequency])
    return _clamped_day(year, month, posting_day)


def _following_occurrence(due_date: date, frequency: str, posting_day: int) -> date:
    """The occurrence one frequency step after ``due_date``."""

    year, month = _add_months(due_date.year, due_date.month, _FREQUENCY_MONTHS[frequency])
    return _clamped_day(year, month, posting_day)


def _compute_next_run(
    start_date: date,
    frequency: str,
    posting_day: int,
    end_date: date | None,
) -> date | None:
    """The first occurrence at/after start, or ``None`` when past the end."""

    first = _first_occurrence(start_date, frequency, posting_day)
    if end_date is not None and first > end_date:
        return None
    return first


def _validate_frequency(frequency: str) -> str:
    normalised = frequency.strip().upper()
    if normalised not in RECURRING_FREQUENCIES:
        raise UnprocessableError(
            "frequency must be MONTHLY, QUARTERLY or ANNUAL.",
            details={"field": "frequency"},
        )
    return normalised


def _validate_day(value: int, *, field: str) -> int:
    if not 1 <= value <= 31:
        raise UnprocessableError(f"{field} must be between 1 and 31.", details={"field": field})
    return value


def _validate_date_range(start_date: date, end_date: date | None) -> None:
    if end_date is not None and end_date < start_date:
        raise UnprocessableError(
            "end_date must not be before start_date.", details={"field": "end_date"}
        )


def _lines_snapshot(lines: Iterable[Any]) -> dict[str, Any]:
    snapshot: list[dict[str, Any]] = []
    for line in lines:
        account = _line_field(line, "account")
        raw_dimensions = _line_field(line, "raw_dimensions")
        if raw_dimensions is None:
            raw_dimensions = _line_field(line, "dimensions")
        snapshot.append(
            {
                "account_id": str(_line_field(line, "account_id") or account.id),
                "account_code": account.code if account is not None else None,
                "debit": str(_line_field(line, "debit")),
                "credit": str(_line_field(line, "credit")),
                "description": _line_field(line, "description"),
                "dimensions": _normalise_dimension_entries(raw_dimensions),
            }
        )
    return {"lines": snapshot}


class JournalTemplateService:
    """Reusable template line sets; deactivated, never deleted (R2R-55)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, template_id: uuid.UUID) -> JournalTemplate:
        template = self._session.get(JournalTemplate, template_id)
        if template is None:
            raise NotFoundError("Journal template not found.")
        _ = list(template.lines)
        return template

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
    ) -> tuple[list[JournalTemplate], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(JournalTemplate.name.ilike(pattern), JournalTemplate.description.ilike(pattern))
            )
        if is_active is not None:
            filters.append(JournalTemplate.is_active.is_(is_active))
        total = self._session.execute(
            select(func.count()).select_from(JournalTemplate).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _TEMPLATE_SORT_COLUMNS, default=[JournalTemplate.name.asc()])
        templates = (
            self._session.execute(
                select(JournalTemplate)
                .where(*filters)
                .order_by(*ordering, JournalTemplate.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(templates), int(total)

    def create(
        self,
        *,
        actor: str,
        name: str,
        lines: Iterable[Any],
        description: str | None = None,
        request_id: str | None = None,
    ) -> JournalTemplate:
        validated = _validate_manual_lines(self._session, lines)
        template = JournalTemplate(
            name=_text(name, field="name", max_length=100),
            description=_optional_text(description, field="description", max_length=500),
            is_active=True,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(template)
        self._session.flush()
        for number, line in enumerate(validated, start=1):
            self._session.add(
                JournalTemplateLine(
                    template_id=template.id,
                    line_number=number,
                    account_id=line.account.id,
                    debit=line.debit,
                    credit=line.credit,
                    description=line.description,
                    dimensions=_stored_dimensions(line),
                )
            )
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.journal_template_created",
            entity_type="journal_template",
            entity_id=str(template.id),
            after={
                "name": template.name,
                "description": template.description,
                "is_active": template.is_active,
                **_lines_snapshot(validated),
            },
            request_id=request_id,
        )
        self._session.flush()
        return template

    def update(
        self,
        *,
        actor: str,
        template_id: uuid.UUID,
        name: str | None = None,
        description: str | Any | None = UNSET,
        is_active: bool | None = None,
        lines: Iterable[Any] | None = None,
        request_id: str | None = None,
    ) -> JournalTemplate:
        template = self.get(template_id)
        validated: list[_ValidatedLine] | None = None
        if lines is not None:
            # Validate before mutating anything.
            validated = _validate_manual_lines(self._session, lines)
        before = self._snapshot(template)
        if name is not None:
            template.name = _text(name, field="name", max_length=100)
        if not isinstance(description, _Unset):
            template.description = _optional_text(description, field="description", max_length=500)
        if is_active is not None:
            template.is_active = is_active
        if validated is not None:
            # Delete + flush first: inserting replacements before the
            # orphans go would breach the (parent, line_number) unique key.
            for old_line in list(template.lines):
                self._session.delete(old_line)
            self._session.flush()
            template.lines = [
                JournalTemplateLine(
                    line_number=number,
                    account_id=line.account.id,
                    debit=line.debit,
                    credit=line.credit,
                    description=line.description,
                    dimensions=_stored_dimensions(line),
                )
                for number, line in enumerate(validated, start=1)
            ]
        template.version += 1
        template.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.journal_template_updated",
            entity_type="journal_template",
            entity_id=str(template.id),
            before=before,
            after=self._snapshot(template),
            request_id=request_id,
        )
        self._session.flush()
        return template

    def deactivate(
        self,
        *,
        actor: str,
        template_id: uuid.UUID,
        request_id: str | None = None,
    ) -> JournalTemplate:
        template = self.get(template_id)
        before = self._snapshot(template)
        template.is_active = False
        template.version += 1
        template.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.journal_template_deactivated",
            entity_type="journal_template",
            entity_id=str(template.id),
            before=before,
            after=self._snapshot(template),
            request_id=request_id,
        )
        self._session.flush()
        return template

    @staticmethod
    def _snapshot(template: JournalTemplate) -> dict[str, Any]:
        return {
            "name": template.name,
            "description": template.description,
            "is_active": template.is_active,
            "version": template.version,
            "lines": [
                {
                    "account_id": str(line.account_id),
                    "debit": str(line.debit),
                    "credit": str(line.credit),
                    "description": line.description,
                    "dimensions": _normalise_dimension_entries(line.dimensions),
                }
                for line in template.lines
            ],
        }


class RecurringJournalService:
    """Schedules, due suggestions, posting and scheduled reversals (R2R-56..58)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)
        self._calendar = FiscalCalendarService(session)

    # -- reads ---------------------------------------------------------------

    def get_schedule(self, schedule_id: uuid.UUID) -> RecurringJournal:
        schedule = self._session.get(RecurringJournal, schedule_id)
        if schedule is None:
            raise NotFoundError("Recurring journal not found.")
        _ = list(schedule.lines)
        return schedule

    # ``get`` alias mirroring the other ledger services.
    def get(self, schedule_id: uuid.UUID) -> RecurringJournal:
        return self.get_schedule(schedule_id)

    def get_run(self, run_id: uuid.UUID) -> RecurringJournalRun:
        run = self._session.get(RecurringJournalRun, run_id)
        if run is None:
            raise NotFoundError("Recurring journal run not found.")
        _ = list(run.lines)
        return run

    def get_scheduled_reversal(self, reversal_id: uuid.UUID) -> ScheduledReversal:
        reversal = self._session.get(ScheduledReversal, reversal_id)
        if reversal is None:
            raise NotFoundError("Scheduled reversal not found.")
        return reversal

    def get_scheduled_reversal_for_journal(self, journal_id: uuid.UUID) -> ScheduledReversal:
        reversal = self._session.execute(
            select(ScheduledReversal).where(ScheduledReversal.original_journal_id == journal_id)
        ).scalar_one_or_none()
        if reversal is None:
            raise NotFoundError("No scheduled reversal for this journal.")
        return reversal

    def list_schedules(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
    ) -> tuple[list[RecurringJournal], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(RecurringJournal.name.ilike(pattern))
        if is_active is not None:
            filters.append(RecurringJournal.is_active.is_(is_active))
        total = self._session.execute(
            select(func.count()).select_from(RecurringJournal).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _SCHEDULE_SORT_COLUMNS, default=[RecurringJournal.name.asc()])
        schedules = (
            self._session.execute(
                select(RecurringJournal)
                .where(*filters)
                .order_by(*ordering, RecurringJournal.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(schedules), int(total)

    def list_runs(
        self,
        *,
        offset: int,
        limit: int,
        status: str | None = None,
        sort: str | None = None,
    ) -> tuple[list[RecurringJournalRun], int]:
        filters: list[Any] = []
        if status:
            normalised = status.strip().upper()
            if normalised not in RECURRING_RUN_STATUSES:
                raise UnprocessableError(
                    "status is not a recognised run status.", details={"field": "status"}
                )
            filters.append(RecurringJournalRun.status == normalised)
        total = self._session.execute(
            select(func.count()).select_from(RecurringJournalRun).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _RUN_SORT_COLUMNS, default=[RecurringJournalRun.due_date.asc()])
        runs = (
            self._session.execute(
                select(RecurringJournalRun)
                .where(*filters)
                .order_by(*ordering, RecurringJournalRun.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(runs), int(total)

    def list_scheduled_reversals(
        self,
        *,
        offset: int,
        limit: int,
        status: str | None = None,
        sort: str | None = None,
    ) -> tuple[list[ScheduledReversal], int]:
        filters: list[Any] = []
        if status:
            normalised = status.strip().upper()
            if normalised not in SCHEDULED_REVERSAL_STATUSES:
                raise UnprocessableError(
                    "status is not a recognised reversal status.",
                    details={"field": "status"},
                )
            filters.append(ScheduledReversal.status == normalised)
        total = self._session.execute(
            select(func.count()).select_from(ScheduledReversal).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _REVERSAL_SORT_COLUMNS, default=[ScheduledReversal.due_date.asc()]
        )
        reversals = (
            self._session.execute(
                select(ScheduledReversal)
                .where(*filters)
                .order_by(*ordering, ScheduledReversal.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(reversals), int(total)

    # -- schedule writes -----------------------------------------------------

    def _resolve_schedule_lines(
        self,
        *,
        schedule: RecurringJournal | None,
        template_id: uuid.UUID | Any | None,
        lines: Iterable[Any] | None,
    ) -> tuple[uuid.UUID | None, list[_ValidatedLine], list[Any]]:
        """Pick the effective template and validated lines for a schedule save.

        ``template_id`` may be ``UNSET`` (field omitted on update). Explicit
        lines always win when supplied; otherwise a set ``template_id``
        snapshots that template's lines (the template must be active).
        """

        if isinstance(template_id, _Unset):
            effective_template_id = schedule.template_id if schedule is not None else None
            template_explicit = False
        else:
            effective_template_id = template_id
            template_explicit = True

        if lines is not None:
            validated = _validate_manual_lines(self._session, lines)
            return effective_template_id, validated, []

        if schedule is not None and not template_explicit:
            # A plain field edit (name/dates only): keep the stored snapshot
            # lines as they are; the caller only writes them back when the
            # lines or the template actually changed.
            existing = list(schedule.lines)
            kept = [
                _ValidatedLine(
                    account=line.account,
                    debit=line.debit,
                    credit=line.credit,
                    description=line.description,
                    raw_dimensions=_normalise_dimension_entries(line.dimensions),
                )
                for line in existing
            ]
            return effective_template_id, kept, existing

        if effective_template_id is not None:
            template = JournalTemplateService(self._session).get(effective_template_id)
            if not template.is_active:
                raise UnprocessableError(
                    "Template is inactive and cannot back a recurring schedule.",
                    details={"field": "template_id"},
                )
            source_lines = list(template.lines)
            validated = _validate_manual_lines(self._session, _snapshot_dicts(source_lines))
            return effective_template_id, validated, source_lines

        raise UnprocessableError(
            "A recurring schedule needs either template_id or lines.",
            details={"field": "lines"},
        )

    def create_schedule(
        self,
        *,
        actor: str,
        name: str,
        frequency: str,
        posting_day: int,
        start_date: date,
        template_id: uuid.UUID | None = None,
        end_date: date | None = None,
        reversal_day: int = 1,
        lines: Iterable[Any] | None = None,
        request_id: str | None = None,
    ) -> RecurringJournal:
        clean_frequency = _validate_frequency(frequency)
        clean_posting_day = _validate_day(posting_day, field="posting_day")
        clean_reversal_day = _validate_day(reversal_day, field="reversal_day")
        _validate_date_range(start_date, end_date)
        effective_template_id, validated, _source = self._resolve_schedule_lines(
            schedule=None, template_id=template_id, lines=lines
        )
        schedule = RecurringJournal(
            name=_text(name, field="name", max_length=100),
            template_id=effective_template_id,
            frequency=clean_frequency,
            posting_day=clean_posting_day,
            start_date=start_date,
            end_date=end_date,
            next_run_date=_compute_next_run(
                start_date, clean_frequency, clean_posting_day, end_date
            ),
            reversal_day=clean_reversal_day,
            is_active=True,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(schedule)
        self._session.flush()
        for number, line in enumerate(validated, start=1):
            self._session.add(
                RecurringJournalLine(
                    recurring_journal_id=schedule.id,
                    line_number=number,
                    account_id=line.account.id,
                    debit=line.debit,
                    credit=line.credit,
                    description=line.description,
                    dimensions=_stored_dimensions(line),
                )
            )
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.recurring_journal_created",
            entity_type="recurring_journal",
            entity_id=str(schedule.id),
            after=self._schedule_snapshot(schedule),
            request_id=request_id,
        )
        self._session.flush()
        return schedule

    def update_schedule(
        self,
        *,
        actor: str,
        schedule_id: uuid.UUID,
        name: str | None = None,
        template_id: uuid.UUID | Any | None = UNSET,
        frequency: str | None = None,
        posting_day: int | None = None,
        start_date: date | None = None,
        end_date: date | Any | None = UNSET,
        reversal_day: int | None = None,
        is_active: bool | None = None,
        lines: Iterable[Any] | None = None,
        request_id: str | None = None,
    ) -> RecurringJournal:
        schedule = self.get_schedule(schedule_id)
        schedule_fields_changed = (
            (frequency is not None and frequency.strip().upper() != schedule.frequency)
            or (posting_day is not None and posting_day != schedule.posting_day)
            or (start_date is not None and start_date != schedule.start_date)
            or (not isinstance(end_date, _Unset) and end_date != schedule.end_date)
        )
        # Validate everything before mutating.
        new_frequency = (
            _validate_frequency(frequency) if frequency is not None else schedule.frequency
        )
        new_posting_day = (
            _validate_day(posting_day, field="posting_day")
            if posting_day is not None
            else schedule.posting_day
        )
        new_reversal_day = (
            _validate_day(reversal_day, field="reversal_day")
            if reversal_day is not None
            else schedule.reversal_day
        )
        new_start = start_date if start_date is not None else schedule.start_date
        new_end = schedule.end_date if isinstance(end_date, _Unset) else end_date
        _validate_date_range(new_start, new_end)
        effective_template_id, validated, _source = self._resolve_schedule_lines(
            schedule=schedule, template_id=template_id, lines=lines
        )
        template_changed = not isinstance(template_id, _Unset) and (
            template_id != schedule.template_id
        )

        before = self._schedule_snapshot(schedule)
        if name is not None:
            schedule.name = _text(name, field="name", max_length=100)
        schedule.template_id = effective_template_id
        schedule.frequency = new_frequency
        schedule.posting_day = new_posting_day
        schedule.start_date = new_start
        schedule.end_date = new_end
        schedule.reversal_day = new_reversal_day
        if is_active is not None:
            schedule.is_active = is_active
        if lines is not None or template_changed:
            for old_line in list(schedule.lines):
                self._session.delete(old_line)
            self._session.flush()
            schedule.lines = [
                RecurringJournalLine(
                    line_number=number,
                    account_id=line.account.id,
                    debit=line.debit,
                    credit=line.credit,
                    description=line.description,
                    dimensions=_stored_dimensions(line),
                )
                for number, line in enumerate(validated, start=1)
            ]
        if schedule_fields_changed:
            schedule.next_run_date = _compute_next_run(
                new_start, new_frequency, new_posting_day, new_end
            )
        elif (
            schedule.next_run_date is not None
            and new_end is not None
            and schedule.next_run_date > new_end
        ):
            schedule.next_run_date = None
        schedule.version += 1
        schedule.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.recurring_journal_updated",
            entity_type="recurring_journal",
            entity_id=str(schedule.id),
            before=before,
            after=self._schedule_snapshot(schedule),
            request_id=request_id,
        )
        self._session.flush()
        return schedule

    def deactivate_schedule(
        self,
        *,
        actor: str,
        schedule_id: uuid.UUID,
        request_id: str | None = None,
    ) -> RecurringJournal:
        schedule = self.get_schedule(schedule_id)
        before = self._schedule_snapshot(schedule)
        schedule.is_active = False
        schedule.version += 1
        schedule.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.recurring_journal_deactivated",
            entity_type="recurring_journal",
            entity_id=str(schedule.id),
            before=before,
            after=self._schedule_snapshot(schedule),
            request_id=request_id,
        )
        self._session.flush()
        return schedule

    # -- suggestion generation -------------------------------------------------

    def generate_due_suggestions(
        self,
        today: date,
        *,
        actor: str = "system",
        request_id: str | None = None,
    ) -> RecurringGenerationResult:
        """Create one ``SUGGESTED`` run per due occurrence (R2R-56).

        Suggestions only: nothing is posted here. Each created suggestion
        advances the schedule's ``next_run_date`` to the following
        occurrence, and the (schedule, due date) unique key makes a repeat
        pass idempotent. A missed suggestion simply stays ``SUGGESTED``
        (flagged overdue at serialization) until a user posts or skips it.
        """

        schedules = list(
            self._session.execute(
                select(RecurringJournal)
                .where(
                    RecurringJournal.is_active.is_(True),
                    RecurringJournal.next_run_date.is_not(None),
                    RecurringJournal.next_run_date <= today,
                )
                .order_by(RecurringJournal.next_run_date, RecurringJournal.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        created = 0
        advanced = 0
        for schedule in schedules:
            touched = False
            while (
                schedule.next_run_date is not None
                and schedule.next_run_date <= today
                and (schedule.end_date is None or schedule.next_run_date <= schedule.end_date)
            ):
                due_date = schedule.next_run_date
                existing = self._session.execute(
                    select(RecurringJournalRun).where(
                        RecurringJournalRun.recurring_journal_id == schedule.id,
                        RecurringJournalRun.due_date == due_date,
                    )
                ).scalar_one_or_none()
                if existing is None:
                    run = RecurringJournalRun(
                        recurring_journal_id=schedule.id,
                        due_date=due_date,
                        status="SUGGESTED",
                        created_by=actor,
                        updated_by=actor,
                    )
                    self._session.add(run)
                    self._session.flush()
                    for number, line in enumerate(list(schedule.lines), start=1):
                        self._session.add(
                            RecurringJournalRunLine(
                                run_id=run.id,
                                line_number=number,
                                account_id=line.account_id,
                                debit=line.debit,
                                credit=line.credit,
                                description=line.description,
                                dimensions=_normalise_dimension_entries(line.dimensions),
                            )
                        )
                    self._session.flush()
                    self._audit.record(
                        actor=actor,
                        action="finance.recurring_suggestion_generated",
                        entity_type="recurring_journal_run",
                        entity_id=str(run.id),
                        after={
                            "recurring_journal_id": str(schedule.id),
                            "due_date": due_date.isoformat(),
                            "status": "SUGGESTED",
                        },
                        request_id=request_id,
                    )
                    self._outbox.add(
                        event_type="RecurringJournalSuggested",
                        aggregate_type="recurring_journal_run",
                        aggregate_id=str(run.id),
                        payload={
                            "recurring_journal_id": str(schedule.id),
                            "due_date": due_date.isoformat(),
                        },
                        deduplication_key=f"recurring-run:{run.id}",
                    )
                    created += 1
                following = _following_occurrence(
                    due_date, schedule.frequency, schedule.posting_day
                )
                schedule.next_run_date = (
                    following
                    if schedule.end_date is None or following <= schedule.end_date
                    else None
                )
                schedule.version += 1
                schedule.updated_by = actor
                touched = True
            if touched:
                advanced += 1
            self._session.flush()
        self._session.flush()
        return RecurringGenerationResult(suggestions_created=created, schedules_advanced=advanced)

    # -- run actions -----------------------------------------------------------

    def _lock_run(self, run_id: uuid.UUID) -> RecurringJournalRun:
        run = self._session.execute(
            select(RecurringJournalRun).where(RecurringJournalRun.id == run_id).with_for_update()
        ).scalar_one_or_none()
        if run is None:
            raise NotFoundError("Recurring journal run not found.")
        _ = list(run.lines)
        return run

    def edit_run_lines(
        self,
        *,
        actor: str,
        run_id: uuid.UUID,
        lines: Iterable[Any],
        request_id: str | None = None,
    ) -> RecurringJournalRun:
        validated = _validate_manual_lines(self._session, lines)
        run = self._lock_run(run_id)
        if run.status != "SUGGESTED":
            raise ConflictError(
                "Only a suggested run's lines can be edited.",
                details={"field": "status", "status": run.status},
            )
        before = {"status": run.status, **_lines_snapshot(list(run.lines))}
        for old_line in list(run.lines):
            self._session.delete(old_line)
        self._session.flush()
        run.lines = [
            RecurringJournalRunLine(
                line_number=number,
                account_id=line.account.id,
                debit=line.debit,
                credit=line.credit,
                description=line.description,
                dimensions=_stored_dimensions(line),
            )
            for number, line in enumerate(validated, start=1)
        ]
        run.version += 1
        run.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.recurring_run_lines_edited",
            entity_type="recurring_journal_run",
            entity_id=str(run.id),
            before=before,
            after={"status": run.status, **_lines_snapshot(validated)},
            request_id=request_id,
        )
        self._session.flush()
        return run

    def skip_run(
        self,
        *,
        actor: str,
        run_id: uuid.UUID,
        reason: str,
        request_id: str | None = None,
    ) -> RecurringJournalRun:
        clean_reason = _text(reason, field="reason", max_length=255)
        run = self._lock_run(run_id)
        if run.status != "SUGGESTED":
            raise ConflictError(
                "Only a suggested run can be skipped.",
                details={"field": "status", "status": run.status},
            )
        before = {"status": run.status}
        run.status = "SKIPPED"
        run.skip_reason = clean_reason
        run.version += 1
        run.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.recurring_run_skipped",
            entity_type="recurring_journal_run",
            entity_id=str(run.id),
            before=before,
            after={"status": "SKIPPED", "skip_reason": clean_reason},
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return run

    def post_run(
        self,
        *,
        actor: str,
        run_id: uuid.UUID,
        today: date | None = None,
        request_id: str | None = None,
    ) -> JournalEntry:
        """Post a suggestion through the journal write path (R2R-57).

        Idempotent: a ``POSTED`` run returns its existing journal. The
        journal's ``document_date`` is the run's due date while the
        accounting date resolves on ``today`` (the posting day), so an
        overdue suggestion still posts into the current open period instead
        of a since-closed due-date period. Generation already advanced the
        schedule; posting does not advance it a second time.
        """

        run = self._lock_run(run_id)
        if run.status == "POSTED":
            if run.journal_entry_id is None:  # pragma: no cover - defensive
                raise ConflictError(
                    "Run is marked posted without a journal.",
                    details={"field": "status"},
                )
            entry = self._session.get(JournalEntry, run.journal_entry_id)
            if entry is None:  # pragma: no cover - defensive
                raise NotFoundError("Journal entry not found.")
            _ = list(entry.lines)
            return entry
        if run.status != "SUGGESTED":
            raise ConflictError(
                "Only a suggested run can be posted.",
                details={"field": "status", "status": run.status},
            )
        schedule = self.get_schedule(run.recurring_journal_id)
        resolved_today = today or date.today()
        entry = JournalPostingService(self._session).post(
            actor,
            _snapshot_dicts(list(run.lines)),
            run.due_date,
            schedule.name,
            accounting_date=resolved_today,
            source=("RECURRING_JOURNAL_RUN", str(run.id)),
            today=resolved_today,
            request_id=request_id,
        )
        run.status = "POSTED"
        run.journal_entry_id = entry.id
        run.posted_by = actor
        run.posted_at = datetime.now(UTC)
        run.version += 1
        run.updated_by = actor
        self._session.flush()

        reversal_due = self._reversal_due_date(entry.accounting_date, schedule.reversal_day)
        reversal = ScheduledReversal(
            original_journal_id=entry.id,
            run_id=run.id,
            due_date=reversal_due,
            status="SCHEDULED",
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(reversal)
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="finance.recurring_journal_posted",
            entity_type="recurring_journal_run",
            entity_id=str(run.id),
            before={"status": "SUGGESTED"},
            after={
                "status": "POSTED",
                "journal_entry_id": str(entry.id),
                "journal_number": entry.journal_number,
                "scheduled_reversal_id": str(reversal.id),
                "scheduled_reversal_due_date": reversal_due.isoformat(),
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="RecurringJournalPosted",
            aggregate_type="recurring_journal_run",
            aggregate_id=str(run.id),
            payload={
                "recurring_journal_id": str(schedule.id),
                "journal_entry_id": str(entry.id),
                "journal_number": entry.journal_number,
                "scheduled_reversal_id": str(reversal.id),
                "scheduled_reversal_due_date": reversal_due.isoformat(),
            },
            deduplication_key=f"recurring-run-posted:{run.id}",
        )
        self._session.flush()
        return entry

    def _reversal_due_date(self, accounting_date: date, reversal_day: int) -> date:
        """``reversal_day`` of the period following the journal's period."""

        period = self._calendar.period_containing(accounting_date)
        if period is None:  # pragma: no cover - posting resolved a period
            following_first = _clamped_day(
                *_add_months(accounting_date.year, accounting_date.month, 1), 1
            )
        else:
            following_first = period.end_date.fromordinal(period.end_date.toordinal() + 1)
        return _clamped_day(following_first.year, following_first.month, reversal_day)

    # -- scheduled reversals ---------------------------------------------------

    def process_due_reversals(
        self,
        today: date,
        *,
        actor: str = "system",
        request_id: str | None = None,
    ) -> ReversalProcessingResult:
        """Post due scheduled reversals, or record an exception (R2R-58).

        Alert mechanism (v1): a closed/missing target period moves the row
        to ``EXCEPTION`` — the visible workbench alert — plus an audit event
        and a ``ScheduledReversalException`` outbox event. Emailing holders
        of ``accounting:recurring:post`` is deferred until a mail adapter
        exists. ``EXCEPTION`` rows are retried on every pass, so a reopened
        period lets the exception post (R2R-58).
        """

        rows = list(
            self._session.execute(
                select(ScheduledReversal)
                .where(
                    ScheduledReversal.status.in_(("SCHEDULED", "EXCEPTION")),
                    ScheduledReversal.due_date <= today,
                )
                .order_by(ScheduledReversal.due_date, ScheduledReversal.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        # NOTE(alert): email to accounting:recurring:post holders deferred;
        # the EXCEPTION workbench row + outbox event below are the v1 alert.
        posted = 0
        exceptions = 0
        for reversal in rows:
            period = self._calendar.period_containing(reversal.due_date)
            if period is None or period.status != "OPEN":
                exceptions += 1
                if reversal.status != "EXCEPTION":
                    reversal.status = "EXCEPTION"
                    reversal.exception_reason = (
                        "Accounting period for the reversal due date is closed or missing."
                    )
                    reversal.version += 1
                    reversal.updated_by = actor
                    self._session.flush()
                    self._audit.record(
                        actor=actor,
                        action="finance.scheduled_reversal_exception",
                        entity_type="scheduled_reversal",
                        entity_id=str(reversal.id),
                        before={"status": "SCHEDULED"},
                        after={
                            "status": "EXCEPTION",
                            "due_date": reversal.due_date.isoformat(),
                            "original_journal_id": str(reversal.original_journal_id),
                        },
                        request_id=request_id,
                        privileged=True,
                    )
                    self._outbox.add(
                        event_type="ScheduledReversalException",
                        aggregate_type="scheduled_reversal",
                        aggregate_id=str(reversal.id),
                        payload={
                            "original_journal_id": str(reversal.original_journal_id),
                            "due_date": reversal.due_date.isoformat(),
                            "reason": reversal.exception_reason,
                        },
                        deduplication_key=(
                            f"scheduled-reversal-exception:{reversal.id}:{reversal.due_date}"
                        ),
                    )
                continue
            try:
                entry = JournalPostingService(self._session).reverse(
                    actor,
                    reversal.original_journal_id,
                    accounting_date=reversal.due_date,
                    description=f"Scheduled reversal of {reversal.original_journal_number}",
                    today=today,
                    request_id=request_id,
                    from_scheduled_reversal=True,
                )
            except UnprocessableError as exc:
                exceptions += 1
                if reversal.status != "EXCEPTION":
                    reversal.status = "EXCEPTION"
                    reversal.exception_reason = str(exc.message)[:255]
                    reversal.version += 1
                    reversal.updated_by = actor
                    self._session.flush()
                    self._audit.record(
                        actor=actor,
                        action="finance.scheduled_reversal_exception",
                        entity_type="scheduled_reversal",
                        entity_id=str(reversal.id),
                        before={"status": "SCHEDULED"},
                        after={
                            "status": "EXCEPTION",
                            "due_date": reversal.due_date.isoformat(),
                            "original_journal_id": str(reversal.original_journal_id),
                        },
                        reason=reversal.exception_reason,
                        request_id=request_id,
                        privileged=True,
                    )
                    self._outbox.add(
                        event_type="ScheduledReversalException",
                        aggregate_type="scheduled_reversal",
                        aggregate_id=str(reversal.id),
                        payload={
                            "original_journal_id": str(reversal.original_journal_id),
                            "due_date": reversal.due_date.isoformat(),
                            "reason": reversal.exception_reason,
                        },
                        deduplication_key=(
                            f"scheduled-reversal-exception:{reversal.id}:{reversal.due_date}"
                        ),
                    )
                continue
            before_status = reversal.status
            reversal.status = "POSTED"
            reversal.posted_journal_id = entry.id
            reversal.exception_reason = None
            reversal.version += 1
            reversal.updated_by = actor
            self._session.flush()
            self._audit.record(
                actor=actor,
                action="finance.scheduled_reversal_posted",
                entity_type="scheduled_reversal",
                entity_id=str(reversal.id),
                before={"status": before_status},
                after={
                    "status": "POSTED",
                    "posted_journal_id": str(entry.id),
                    "posted_journal_number": entry.journal_number,
                },
                request_id=request_id,
            )
            self._outbox.add(
                event_type="ScheduledReversalPosted",
                aggregate_type="scheduled_reversal",
                aggregate_id=str(reversal.id),
                payload={
                    "original_journal_id": str(reversal.original_journal_id),
                    "posted_journal_id": str(entry.id),
                    "posted_journal_number": entry.journal_number,
                },
                deduplication_key=f"scheduled-reversal-posted:{reversal.id}",
            )
            posted += 1
        self._session.flush()
        return ReversalProcessingResult(posted=posted, exceptions=exceptions)

    def cancel_scheduled_reversal(
        self,
        *,
        actor: str,
        reversal_id: uuid.UUID,
        reason: str,
        request_id: str | None = None,
    ) -> ScheduledReversal:
        clean_reason = _text(reason, field="reason", max_length=255)
        reversal = self._session.execute(
            select(ScheduledReversal).where(ScheduledReversal.id == reversal_id).with_for_update()
        ).scalar_one_or_none()
        if reversal is None:
            raise NotFoundError("Scheduled reversal not found.")
        if reversal.status not in ("SCHEDULED", "EXCEPTION"):
            raise ConflictError(
                "Only a scheduled or exception reversal can be cancelled.",
                details={"field": "status", "status": reversal.status},
            )
        before = {"status": reversal.status}
        reversal.status = "CANCELLED"
        reversal.cancelled_reason = clean_reason
        reversal.version += 1
        reversal.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.scheduled_reversal_cancelled",
            entity_type="scheduled_reversal",
            entity_id=str(reversal.id),
            before=before,
            after={"status": "CANCELLED", "cancelled_reason": clean_reason},
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return reversal

    def run_tick(self, today: date, *, actor: str = "system") -> RecurringTickResult:
        """One scheduler pass: generate suggestions, then process reversals."""

        generation = self.generate_due_suggestions(today, actor=actor)
        reversals = self.process_due_reversals(today, actor=actor)
        return RecurringTickResult(
            suggestions_created=generation.suggestions_created,
            schedules_advanced=generation.schedules_advanced,
            reversals_posted=reversals.posted,
            reversal_exceptions=reversals.exceptions,
        )

    @staticmethod
    def _schedule_snapshot(schedule: RecurringJournal) -> dict[str, Any]:
        return {
            "name": schedule.name,
            "template_id": str(schedule.template_id) if schedule.template_id else None,
            "frequency": schedule.frequency,
            "posting_day": schedule.posting_day,
            "start_date": schedule.start_date.isoformat(),
            "end_date": schedule.end_date.isoformat() if schedule.end_date else None,
            "next_run_date": (
                schedule.next_run_date.isoformat() if schedule.next_run_date else None
            ),
            "reversal_day": schedule.reversal_day,
            "is_active": schedule.is_active,
            "version": schedule.version,
            "lines": [
                {
                    "account_id": str(line.account_id),
                    "debit": str(line.debit),
                    "credit": str(line.credit),
                    "description": line.description,
                    "dimensions": _normalise_dimension_entries(line.dimensions),
                }
                for line in schedule.lines
            ],
        }
