"""Product and unit-of-measure master data (X-04, X-20, P2I-35).

Codes are unique and immutable once another aggregate uses them. Records are
deactivated, never hard-deleted, and every edit increments ``version`` so the
API can enforce ``If-Match``. Quantities and prices use the shared exact decimal
types; unit weight is kilograms and unit volume is cubic metres per stocking
UoM (P2I-35).
"""

from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.domains.platform.money import Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, MasterDataMixin, master_data_table_args


class Uom(Base, MasterDataMixin):
    """A unit of measure and its exact quantity precision (X-04)."""

    __tablename__ = "uom"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(20), nullable=False)
    description: Mapped[str] = mapped_column(String(200), nullable=False)
    precision: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    base_uom_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=True,
    )
    conversion_factor: Mapped[Decimal | None] = mapped_column(Quantity, nullable=True)

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_uom_code"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(description)) BETWEEN 1 AND 200", name="description_present"),
        CheckConstraint("precision BETWEEN 0 AND 4", name="precision_range"),
        CheckConstraint(
            "(base_uom_id IS NULL AND conversion_factor IS NULL) OR "
            "(base_uom_id IS NOT NULL AND conversion_factor > 0)",
            name="conversion_consistent",
        ),
        Index("ix_uom_base_uom_id", "base_uom_id"),
    )


class Product(Base, MasterDataMixin):
    """A stocked product, its base UoM, prices and tracking policy."""

    __tablename__ = "product"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sku: Mapped[str] = mapped_column(String(40), nullable=False)
    description: Mapped[str] = mapped_column(String(200), nullable=False)
    category: Mapped[str | None] = mapped_column(String(50), nullable=True)
    uom_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    retail_price: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    wac: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    lead_time_days: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    unit_weight_kg: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    unit_volume_m3: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    lot_tracked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    lot_policy: Mapped[str | None] = mapped_column(String(10), nullable=True)
    serial_tracked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("sku", name="uq_product_sku"),
        CheckConstraint("length(btrim(sku)) BETWEEN 1 AND 40", name="sku_present"),
        CheckConstraint("length(btrim(description)) BETWEEN 1 AND 200", name="description_present"),
        CheckConstraint(
            "category IS NULL OR length(btrim(category)) BETWEEN 1 AND 50",
            name="category_present",
        ),
        CheckConstraint("retail_price >= 0", name="retail_price_non_negative"),
        CheckConstraint("wac >= 0", name="wac_non_negative"),
        CheckConstraint("lead_time_days > 0", name="lead_time_positive"),
        CheckConstraint("unit_weight_kg >= 0", name="weight_non_negative"),
        CheckConstraint("unit_volume_m3 >= 0", name="volume_non_negative"),
        CheckConstraint("NOT (lot_tracked AND serial_tracked)", name="tracking_exclusive"),
        CheckConstraint(
            "(lot_tracked AND lot_policy IN ('FEFO', 'FIFO')) OR "
            "(NOT lot_tracked AND lot_policy IS NULL)",
            name="lot_policy_consistent",
        ),
        Index("ix_product_uom_id", "uom_id"),
        Index("ix_product_category", "category"),
    )
