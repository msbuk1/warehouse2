"""Product and unit-of-measure master data (X-04, X-20, P2I-35).

Codes are unique and immutable once another aggregate uses them. Records are
deactivated, never hard-deleted, and every edit increments ``version`` so the
API can enforce ``If-Match``. Quantities and prices use the shared exact decimal
types; product net weight and gross weight are kilograms, unit volume is cubic
metres per stocking UoM, and all three are stored to three decimal places
(P2I-35). Product categories and types are masters, so a product always points
at an active record rather than carrying free text.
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
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.platform.money import Money
from app.domains.platform.quantity import Measurement, Quantity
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


class ProductCategory(Base, MasterDataMixin):
    """A product category; the legacy category prefix becomes the code."""

    __tablename__ = "product_category"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(10), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(String(200), nullable=True)

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_product_category_code"),
        UniqueConstraint("name", name="uq_product_category_name"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 10", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
        CheckConstraint(
            "description IS NULL OR length(btrim(description)) BETWEEN 1 AND 200",
            name="description_present",
        ),
    )


class ProductType(Base, MasterDataMixin):
    """A product type and whether it requires refrigeration."""

    __tablename__ = "product_type"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    code: Mapped[str] = mapped_column(String(20), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    requires_refrigeration: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("code", name="uq_product_type_code"),
        UniqueConstraint("name", name="uq_product_type_name"),
        CheckConstraint("length(btrim(code)) BETWEEN 1 AND 20", name="code_present"),
        CheckConstraint("code = upper(code)", name="code_uppercase"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="name_present"),
    )


class Product(Base, MasterDataMixin):
    """A stocked product, its category, type, base UoM and prices."""

    __tablename__ = "product"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sku: Mapped[str] = mapped_column(String(40), nullable=False)
    description: Mapped[str] = mapped_column(String(200), nullable=False)
    category_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product_category.id", ondelete="RESTRICT"),
        nullable=False,
    )
    type_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product_type.id", ondelete="RESTRICT"),
        nullable=False,
    )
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
    net_weight_kg: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    gross_weight_kg: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    unit_volume_m3: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=Decimal("0"), server_default=text("0")
    )
    lot_tracked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    lot_policy: Mapped[str | None] = mapped_column(String(10), nullable=True)
    serial_tracked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    category: Mapped[ProductCategory] = relationship(lazy="joined")
    product_type: Mapped[ProductType] = relationship(lazy="joined")

    __table_args__ = master_data_table_args(
        UniqueConstraint("sku", name="uq_product_sku"),
        CheckConstraint("length(btrim(sku)) BETWEEN 1 AND 40", name="sku_present"),
        CheckConstraint("length(btrim(description)) BETWEEN 1 AND 200", name="description_present"),
        CheckConstraint("retail_price >= 0", name="retail_price_non_negative"),
        CheckConstraint("wac >= 0", name="wac_non_negative"),
        CheckConstraint("lead_time_days > 0", name="lead_time_positive"),
        CheckConstraint("net_weight_kg >= 0", name="net_weight_non_negative"),
        CheckConstraint("gross_weight_kg >= 0", name="gross_weight_non_negative"),
        CheckConstraint("gross_weight_kg >= net_weight_kg", name="gross_weight_at_least_net"),
        CheckConstraint("unit_volume_m3 >= 0", name="volume_non_negative"),
        CheckConstraint("NOT (lot_tracked AND serial_tracked)", name="tracking_exclusive"),
        CheckConstraint(
            "(lot_tracked AND lot_policy IN ('FEFO', 'FIFO')) OR "
            "(NOT lot_tracked AND lot_policy IS NULL)",
            name="lot_policy_consistent",
        ),
        Index("ix_product_category_id", "category_id"),
        Index("ix_product_type_id", "type_id"),
        Index("ix_product_uom_id", "uom_id"),
    )

    @property
    def category_code(self) -> str:
        """Return the category code for API responses."""

        return self.category.code

    @property
    def category_name(self) -> str:
        """Return the category name for API responses."""

        return self.category.name

    @property
    def type_code(self) -> str:
        """Return the product type code for API responses."""

        return self.product_type.code

    @property
    def type_name(self) -> str:
        """Return the product type name for API responses."""

        return self.product_type.name
