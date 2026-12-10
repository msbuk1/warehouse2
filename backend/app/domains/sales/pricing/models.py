"""Customer pricing master data (O2C-07..15, ADR-0026).

A ``PriceList`` is a named price book with validity and quantity-break
lines; a customer group carries exactly one default list in v1
(``customer_group.default_price_list_id``, ADR-0026) and an order header
may override it per order. ``CustomerPrice`` rows are negotiated
customer/product prices with quantity breaks and validity; a customer
price beats any price list (O2C-08). ``Discount`` rows are
product/type/category percentage discounts with validity and no stacking
(O2C-13). All four tables are master data: deactivated, never deleted
once referenced, versioned for ETags (X-20). Quantity breaks are unique
per (list, product, min_qty) / (customer, product, min_qty) because two
lines at the same break for the same product would be ambiguous.
Dates are interpreted against the document date, not today (O2C-10,
X-21); null bounds are unbounded.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.catalog.models import Product, ProductCategory, ProductType
from app.domains.partners.models import Customer
from app.domains.platform.money import Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, MasterDataMixin, master_data_table_args

DISCOUNT_SCOPE_TYPES = ("PRODUCT", "TYPE", "CATEGORY")
_SCOPE_SQL = ", ".join(f"'{value}'" for value in DISCOUNT_SCOPE_TYPES)
_VALIDITY_SQL = "valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from"
_SCOPE_CONSISTENT_SQL = (
    "(scope_type = 'PRODUCT' AND product_id IS NOT NULL "
    "AND product_type_id IS NULL AND category_id IS NULL) "
    "OR (scope_type = 'TYPE' AND product_type_id IS NOT NULL "
    "AND product_id IS NULL AND category_id IS NULL) "
    "OR (scope_type = 'CATEGORY' AND category_id IS NOT NULL "
    "AND product_id IS NULL AND product_type_id IS NULL)"
)


class PriceList(Base, MasterDataMixin):
    """A named price book (O2C-07 step 3/4, ADR-0026)."""

    __tablename__ = "price_list"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)

    lines: Mapped[list[PriceListLine]] = relationship(
        back_populates="price_list",
        cascade="all, delete-orphan",
        order_by="PriceListLine.line_number",
    )

    __table_args__ = master_data_table_args(
        UniqueConstraint("name", name="uq_price_list_name"),
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint(_VALIDITY_SQL, name="validity_range_consistent"),
    )


class PriceListLine(Base, MasterDataMixin):
    """One quantity-break line of a price list (O2C-09)."""

    __tablename__ = "price_list_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    price_list_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("price_list.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    min_qty: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Money, nullable=False)
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)

    price_list: Mapped[PriceList] = relationship(back_populates="lines")
    product: Mapped[Product] = relationship(lazy="joined")

    @property
    def product_code(self) -> str | None:
        """Product SKU for API responses, when the product is loaded."""
        return self.product.sku if self.product is not None else None

    @property
    def product_name(self) -> str | None:
        """Product description for API responses, when loaded."""
        return self.product.description if self.product is not None else None

    __table_args__ = master_data_table_args(
        UniqueConstraint("price_list_id", "product_id", "min_qty", name="uq_price_list_line_break"),
        CheckConstraint("line_number >= 1", name="line_number_positive"),
        CheckConstraint("min_qty > 0", name="min_qty_positive"),
        CheckConstraint("unit_price >= 0", name="unit_price_non_negative"),
        CheckConstraint(_VALIDITY_SQL, name="validity_range_consistent"),
        Index("ix_price_list_line_price_list_id", "price_list_id"),
        Index("ix_price_list_line_product_id", "product_id"),
    )


class CustomerPrice(Base, MasterDataMixin):
    """A negotiated customer/product price with quantity breaks (O2C-08)."""

    __tablename__ = "customer_price"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    min_qty: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Money, nullable=False)
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)

    customer: Mapped[Customer] = relationship(lazy="joined")
    product: Mapped[Product] = relationship(lazy="joined")

    @property
    def customer_code(self) -> str | None:
        """Customer code for API responses, when the customer is loaded."""
        return self.customer.code if self.customer is not None else None

    @property
    def customer_name(self) -> str | None:
        """Customer name for API responses, when the customer is loaded."""
        return self.customer.name if self.customer is not None else None

    @property
    def product_code(self) -> str | None:
        """Product SKU for API responses, when the product is loaded."""
        return self.product.sku if self.product is not None else None

    @property
    def product_name(self) -> str | None:
        """Product description for API responses, when the product is loaded."""
        return self.product.description if self.product is not None else None

    __table_args__ = master_data_table_args(
        UniqueConstraint("customer_id", "product_id", "min_qty", name="uq_customer_price_break"),
        CheckConstraint("min_qty > 0", name="min_qty_positive"),
        CheckConstraint("unit_price >= 0", name="unit_price_non_negative"),
        CheckConstraint(_VALIDITY_SQL, name="validity_range_consistent"),
        Index("ix_customer_price_customer_id", "customer_id"),
        Index("ix_customer_price_product_id", "product_id"),
    )


class Discount(Base, MasterDataMixin):
    """A product/type/category percentage discount (O2C-13).

    Exactly one target column is set, matching ``scope_type``; the CHECK
    keeps the three columns and the scope in step. Multiple discounts may
    match a product; resolution applies the highest percentage only.
    """

    __tablename__ = "discount"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    scope_type: Mapped[str] = mapped_column(String(10), nullable=False)
    product_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=True,
    )
    product_type_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product_type.id", ondelete="RESTRICT"),
        nullable=True,
    )
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product_category.id", ondelete="RESTRICT"),
        nullable=True,
    )
    discount_pct: Mapped[Decimal] = mapped_column(Money, nullable=False)
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)

    product: Mapped[Product | None] = relationship(lazy="joined")
    product_type: Mapped[ProductType | None] = relationship(lazy="joined")
    category: Mapped[ProductCategory | None] = relationship(lazy="joined")

    @property
    def product_code(self) -> str | None:
        """Product SKU for API responses, when the product is loaded."""
        return self.product.sku if self.product is not None else None

    @property
    def product_name(self) -> str | None:
        """Product description for API responses, when the product is loaded."""
        return self.product.description if self.product is not None else None

    @property
    def product_type_name(self) -> str | None:
        """Product type name for API responses, when the type is loaded."""
        return self.product_type.name if self.product_type is not None else None

    @property
    def category_name(self) -> str | None:
        """Category name for API responses, when the category is loaded."""
        return self.category.name if self.category is not None else None

    __table_args__ = master_data_table_args(
        CheckConstraint(f"scope_type IN ({_SCOPE_SQL})", name="scope_type_allowed"),
        CheckConstraint(_SCOPE_CONSISTENT_SQL, name="scope_target_consistent"),
        CheckConstraint("discount_pct >= 0 AND discount_pct <= 100", name="discount_pct_range"),
        CheckConstraint(_VALIDITY_SQL, name="validity_range_consistent"),
        Index("ix_discount_product_id", "product_id"),
        Index("ix_discount_product_type_id", "product_type_id"),
        Index("ix_discount_category_id", "category_id"),
        Index("ix_discount_scope_type", "scope_type"),
    )


__all__ = [
    "DISCOUNT_SCOPE_TYPES",
    "CustomerPrice",
    "Discount",
    "PriceList",
    "PriceListLine",
]
