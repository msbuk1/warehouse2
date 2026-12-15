"""Company bank account and reconciliation tables (feature 13, R2R-30/35/36/37).

``BankAccount`` is the company-owned bank account a payment/receipt settles
through: its GL account is the cash-at-bank account the payment journal
posts to (R2R-30), so one GL account backs at most one bank account.
Account number and sort code are stored only as field-cipher tokens
(``enc:v1:...``), mirroring partner bank details (X-16); the database
checks refuse plaintext. This is distinct from a party's own
``supplier_bank_details``/``customer_bank_details`` rows — a party's
``default_bank_account_id`` on ``supplier``/``customer`` names its default
company bank account for payments, nothing more.

``BankTransaction`` rows are imported statement lines (chunk 2 owns the
import service): the amount is signed (+ received / - paid) and the
dedupe indexes freeze R2R-35 — one unique expression index on
(bank_account_id, transaction_date, amount, coalesce(reference, ''),
coalesce(external_id, '')) plus a partial unique index on
(bank_account_id, external_id) where external_id is present. Import
provenance lives on the row (import file name, imported_by/at); there is
deliberately no ``bank_statement_import`` header table in this chunk.

``Reconciliation`` is one bank account's statement position as at a date
(unique per account+date); ``ReconciliationMatch`` links a bank
transaction to a journal line. Chunk 2 defines unmatch as DELETE + audit,
so every row in ``reconciliation_match`` is live: a partial unique index
on ``bank_transaction_id`` (unconditional — CHARGE and EXCLUDED rows also
occupy their bank transaction's slot) and a partial unique index on
``journal_line_id`` WHERE journal_line_id IS NOT NULL pin "a matched
line cannot be matched twice" (R2R-36). Reconciled state is derived from
finalised match rows; ``journal_line`` gains no reconciled columns.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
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
from sqlalchemy.orm import Mapped, mapped_column

from app.domains.platform.money import ZERO, Money
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

RECONCILIATION_STATUSES = ("OPEN", "FINALISED")
_reconciliation_status_sql = ", ".join(f"'{value}'" for value in RECONCILIATION_STATUSES)

MATCH_TYPES = ("EXACT", "FUZZY", "MANUAL", "CHARGE", "EXCLUDED")
_match_type_sql = ", ".join(f"'{value}'" for value in MATCH_TYPES)


class BankAccount(Base, MasterDataMixin):
    """One company bank account linked to its cash-at-bank GL account (R2R-30)."""

    __tablename__ = "bank_account"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    gl_account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=False,
    )
    account_number: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    currency_code: Mapped[str] = mapped_column(
        String(3), nullable=False, default="GBP", server_default=text("'GBP'")
    )
    opening_balance: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    opening_balance_date: Mapped[date | None] = mapped_column(Date, nullable=True)

    __table_args__ = master_data_table_args(
        UniqueConstraint("gl_account_id", name="uq_bank_account_gl_account_id"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(
            "account_number IS NULL OR account_number LIKE 'enc:v1:%'",
            name="account_number_encrypted",
        ),
        CheckConstraint(
            "sort_code IS NULL OR sort_code LIKE 'enc:v1:%'", name="sort_code_encrypted"
        ),
        CheckConstraint("currency_code = 'GBP'", name="currency_gbp_only"),
        CheckConstraint(
            "opening_balance_date IS NOT NULL OR opening_balance = 0",
            name="opening_balance_date_consistent",
        ),
        Index("ix_bank_account_gl_account_id", "gl_account_id"),
    )


class BankTransaction(Base, TimestampMixin):
    """One imported statement line on a bank account (R2R-35)."""

    __tablename__ = "bank_transaction"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    bank_account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_account.id", ondelete="RESTRICT"),
        nullable=False,
    )
    transaction_date: Mapped[date] = mapped_column(Date, nullable=False)
    # Signed: positive is money received, negative is money paid out.
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    external_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    statement_balance: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    description: Mapped[str | None] = mapped_column(String(500), nullable=True)
    import_file_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    imported_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    imported_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = (
        CheckConstraint("amount <> 0", name="amount_non_zero"),
        CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100",
            name="reference_present",
        ),
        CheckConstraint(
            "external_id IS NULL OR length(btrim(external_id)) BETWEEN 1 AND 100",
            name="external_id_present",
        ),
        CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500",
            name="description_present",
        ),
        CheckConstraint(
            "import_file_name IS NULL OR length(btrim(import_file_name)) BETWEEN 1 AND 255",
            name="import_file_name_present",
        ),
        CheckConstraint(
            "(imported_by IS NULL AND imported_at IS NULL) "
            "OR (length(btrim(imported_by)) > 0 AND imported_at IS NOT NULL)",
            name="import_provenance_consistent",
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_bank_transaction_bank_account_id", "bank_account_id"),
        Index("ix_bank_transaction_transaction_date", "transaction_date"),
        # R2R-35 dedupe: account + date + amount + reference (or stable bank
        # ID), nulls coalesced so a re-imported line collides exactly once.
        Index(
            "ux_bank_transaction_dedupe",
            "bank_account_id",
            "transaction_date",
            "amount",
            text("coalesce(reference, '')"),
            text("coalesce(external_id, '')"),
            unique=True,
        ),
        Index(
            "ux_bank_transaction_bank_account_external_id",
            "bank_account_id",
            "external_id",
            unique=True,
            postgresql_where=text("external_id IS NOT NULL AND external_id <> ''"),
        ),
    )


class Reconciliation(Base, TimestampMixin):
    """One bank account's reconciliation position as at a date (R2R-36)."""

    __tablename__ = "reconciliation"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    bank_account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_account.id", ondelete="RESTRICT"),
        nullable=False,
    )
    as_at_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="OPEN", server_default=text("'OPEN'")
    )
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    opening_balance: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    closing_balance: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    statement_closing_balance: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    difference: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    finalised_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finalised_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = (
        UniqueConstraint(
            "bank_account_id", "as_at_date", name="uq_reconciliation_bank_account_as_at"
        ),
        CheckConstraint(f"status IN ({_reconciliation_status_sql})", name="status_allowed"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint(
            "(finalised_by IS NULL AND finalised_at IS NULL) "
            "OR (length(btrim(finalised_by)) > 0 AND finalised_at IS NOT NULL)",
            name="finalised_consistent",
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_reconciliation_bank_account_id", "bank_account_id"),
        Index("ix_reconciliation_as_at_date", "as_at_date"),
        Index("ix_reconciliation_status", "status"),
    )


class ReconciliationMatch(Base, TimestampMixin):
    """One live match of a bank transaction to a journal line (R2R-36/37).

    Unmatch is DELETE + audit (chunk 2), so every row here is live and the
    partial uniques below are unconditional on the bank-transaction side:
    CHARGE and EXCLUDED rows occupy their bank transaction's slot too.
    """

    __tablename__ = "reconciliation_match"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    reconciliation_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("reconciliation.id", ondelete="RESTRICT"),
        nullable=False,
    )
    bank_transaction_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("bank_transaction.id", ondelete="RESTRICT"),
        nullable=False,
    )
    journal_line_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("journal_line.id", ondelete="RESTRICT"),
        nullable=True,
    )
    match_type: Mapped[str] = mapped_column(String(20), nullable=False)
    reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    amount_diff: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    date_diff: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_by: Mapped[str] = mapped_column(String(100), nullable=False)
    updated_by: Mapped[str] = mapped_column(String(100), nullable=False)

    __table_args__ = (
        CheckConstraint(f"match_type IN ({_match_type_sql})", name="match_type_allowed"),
        CheckConstraint(
            "match_type <> 'EXCLUDED' "
            "OR (reason IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 500)",
            name="excluded_reason_required",
        ),
        CheckConstraint(
            "reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500",
            name="reason_present",
        ),
        CheckConstraint("length(btrim(created_by)) > 0", name="created_by_present"),
        CheckConstraint("length(btrim(updated_by)) > 0", name="updated_by_present"),
        Index("ix_reconciliation_match_reconciliation_id", "reconciliation_id"),
        Index("ix_reconciliation_match_match_type", "match_type"),
        # A bank transaction is matched at most once across all
        # reconciliations (all rows are live; see the class docstring).
        Index(
            "uq_reconciliation_match_bank_transaction_id",
            "bank_transaction_id",
            unique=True,
        ),
        Index(
            "uq_reconciliation_match_journal_line_id",
            "journal_line_id",
            unique=True,
            postgresql_where=text("journal_line_id IS NOT NULL"),
        ),
    )


__all__ = [
    "MATCH_TYPES",
    "RECONCILIATION_STATUSES",
    "BankAccount",
    "BankTransaction",
    "Reconciliation",
    "ReconciliationMatch",
]
