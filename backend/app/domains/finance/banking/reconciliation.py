"""Bank reconciliation service (feature 13 chunk 2, R2R-36/37).

``ReconciliationService`` is the only write path for ``reconciliation`` and
``reconciliation_match`` rows. Reconciled state is always derived from the
live match rows (unmatch is DELETE + audit, so every match row is live):
a bank transaction with no live match is UNMATCHED, an EXCLUDED/CHARGE match
mirrors its type, and EXACT/FUZZY/MANUAL matches read as MATCHED.
``matched_finalised`` is true only when the match's own session is FINALISED.

Eligibility (candidates for matching): journal lines on the session bank's
GL account whose entry is POSTED, not closing, accounted on or before the
session as-at date, and not referenced by any live match. Signed line
amounts are debit - credit. Exact means signed == bank amount and the
accounting date equals the transaction date; fuzzy means |amount diff| <=
0.01 and |date diff| <= 3 days but not exact; anything else a human picks is
MANUAL. Matches store amount_diff = signed - bank amount and
date_diff = accounting_date - transaction_date (days, signed); rankings use
absolute values.

Every session-affecting write increments ``reconciliation.version`` (the
routes enforce If-Match against it). Mutations on a FINALISED session are
refused with the locked-session ConflictError. Bank-charge postings go
through ``JournalPostingService`` (allow_system, never control accounts)
and land as CHARGE matches, which unmatch refuses to delete: charge
journals are immutable history. Services flush without committing (X-10).
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, nulls_last, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.finance.banking.models import (
    RECONCILIATION_STATUSES,
    BankAccount,
    BankTransaction,
    Reconciliation,
    ReconciliationMatch,
)
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
)
from app.domains.finance.ledger.models import Account, JournalEntry, JournalLine
from app.domains.finance.ledger.service import JournalPostingService
from app.domains.identity.context import ActorContext
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_sort
from app.domains.platform.money import ZERO, round_line_money
from app.domains.platform.outbox import OutboxService

_VIEW_SCOPE = "accounting:reconciliation:view"
CHARGE_KINDS = ("CHARGE", "INTEREST_PAID", "INTEREST_RECEIVED")
# kind -> (determination role, journal source_type)
_CHARGE_ROLES: dict[str, str] = {
    "CHARGE": "BANK_CHARGES",
    "INTEREST_PAID": "INTEREST",
    "INTEREST_RECEIVED": "BANK_INTEREST_INCOME",
}
_CHARGE_SOURCES: dict[str, str] = {
    "CHARGE": "BANK_CHARGE",
    "INTEREST_PAID": "BANK_CHARGE",
    "INTEREST_RECEIVED": "BANK_INTEREST",
}
_CHARGE_LABELS: dict[str, str] = {
    "CHARGE": "Bank charges",
    "INTEREST_PAID": "Bank interest paid",
    "INTEREST_RECEIVED": "Bank interest received",
}
_FUZZY_AMOUNT_TOLERANCE = Decimal("0.01")
_FUZZY_DATE_TOLERANCE_DAYS = 3
_SUGGESTION_LIMIT = 10
_DERIVED_STATES = ("UNMATCHED", "MATCHED", "CHARGE", "EXCLUDED")

_RECONCILIATION_SORT_COLUMNS: dict[str, object] = {
    "as_at_date": Reconciliation.as_at_date,
    "status": Reconciliation.status,
    "opening_balance": Reconciliation.opening_balance,
    "created_at": Reconciliation.created_at,
}
_BANK_TRANSACTION_SORT_COLUMNS: dict[str, object] = {
    "transaction_date": BankTransaction.transaction_date,
    "amount": BankTransaction.amount,
    "imported_at": BankTransaction.imported_at,
    "created_at": BankTransaction.created_at,
}


def _login(actor: str | ActorContext) -> str:
    if isinstance(actor, ActorContext):
        return actor.login
    return actor.strip()


def _state_for_match_type(match_type: str | None) -> str:
    if match_type is None:
        return "UNMATCHED"
    if match_type in ("EXACT", "FUZZY", "MANUAL"):
        return "MATCHED"
    return match_type


@dataclass(frozen=True)
class BankTransactionLineView:
    """One bank transaction with its derived reconciliation state."""

    transaction: BankTransaction
    state: str
    matched_finalised: bool
    matched_session_id: uuid.UUID | None
    match: ReconciliationMatch | None
    journal_line_id: uuid.UUID | None
    journal_entry_id: uuid.UUID | None
    journal_number: str | None


@dataclass(frozen=True)
class ReconciliationView:
    """One session with its derived current closing figures."""

    reconciliation: Reconciliation
    closing_current: Decimal
    difference_current: Decimal | None


@dataclass(frozen=True)
class ReconciliationDetailView:
    """One session with derived figures and every bank line up to as-at."""

    view: ReconciliationView
    lines: list[BankTransactionLineView]


@dataclass(frozen=True)
class CandidateView:
    """One eligible journal line, diffed against a bank line when given."""

    journal_line_id: uuid.UUID
    journal_id: uuid.UUID
    journal_number: str | None
    accounting_date: date
    document_date: date
    debit: Decimal
    credit: Decimal
    signed_amount: Decimal
    description: str | None
    source_type: str | None
    source_id: str | None
    amount_diff: Decimal | None
    date_diff_days: int | None


@dataclass(frozen=True)
class UnmatchResult:
    """Outcome of deleting one live match row."""

    bank_transaction_id: uuid.UUID
    deleted_match_id: uuid.UUID
    state: str = "UNMATCHED"


@dataclass(frozen=True)
class PostChargeResult:
    """The journal posted for a bank line, the account used and its match."""

    journal: JournalEntry
    account: Account
    bank_gl_account: Account
    match: ReconciliationMatch


class ReconciliationService:
    """Reconciliation sessions, matching and bank charges (feature 13)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads --------------------------------------------------------------

    def get(self, reconciliation_id: uuid.UUID) -> Reconciliation:
        """Load one session, or 404 (path parameter)."""
        reconciliation = self._session.get(Reconciliation, reconciliation_id)
        if reconciliation is None:
            raise NotFoundError("Reconciliation not found.")
        return reconciliation

    def list_reconciliations(
        self,
        *,
        offset: int,
        limit: int,
        bank_account_id: uuid.UUID | None = None,
        status: str | None = None,
        sort: str | None = None,
    ) -> tuple[list[ReconciliationView], int]:
        """Page of sessions (monthly scale; derived closing per row)."""
        filters: list[Any] = []
        if bank_account_id is not None:
            filters.append(Reconciliation.bank_account_id == bank_account_id)
        if status is not None:
            clean_status = status.strip().upper()
            if clean_status not in RECONCILIATION_STATUSES:
                raise UnprocessableError(
                    "status must be one of: OPEN, FINALISED.", details={"field": "status"}
                )
            filters.append(Reconciliation.status == clean_status)
        total = self._session.execute(
            select(func.count()).select_from(Reconciliation).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _RECONCILIATION_SORT_COLUMNS,
            default=[Reconciliation.as_at_date.desc()],
        )
        rows = list(
            self._session.execute(
                select(Reconciliation)
                .where(*filters)
                .order_by(*ordering, Reconciliation.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        closings = self._closing_currents(rows)
        views = [
            ReconciliationView(
                reconciliation=row,
                closing_current=closings[row.id],
                difference_current=self._difference(row, closings[row.id]),
            )
            for row in rows
        ]
        return views, int(total)

    def detail(self, reconciliation_id: uuid.UUID) -> ReconciliationDetailView:
        """One session with derived figures and all its bank lines.

        Lines are every bank transaction for the session bank dated on or
        before the as-at date, oldest first. Monthly-scale data, so no
        pagination in v1.
        """
        reconciliation = self.get(reconciliation_id)
        closing_current = self._closing_current(reconciliation)
        view = ReconciliationView(
            reconciliation=reconciliation,
            closing_current=closing_current,
            difference_current=self._difference(reconciliation, closing_current),
        )
        transactions = list(
            self._session.execute(
                select(BankTransaction)
                .where(
                    BankTransaction.bank_account_id == reconciliation.bank_account_id,
                    BankTransaction.transaction_date <= reconciliation.as_at_date,
                )
                .order_by(
                    BankTransaction.transaction_date.asc(),
                    nulls_last(BankTransaction.imported_at.asc()),
                    BankTransaction.id.asc(),
                )
            )
            .scalars()
            .all()
        )
        return ReconciliationDetailView(view=view, lines=self._line_views(transactions))

    def list_bank_transactions(
        self,
        *,
        offset: int,
        limit: int,
        bank_account_id: uuid.UUID | None = None,
        state: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
    ) -> tuple[list[BankTransactionLineView], int]:
        """Page of bank transactions with derived state (never stored)."""
        clean_state: str | None = None
        if state is not None:
            clean_state = state.strip().upper()
            if clean_state not in _DERIVED_STATES:
                raise UnprocessableError(
                    "state must be one of: UNMATCHED, MATCHED, CHARGE, EXCLUDED.",
                    details={"field": "state"},
                )
        if date_from is not None and date_to is not None and date_from > date_to:
            raise UnprocessableError(
                "date_from must not be after date_to.", details={"field": "date_from"}
            )
        filters: list[Any] = []
        if bank_account_id is not None:
            filters.append(BankTransaction.bank_account_id == bank_account_id)
        if date_from is not None:
            filters.append(BankTransaction.transaction_date >= date_from)
        if date_to is not None:
            filters.append(BankTransaction.transaction_date <= date_to)
        if clean_state == "UNMATCHED":
            filters.append(ReconciliationMatch.id.is_(None))
        elif clean_state == "CHARGE":
            filters.append(ReconciliationMatch.match_type == "CHARGE")
        elif clean_state == "EXCLUDED":
            filters.append(ReconciliationMatch.match_type == "EXCLUDED")
        elif clean_state == "MATCHED":
            filters.append(ReconciliationMatch.match_type.in_(("EXACT", "FUZZY", "MANUAL")))
        total = self._session.execute(
            select(func.count())
            .select_from(BankTransaction)
            .outerjoin(
                ReconciliationMatch,
                ReconciliationMatch.bank_transaction_id == BankTransaction.id,
            )
            .where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _BANK_TRANSACTION_SORT_COLUMNS,
            default=[
                BankTransaction.transaction_date.desc(),
                nulls_last(BankTransaction.imported_at.desc()),
            ],
        )
        rows = list(
            self._session.execute(
                select(BankTransaction)
                .outerjoin(
                    ReconciliationMatch,
                    ReconciliationMatch.bank_transaction_id == BankTransaction.id,
                )
                .where(*filters)
                .order_by(*ordering, BankTransaction.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return self._line_views(rows), int(total)

    def suggestions(
        self, reconciliation_id: uuid.UUID, bank_transaction_id: uuid.UUID
    ) -> tuple[list[CandidateView], list[CandidateView]]:
        """Exact/fuzzy candidate tiers (each at most 10) for one bank line."""
        reconciliation = self.get(reconciliation_id)
        transaction = self._require_bank_transaction(
            reconciliation, bank_transaction_id, missing="unprocessable"
        )
        if self._live_match(transaction.id) is not None:
            return [], []
        if transaction.transaction_date > reconciliation.as_at_date:
            return [], []
        ranked = self._ranked_candidates(reconciliation, transaction)
        exact = [candidate for candidate in ranked if self._is_exact(candidate, transaction)]
        fuzzy = [
            candidate
            for candidate in ranked
            if not self._is_exact(candidate, transaction) and self._is_fuzzy(candidate)
        ]
        return exact[:_SUGGESTION_LIMIT], fuzzy[:_SUGGESTION_LIMIT]

    def candidates(
        self,
        reconciliation_id: uuid.UUID,
        *,
        bank_transaction_id: uuid.UUID | None = None,
        offset: int,
        limit: int,
    ) -> tuple[list[CandidateView], int]:
        """Manual matching pool of unmatched eligible journal lines."""
        reconciliation = self.get(reconciliation_id)
        transaction: BankTransaction | None = None
        if bank_transaction_id is not None:
            transaction = self._require_bank_transaction(
                reconciliation, bank_transaction_id, missing="unprocessable"
            )
            if (
                self._live_match(transaction.id) is not None
                or transaction.transaction_date > reconciliation.as_at_date
            ):
                return [], 0
        pool = self._eligible_candidates(reconciliation, transaction)
        if transaction is not None:
            pool.sort(
                key=lambda candidate: (
                    abs(candidate.date_diff_days or 0),
                    abs(candidate.amount_diff or ZERO),
                    str(candidate.journal_line_id),
                )
            )
        else:
            pool.sort(
                key=lambda candidate: (
                    candidate.accounting_date,
                    str(candidate.journal_line_id),
                ),
                reverse=True,
            )
        total = len(pool)
        return pool[offset : offset + limit], total

    # -- session lifecycle ----------------------------------------------------

    def create(
        self,
        actor: str | ActorContext,
        *,
        bank_account_id: uuid.UUID,
        as_at_date: date,
        request_id: str | None = None,
    ) -> Reconciliation:
        """Open one session, snapshotting opening and statement closing."""
        login = _login(actor)
        bank_account = self._session.get(BankAccount, bank_account_id)
        if bank_account is None:
            raise UnprocessableError(
                "bank_account_id does not reference an existing company bank account.",
                details={
                    "field": "bank_account_id",
                    "reason": "bank_account_not_found",
                    "bank_account_id": str(bank_account_id),
                },
            )
        if not bank_account.is_active:
            raise UnprocessableError(
                f"Bank account {bank_account.name!r} is inactive and cannot be reconciled.",
                details={
                    "field": "bank_account_id",
                    "reason": "inactive_bank_account",
                    "bank_account_id": str(bank_account.id),
                },
            )
        existing = self._session.execute(
            select(Reconciliation).where(
                Reconciliation.bank_account_id == bank_account.id,
                Reconciliation.as_at_date == as_at_date,
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                "A reconciliation already exists for this bank account as at this date.",
                details={
                    "field": "as_at_date",
                    "reason": "duplicate_reconciliation",
                    "bank_account_id": str(bank_account.id),
                    "as_at_date": as_at_date.isoformat(),
                    "reconciliation_id": str(existing.id),
                },
            )
        opening = self._opening_balance(bank_account, as_at_date)
        statement_closing = self._statement_closing_balance(bank_account.id, as_at_date)
        reconciliation = Reconciliation(
            bank_account_id=bank_account.id,
            as_at_date=as_at_date,
            status="OPEN",
            version=1,
            opening_balance=opening,
            closing_balance=None,
            statement_closing_balance=statement_closing,
            difference=None,
            finalised_at=None,
            finalised_by=None,
            created_by=login,
            updated_by=login,
        )
        self._session.add(reconciliation)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "A reconciliation already exists for this bank account as at this date.",
                details={
                    "field": "as_at_date",
                    "reason": "duplicate_reconciliation",
                    "bank_account_id": str(bank_account.id),
                    "as_at_date": as_at_date.isoformat(),
                },
            ) from exc
        self._audit.record(
            actor=login,
            action="banking.reconciliation_created",
            entity_type="reconciliation",
            entity_id=str(reconciliation.id),
            after={
                "bank_account_id": str(bank_account.id),
                "as_at_date": as_at_date.isoformat(),
                "opening_balance": str(opening),
                "statement_closing_balance": (
                    str(statement_closing) if statement_closing is not None else None
                ),
                "status": "OPEN",
            },
            request_id=request_id,
        )
        self._session.flush()
        return reconciliation

    def finalise(
        self,
        actor: str | ActorContext,
        reconciliation_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> ReconciliationDetailView:
        """Finalise an OPEN session, locking it against further mutation."""
        login = _login(actor)
        reconciliation = self._get_locked(reconciliation_id)
        self._require_open(reconciliation)
        closing_current = self._closing_current(reconciliation)
        statement_closing = self._statement_closing_balance(
            reconciliation.bank_account_id, reconciliation.as_at_date
        )
        difference = (
            round_line_money(statement_closing - closing_current)
            if statement_closing is not None
            else None
        )
        before = {
            "status": reconciliation.status,
            "opening_balance": str(reconciliation.opening_balance),
        }
        reconciliation.status = "FINALISED"
        reconciliation.closing_balance = closing_current
        reconciliation.statement_closing_balance = statement_closing
        reconciliation.difference = difference
        reconciliation.finalised_at = datetime.now(UTC)
        reconciliation.finalised_by = login
        reconciliation.version += 1
        reconciliation.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="banking.reconciliation_finalised",
            entity_type="reconciliation",
            entity_id=str(reconciliation.id),
            before=before,
            after={
                "status": "FINALISED",
                "bank_account_id": str(reconciliation.bank_account_id),
                "as_at_date": reconciliation.as_at_date.isoformat(),
                "opening_balance": str(reconciliation.opening_balance),
                "closing_balance": str(closing_current),
                "statement_closing_balance": (
                    str(statement_closing) if statement_closing is not None else None
                ),
                "difference": str(difference) if difference is not None else None,
                "finalised_by": login,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="ReconciliationFinalised",
            aggregate_type="reconciliation",
            aggregate_id=str(reconciliation.id),
            payload={
                "bank_account_id": str(reconciliation.bank_account_id),
                "as_at_date": reconciliation.as_at_date.isoformat(),
                "closing_balance": str(closing_current),
                "statement_closing_balance": (
                    str(statement_closing) if statement_closing is not None else None
                ),
                "difference": str(difference) if difference is not None else None,
            },
            deduplication_key=f"reconciliation-finalised:{reconciliation.id}",
        )
        self._session.flush()
        return self.detail(reconciliation.id)

    # -- matching -------------------------------------------------------------

    def match(
        self,
        actor: str | ActorContext,
        reconciliation_id: uuid.UUID,
        *,
        bank_transaction_id: uuid.UUID,
        journal_line_id: uuid.UUID,
        request_id: str | None = None,
    ) -> ReconciliationMatch:
        """Match one bank line to one eligible journal line in a session."""
        login = _login(actor)
        reconciliation = self._get_locked(reconciliation_id)
        self._require_open(reconciliation)
        transaction = self._require_bank_transaction(
            reconciliation, bank_transaction_id, missing="unprocessable"
        )
        existing = self._live_match(transaction.id)
        if existing is not None:
            raise ConflictError(
                "This bank transaction is already matched in a reconciliation.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "bank_transaction_already_matched",
                    "bank_transaction_id": str(transaction.id),
                    "match_id": str(existing.id),
                    "reconciliation_id": str(existing.reconciliation_id),
                },
            )
        line = self._session.get(JournalLine, journal_line_id)
        if line is None:
            raise UnprocessableError(
                "journal_line_id does not reference an existing journal line.",
                details={"field": "journal_line_id", "reason": "journal_line_not_found"},
            )
        entry = self._session.get(JournalEntry, line.journal_entry_id)
        assert entry is not None
        self._require_journal_line_eligible(reconciliation, line, entry)
        signed = _signed_amount(line)
        amount_diff = round_line_money(signed - transaction.amount)
        date_diff = (entry.accounting_date - transaction.transaction_date).days
        match_type = self._derive_match_type(amount_diff, date_diff)
        match = ReconciliationMatch(
            reconciliation_id=reconciliation.id,
            bank_transaction_id=transaction.id,
            journal_line_id=line.id,
            match_type=match_type,
            reason=None,
            amount_diff=amount_diff,
            date_diff=date_diff,
            created_by=login,
            updated_by=login,
        )
        self._session.add(match)
        self._flush_match(match, reconciliation, login)
        self._audit.record(
            actor=login,
            action="banking.match_created",
            entity_type="reconciliation_match",
            entity_id=str(match.id),
            after={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(transaction.id),
                "journal_line_id": str(line.id),
                "journal_entry_id": str(entry.id),
                "journal_number": entry.journal_number,
                "match_type": match_type,
                "amount_diff": str(amount_diff),
                "date_diff": date_diff,
                "bank_amount": str(transaction.amount),
                "signed_amount": str(signed),
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="ReconciliationMatched",
            aggregate_type="reconciliation",
            aggregate_id=str(reconciliation.id),
            payload={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(transaction.id),
                "journal_line_id": str(line.id),
                "match_type": match_type,
                "amount_diff": str(amount_diff),
                "date_diff": date_diff,
            },
            deduplication_key=f"reconciliation-match:{match.id}",
        )
        self._session.flush()
        return match

    def unmatch(
        self,
        actor: str | ActorContext,
        reconciliation_id: uuid.UUID,
        *,
        bank_transaction_id: uuid.UUID,
        request_id: str | None = None,
    ) -> UnmatchResult:
        """Delete the live (non-charge) match on one bank line in a session."""
        login = _login(actor)
        reconciliation = self._get_locked(reconciliation_id)
        self._require_open(reconciliation)
        transaction = self._require_bank_transaction(
            reconciliation, bank_transaction_id, missing="unprocessable"
        )
        match = self._live_match(transaction.id)
        if match is None:
            raise UnprocessableError(
                "This bank transaction has no live match to remove.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "not_matched",
                    "bank_transaction_id": str(transaction.id),
                },
            )
        self._require_match_in_session(reconciliation, match)
        if match.match_type == "CHARGE":
            raise UnprocessableError(
                "A bank charge match cannot be unmatched: its journal is "
                "immutable history and can only be corrected by reversing "
                "the journal.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "charge_match_immutable",
                    "match_id": str(match.id),
                },
            )
        if match.match_type == "EXCLUDED":
            raise UnprocessableError(
                "This bank transaction is excluded, not matched; use unexclude to clear it.",
                details={"field": "bank_transaction_id", "reason": "excluded_use_unexclude"},
            )
        return self._delete_match(
            login,
            reconciliation=reconciliation,
            match=match,
            action="banking.match_unmatched",
            event_type="ReconciliationUnmatched",
            request_id=request_id,
        )

    def exclude(
        self,
        actor: str | ActorContext,
        reconciliation_id: uuid.UUID,
        *,
        bank_transaction_id: uuid.UUID,
        reason: str,
        request_id: str | None = None,
    ) -> ReconciliationMatch:
        """Exclude one unmatched bank line, with a mandatory reason."""
        login = _login(actor)
        reconciliation = self._get_locked(reconciliation_id)
        self._require_open(reconciliation)
        clean_reason = reason.strip() if reason else ""
        if not clean_reason:
            raise UnprocessableError(
                "reason is required to exclude a bank transaction.",
                details={"field": "reason"},
            )
        if len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        transaction = self._require_bank_transaction(
            reconciliation, bank_transaction_id, missing="unprocessable"
        )
        existing = self._live_match(transaction.id)
        if existing is not None:
            raise ConflictError(
                "Only an unmatched bank transaction can be excluded.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "bank_transaction_already_matched",
                    "match_id": str(existing.id),
                },
            )
        match = ReconciliationMatch(
            reconciliation_id=reconciliation.id,
            bank_transaction_id=transaction.id,
            journal_line_id=None,
            match_type="EXCLUDED",
            reason=clean_reason,
            amount_diff=None,
            date_diff=None,
            created_by=login,
            updated_by=login,
        )
        self._session.add(match)
        self._flush_match(match, reconciliation, login)
        self._audit.record(
            actor=login,
            action="banking.match_excluded",
            entity_type="reconciliation_match",
            entity_id=str(match.id),
            after={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(transaction.id),
                "match_type": "EXCLUDED",
                "reason": clean_reason,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="ReconciliationExcluded",
            aggregate_type="reconciliation",
            aggregate_id=str(reconciliation.id),
            payload={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(transaction.id),
                "match_id": str(match.id),
                "reason": clean_reason,
            },
            deduplication_key=f"reconciliation-excluded:{match.id}",
        )
        self._session.flush()
        return match

    def unexclude(
        self,
        actor: str | ActorContext,
        reconciliation_id: uuid.UUID,
        *,
        bank_transaction_id: uuid.UUID,
        request_id: str | None = None,
    ) -> UnmatchResult:
        """Delete the EXCLUDED match on one bank line in a session."""
        login = _login(actor)
        reconciliation = self._get_locked(reconciliation_id)
        self._require_open(reconciliation)
        transaction = self._require_bank_transaction(
            reconciliation, bank_transaction_id, missing="unprocessable"
        )
        match = self._live_match(transaction.id)
        if match is None or match.match_type != "EXCLUDED":
            raise UnprocessableError(
                "This bank transaction is not excluded in this reconciliation.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "not_excluded",
                    "bank_transaction_id": str(transaction.id),
                },
            )
        self._require_match_in_session(reconciliation, match)
        return self._delete_match(
            login,
            reconciliation=reconciliation,
            match=match,
            action="banking.match_unexcluded",
            event_type="ReconciliationUnexcluded",
            request_id=request_id,
        )

    # -- bank charges -----------------------------------------------------------

    def post_charge(
        self,
        actor: str | ActorContext,
        reconciliation_id: uuid.UUID,
        bank_transaction_id: uuid.UUID,
        *,
        kind: str,
        account_id: uuid.UUID | None = None,
        description: str | None = None,
        request_id: str | None = None,
    ) -> PostChargeResult:
        """Post the missing journal for one unmatched bank line (R2R-37)."""
        login = _login(actor)
        reconciliation = self._get_locked(reconciliation_id)
        self._require_open(reconciliation)
        clean_kind = kind.strip().upper() if kind else ""
        if clean_kind not in CHARGE_KINDS:
            raise UnprocessableError(
                "kind must be one of: CHARGE, INTEREST_PAID, INTEREST_RECEIVED.",
                details={"field": "kind"},
            )
        transaction = self._require_bank_transaction(
            reconciliation, bank_transaction_id, missing="not_found"
        )
        existing = self._live_match(transaction.id)
        if existing is not None:
            raise ConflictError(
                "This bank transaction already has a match and cannot post a charge.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "bank_transaction_already_matched",
                    "match_id": str(existing.id),
                    "match_type": existing.match_type,
                },
            )
        if clean_kind in ("CHARGE", "INTEREST_PAID") and transaction.amount >= 0:
            raise UnprocessableError(
                f"kind {clean_kind} requires a negative bank amount (money out).",
                details={
                    "field": "kind",
                    "reason": "sign_mismatch",
                    "kind": clean_kind,
                    "amount": str(transaction.amount),
                },
            )
        if clean_kind == "INTEREST_RECEIVED" and transaction.amount <= 0:
            raise UnprocessableError(
                "kind INTEREST_RECEIVED requires a positive bank amount (money in).",
                details={
                    "field": "kind",
                    "reason": "sign_mismatch",
                    "kind": clean_kind,
                    "amount": str(transaction.amount),
                },
            )
        bank_account = self._session.get(BankAccount, reconciliation.bank_account_id)
        assert bank_account is not None
        determination = AccountDeterminationService(self._session)
        role = _CHARGE_ROLES[clean_kind]
        if account_id is not None:
            expense_or_income = determination.validate_account_for_role(account_id, role=role)
        else:
            resolved = determination.resolve(
                ResolutionContext(
                    transaction_type="MANUAL_JOURNAL",
                    role=role,
                    on_date=transaction.transaction_date,
                )
            )
            assert resolved.account is not None
            expense_or_income = resolved.account
        clean_description = description.strip() if description else ""
        if clean_description and len(clean_description) > 255:
            raise UnprocessableError(
                "description must be at most 255 characters.", details={"field": "description"}
            )
        if not clean_description:
            label = _CHARGE_LABELS[clean_kind]
            reference = transaction.reference.strip() if transaction.reference else ""
            clean_description = f"{label}: {reference}" if reference else label
            clean_description = clean_description[:255]
        bank_gl = self._session.get(Account, bank_account.gl_account_id)
        assert bank_gl is not None
        # Stored money reads back at 4dp; journal lines cap at line precision.
        amount = round_line_money(abs(transaction.amount))
        if clean_kind == "INTEREST_RECEIVED":
            journal_lines: list[dict[str, object]] = [
                {
                    "account_id": bank_gl.id,
                    "debit": amount,
                    "credit": ZERO,
                    "description": clean_description,
                },
                {
                    "account_id": expense_or_income.id,
                    "debit": ZERO,
                    "credit": amount,
                    "description": clean_description,
                },
            ]
        else:
            journal_lines = [
                {
                    "account_id": expense_or_income.id,
                    "debit": amount,
                    "credit": ZERO,
                    "description": clean_description,
                },
                {
                    "account_id": bank_gl.id,
                    "debit": ZERO,
                    "credit": amount,
                    "description": clean_description,
                },
            ]
        journal = JournalPostingService(self._session).post(
            actor,
            journal_lines,
            transaction.transaction_date,
            clean_description,
            accounting_date=transaction.transaction_date,
            source={
                "source_type": _CHARGE_SOURCES[clean_kind],
                "source_id": str(transaction.id),
            },
            today=transaction.transaction_date,
            request_id=request_id,
            allow_control=False,
            allow_system=True,
        )
        bank_line = next((line for line in journal.lines if line.account_id == bank_gl.id), None)
        if bank_line is None:
            raise UnprocessableError(
                "The posted charge journal has no bank GL line to match.",
                details={"field": "journal_entry_id", "reason": "charge_journal_missing_bank_line"},
            )
        match = ReconciliationMatch(
            reconciliation_id=reconciliation.id,
            bank_transaction_id=transaction.id,
            journal_line_id=bank_line.id,
            match_type="CHARGE",
            reason=clean_description,
            amount_diff=round_line_money(_signed_amount(bank_line) - transaction.amount),
            date_diff=(journal.accounting_date - transaction.transaction_date).days,
            created_by=login,
            updated_by=login,
        )
        self._session.add(match)
        self._flush_match(match, reconciliation, login)
        self._audit.record(
            actor=login,
            action="banking.bank_charge_posted",
            entity_type="reconciliation_match",
            entity_id=str(match.id),
            after={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(transaction.id),
                "kind": clean_kind,
                "account_id": str(expense_or_income.id),
                "account_code": expense_or_income.code,
                "bank_gl_account_id": str(bank_gl.id),
                "journal_entry_id": str(journal.id),
                "journal_number": journal.journal_number,
                "amount": str(transaction.amount),
                "description": clean_description,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="BankChargePosted",
            aggregate_type="reconciliation",
            aggregate_id=str(reconciliation.id),
            payload={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(transaction.id),
                "kind": clean_kind,
                "account_id": str(expense_or_income.id),
                "journal_entry_id": str(journal.id),
                "journal_number": journal.journal_number,
                "amount": str(transaction.amount),
            },
            deduplication_key=f"bank-charge:{journal.id}",
        )
        self._session.flush()
        return PostChargeResult(
            journal=journal,
            account=expense_or_income,
            bank_gl_account=bank_gl,
            match=match,
        )

    # -- internals --------------------------------------------------------------

    def _get_locked(self, reconciliation_id: uuid.UUID) -> Reconciliation:
        reconciliation = self._session.execute(
            select(Reconciliation).where(Reconciliation.id == reconciliation_id).with_for_update()
        ).scalar_one_or_none()
        if reconciliation is None:
            raise NotFoundError("Reconciliation not found.")
        return reconciliation

    @staticmethod
    def _require_open(reconciliation: Reconciliation) -> None:
        if reconciliation.status != "OPEN":
            raise ConflictError(
                "This reconciliation is finalised and locked; no further changes can be made.",
                details={
                    "field": "status",
                    "reason": "reconciliation_finalised",
                    "reconciliation_id": str(reconciliation.id),
                },
            )

    def _require_bank_transaction(
        self,
        reconciliation: Reconciliation,
        bank_transaction_id: uuid.UUID,
        *,
        missing: str,
    ) -> BankTransaction:
        transaction = self._session.get(BankTransaction, bank_transaction_id)
        if transaction is None:
            if missing == "not_found":
                raise NotFoundError("Bank transaction not found.")
            raise UnprocessableError(
                "bank_transaction_id does not reference an existing bank transaction.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "bank_transaction_not_found",
                    "bank_transaction_id": str(bank_transaction_id),
                },
            )
        if transaction.bank_account_id != reconciliation.bank_account_id:
            raise UnprocessableError(
                "This bank transaction belongs to a different bank account.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "bank_account_mismatch",
                    "bank_transaction_id": str(transaction.id),
                },
            )
        if transaction.transaction_date > reconciliation.as_at_date:
            raise UnprocessableError(
                "This bank transaction is dated after the reconciliation as-at date.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "after_as_at_date",
                    "bank_transaction_id": str(transaction.id),
                    "as_at_date": reconciliation.as_at_date.isoformat(),
                },
            )
        return transaction

    def _live_match(self, bank_transaction_id: uuid.UUID) -> ReconciliationMatch | None:
        return self._session.execute(
            select(ReconciliationMatch).where(
                ReconciliationMatch.bank_transaction_id == bank_transaction_id
            )
        ).scalar_one_or_none()

    @staticmethod
    def _require_match_in_session(
        reconciliation: Reconciliation, match: ReconciliationMatch
    ) -> None:
        if match.reconciliation_id != reconciliation.id:
            raise UnprocessableError(
                "This bank transaction is matched in a different reconciliation session.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "match_in_other_reconciliation",
                    "match_id": str(match.id),
                    "reconciliation_id": str(match.reconciliation_id),
                },
            )

    def _require_journal_line_eligible(
        self, reconciliation: Reconciliation, line: JournalLine, entry: JournalEntry
    ) -> None:
        if self._journal_line_match(line.id) is not None:
            raise ConflictError(
                "This journal line is already matched to a bank transaction.",
                details={
                    "field": "journal_line_id",
                    "reason": "journal_line_already_matched",
                    "journal_line_id": str(line.id),
                },
            )
        bank_account = self._session.get(BankAccount, reconciliation.bank_account_id)
        assert bank_account is not None
        if line.account_id != bank_account.gl_account_id:
            raise UnprocessableError(
                "This journal line is not on the reconciliation bank's GL account.",
                details={
                    "field": "journal_line_id",
                    "reason": "journal_line_account_mismatch",
                    "journal_line_id": str(line.id),
                },
            )
        if entry.status != "POSTED":
            raise UnprocessableError(
                "Only journal lines from POSTED entries can be matched.",
                details={
                    "field": "journal_line_id",
                    "reason": "journal_not_posted",
                    "journal_entry_id": str(entry.id),
                },
            )
        if entry.is_closing:
            raise UnprocessableError(
                "Closing journal lines cannot be matched.",
                details={
                    "field": "journal_line_id",
                    "reason": "closing_journal",
                    "journal_entry_id": str(entry.id),
                },
            )
        if entry.accounting_date > reconciliation.as_at_date:
            raise UnprocessableError(
                "This journal line is accounted after the reconciliation as-at date.",
                details={
                    "field": "journal_line_id",
                    "reason": "after_as_at_date",
                    "journal_entry_id": str(entry.id),
                    "as_at_date": reconciliation.as_at_date.isoformat(),
                },
            )

    def _journal_line_match(self, journal_line_id: uuid.UUID) -> ReconciliationMatch | None:
        return self._session.execute(
            select(ReconciliationMatch).where(
                ReconciliationMatch.journal_line_id == journal_line_id
            )
        ).scalar_one_or_none()

    @staticmethod
    def _derive_match_type(amount_diff: Decimal, date_diff: int) -> str:
        if amount_diff == 0 and date_diff == 0:
            return "EXACT"
        if (
            abs(amount_diff) <= _FUZZY_AMOUNT_TOLERANCE
            and abs(date_diff) <= _FUZZY_DATE_TOLERANCE_DAYS
        ):
            return "FUZZY"
        return "MANUAL"

    def _flush_match(
        self, match: ReconciliationMatch, reconciliation: Reconciliation, login: str
    ) -> None:
        reconciliation.version += 1
        reconciliation.updated_by = login
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "This bank transaction or journal line is already matched.",
                details={
                    "field": "bank_transaction_id",
                    "reason": "already_matched",
                    "bank_transaction_id": str(match.bank_transaction_id),
                },
            ) from exc

    def _delete_match(
        self,
        login: str,
        *,
        reconciliation: Reconciliation,
        match: ReconciliationMatch,
        action: str,
        event_type: str,
        request_id: str | None,
    ) -> UnmatchResult:
        before = {
            "match_id": str(match.id),
            "reconciliation_id": str(match.reconciliation_id),
            "bank_transaction_id": str(match.bank_transaction_id),
            "journal_line_id": str(match.journal_line_id) if match.journal_line_id else None,
            "match_type": match.match_type,
            "amount_diff": str(match.amount_diff) if match.amount_diff is not None else None,
            "date_diff": match.date_diff,
            "reason": match.reason,
        }
        match_id = match.id
        bank_transaction_id = match.bank_transaction_id
        self._session.delete(match)
        reconciliation.version += 1
        reconciliation.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action=action,
            entity_type="reconciliation_match",
            entity_id=str(match_id),
            before=before,
            after={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(bank_transaction_id),
                "state": "UNMATCHED",
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type=event_type,
            aggregate_type="reconciliation",
            aggregate_id=str(reconciliation.id),
            payload={
                "reconciliation_id": str(reconciliation.id),
                "bank_transaction_id": str(bank_transaction_id),
                "match_id": str(match_id),
                "match_type": before["match_type"],
            },
            deduplication_key=f"{event_type.lower()}:{match_id}",
        )
        self._session.flush()
        return UnmatchResult(bank_transaction_id=bank_transaction_id, deleted_match_id=match_id)

    def _opening_balance(self, bank_account: BankAccount, as_at_date: date) -> Decimal:
        previous = (
            self._session.execute(
                select(Reconciliation)
                .where(
                    Reconciliation.bank_account_id == bank_account.id,
                    Reconciliation.status == "FINALISED",
                    Reconciliation.as_at_date < as_at_date,
                )
                .order_by(Reconciliation.as_at_date.desc())
            )
            .scalars()
            .first()
        )
        if previous is not None:
            if previous.closing_balance is not None:
                return previous.closing_balance
            return previous.opening_balance
        return bank_account.opening_balance

    def _statement_closing_balance(
        self, bank_account_id: uuid.UUID, as_at_date: date
    ) -> Decimal | None:
        """Latest statement balance snapshot on or before the as-at date.

        Latest bank transaction by (transaction_date, imported_at, id); its
        ``statement_balance`` is the snapshot even when null. Tiebreak is
        imported_at DESC (nulls last) then id DESC.
        """
        transaction = (
            self._session.execute(
                select(BankTransaction)
                .where(
                    BankTransaction.bank_account_id == bank_account_id,
                    BankTransaction.transaction_date <= as_at_date,
                )
                .order_by(
                    BankTransaction.transaction_date.desc(),
                    nulls_last(BankTransaction.imported_at.desc()),
                    BankTransaction.id.desc(),
                )
            )
            .scalars()
            .first()
        )
        if transaction is None:
            return None
        return transaction.statement_balance

    def _closing_current(self, reconciliation: Reconciliation) -> Decimal:
        total = self._session.execute(
            select(func.coalesce(func.sum(BankTransaction.amount), ZERO))
            .join(
                ReconciliationMatch,
                ReconciliationMatch.bank_transaction_id == BankTransaction.id,
            )
            .where(
                ReconciliationMatch.reconciliation_id == reconciliation.id,
                ReconciliationMatch.match_type != "EXCLUDED",
            )
        ).scalar_one()
        return round_line_money(reconciliation.opening_balance + Decimal(str(total)))

    def _closing_currents(
        self, reconciliations: Sequence[Reconciliation]
    ) -> dict[uuid.UUID, Decimal]:
        if not reconciliations:
            return {}
        ids = [row.id for row in reconciliations]
        sums = {
            row_id: Decimal(str(total))
            for row_id, total in self._session.execute(
                select(
                    ReconciliationMatch.reconciliation_id,
                    func.coalesce(func.sum(BankTransaction.amount), ZERO),
                )
                .join(
                    ReconciliationMatch,
                    ReconciliationMatch.bank_transaction_id == BankTransaction.id,
                )
                .where(
                    ReconciliationMatch.reconciliation_id.in_(ids),
                    ReconciliationMatch.match_type != "EXCLUDED",
                )
                .group_by(ReconciliationMatch.reconciliation_id)
            ).all()
        }
        return {
            row.id: round_line_money(row.opening_balance + sums.get(row.id, ZERO))
            for row in reconciliations
        }

    @staticmethod
    def _difference(reconciliation: Reconciliation, closing_current: Decimal) -> Decimal | None:
        if reconciliation.statement_closing_balance is None:
            return None
        return round_line_money(reconciliation.statement_closing_balance - closing_current)

    def _eligible_candidates(
        self, reconciliation: Reconciliation, transaction: BankTransaction | None
    ) -> list[CandidateView]:
        bank_account = self._session.get(BankAccount, reconciliation.bank_account_id)
        assert bank_account is not None
        matched_lines = (
            select(ReconciliationMatch.journal_line_id)
            .where(ReconciliationMatch.journal_line_id.is_not(None))
            .subquery()
        )
        rows = self._session.execute(
            select(JournalLine, JournalEntry)
            .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .where(
                JournalLine.account_id == bank_account.gl_account_id,
                JournalEntry.status == "POSTED",
                JournalEntry.is_closing.is_(False),
                JournalEntry.accounting_date <= reconciliation.as_at_date,
                JournalLine.id.notin_(select(matched_lines.c.journal_line_id)),
            )
        ).all()
        candidates: list[CandidateView] = []
        for line, entry in rows:
            signed = _signed_amount(line)
            amount_diff: Decimal | None = None
            date_diff: int | None = None
            if transaction is not None:
                amount_diff = round_line_money(signed - transaction.amount)
                date_diff = (entry.accounting_date - transaction.transaction_date).days
            candidates.append(
                CandidateView(
                    journal_line_id=line.id,
                    journal_id=entry.id,
                    journal_number=entry.journal_number,
                    accounting_date=entry.accounting_date,
                    document_date=entry.document_date,
                    debit=line.debit,
                    credit=line.credit,
                    signed_amount=signed,
                    description=line.description,
                    source_type=entry.source_type,
                    source_id=entry.source_id,
                    amount_diff=amount_diff,
                    date_diff_days=date_diff,
                )
            )
        return candidates

    def _ranked_candidates(
        self, reconciliation: Reconciliation, transaction: BankTransaction
    ) -> list[CandidateView]:
        pool = self._eligible_candidates(reconciliation, transaction)
        pool.sort(
            key=lambda candidate: (
                abs(candidate.amount_diff or ZERO),
                abs(candidate.date_diff_days or 0),
                str(candidate.journal_line_id),
            )
        )
        return pool

    @staticmethod
    def _is_exact(candidate: CandidateView, transaction: BankTransaction) -> bool:
        return (
            candidate.signed_amount == transaction.amount
            and candidate.accounting_date == transaction.transaction_date
        )

    @staticmethod
    def _is_fuzzy(candidate: CandidateView) -> bool:
        return (
            candidate.amount_diff is not None
            and abs(candidate.amount_diff) <= _FUZZY_AMOUNT_TOLERANCE
            and candidate.date_diff_days is not None
            and abs(candidate.date_diff_days) <= _FUZZY_DATE_TOLERANCE_DAYS
        )

    def _line_views(self, transactions: Sequence[BankTransaction]) -> list[BankTransactionLineView]:
        if not transactions:
            return []
        ids = [transaction.id for transaction in transactions]
        matches = list(
            self._session.execute(
                select(ReconciliationMatch).where(ReconciliationMatch.bank_transaction_id.in_(ids))
            )
            .scalars()
            .all()
        )
        by_transaction = {match.bank_transaction_id: match for match in matches}
        session_status: dict[uuid.UUID, str] = {}
        if matches:
            session_ids = {match.reconciliation_id for match in matches}
            for session_id, status in self._session.execute(
                select(Reconciliation.id, Reconciliation.status).where(
                    Reconciliation.id.in_(session_ids)
                )
            ).all():
                session_status[session_id] = str(status)
        journal_info: dict[uuid.UUID, tuple[uuid.UUID, str | None]] = {}
        line_ids = [match.journal_line_id for match in matches if match.journal_line_id is not None]
        if line_ids:
            for line_id, entry_id, number in self._session.execute(
                select(JournalLine.id, JournalEntry.id, JournalEntry.journal_number)
                .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
                .where(JournalLine.id.in_(line_ids))
            ).all():
                journal_info[line_id] = (entry_id, number if number is None else str(number))
        views: list[BankTransactionLineView] = []
        for transaction in transactions:
            match = by_transaction.get(transaction.id)
            if match is None:
                views.append(
                    BankTransactionLineView(
                        transaction=transaction,
                        state="UNMATCHED",
                        matched_finalised=False,
                        matched_session_id=None,
                        match=None,
                        journal_line_id=None,
                        journal_entry_id=None,
                        journal_number=None,
                    )
                )
                continue
            info = (
                journal_info.get(match.journal_line_id)
                if match.journal_line_id is not None
                else None
            )
            views.append(
                BankTransactionLineView(
                    transaction=transaction,
                    state=_state_for_match_type(match.match_type),
                    matched_finalised=(session_status.get(match.reconciliation_id) == "FINALISED"),
                    matched_session_id=match.reconciliation_id,
                    match=match,
                    journal_line_id=match.journal_line_id,
                    journal_entry_id=info[0] if info is not None else None,
                    journal_number=info[1] if info is not None else None,
                )
            )
        return views


def _signed_amount(line: JournalLine) -> Decimal:
    return round_line_money(line.debit - line.credit)


__all__ = [
    "CHARGE_KINDS",
    "BankTransactionLineView",
    "CandidateView",
    "PostChargeResult",
    "ReconciliationDetailView",
    "ReconciliationService",
    "ReconciliationView",
    "UnmatchResult",
]
