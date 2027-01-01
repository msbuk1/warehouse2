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
from typing import TYPE_CHECKING, Any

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
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, object_session, relationship

from app.domains.finance.dimensions.models import Dimension, DimensionValue, read_dimension_map
from app.domains.platform.money import Money
from app.domains.platform.quantity import Quantity
from app.domains.sales.fulfilment_methods.models import STANDARD_FULFILMENT_METHOD_ID
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

if TYPE_CHECKING:
    from app.domains.finance.dimensions.models import JournalLineDimension

ACCOUNT_TYPES = ("ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE")
_ACCOUNT_TYPE_SQL = ", ".join(f"'{value}'" for value in ACCOUNT_TYPES)
# Report presentation category (issue 112): drives the P&L gross-profit
# subtotal and the balance-sheet fixed/current splits. Nullable: user
# accounts may leave it unset, and the reporting services fall back by
# account type (see gl_reports._effective_category).
REPORT_CATEGORIES = (
    "FIXED_ASSET",
    "CURRENT_ASSET",
    "CURRENT_LIABILITY",
    "LONG_TERM_LIABILITY",
    "EQUITY",
    "TURNOVER",
    "COST_OF_SALES",
    "OVERHEAD",
    "FINANCE",
    "TAX",
)
_REPORT_CATEGORY_SQL = ", ".join(f"'{value}'" for value in REPORT_CATEGORIES)
JOURNAL_STATUSES = ("POSTED", "REVERSED")
_JOURNAL_STATUS_SQL = ", ".join(f"'{value}'" for value in JOURNAL_STATUSES)
PERIOD_STATUSES = ("OPEN", "CLOSED")
_PERIOD_STATUS_SQL = ", ".join(f"'{value}'" for value in PERIOD_STATUSES)
VAT_CATEGORIES = ("standard", "reduced", "zero", "exempt", "outside-scope")
_VAT_CATEGORY_SQL = ", ".join(f"'{value}'" for value in VAT_CATEGORIES)
VAT_APPLIES_TO = ("SALES", "PURCHASE", "BOTH")
_VAT_APPLIES_TO_SQL = ", ".join(f"'{value}'" for value in VAT_APPLIES_TO)
# GL account determination roles (GLD-01, ADR-0010). The allowed account types,
# control flag and permitted dimensions per role live in
# ``determination.ROLE_METADATA``; these literals are the database CHECK set.
ACCOUNT_ROLES = (
    "INVENTORY",
    "COGS",
    "SALES_REVENUE",
    "SALES_RETURNS",
    "PURCHASE_EXPENSE",
    "PURCHASE_RETURNS",
    "GRNI",
    "PURCHASE_PRICE_VARIANCE",
    "STOCK_ADJUSTMENT_EXPENSE",
    "AR_CONTROL",
    "AP_CONTROL",
    "VAT_OUTPUT",
    "VAT_INPUT",
    "VAT_CLEARING",
    "YEAR_END_CLEARING",
    "BANK_CHARGES",
    "BANK",
    "BANK_INTEREST_INCOME",
    "INTEREST",
    "WRITE_OFF",
    "FREIGHT_IN",
    "FREIGHT_OUT",
    # Feature 32 slice 2 (32B D-B8): the GRNI difference splits into a price
    # element (PPV) and a rate element, and the rate element needs its own
    # role so a pure rate movement never reaches PURCHASE_PRICE_VARIANCE.
    "FX_REALISED",
    # Set up now with its account (Matt's answer 7); slice 6 revaluation
    # (FX-08) is its first caller.
    "FX_UNREALISED",
)
_ACCOUNT_ROLE_SQL = ", ".join(f"'{value}'" for value in ACCOUNT_ROLES)
# Posting contexts a rule can be scoped to, plus GENERIC for company defaults.
DETERMINATION_TRANSACTION_TYPES = (
    "GENERIC",
    "GOODS_RECEIPT",
    "SHIPMENT",
    "STOCK_ADJUSTMENT",
    "PURCHASE_INVOICE",
    "SALES_INVOICE",
    "SALES_RETURN",
    "PAYMENT",
    "MANUAL_JOURNAL",
)
_DETERMINATION_TRANSACTION_TYPE_SQL = ", ".join(
    f"'{value}'" for value in DETERMINATION_TRANSACTION_TYPES
)
_NULL_UUID = "'00000000-0000-0000-0000-000000000000'::uuid"
# Journal templates and recurring journals (feature 06B, R2R-55..58, ADR-0012).
RECURRING_FREQUENCIES = ("MONTHLY", "QUARTERLY", "ANNUAL")
_RECURRING_FREQUENCY_SQL = ", ".join(f"'{value}'" for value in RECURRING_FREQUENCIES)
RECURRING_RUN_STATUSES = ("SUGGESTED", "POSTED", "SKIPPED")
_RECURRING_RUN_STATUS_SQL = ", ".join(f"'{value}'" for value in RECURRING_RUN_STATUSES)
SCHEDULED_REVERSAL_STATUSES = ("SCHEDULED", "POSTED", "EXCEPTION", "CANCELLED")
_SCHEDULED_REVERSAL_STATUS_SQL = ", ".join(f"'{value}'" for value in SCHEDULED_REVERSAL_STATUSES)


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
    report_category: Mapped[str | None] = mapped_column(String(20), nullable=True)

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
        CheckConstraint(
            f"report_category IS NULL OR report_category IN ({_REPORT_CATEGORY_SQL})",
            name="report_category_allowed",
        ),
        Index("ix_account_parent_id", "parent_id"),
        Index("ix_account_account_type", "account_type"),
        Index("ix_account_report_category", "report_category"),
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
    # Company-level determination accounts (GLD-06, GLD-07): the only home for
    # GRNI, VAT clearing and year-end clearing. Never record-selectable.
    grni_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT", name="fk_cas_grni_account_id_account"),
        nullable=True,
    )
    vat_clearing_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "account.id", ondelete="RESTRICT", name="fk_cas_vat_clearing_account_id_account"
        ),
        nullable=True,
    )
    year_end_clearing_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "account.id",
            ondelete="RESTRICT",
            name="fk_cas_year_end_clearing_account_id_account",
        ),
        nullable=True,
    )
    # Goods-receipt over-receipt tolerance (P2P-11, ADR-0034; feature 10 owns
    # this home/default): a cumulative received quantity may exceed the
    # ordered-minus-closed quantity by more than both values before a
    # quantity discrepancy is raised. The receipt still posts either way.
    over_receipt_tolerance_percent: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    over_receipt_tolerance_quantity: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    # Purchase-invoice price-match tolerance percent (R2R-24, feature 11):
    # an invoiced unit cost within this percent of the PO/receipt cost matches
    # cleanly; outside it the line is flagged PRICE_VARIANCE, never blocked.
    # Zero means any nonzero difference is a variance.
    invoice_price_tolerance_percent: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    # Sales required-date default (O2C-04, X-35; feature 15 home): an order's
    # required date defaults to the document date plus this many days.
    sales_leadtime_days: Mapped[int] = mapped_column(
        Integer, nullable=False, default=5, server_default=text("5")
    )
    # Payment-run origin details (X-35, consumed by feature 24).
    payment_run_sun: Mapped[str | None] = mapped_column(String(10), nullable=True)
    originating_sort_code: Mapped[str | None] = mapped_column(String(20), nullable=True)
    originating_account_number: Mapped[str | None] = mapped_column(String(30), nullable=True)
    # Feature 47 (FFM-01): the method new sales orders inherit when the
    # customer has none assigned. Seeded to Standard.
    default_fulfilment_method_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "fulfilment_method.id",
            ondelete="RESTRICT",
            name="fk_cas_default_fulfilment_method_id_fulfilment_method",
        ),
        nullable=False,
        default=STANDARD_FULFILMENT_METHOD_ID,
        server_default=text(f"'{STANDARD_FULFILMENT_METHOD_ID}'::uuid"),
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
        CheckConstraint("sales_leadtime_days >= 0", name="sales_leadtime_days_non_negative"),
        CheckConstraint(
            "over_receipt_tolerance_percent >= 0", name="over_receipt_tolerance_percent_range"
        ),
        CheckConstraint(
            "over_receipt_tolerance_quantity >= 0",
            name="over_receipt_tolerance_quantity_non_negative",
        ),
        CheckConstraint(
            "invoice_price_tolerance_percent >= 0",
            name="invoice_price_tolerance_percent_range",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(
            "payment_run_sun IS NULL OR length(btrim(payment_run_sun)) BETWEEN 1 AND 10",
            name="payment_run_sun_present",
        ),
        CheckConstraint(
            "originating_sort_code IS NULL "
            "OR length(btrim(originating_sort_code)) BETWEEN 1 AND 20",
            name="originating_sort_code_present",
        ),
        CheckConstraint(
            "originating_account_number IS NULL "
            "OR length(btrim(originating_account_number)) BETWEEN 1 AND 30",
            name="orig_acct_number_present",
        ),
        Index("ix_cas_grni_account_id", "grni_account_id"),
        Index("ix_cas_vat_clearing_account_id", "vat_clearing_account_id"),
        Index("ix_cas_year_end_clearing_account_id", "year_end_clearing_account_id"),
        Index("ix_cas_default_fulfilment_method_id", "default_fulfilment_method_id"),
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
    # GLD-09: the determination rule and trace this posting resolved through.
    # Null on manual postings that carry no determination.
    determination_rule_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "account_determination_rule.id",
            ondelete="RESTRICT",
            name="fk_journal_entry_det_rule_adr",
        ),
        nullable=True,
    )
    determination_trace: Mapped[dict[str, object] | list[object] | None] = mapped_column(
        JSONB, nullable=True
    )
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
        Index("ix_journal_entry_determination_rule_id", "determination_rule_id"),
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
    # Feature 06D (DIM-02): captured dimension snapshots, written at posting
    # time by JournalPostingService and copied onto reversals.
    dimensions: Mapped[list[JournalLineDimension]] = relationship(
        "JournalLineDimension",
        back_populates="journal_line",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="JournalLineDimension.dimension_code",
    )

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


class AccountDeterminationRule(Base, MasterDataMixin):
    """One GL account-determination rule (GLD-01..GLD-12, ADR-0010).

    The rule table is the only account-selection path: a posting resolves its
    nominal account through ``AccountDeterminationService`` against these
    rows. Optional dimensions scope a rule to a record (product, category,
    warehouse, supplier, customer, customer group, country or charge
    definition); a rule with every dimension null is the company default for
    its transaction type and role. ``GENERIC`` transaction-type rows are the
    company defaults that sit below exact-type rules (implementation detail
    of GLD-04). The ``charge_definition_id`` dimension (feature 06C, X-28) is
    the most specific dimension (weight 90) for the charge roles.
    """

    __tablename__ = "account_determination_rule"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    transaction_type: Mapped[str] = mapped_column(String(30), nullable=False)
    role: Mapped[str] = mapped_column(String(40), nullable=False)
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT", name="fk_adr_warehouse_id_warehouse"),
        nullable=True,
    )
    product_category_code: Mapped[str | None] = mapped_column(
        String(10),
        ForeignKey(
            "product_category.code",
            ondelete="RESTRICT",
            name="fk_adr_product_category_code_product_category",
        ),
        nullable=True,
    )
    product_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT", name="fk_adr_product_id_product"),
        nullable=True,
    )
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("supplier.id", ondelete="RESTRICT", name="fk_adr_supplier_id_supplier"),
        nullable=True,
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT", name="fk_adr_customer_id_customer"),
        nullable=True,
    )
    customer_group_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "customer_group.id",
            ondelete="RESTRICT",
            name="fk_adr_customer_group_id_customer_group",
        ),
        nullable=True,
    )
    country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    charge_definition_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "charge_definition.id",
            ondelete="RESTRICT",
            name="fk_adr_charge_definition_id_charge_definition",
        ),
        nullable=True,
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT", name="fk_adr_account_id_account"),
        nullable=False,
    )
    priority: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str | None] = mapped_column(String(500), nullable=True)

    account: Mapped[Account] = relationship(lazy="joined")

    @property
    def account_code(self) -> str:
        """Account code for API responses."""
        return self.account.code

    @property
    def account_name(self) -> str:
        """Account name for API responses."""
        return self.account.name

    __table_args__ = master_data_table_args(
        CheckConstraint(
            f"transaction_type IN ({_DETERMINATION_TRANSACTION_TYPE_SQL})",
            name="transaction_type_allowed",
        ),
        CheckConstraint(f"role IN ({_ACCOUNT_ROLE_SQL})", name="role_allowed"),
        CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="validity_range_consistent",
        ),
        CheckConstraint(
            "country IS NULL OR (length(country) = 2 AND country = upper(country))",
            name="country_format",
        ),
        CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 500",
            name="notes_present",
        ),
        # One active rule per (transaction type, role, scope): a record cannot
        # carry two competing overrides. NULL dimensions compare through
        # sentinel values so company defaults are unique too (GLD-04). The
        # product category is a natural key (ADR-0056), so its sentinel is the
        # empty string instead of a null UUID.
        Index(
            "uq_account_determination_rule_scope",
            text("transaction_type"),
            text("role"),
            text(f"coalesce(warehouse_id, {_NULL_UUID})"),
            text("coalesce(product_category_code, '')"),
            text(f"coalesce(product_id, {_NULL_UUID})"),
            text(f"coalesce(supplier_id, {_NULL_UUID})"),
            text(f"coalesce(customer_id, {_NULL_UUID})"),
            text(f"coalesce(customer_group_id, {_NULL_UUID})"),
            text("coalesce(country, '')"),
            text(f"coalesce(charge_definition_id, {_NULL_UUID})"),
            unique=True,
            postgresql_where=text("is_active"),
        ),
        Index(
            "ix_account_determination_rule_role_type_active_from",
            "role",
            "transaction_type",
            "is_active",
            "valid_from",
        ),
        Index("ix_account_determination_rule_warehouse_id", "warehouse_id"),
        Index("ix_account_determination_rule_product_category_code", "product_category_code"),
        Index("ix_account_determination_rule_product_id", "product_id"),
        Index("ix_account_determination_rule_supplier_id", "supplier_id"),
        Index("ix_account_determination_rule_customer_id", "customer_id"),
        Index("ix_account_determination_rule_customer_group_id", "customer_group_id"),
        Index("ix_account_determination_rule_account_id", "account_id"),
        Index("ix_account_determination_rule_charge_definition_id", "charge_definition_id"),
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


# ---------------------------------------------------------------------------
# Journal templates and recurring journals (feature 06B, R2R-55..58)
# ---------------------------------------------------------------------------


def _resolved_dimension_entries(line: Any) -> list[dict[str, Any]]:
    """Stored dimension map with registry codes resolved (06B/06D serialisation).

    Tolerates every stored shape (canonical list, legacy ``{dimension_id:
    value_id}`` mapping, ``None``) via ``read_dimension_map``; rows whose
    dimension/value no longer resolves, are unparseable, or have no session
    are skipped (legacy rows read as an empty list). Lookups go through the
    line's session identity map, so repeated dimensions cost one query each
    per request — templates/schedules are small line sets.
    """

    session = object_session(line)
    if session is None:
        return []
    entries: list[dict[str, Any]] = []
    for dimension_id_raw, value_id_raw in read_dimension_map(line).items():
        try:
            dimension_id = uuid.UUID(dimension_id_raw)
            value_id = uuid.UUID(value_id_raw)
        except ValueError:
            continue
        dimension = session.get(Dimension, dimension_id)
        value = session.get(DimensionValue, value_id)
        if dimension is None or value is None:
            continue
        entries.append(
            {
                "dimension_id": dimension.id,
                "dimension_code": dimension.code,
                "value_id": value.id,
                "value_code": value.code,
            }
        )
    entries.sort(key=lambda entry: str(entry["dimension_code"]))
    return entries


class JournalTemplate(Base, MasterDataMixin):
    """A named, reusable line set with no accounting effect (R2R-55).

    Templates are deactivated, never hard-deleted; lines follow the manual
    journal rules and are replaced wholesale on update.
    """

    __tablename__ = "journal_template"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    lines: Mapped[list[JournalTemplateLine]] = relationship(
        back_populates="template",
        cascade="all, delete-orphan",
        order_by="JournalTemplateLine.line_number",
    )

    __table_args__ = master_data_table_args(
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500",
            name="description_present",
        ),
        Index("ix_journal_template_is_active", "is_active"),
    )


class JournalTemplateLine(Base, TimestampMixin):
    """One template line: exactly one side positive, like ``JournalLine``."""

    __tablename__ = "journal_template_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    template_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_template.id", ondelete="RESTRICT"),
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
    # Dimension map (feature 06D): validated at save, snapshot onto schedules/runs.
    dimensions: Mapped[dict[str, object] | list[object] | None] = mapped_column(
        JSONB, nullable=True
    )

    template: Mapped[JournalTemplate] = relationship(back_populates="lines")
    account: Mapped[Account] = relationship(lazy="joined")

    @property
    def account_code(self) -> str:
        """Account code for API responses."""
        return self.account.code

    @property
    def account_name(self) -> str:
        """Account name for API responses."""
        return self.account.name

    @property
    def dimension_entries(self) -> list[dict[str, Any]]:
        """Stored dimensions with registry codes resolved for ``TemplateLineOut``."""
        return _resolved_dimension_entries(self)

    __table_args__ = (
        UniqueConstraint("template_id", "line_number", name="uq_journal_template_line_number"),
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
        Index("ix_journal_template_line_template_id", "template_id"),
        Index("ix_journal_template_line_account_id", "account_id"),
    )


class RecurringJournal(Base, MasterDataMixin):
    """A recurring schedule: frequency, posting day, dates and reversal day.

    ``template_id`` is provenance only (SET NULL if the template row ever
    goes away); the schedule always carries its own snapshot lines in
    ``recurring_journal_line`` so later template edits cannot change it.
    """

    __tablename__ = "recurring_journal"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    template_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_template.id", ondelete="SET NULL"),
        nullable=True,
    )
    frequency: Mapped[str] = mapped_column(String(20), nullable=False)
    posting_day: Mapped[int] = mapped_column(Integer, nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    next_run_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    reversal_day: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )

    lines: Mapped[list[RecurringJournalLine]] = relationship(
        back_populates="recurring_journal",
        cascade="all, delete-orphan",
        order_by="RecurringJournalLine.line_number",
    )

    __table_args__ = master_data_table_args(
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(f"frequency IN ({_RECURRING_FREQUENCY_SQL})", name="frequency_allowed"),
        CheckConstraint("posting_day BETWEEN 1 AND 31", name="posting_day_range"),
        CheckConstraint("reversal_day BETWEEN 1 AND 31", name="reversal_day_range"),
        CheckConstraint("end_date IS NULL OR end_date >= start_date", name="date_range_consistent"),
        Index("ix_recurring_journal_template_id", "template_id"),
        Index("ix_recurring_journal_next_run_date", "next_run_date"),
        Index("ix_recurring_journal_is_active", "is_active"),
    )


class RecurringJournalLine(Base, TimestampMixin):
    """One snapshot line on a recurring schedule (mirrors the template shape)."""

    __tablename__ = "recurring_journal_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    recurring_journal_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "recurring_journal.id", ondelete="RESTRICT", name="fk_rjl_recurring_journal_id_rj"
        ),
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
    dimensions: Mapped[dict[str, object] | list[object] | None] = mapped_column(
        JSONB, nullable=True
    )

    recurring_journal: Mapped[RecurringJournal] = relationship(back_populates="lines")
    account: Mapped[Account] = relationship(lazy="joined")

    @property
    def account_code(self) -> str:
        """Account code for API responses."""
        return self.account.code

    @property
    def account_name(self) -> str:
        """Account name for API responses."""
        return self.account.name

    @property
    def dimension_entries(self) -> list[dict[str, Any]]:
        """Stored dimensions with registry codes resolved for ``TemplateLineOut``."""
        return _resolved_dimension_entries(self)

    __table_args__ = (
        UniqueConstraint(
            "recurring_journal_id", "line_number", name="uq_recurring_journal_line_number"
        ),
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
        Index("ix_recurring_journal_line_recurring_journal_id", "recurring_journal_id"),
        Index("ix_recurring_journal_line_account_id", "account_id"),
    )


class RecurringJournalRun(Base, TimestampMixin):
    """One due occurrence of a schedule: a reviewable suggestion (R2R-56).

    Lines are a snapshot taken at generation time, so editing a suggestion
    never touches the schedule or its template (R2R-56). At most one run per
    (schedule, due date) and at most one journal per run (R2R-57).
    """

    __tablename__ = "recurring_journal_run"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    recurring_journal_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey(
            "recurring_journal.id", ondelete="RESTRICT", name="fk_rj_run_recurring_journal_id_rj"
        ),
        nullable=False,
    )
    due_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="SUGGESTED", server_default=text("'SUGGESTED'")
    )
    journal_entry_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    skip_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    posted_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    lines: Mapped[list[RecurringJournalRunLine]] = relationship(
        back_populates="run",
        cascade="all, delete-orphan",
        order_by="RecurringJournalRunLine.line_number",
    )
    # Plain lazy loading (not joined): run rows are locked FOR UPDATE by the
    # posting paths, which PostgreSQL rejects over an outer join.
    recurring_journal: Mapped[RecurringJournal] = relationship()
    journal_entry: Mapped[JournalEntry | None] = relationship()

    @property
    def recurring_name(self) -> str | None:
        """Schedule name for API responses."""
        schedule = self.recurring_journal
        return schedule.name if schedule is not None else None

    @property
    def journal_number(self) -> str | None:
        """Posted journal number for API responses."""
        entry = self.journal_entry
        return entry.journal_number if entry is not None else None

    @property
    def is_overdue(self) -> bool:
        """A still-suggested run past its due date is flagged, never auto-posted."""
        return self.status == "SUGGESTED" and self.due_date < date.today()

    __table_args__ = (
        UniqueConstraint(
            "recurring_journal_id", "due_date", name="uq_recurring_journal_run_due_date"
        ),
        UniqueConstraint("journal_entry_id", name="uq_recurring_journal_run_journal_entry_id"),
        CheckConstraint(f"status IN ({_RECURRING_RUN_STATUS_SQL})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(
            "skip_reason IS NULL OR length(btrim(skip_reason)) BETWEEN 1 AND 255",
            name="skip_reason_present",
        ),
        Index("ix_recurring_journal_run_recurring_journal_id", "recurring_journal_id"),
        Index("ix_recurring_journal_run_status", "status"),
        Index("ix_recurring_journal_run_due_date", "due_date"),
        Index("ix_recurring_journal_run_journal_entry_id", "journal_entry_id"),
    )


class RecurringJournalRunLine(Base, TimestampMixin):
    """One snapshot line on a generated run (editable until posting)."""

    __tablename__ = "recurring_journal_run_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    run_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("recurring_journal_run.id", ondelete="RESTRICT"),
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
    dimensions: Mapped[dict[str, object] | list[object] | None] = mapped_column(
        JSONB, nullable=True
    )

    run: Mapped[RecurringJournalRun] = relationship(back_populates="lines")
    account: Mapped[Account] = relationship(lazy="joined")

    @property
    def account_code(self) -> str:
        """Account code for API responses."""
        return self.account.code

    @property
    def account_name(self) -> str:
        """Account name for API responses."""
        return self.account.name

    @property
    def dimension_entries(self) -> list[dict[str, Any]]:
        """Stored dimensions with registry codes resolved for ``TemplateLineOut``."""
        return _resolved_dimension_entries(self)

    __table_args__ = (
        UniqueConstraint("run_id", "line_number", name="uq_recurring_journal_run_line_number"),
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
        Index("ix_recurring_journal_run_line_run_id", "run_id"),
        Index("ix_recurring_journal_run_line_account_id", "account_id"),
    )


class ScheduledReversal(Base, TimestampMixin):
    """The automatic reversal planned for one posted journal (R2R-58).

    One per original journal. ``EXCEPTION`` means the target period was
    closed on the due date: the original stays posted, the exception row is
    the workbench alert, and the job retries when the period reopens.
    """

    __tablename__ = "scheduled_reversal"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    original_journal_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=False,
    )
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("recurring_journal_run.id", ondelete="RESTRICT"),
        nullable=True,
    )
    due_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="SCHEDULED", server_default=text("'SCHEDULED'")
    )
    posted_journal_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_entry.id", ondelete="RESTRICT"),
        nullable=True,
    )
    exception_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    cancelled_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    created_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )
    updated_by: Mapped[str] = mapped_column(
        String(100), nullable=False, server_default=text("'system'")
    )

    # Plain lazy loading (not joined) for the FOR UPDATE reason above.
    original_journal: Mapped[JournalEntry] = relationship(foreign_keys=[original_journal_id])
    posted_journal: Mapped[JournalEntry | None] = relationship(foreign_keys=[posted_journal_id])
    run: Mapped[RecurringJournalRun | None] = relationship()

    @property
    def original_journal_number(self) -> str | None:
        """Original journal number for API responses."""
        entry = self.original_journal
        return entry.journal_number if entry is not None else None

    @property
    def posted_journal_number(self) -> str | None:
        """Reversal journal number for API responses."""
        entry = self.posted_journal
        return entry.journal_number if entry is not None else None

    __table_args__ = (
        UniqueConstraint("original_journal_id", name="uq_scheduled_reversal_original_journal_id"),
        UniqueConstraint("posted_journal_id", name="uq_scheduled_reversal_posted_journal_id"),
        CheckConstraint(f"status IN ({_SCHEDULED_REVERSAL_STATUS_SQL})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        CheckConstraint(
            "exception_reason IS NULL OR length(btrim(exception_reason)) BETWEEN 1 AND 255",
            name="exception_reason_present",
        ),
        CheckConstraint(
            "cancelled_reason IS NULL OR length(btrim(cancelled_reason)) BETWEEN 1 AND 255",
            name="cancelled_reason_present",
        ),
        Index("ix_scheduled_reversal_original_journal_id", "original_journal_id"),
        Index("ix_scheduled_reversal_run_id", "run_id"),
        Index("ix_scheduled_reversal_status", "status"),
        Index("ix_scheduled_reversal_due_date", "due_date"),
        Index("ix_scheduled_reversal_posted_journal_id", "posted_journal_id"),
    )


__all__ = [
    "ACCOUNT_ROLES",
    "ACCOUNT_TYPES",
    "DETERMINATION_TRANSACTION_TYPES",
    "JOURNAL_STATUSES",
    "PERIOD_STATUSES",
    "RECURRING_FREQUENCIES",
    "RECURRING_RUN_STATUSES",
    "SCHEDULED_REVERSAL_STATUSES",
    "VAT_APPLIES_TO",
    "VAT_CATEGORIES",
    "Account",
    "AccountDeterminationRule",
    "AccountingPeriod",
    "CompanyAccountingSetting",
    "FiscalYear",
    "JournalEntry",
    "JournalLine",
    "JournalTemplate",
    "JournalTemplateLine",
    "RecurringJournal",
    "RecurringJournalLine",
    "RecurringJournalRun",
    "RecurringJournalRunLine",
    "ScheduledReversal",
    "VatCode",
    "VatRate",
]
