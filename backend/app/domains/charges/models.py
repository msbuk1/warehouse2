"""Document charge definitions and the shared document-charge mixin (X-28, ADR-0014).

A ``ChargeDefinition`` is master data (unique immutable code, side, basis,
``applies_per``, rate, default VAT code, account role, effective dates) that
is deactivated, never deleted. ``DocumentChargeMixin`` is not a table: the
typed document-charge tables of features 09/10/11/15/16/17 inherit it and
snapshot the definition, the calculated basis quantity and amount, the VAT
code/rate, the resolved account and any override onto their own rows. The
mixin's ``source_charge_id`` is a per-table self-FK generated with
``declared_attr`` so an invoice charge can link back to its source order
charge (X-27).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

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
from sqlalchemy.orm import Mapped, declared_attr, mapped_column, relationship

from app.domains.finance.ledger.models import VatCode
from app.domains.platform.money import Money
from app.models.base import Base, MasterDataMixin, master_data_table_args

CHARGE_SIDES = ("SALES", "PURCHASE")
_SIDE_SQL = ", ".join(f"'{value}'" for value in CHARGE_SIDES)
CHARGE_BASES = ("FLAT", "WEIGHT", "VOLUME")
_BASIS_SQL = ", ".join(f"'{value}'" for value in CHARGE_BASES)
CHARGE_APPLIES_PER = ("ORDER", "SHIPMENT", "RECEIPT")
_APPLIES_PER_SQL = ", ".join(f"'{value}'" for value in CHARGE_APPLIES_PER)
# Account roles a charge definition may carry, per side (X-28). The database
# tuple is the union; the side pairing is enforced by the service (422) and
# by the combination CHECKs below.
CHARGE_ACCOUNT_ROLES_BY_SIDE: dict[str, tuple[str, ...]] = {
    "PURCHASE": ("PURCHASE_EXPENSE", "FREIGHT_IN"),
    "SALES": ("SALES_REVENUE",),
}
CHARGE_ACCOUNT_ROLES = ("PURCHASE_EXPENSE", "FREIGHT_IN", "SALES_REVENUE")
_ACCOUNT_ROLE_SQL = ", ".join(f"'{value}'" for value in CHARGE_ACCOUNT_ROLES)
# Determination transaction type a charge posts under, by side: charge
# accounts resolve at invoice posting, with GENERIC fallbacks below them.
CHARGE_TRANSACTION_TYPE_BY_SIDE: dict[str, str] = {
    "SALES": "SALES_INVOICE",
    "PURCHASE": "PURCHASE_INVOICE",
}
_SIDE_APPLIES_SQL = (
    "(side = 'SALES' AND applies_per IN ('ORDER', 'SHIPMENT')) "
    "OR (side = 'PURCHASE' AND applies_per IN ('ORDER', 'RECEIPT'))"
)
_SIDE_ROLE_SQL = (
    "(side = 'PURCHASE' AND account_role IN ('PURCHASE_EXPENSE', 'FREIGHT_IN')) "
    "OR (side = 'SALES' AND account_role = 'SALES_REVENUE')"
)


class ChargeDefinition(Base, MasterDataMixin):
    """One reusable document-charge definition (X-28, ADR-0014)."""

    __tablename__ = "charge_definition"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    side: Mapped[str] = mapped_column(String(10), nullable=False)
    basis: Mapped[str] = mapped_column(String(10), nullable=False)
    applies_per: Mapped[str] = mapped_column(String(10), nullable=False)
    rate: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT", name="fk_charge_definition_vat_code_id"),
        nullable=True,
    )
    account_role: Mapped[str] = mapped_column(String(30), nullable=False)
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)

    vat_code: Mapped[VatCode | None] = relationship(lazy="joined")

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_charge_definition_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 500",
            name="description_present",
        ),
        CheckConstraint(f"side IN ({_SIDE_SQL})", name="side_allowed"),
        CheckConstraint(f"basis IN ({_BASIS_SQL})", name="basis_allowed"),
        CheckConstraint(f"applies_per IN ({_APPLIES_PER_SQL})", name="applies_per_allowed"),
        CheckConstraint(_SIDE_APPLIES_SQL, name="side_applies_per_consistent"),
        CheckConstraint(f"account_role IN ({_ACCOUNT_ROLE_SQL})", name="account_role_allowed"),
        CheckConstraint(_SIDE_ROLE_SQL, name="side_account_role_consistent"),
        CheckConstraint("rate >= 0", name="rate_non_negative"),
        CheckConstraint(
            "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from",
            name="validity_range_consistent",
        ),
        Index("ix_charge_definition_vat_code_id", "vat_code_id"),
        Index("ix_charge_definition_side", "side"),
        Index("ix_charge_definition_is_active", "is_active"),
    )


class DocumentChargeMixin:
    """Shared columns for typed document-charge rows (X-28, ADR-0014).

    Not a mapped table: each owning document feature declares its concrete
    charge table inheriting this mixin (plus its document FK). Snapshot
    fields copy the definition at entry time so later definition edits never
    rewrite entered documents; ``amount`` is the calculated amount and an
    override (reason, actor, timestamp) locks recalculation until reset.
    ``source_fulfilment_type``/``source_fulfilment_id`` carry the shipment or
    receipt provenance (X-27) as strings, since fulfilment tables are also
    per-feature typed tables.
    """

    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    charge_definition_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("charge_definition.id", ondelete="RESTRICT"),
        nullable=True,
    )
    definition_code: Mapped[str] = mapped_column(String(30), nullable=False)
    definition_name: Mapped[str | None] = mapped_column(String(500), nullable=True)
    side: Mapped[str] = mapped_column(String(10), nullable=False)
    basis: Mapped[str] = mapped_column(String(10), nullable=False)
    applies_per: Mapped[str] = mapped_column(String(10), nullable=False)
    rate: Mapped[Decimal] = mapped_column(Money, nullable=False)
    basis_quantity: Mapped[Decimal] = mapped_column(Money, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Money, nullable=False)
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vat_rate_pct: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    account_role: Mapped[str] = mapped_column(String(30), nullable=False)
    resolved_account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account.id", ondelete="RESTRICT"),
        nullable=True,
    )
    determination_rule_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("account_determination_rule.id", ondelete="RESTRICT"),
        nullable=True,
    )
    override_amount: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    override_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    override_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    override_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    source_fulfilment_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    source_fulfilment_id: Mapped[str | None] = mapped_column(String(64), nullable=True)

    @declared_attr
    def source_charge_id(cls: type[Any]) -> Mapped[uuid.UUID | None]:
        """Per-table self-FK to the source order charge (X-27)."""
        table_name = str(getattr(cls, "__tablename__", "document_charge"))
        return mapped_column(
            PgUUID(as_uuid=True),
            ForeignKey(
                f"{table_name}.id",
                ondelete="RESTRICT",
                name=f"fk_{table_name}_source_charge_id",
            ),
            nullable=True,
        )

    @declared_attr.directive
    def __table_args__(cls: type[Any]) -> tuple[Any, ...]:
        table_name = getattr(cls, "__tablename__", None)
        if not isinstance(table_name, str):
            table_name = "document_charge"
        return document_charge_table_args(table_name=table_name)

    @property
    def is_overridden(self) -> bool:
        """Whether an amount override currently locks recalculation."""
        return self.override_amount is not None

    @property
    def effective_amount(self) -> Decimal:
        """The amount document totals use: override when set, else calculated."""
        return self.override_amount if self.override_amount is not None else self.amount


def document_charge_table_args(table_name: str, *extra: Any) -> tuple[Any, ...]:
    """Shared document-charge constraints for one concrete charge table.

    Concrete tables that declare their own ``__table_args__`` must compose
    this helper (like ``document_table_args``) so the snapshot checks and FK
    indexes survive; passing ``table_name`` keeps constraint names unique
    per table.
    """

    return (
        CheckConstraint("line_number >= 1", name=f"{table_name}_line_number_positive"),
        CheckConstraint(f"side IN ({_SIDE_SQL})", name=f"{table_name}_side_allowed"),
        CheckConstraint(f"basis IN ({_BASIS_SQL})", name=f"{table_name}_basis_allowed"),
        CheckConstraint(
            f"applies_per IN ({_APPLIES_PER_SQL})", name=f"{table_name}_applies_per_allowed"
        ),
        CheckConstraint(_SIDE_APPLIES_SQL, name=f"{table_name}_side_applies_per_consistent"),
        CheckConstraint(
            f"account_role IN ({_ACCOUNT_ROLE_SQL})",
            name=f"{table_name}_account_role_allowed",
        ),
        CheckConstraint(_SIDE_ROLE_SQL, name=f"{table_name}_side_account_role_consistent"),
        CheckConstraint("rate >= 0", name=f"{table_name}_rate_non_negative"),
        CheckConstraint("basis_quantity >= 0", name=f"{table_name}_basis_quantity_non_negative"),
        CheckConstraint("amount >= 0", name=f"{table_name}_amount_non_negative"),
        CheckConstraint(
            "vat_rate_pct IS NULL OR vat_rate_pct >= 0",
            name=f"{table_name}_vat_rate_non_negative",
        ),
        CheckConstraint(
            "override_amount IS NULL OR override_amount >= 0",
            name=f"{table_name}_override_amount_non_negative",
        ),
        CheckConstraint(
            "(override_amount IS NULL AND override_reason IS NULL "
            "AND override_by IS NULL AND override_at IS NULL) "
            "OR (override_amount IS NOT NULL "
            "AND length(btrim(override_reason)) BETWEEN 1 AND 255 "
            "AND length(btrim(override_by)) > 0 AND override_at IS NOT NULL)",
            name=f"{table_name}_override_consistent",
        ),
        CheckConstraint(
            "length(btrim(definition_code)) BETWEEN 1 AND 30",
            name=f"{table_name}_definition_code_present",
        ),
        CheckConstraint(
            "definition_name IS NULL OR length(btrim(definition_name)) BETWEEN 1 AND 500",
            name=f"{table_name}_definition_name_present",
        ),
        CheckConstraint(
            "(source_fulfilment_type IS NULL AND source_fulfilment_id IS NULL) "
            "OR (length(btrim(source_fulfilment_type)) BETWEEN 1 AND 20 "
            "AND length(btrim(source_fulfilment_id)) BETWEEN 1 AND 64)",
            name=f"{table_name}_source_fulfilment_consistent",
        ),
        Index(f"ix_{table_name}_charge_definition_id", "charge_definition_id"),
        Index(f"ix_{table_name}_vat_code_id", "vat_code_id"),
        Index(f"ix_{table_name}_resolved_account_id", "resolved_account_id"),
        Index(f"ix_{table_name}_determination_rule_id", "determination_rule_id"),
        Index(f"ix_{table_name}_source_charge_id", "source_charge_id"),
        *extra,
    )


__all__ = [
    "CHARGE_ACCOUNT_ROLES",
    "CHARGE_ACCOUNT_ROLES_BY_SIDE",
    "CHARGE_APPLIES_PER",
    "CHARGE_BASES",
    "CHARGE_SIDES",
    "CHARGE_TRANSACTION_TYPE_BY_SIDE",
    "ChargeDefinition",
    "DocumentChargeMixin",
    "document_charge_table_args",
]
