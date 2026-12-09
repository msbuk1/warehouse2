"""Ledger core tables: chart of accounts, journals, fiscal calendar and VAT (R2R-01..09).

Account codes are unique and immutable; journals post at entry and are
immutable (corrections are linked reversals); a fiscal year has 12 monthly
periods with snapshotted AR/AP cutoff dates; VAT codes are static categories
with effective-dated rate children. Money is NUMERIC(18,4) via the shared
``Money`` type (X-02).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.money import Money
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

ACCOUNT_TYPES = ("ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE")
_ACCOUNT_TYPE_SQL = ", ".join(f"'{value}'" for value in ACCOUNT_TYPES)
JOURNAL_STATUSES = ("POSTED", "REVERSED")
_JOURNAL_STATUS_SQL = ", ".join(f"'{value}'" for value in JOURNAL_STATUSES)
PERIOD_STATUSES = ("OPEN", "CLOSED")
_PERIOD_STATUS_SQL = ", ".join(f"'{value}'" for value in PERIOD_STATUSES)
VAT_CATEGORIES = ("standard", "reduced", "zero", "exempt", "outside-scope")
_VAT_CATEGORY_SQL = ", ".join(f"'{value}'" for value in VAT_CATEGORIES)
VAT_APPLIES_TO = ("SALES", "PURCHASE", "BOTH")
_VAT_APPLIES_TO_SQL = ", ".join(f"'{value}'" for value in VAT_APPLIES_TO)


class Account(Base, MasterDataMixin):
    """One chart-of-accounts row (R2R-01, R2R-02). Header accounts take no
    postings; control accounts are posted only by their subledger."""

    __tablename__ = "account"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(20), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    account_type: Mapped[str] = mapped_column(String(20), nullable=False)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    is_header: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_control: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    is_system: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    parent: Mapped[Account | None] = relationship(remote_side=[id])

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_account_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(f"account_type IN ({_ACCOUNT_TYPE_SQL})", name="account_type_allowed"),
        CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500",
            name="description_present",
        ),
        CheckConstraint("parent_id IS NULL OR parent_id <> id", name="parent_not_self"),
        Index("ix_account_parent_id", "parent_id"),
        Index("ix_account_account_type", "account_type"),
    )


class FiscalYear(Base, TimestampMixin):
    """A 12-period fiscal year (R2R-50). Closed only by the year-end command."""

    __tablename__ = "fiscal_year"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    start_month: Mapped[int] = mapped_column(Integer, nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="OPEN", server_default=text("'OPEN'")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    closed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    periods: Mapped[list[AccountingPeriod]] = relationship(
        back_populates="fiscal_year", order_by="AccountingPeriod.period_number"
    )

    __table_args__ = (
        CheckConstraint("start_month BETWEEN 1 AND 12", name="start_month_range"),
        CheckConstraint("end_date >= start_date", name="date_range_consistent"),
        CheckConstraint(f"status IN ({_PERIOD_STATUS_SQL})", name="status_allowed"),
        CheckConstraint(
            "name IS NULL OR length(btrim(name)) BETWEEN 1 AND 100", name="name_present"
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_fiscal_year_start_date", "start_date"),
        Index("ix_fiscal_year_end_date", "end_date"),
    )


class AccountingPeriod(Base, TimestampMixin):
    """One monthly period of a fiscal year, with snapshotted cutoffs (R2R-51..53)."""

    __tablename__ = "accounting_period"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    fiscal_year_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("fiscal_year.id", ondelete="RESTRICT"),
        nullable=False,
    )
    period_number: Mapped[int] = mapped_column(Integer, nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="OPEN", server_default=text("'OPEN'")
    )
    ar_cutoff_date: Mapped[date] = mapped_column(Date, nullable=False)
    ap_cutoff_date: Mapped[date] = mapped_column(Date, nullable=False)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    closed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reopened_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reopened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reopen_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)

    fiscal_year: Mapped[FiscalYear] = relationship(back_populates="periods")

    __table_args__ = (
        UniqueConstraint("fiscal_year_id", "period_number", name="uq_accounting_period_number"),
        CheckConstraint("period_number BETWEEN 1 AND 12", name="period_number_range"),
        CheckConstraint("end_date >= start_date", name="date_range_consistent"),
        CheckConstraint(f"status IN ({_PERIOD_STATUS_SQL})", name="status_allowed"),
        CheckConstraint("ar_cutoff_date = end_date", name="ar_cutoff_is_period_end"),
        CheckConstraint("ap_cutoff_date >= end_date", name="ap_cutoff_not_before_end"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_accounting_period_fiscal_year_id", "fiscal_year_id"),
        Index("ix_accounting_period_start_end", "start_date", "end_date"),
    )


class CompanyAccountingSetting(Base, TimestampMixin):
    """The single company accounting-settings row (R2R-50, R2R-52)."""

    __tablename__ = "company_accounting_setting"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    fiscal_year_start_month: Mapped[int] = mapped_column(
        Integer, nullable=False, default=4, server_default=text("4")
    )
    ap_cutoff_days: Mapped[int] = mapped_column(
        Integer, nullable=False, default=5, server_default=text("5")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    __table_args__ = (
        CheckConstraint("id = 1", name="singleton_row"),
        CheckConstraint("fiscal_year_start_month BETWEEN 1 AND 12", name="start_month_range"),
        CheckConstraint("ap_cutoff_days >= 0", name="ap_cutoff_days_non_negative"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
    )


class JournalEntry(Base, TimestampMixin):
    """A posted, immutable journal (R2R-04..08). Corrections reverse it."""

    __tablename__ = "journal_entry"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    journal_number: Mapped[str | None] = mapped_column(String(30), nullable=True)
    document_date: Mapped[date] = mapped_column(Date, nullable=False)
    accounting_date: Mapped[date] = mapped_column(Date, nullable=False)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="POSTED", server_default=text("'POSTED'")
    )
    is_closing: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    closing_fiscal_year_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("fiscal_year.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reverses_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reversed_by_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    source_type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    source_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="RESTRICT"),
        nullable=True,
    )

    lines: Mapped[list[JournalLine]] = relationship(
        back_populates="journal_entry",
        cascade="all, delete-orphan",
        order_by="JournalLine.line_number",
    )

    @property
    def total_debit(self) -> Decimal:
        """Sum of line debits, at line precision."""
        total = Decimal("0")
        for line in self.lines:
            total += line.debit
        return total

    @property
    def total_credit(self) -> Decimal:
        """Sum of line credits, at line precision."""
        total = Decimal("0")
        for line in self.lines:
            total += line.credit
        return total

    __table_args__ = (
        UniqueConstraint("journal_number", name="uq_journal_entry_journal_number"),
        CheckConstraint(f"status IN ({_JOURNAL_STATUS_SQL})", name="status_allowed"),
        CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 255",
            name="description_present",
        ),
        CheckConstraint(
            "(source_type IS NULL AND source_id IS NULL) "
            "OR (length(btrim(source_type)) BETWEEN 1 AND 100 "
            "AND length(btrim(source_id)) BETWEEN 1 AND 100)",
            name="source_consistent",
        ),
        CheckConstraint(
            "is_closing = false OR closing_fiscal_year_id IS NOT NULL",
            name="closing_year_present",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        Index(
            "uq_journal_entry_source",
            "source_type",
            "source_id",
            unique=True,
            postgresql_where=text("source_type IS NOT NULL"),
        ),
        Index("ix_journal_entry_accounting_date", "accounting_date"),
        Index("ix_journal_entry_document_date", "document_date"),
        Index("ix_journal_entry_status", "status"),
        Index("ix_journal_entry_closing_fiscal_year_id", "closing_fiscal_year_id"),
        Index("ix_journal_entry_reverses_id", "reverses_id"),
        Index("ix_journal_entry_reversed_by_id", "reversed_by_id"),
        Index("ix_journal_entry_created_by", "created_by"),
    )


class JournalLine(Base, TimestampMixin):
    """One journal line: exactly one side positive (R2R-04, R2R-05)."""

    __tablename__ = "journal_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    journal_entry_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=False,
    )
    debit: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    credit: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)

    journal_entry: Mapped[JournalEntry] = relationship(back_populates="lines")
    account: Mapped[Account] = relationship(lazy="joined")

    @property
    def account_code(self) -> str:
        """Account code for API responses."""
        return self.account.code

    @property
    def account_name(self) -> str:
        """Account name for API responses."""
        return self.account.name

    __table_args__ = (
        UniqueConstraint("journal_entry_id", "line_number", name="uq_journal_line_number"),
        CheckConstraint("line_number >= 1", name="line_number_positive"),
        CheckConstraint("debit >= 0", name="debit_non_negative"),
        CheckConstraint("credit >= 0", name="credit_non_negative"),
        CheckConstraint(
            "(debit > 0 AND credit = 0) OR (debit = 0 AND credit > 0)",
            name="exactly_one_side_positive",
        ),
        CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 255",
            name="description_present",
        ),
        Index("ix_journal_line_journal_entry_id", "journal_entry_id"),
        Index("ix_journal_line_account_id", "account_id"),
    )


class VatCode(Base, MasterDataMixin):
    """A static VAT category (R2R-38); its rates are effective-dated children."""

    __tablename__ = "vat_code"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(20), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    category: Mapped[str] = mapped_column(String(20), nullable=False)
    applies_to: Mapped[str] = mapped_column(
        String(10), nullable=False, default="BOTH", server_default=text("'BOTH'")
    )
    output_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    input_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )

    rates: Mapped[list[VatRate]] = relationship(
        back_populates="vat_code",
        cascade="all, delete-orphan",
        order_by="VatRate.valid_from",
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_vat_code_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(f"category IN ({_VAT_CATEGORY_SQL})", name="category_allowed"),
        CheckConstraint(f"applies_to IN ({_VAT_APPLIES_TO_SQL})", name="applies_to_allowed"),
        Index("ix_vat_code_output_account_id", "output_account_id"),
        Index("ix_vat_code_input_account_id", "input_account_id"),
    )


class VatRate(Base, TimestampMixin):
    """An effective-dated VAT rate for one code (R2R-38, R2R-40)."""

    __tablename__ = "vat_rate"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    vat_code_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=False,
    )
    rate_pct: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    vat_code: Mapped[VatCode] = relationship(back_populates="rates")

    __table_args__ = (
        CheckConstraint("rate_pct >= 0", name="rate_non_negative"),
        CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="validity_range_consistent",
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_vat_rate_vat_code_id", "vat_code_id"),
        Index("ix_vat_rate_valid_from", "valid_from"),
    )


__all__ = [
    "ACCOUNT_TYPES",
    "JOURNAL_STATUSES",
    "PERIOD_STATUSES",
    "VAT_APPLIES_TO",
    "VAT_CATEGORIES",
    "Account",
    "AccountingPeriod",
    "CompanyAccountingSetting",
    "FiscalYear",
    "JournalEntry",
    "JournalLine",
    "VatCode",
    "VatRate",
]
