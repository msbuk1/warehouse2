"""Fulfilment method settings objects (feature 47 slice 1).

A Fulfilment Method is master data (code, name, active flag) holding the
routing choices a sales order inherits: allocation mode, ship complete,
non-stock invoicing, invoice timing, a despatch method reference and an
optional default warehouse. Orders snapshot these settings at entry so later
edits never re-route orders already in flight (FFM-01).

``DespatchMethod`` is the minimal reference target for the despatch method
field (feature 47 slice 5 owns its maintenance and wiring).
"""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Index, String, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, MasterDataMixin, master_data_table_args

ALLOCATION_MODES = ("AUTOMATIC", "MANUAL")
NON_STOCK_INVOICING_MODES = ("STRAIGHT_TO_INVOICE", "WITH_GOODS")
INVOICE_TIMINGS = ("ON_DESPATCH", "ON_ACKNOWLEDGEMENT")

STANDARD_FULFILMENT_METHOD_ID = uuid.UUID("119a358a-dbce-5b64-9c19-3a8b3805a239")
SERVICE_FULFILMENT_METHOD_ID = uuid.UUID("204705db-a640-5a94-b676-eadea7cb45a1")
MANUAL_FULFILMENT_METHOD_ID = uuid.UUID("ca1cba46-98f5-50c6-a2e6-22b14fcd08b7")

_allocation_sql = ", ".join(f"'{value}'" for value in ALLOCATION_MODES)
_invoicing_sql = ", ".join(f"'{value}'" for value in NON_STOCK_INVOICING_MODES)
_timing_sql = ", ".join(f"'{value}'" for value in INVOICE_TIMINGS)


class DespatchMethod(Base, MasterDataMixin):
    """Minimal despatch/carrier method reference (feature 47 slice 5)."""

    __tablename__ = "despatch_method"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_despatch_method_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
    )


class FulfilmentMethod(Base, MasterDataMixin):
    """A named set of sales-order routing settings (feature 47)."""

    __tablename__ = "fulfilment_method"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(30), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    allocation_mode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="AUTOMATIC", server_default=text("'AUTOMATIC'")
    )
    ship_complete: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    non_stock_invoicing: Mapped[str] = mapped_column(
        String(30), nullable=False, default="WITH_GOODS", server_default=text("'WITH_GOODS'")
    )
    invoice_timing: Mapped[str] = mapped_column(
        String(30), nullable=False, default="ON_DESPATCH", server_default=text("'ON_DESPATCH'")
    )
    despatch_method_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("despatch_method.id", ondelete="RESTRICT"),
        nullable=True,
    )
    default_warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_fulfilment_method_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 30", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint(f"allocation_mode IN ({_allocation_sql})", name="allocation_mode_allowed"),
        CheckConstraint(
            f"non_stock_invoicing IN ({_invoicing_sql})", name="non_stock_invoicing_allowed"
        ),
        CheckConstraint(f"invoice_timing IN ({_timing_sql})", name="invoice_timing_allowed"),
        Index("ix_fulfilment_method_despatch_method_id", "despatch_method_id"),
        Index("ix_fulfilment_method_default_warehouse_id", "default_warehouse_id"),
    )

    def settings_snapshot(self) -> dict[str, object]:
        """Return the routing settings an order freezes at entry (FFM-01)."""

        return {
            "fulfilment_allocation_mode": self.allocation_mode,
            "fulfilment_ship_complete": self.ship_complete,
            "fulfilment_non_stock_invoicing": self.non_stock_invoicing,
            "fulfilment_invoice_timing": self.invoice_timing,
            "fulfilment_despatch_method_id": self.despatch_method_id,
            "fulfilment_default_warehouse_id": self.default_warehouse_id,
        }


__all__ = [
    "ALLOCATION_MODES",
    "INVOICE_TIMINGS",
    "MANUAL_FULFILMENT_METHOD_ID",
    "NON_STOCK_INVOICING_MODES",
    "SERVICE_FULFILMENT_METHOD_ID",
    "STANDARD_FULFILMENT_METHOD_ID",
    "DespatchMethod",
    "FulfilmentMethod",
]
