"""Payment runs foundation (feature 24, chunk 1: R2R-66/67, ADR-0017).

Revision ID: 20261215_0043
Revises: 20261215_0042
Create Date: 2026-12-15

Adds the five ``payment_run*`` tables (run header with file stamp and
totals, per-supplier rows, snapshotted lines with DN/credit/cash splits,
exceptions, and the chunk-2 line-allocation link) and teaches
``payment_allocation`` a third source: ``DEBIT_NOTE`` rows name the posted
debit note they settle (``debit_note_id``) against the note's linked
invoice. The purchase-invoice unique index widens to
``(payment_id, purchase_invoice_id, source_type, party_credit_id,
debit_note_id) NULLS NOT DISTINCT`` so one payment can settle an invoice
through several credits/notes (and two notes on one invoice) while still
refusing a duplicate cash line.

Downgrade restores the old checks and unique index and drops the new
tables/column. It fails while any ``DEBIT_NOTE`` allocation exists (the
restored ``source_type`` check would reject those rows); run the round
trip against the dedicated test database only.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261215_0043"
down_revision: str | None = "20261215_0042"
branch_labels: str | Sequence[str] | None = None
depends_on: str | None = None

_STATUSES = "'PROPOSED', 'CONFIRMED', 'CANCELLED'"
_EXCEPTION_TYPES = (
    "'INACTIVE_SUPPLIER', 'MISSING_BANK_DETAILS', 'MISSING_DUE_DATE', "
    "'UNSUPPORTED_CURRENCY', 'USER_EXCLUDED', 'UNAPPLIED_DEBIT_NOTE', "
    "'UNAPPLIED_CREDIT', 'ZERO_NET_SUPPLIER'"
)
_SOURCE_TYPES_NEW = "'CASH', 'PARTY_CREDIT', 'DEBIT_NOTE'"
_SOURCE_TYPES_OLD = "'CASH', 'PARTY_CREDIT'"
_SOURCE_CONSISTENT_NEW = (
    "(source_type = 'CASH' AND payment_id IS NOT NULL AND party_credit_id IS NULL "
    "AND debit_note_id IS NULL) "
    "OR (source_type = 'PARTY_CREDIT' AND party_credit_id IS NOT NULL "
    "AND debit_note_id IS NULL) "
    "OR (source_type = 'DEBIT_NOTE' AND debit_note_id IS NOT NULL "
    "AND party_credit_id IS NULL)"
)
_SOURCE_CONSISTENT_OLD = (
    "(source_type = 'CASH' AND payment_id IS NOT NULL AND party_credit_id IS NULL) "
    "OR (source_type = 'PARTY_CREDIT' AND party_credit_id IS NOT NULL)"
)
_UNIQUE_WHERE = "payment_id IS NOT NULL AND status = 'ACTIVE'"


def _money(name: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(
        name,
        sa.Numeric(18, 4),
        server_default=sa.text("0") if not nullable else None,
        nullable=nullable,
    )


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    ]


def _totals_checks(table: str) -> list[sa.CheckConstraint]:
    return [
        sa.CheckConstraint(
            "total_invoice_amount >= 0", name=op.f(f"ck_{table}_total_invoice_amount_non_negative")
        ),
        sa.CheckConstraint(
            "total_debit_note_amount >= 0",
            name=op.f(f"ck_{table}_total_debit_note_amount_non_negative"),
        ),
        sa.CheckConstraint(
            "total_credit_amount >= 0", name=op.f(f"ck_{table}_total_credit_amount_non_negative")
        ),
        sa.CheckConstraint(
            "total_cash_amount >= 0", name=op.f(f"ck_{table}_total_cash_amount_non_negative")
        ),
        sa.CheckConstraint(
            "total_cash_amount = total_invoice_amount "
            "- total_debit_note_amount - total_credit_amount",
            name=op.f(f"ck_{table}_totals_consistent"),
        ),
    ]


def upgrade() -> None:
    # -- payment_allocation: DEBIT_NOTE source ---------------------------------
    op.add_column("payment_allocation", sa.Column("debit_note_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        op.f("fk_payment_allocation_debit_note_id_debit_note"),
        "payment_allocation",
        "debit_note",
        ["debit_note_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_payment_allocation_debit_note_id",
        "payment_allocation",
        ["debit_note_id"],
        unique=False,
    )
    op.drop_constraint(
        op.f("ck_payment_allocation_source_consistent"), "payment_allocation", type_="check"
    )
    op.drop_constraint(
        op.f("ck_payment_allocation_source_type_allowed"), "payment_allocation", type_="check"
    )
    op.create_check_constraint(
        op.f("ck_payment_allocation_source_type_allowed"),
        "payment_allocation",
        f"source_type IN ({_SOURCE_TYPES_NEW})",
    )
    op.create_check_constraint(
        op.f("ck_payment_allocation_source_consistent"),
        "payment_allocation",
        _SOURCE_CONSISTENT_NEW,
    )
    op.drop_index("uq_payment_allocation_payment_invoice_source", table_name="payment_allocation")
    op.create_index(
        "uq_payment_allocation_payment_invoice_source",
        "payment_allocation",
        [
            "payment_id",
            "purchase_invoice_id",
            "source_type",
            "party_credit_id",
            "debit_note_id",
        ],
        unique=True,
        postgresql_nulls_not_distinct=True,
        postgresql_where=sa.text(_UNIQUE_WHERE),
    )

    # -- payment_run ------------------------------------------------------------
    op.create_table(
        "payment_run",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("document_type", sa.String(length=40), nullable=False),
        sa.Column("document_number", sa.String(length=40), nullable=False),
        sa.Column(
            "status", sa.String(length=20), server_default=sa.text("'PROPOSED'"), nullable=False
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "currency_code", sa.String(length=3), server_default=sa.text("'GBP'"), nullable=False
        ),
        sa.Column("source_document_type", sa.String(length=40), nullable=True),
        sa.Column("source_document_id", sa.String(length=64), nullable=True),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
        sa.Column("posted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("bank_account_id", sa.UUID(), nullable=False),
        sa.Column("supplier_filter_id", sa.UUID(), nullable=True),
        sa.Column("run_date", sa.Date(), nullable=False),
        _money("total_invoice_amount"),
        _money("total_debit_note_amount"),
        _money("total_credit_amount"),
        _money("total_cash_amount"),
        sa.Column("payment_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("file_name", sa.String(length=255), nullable=True),
        sa.Column("file_sha256", sa.String(length=64), nullable=True),
        sa.Column("file_byte_size", sa.BigInteger(), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("confirmed_by", sa.String(length=100), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_by", sa.String(length=100), nullable=True),
        sa.Column("cancelled_reason", sa.String(length=500), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(f"status IN ({_STATUSES})", name=op.f("ck_payment_run_status_allowed")),
        sa.CheckConstraint("version >= 1", name=op.f("ck_payment_run_version_positive")),
        sa.CheckConstraint(
            "currency_code ~ '^[A-Z]{3}$'", name=op.f("ck_payment_run_currency_code_format")
        ),
        *_totals_checks("payment_run"),
        sa.CheckConstraint(
            "payment_count >= 0", name=op.f("ck_payment_run_payment_count_non_negative")
        ),
        sa.CheckConstraint(
            "file_name IS NULL OR length(btrim(file_name)) BETWEEN 1 AND 255",
            name=op.f("ck_payment_run_file_name_present"),
        ),
        sa.CheckConstraint(
            "file_sha256 IS NULL OR file_sha256 ~ '^[0-9a-f]{64}$'",
            name=op.f("ck_payment_run_file_sha256_format"),
        ),
        sa.CheckConstraint(
            "file_byte_size IS NULL OR file_byte_size >= 0",
            name=op.f("ck_payment_run_file_byte_size_non_negative"),
        ),
        sa.CheckConstraint(
            "status <> 'CONFIRMED' OR (file_sha256 IS NOT NULL AND payment_count > 0 "
            "AND file_byte_size IS NOT NULL)",
            name=op.f("ck_payment_run_confirmed_file_consistent"),
        ),
        sa.CheckConstraint(
            "(confirmed_by IS NULL AND confirmed_at IS NULL) "
            "OR (length(btrim(confirmed_by)) > 0 AND confirmed_at IS NOT NULL)",
            name=op.f("ck_payment_run_confirmed_consistent"),
        ),
        sa.CheckConstraint(
            "(cancelled_by IS NULL AND cancelled_at IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL)",
            name=op.f("ck_payment_run_cancelled_consistent"),
        ),
        sa.CheckConstraint(
            "cancelled_reason IS NULL OR length(btrim(cancelled_reason)) BETWEEN 1 AND 500",
            name=op.f("ck_payment_run_cancelled_reason_present"),
        ),
        sa.ForeignKeyConstraint(
            ["bank_account_id"],
            ["bank_account.id"],
            name=op.f("fk_payment_run_bank_account_id_bank_account"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_filter_id"],
            ["supplier.id"],
            name=op.f("fk_payment_run_supplier_filter_id_supplier"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_run")),
        sa.UniqueConstraint(
            "document_type",
            "document_number",
            name="uq_payment_run_document_type_document_number",
        ),
    )
    op.create_index(
        "ix_payment_run_status_run_date", "payment_run", ["status", "run_date"], unique=False
    )
    op.create_index(
        "ix_payment_run_bank_account_id_run_date",
        "payment_run",
        ["bank_account_id", "run_date"],
        unique=False,
    )
    op.create_index(
        "ix_payment_run_supplier_filter_id", "payment_run", ["supplier_filter_id"], unique=False
    )

    # -- payment_run_supplier -----------------------------------------------------
    op.create_table(
        "payment_run_supplier",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("run_id", sa.UUID(), nullable=False),
        sa.Column("supplier_id", sa.UUID(), nullable=False),
        _money("total_invoice_amount"),
        _money("total_debit_note_amount"),
        _money("total_credit_amount"),
        _money("total_cash_amount"),
        sa.Column("resulting_payment_id", sa.UUID(), nullable=True),
        sa.Column("remittance_sha256", sa.String(length=64), nullable=True),
        sa.Column("remittance_byte_size", sa.BigInteger(), nullable=True),
        sa.Column("remittance_file_name", sa.String(length=255), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("version >= 1", name=op.f("ck_payment_run_supplier_version_positive")),
        *_totals_checks("payment_run_supplier"),
        sa.CheckConstraint(
            "remittance_sha256 IS NULL OR remittance_sha256 ~ '^[0-9a-f]{64}$'",
            name=op.f("ck_payment_run_supplier_remittance_sha256_format"),
        ),
        sa.CheckConstraint(
            "remittance_byte_size IS NULL OR remittance_byte_size >= 0",
            name=op.f("ck_payment_run_supplier_remittance_byte_size_non_negative"),
        ),
        sa.CheckConstraint(
            "remittance_file_name IS NULL OR length(btrim(remittance_file_name)) BETWEEN 1 AND 255",
            name=op.f("ck_payment_run_supplier_remittance_file_name_present"),
        ),
        sa.ForeignKeyConstraint(
            ["resulting_payment_id"],
            ["payment.id"],
            name=op.f("fk_payment_run_supplier_resulting_payment_id_payment"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["payment_run.id"],
            name=op.f("fk_payment_run_supplier_run_id_payment_run"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name=op.f("fk_payment_run_supplier_supplier_id_supplier"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_run_supplier")),
        sa.UniqueConstraint("run_id", "supplier_id", name="uq_payment_run_supplier_run_supplier"),
    )
    op.create_index(
        "ix_payment_run_supplier_supplier_id",
        "payment_run_supplier",
        ["supplier_id"],
        unique=False,
    )
    op.create_index(
        "ix_payment_run_supplier_resulting_payment_id",
        "payment_run_supplier",
        ["resulting_payment_id"],
        unique=False,
    )

    # -- payment_run_line ---------------------------------------------------------
    op.create_table(
        "payment_run_line",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("supplier_row_id", sa.UUID(), nullable=False),
        sa.Column("purchase_invoice_id", sa.UUID(), nullable=False),
        sa.Column("invoice_number", sa.String(length=40), nullable=False),
        sa.Column("due_date", sa.Date(), nullable=True),
        sa.Column("document_date", sa.Date(), nullable=False),
        sa.Column("open_balance_at_proposal", sa.Numeric(18, 4), nullable=False),
        sa.Column("adjusted_amount", sa.Numeric(18, 4), nullable=False),
        sa.Column("included", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("exclusion_reason", sa.String(length=500), nullable=True),
        _money("dn_amount"),
        _money("credit_amount"),
        _money("cash_amount"),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("version >= 1", name=op.f("ck_payment_run_line_version_positive")),
        sa.CheckConstraint(
            "open_balance_at_proposal >= 0",
            name=op.f("ck_payment_run_line_open_balance_non_negative"),
        ),
        sa.CheckConstraint(
            "adjusted_amount >= 0", name=op.f("ck_payment_run_line_adjusted_amount_non_negative")
        ),
        sa.CheckConstraint(
            "dn_amount >= 0", name=op.f("ck_payment_run_line_dn_amount_non_negative")
        ),
        sa.CheckConstraint(
            "credit_amount >= 0", name=op.f("ck_payment_run_line_credit_amount_non_negative")
        ),
        sa.CheckConstraint(
            "cash_amount >= 0", name=op.f("ck_payment_run_line_cash_amount_non_negative")
        ),
        sa.CheckConstraint(
            "NOT included OR dn_amount + credit_amount + cash_amount = adjusted_amount",
            name=op.f("ck_payment_run_line_splits_consistent"),
        ),
        sa.CheckConstraint(
            "exclusion_reason IS NULL OR length(btrim(exclusion_reason)) BETWEEN 1 AND 500",
            name=op.f("ck_payment_run_line_exclusion_reason_present"),
        ),
        sa.ForeignKeyConstraint(
            ["purchase_invoice_id"],
            ["purchase_invoice.id"],
            name=op.f("fk_payment_run_line_purchase_invoice_id_purchase_invoice"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_row_id"],
            ["payment_run_supplier.id"],
            name=op.f("fk_payment_run_line_supplier_row_id_payment_run_supplier"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_run_line")),
        sa.UniqueConstraint(
            "supplier_row_id",
            "purchase_invoice_id",
            name="uq_payment_run_line_supplier_invoice",
        ),
    )
    op.create_index(
        "ix_payment_run_line_purchase_invoice_id",
        "payment_run_line",
        ["purchase_invoice_id"],
        unique=False,
    )

    # -- payment_run_exception ------------------------------------------------------
    op.create_table(
        "payment_run_exception",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("run_id", sa.UUID(), nullable=False),
        sa.Column("exception_type", sa.String(length=30), nullable=False),
        sa.Column("supplier_id", sa.UUID(), nullable=True),
        sa.Column("purchase_invoice_id", sa.UUID(), nullable=True),
        sa.Column("debit_note_id", sa.UUID(), nullable=True),
        sa.Column("party_credit_id", sa.UUID(), nullable=True),
        _money("amount", nullable=True),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            f"exception_type IN ({_EXCEPTION_TYPES})",
            name=op.f("ck_payment_run_exception_exception_type_allowed"),
        ),
        sa.CheckConstraint(
            "amount IS NULL OR amount >= 0",
            name=op.f("ck_payment_run_exception_amount_non_negative"),
        ),
        sa.CheckConstraint(
            "length(btrim(message)) > 0", name=op.f("ck_payment_run_exception_message_present")
        ),
        sa.ForeignKeyConstraint(
            ["debit_note_id"],
            ["debit_note.id"],
            name=op.f("fk_payment_run_exception_debit_note_id_debit_note"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["party_credit_id"],
            ["party_credit.id"],
            name=op.f("fk_payment_run_exception_party_credit_id_party_credit"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["purchase_invoice_id"],
            ["purchase_invoice.id"],
            name=op.f("fk_payment_run_exception_purchase_invoice_id_purchase_invoice"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["payment_run.id"],
            name=op.f("fk_payment_run_exception_run_id_payment_run"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["supplier.id"],
            name=op.f("fk_payment_run_exception_supplier_id_supplier"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_run_exception")),
    )
    op.create_index(
        "ix_payment_run_exception_run_type",
        "payment_run_exception",
        ["run_id", "exception_type"],
        unique=False,
    )
    op.create_index(
        "ix_payment_run_exception_supplier_id",
        "payment_run_exception",
        ["supplier_id"],
        unique=False,
    )

    # -- payment_run_line_allocation -------------------------------------------------
    op.create_table(
        "payment_run_line_allocation",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("run_line_id", sa.UUID(), nullable=False),
        sa.Column("allocation_id", sa.UUID(), nullable=False),
        sa.Column("source_type", sa.String(length=20), nullable=False),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            f"source_type IN ({_SOURCE_TYPES_NEW})",
            name=op.f("ck_payment_run_line_allocation_source_type_allowed"),
        ),
        sa.ForeignKeyConstraint(
            ["allocation_id"],
            ["payment_allocation.id"],
            name=op.f("fk_payment_run_line_allocation_allocation_id_payment_allocation"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["run_line_id"],
            ["payment_run_line.id"],
            name=op.f("fk_payment_run_line_allocation_run_line_id_payment_run_line"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_run_line_allocation")),
        sa.UniqueConstraint("allocation_id", name="uq_payment_run_line_allocation_allocation_id"),
    )
    op.create_index(
        "ix_payment_run_line_allocation_run_line_id",
        "payment_run_line_allocation",
        ["run_line_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_payment_run_line_allocation_run_line_id", table_name="payment_run_line_allocation"
    )
    op.drop_table("payment_run_line_allocation")
    op.drop_index("ix_payment_run_exception_supplier_id", table_name="payment_run_exception")
    op.drop_index("ix_payment_run_exception_run_type", table_name="payment_run_exception")
    op.drop_table("payment_run_exception")
    op.drop_index("ix_payment_run_line_purchase_invoice_id", table_name="payment_run_line")
    op.drop_table("payment_run_line")
    op.drop_index("ix_payment_run_supplier_resulting_payment_id", table_name="payment_run_supplier")
    op.drop_index("ix_payment_run_supplier_supplier_id", table_name="payment_run_supplier")
    op.drop_table("payment_run_supplier")
    op.drop_index("ix_payment_run_supplier_filter_id", table_name="payment_run")
    op.drop_index("ix_payment_run_bank_account_id_run_date", table_name="payment_run")
    op.drop_index("ix_payment_run_status_run_date", table_name="payment_run")
    op.drop_table("payment_run")

    op.drop_index("uq_payment_allocation_payment_invoice_source", table_name="payment_allocation")
    op.create_index(
        "uq_payment_allocation_payment_invoice_source",
        "payment_allocation",
        ["payment_id", "purchase_invoice_id", "source_type"],
        unique=True,
        postgresql_where=sa.text(_UNIQUE_WHERE),
    )
    op.drop_constraint(
        op.f("ck_payment_allocation_source_consistent"), "payment_allocation", type_="check"
    )
    op.drop_constraint(
        op.f("ck_payment_allocation_source_type_allowed"), "payment_allocation", type_="check"
    )
    op.create_check_constraint(
        op.f("ck_payment_allocation_source_type_allowed"),
        "payment_allocation",
        f"source_type IN ({_SOURCE_TYPES_OLD})",
    )
    op.create_check_constraint(
        op.f("ck_payment_allocation_source_consistent"),
        "payment_allocation",
        _SOURCE_CONSISTENT_OLD,
    )
    op.drop_index("ix_payment_allocation_debit_note_id", table_name="payment_allocation")
    op.drop_constraint(
        op.f("fk_payment_allocation_debit_note_id_debit_note"),
        "payment_allocation",
        type_="foreignkey",
    )
    op.drop_column("payment_allocation", "debit_note_id")
