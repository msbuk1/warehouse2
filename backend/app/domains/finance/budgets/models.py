"""Budget tables (feature 26, R2R-76..78, ADR-0020).

A ``Budget`` is one version of the plan for a fiscal year. At most one
version per fiscal year is ``ACTIVE``; a partial unique index enforces it.
A ``BudgetLine`` is one account, period and dimension combination. Amounts
are stored debit-positive, so budgeted income is negative here; the service
converts to and from the account's normal balance (R2R-77). Budgets never
post and nothing in the ledger reads these tables (R2R-80).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.finance.ledger.models import Account, AccountingPeriod, FiscalYear
from app.domains.platform.money import Money
from app.models.base import Base, TimestampMixin

BUDGET_STATUSES = ("DRAFT", "ACTIVE", "ARCHIVED")
_BUDGET_STATUS_SQL = ", ".join(f"'{value}'" for value in BUDGET_STATUSES)

BUDGET_NAME_MAX_LENGTH = 100
BUDGET_NOTES_MAX_LENGTH = 1000


class Budget(Base, TimestampMixin):
    """One version of a fiscal year's budget (R2R-76)."""

    __tablename__ = "budget"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    fiscal_year_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("fiscal_year.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # The business version, numbered 1, 2, 3 within the fiscal year.
    # ``version`` below is the optimistic-locking counter behind the ETag.
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(String(BUDGET_NAME_MAX_LENGTH), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="DRAFT", server_default=text("'DRAFT'")
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Provenance only: the version this one was copied from.
    copied_from_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("budget.id", ondelete="RESTRICT"),
        nullable=True,
    )
    activated_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    fiscal_year: Mapped[FiscalYear] = relationship()

    __table_args__ = (
        UniqueConstraint("fiscal_year_id", "version_number", name="uq_budget_year_version"),
        Index(
            "uq_budget_one_active_per_year",
            "fiscal_year_id",
            unique=True,
            postgresql_where=text("status = 'ACTIVE'"),
        ),
        CheckConstraint(f"status IN ({_BUDGET_STATUS_SQL})", name="status_allowed"),
        CheckConstraint(
            f"length(btrim(name)) BETWEEN 1 AND {BUDGET_NAME_MAX_LENGTH}", name="name_present"
        ),
        CheckConstraint(
            f"notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND {BUDGET_NOTES_MAX_LENGTH}",
            name="notes_present",
        ),
        CheckConstraint("version_number >= 1", name="version_number_positive"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint(
            "copied_from_id IS NULL OR copied_from_id <> id", name="copied_from_not_self"
        ),
        CheckConstraint(
            "(activated_at IS NULL) = (activated_by IS NULL)", name="activation_stamp_paired"
        ),
        CheckConstraint(
            "status <> 'ACTIVE' OR activated_at IS NOT NULL", name="active_has_activation_stamp"
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_budget_copied_from_id", "copied_from_id"),
    )


class BudgetLine(Base, TimestampMixin):
    """One account, period and dimension combination of a budget (R2R-77)."""

    __tablename__ = "budget_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    budget_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("budget.id", ondelete="RESTRICT"),
        nullable=False,
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=False,
    )
    period_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("accounting_period.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # Canonical 06D map, sorted by dimension id. Unlike document lines this is
    # never null: an empty list means "no dimensions", which lets the unique
    # key below treat it like any other combination.
    dimensions: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)

    account: Mapped[Account] = relationship()
    period: Mapped[AccountingPeriod] = relationship()

    __table_args__ = (
        UniqueConstraint(
            "budget_id",
            "account_id",
            "period_id",
            "dimensions",
            name="uq_budget_line_account_period_dimensions",
        ),
        CheckConstraint("amount = round(amount, 2)", name="amount_two_decimals"),
        CheckConstraint("jsonb_typeof(dimensions) = 'array'", name="dimensions_array"),
        Index("ix_budget_line_account_id", "account_id"),
        Index("ix_budget_line_period_id", "period_id"),
    )


__all__ = [
    "BUDGET_NAME_MAX_LENGTH",
    "BUDGET_NOTES_MAX_LENGTH",
    "BUDGET_STATUSES",
    "Budget",
    "BudgetLine",
]
