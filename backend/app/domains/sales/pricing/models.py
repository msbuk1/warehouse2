"""Customer pricing master data (O2C-07..15, ADR-0026, feature 31).

Price lists and customer-specific prices are one hierarchy:

``PriceList`` (``customer_id`` optional, unique per customer when set; general
lists unique by name) -> ``PriceListRange`` (effective date range, non-
overlapping within a list) -> ``PriceListProduct`` (product plus the base
unit price for quantity 1) -> ``PriceListBreak`` (optional ``min_qty > 1``
quantity breaks).

A general price list has ``customer_id = NULL`` and may be selected as a
customer group default or an order-header override. A customer-specific
structure has ``customer_id`` set, is unique per customer and is never
selectable on an order header or group default; resolution consults it before
any general list (O2C-08). Dates live only on the range and are interpreted
against the document date (O2C-10, X-21); null bounds are unbounded.
``Discount`` rows are product/type/category percentage discounts with validity
and no stacking (O2C-13). All tables are master data: deactivated, never
deleted once referenced, versioned for ETags (X-20).
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.catalog.models import Product, ProductCategory, ProductType
from app.domains.partners.models import Customer
from app.domains.platform.money import Money
from app.domains.platform.quantity import Quantity
from app.models.base import Base, MasterDataMixin, TimestampMixin, master_data_table_args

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
    """A general price book or a customer's price structure (O2C-07/08).

    ``customer_id`` NULL marks a general list (unique by name); a non-null
    value marks the one customer-specific structure for that customer.
    """

    __tablename__ = "price_list"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=True,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # Feature 32 slice 3 (FX-10, ADR-0048 D8, 32B D-P1): one currency per
    # list, and whether stored prices are gross (tax-inclusive) or net.
    currency_code: Mapped[str] = mapped_column(
        String(3),
        ForeignKey("currency.code", ondelete="RESTRICT"),
        nullable=False,
        default="GBP",
        server_default=text("'GBP'"),
    )
    prices_include_tax: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    customer: Mapped[Customer | None] = relationship(lazy="joined")
    ranges: Mapped[list[PriceListRange]] = relationship(
        back_populates="price_list",
        cascade="all, delete-orphan",
        order_by="PriceListRange.valid_from, PriceListRange.valid_to, PriceListRange.created_at",
    )

    @property
    def customer_code(self) -> str | None:
        """Customer code for API responses, when the customer is loaded."""
        return self.customer.code if self.customer is not None else None

    @property
    def customer_name(self) -> str | None:
        """Customer name for API responses, when the customer is loaded."""
        return self.customer.name if self.customer is not None else None

    __table_args__ = master_data_table_args(
        CheckConstraint("length(btrim(name)) BETWEEN 1 AND 200", name="name_present"),
        CheckConstraint("currency_code ~ '^[A-Z]{3}$'", name="currency_code_format"),
        Index("ix_price_list_customer_id", "customer_id"),
        # FK column lookup for the reprice-from-base source search (32B 4.3).
        Index("ix_price_list_currency_code", "currency_code"),
        Index(
            "uq_price_list_general_name",
            "name",
            unique=True,
            postgresql_where=text("customer_id IS NULL"),
        ),
        Index(
            "uq_price_list_customer",
            "customer_id",
            unique=True,
            postgresql_where=text("customer_id IS NOT NULL"),
        ),
    )


class PriceListRange(Base, TimestampMixin):
    """One effective date range of a price list (O2C-10)."""

    __tablename__ = "price_list_range"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    price_list_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("price_list.id", ondelete="CASCADE"),
        nullable=False,
    )
    valid_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    valid_to: Mapped[date | None] = mapped_column(Date, nullable=True)

    price_list: Mapped[PriceList] = relationship(back_populates="ranges")
    products: Mapped[list[PriceListProduct]] = relationship(
        back_populates="range",
        cascade="all, delete-orphan",
        order_by="PriceListProduct.product_id, PriceListProduct.id",
    )

    @property
    def product_count(self) -> int:
        """Number of products in this range (summary for grid headers)."""
        return len(self.products)

    @property
    def break_count(self) -> int:
        """Number of quantity breaks across this range's products."""
        return sum(len(product.breaks) for product in self.products)

    __table_args__ = (
        CheckConstraint(_VALIDITY_SQL, name="validity_range_consistent"),
        Index("ix_price_list_range_price_list_id", "price_list_id"),
    )


class PriceListProduct(Base, TimestampMixin):
    """One product in a range with its base unit price for quantity 1 (O2C-09)."""

    __tablename__ = "price_list_product"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    range_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("price_list_range.id", ondelete="CASCADE"),
        nullable=False,
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    unit_price: Mapped[Decimal] = mapped_column(Money, nullable=False)

    range: Mapped[PriceListRange] = relationship(back_populates="products")
    product: Mapped[Product] = relationship(lazy="joined")
    breaks: Mapped[list[PriceListBreak]] = relationship(
        back_populates="price_list_product",
        cascade="all, delete-orphan",
        order_by="PriceListBreak.min_qty",
    )

    @property
    def product_code(self) -> str | None:
        """Product SKU for API responses, when the product is loaded."""
        return self.product.sku if self.product is not None else None

    @property
    def product_name(self) -> str | None:
        """Product description for API responses, when loaded."""
        return self.product.description if self.product is not None else None

    @property
    def product_rrp(self) -> Decimal | None:
        """Current product retail price (RRP) for API helpers."""
        return self.product.retail_price if self.product is not None else None

    __table_args__ = (
        UniqueConstraint("range_id", "product_id", name="uq_price_list_product_range_product"),
        CheckConstraint("unit_price >= 0", name="unit_price_non_negative"),
        Index("ix_price_list_product_range_id", "range_id"),
        Index("ix_price_list_product_product_id", "product_id"),
    )


class PriceListBreak(Base, TimestampMixin):
    """An optional quantity break (``min_qty > 1``) for a product price (O2C-09)."""

    __tablename__ = "price_list_break"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    price_list_product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("price_list_product.id", ondelete="CASCADE"),
        nullable=False,
    )
    min_qty: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Money, nullable=False)

    price_list_product: Mapped[PriceListProduct] = relationship(back_populates="breaks")

    __table_args__ = (
        UniqueConstraint(
            "price_list_product_id", "min_qty", name="uq_price_list_break_product_min_qty"
        ),
        CheckConstraint("min_qty > 1", name="min_qty_above_one"),
        CheckConstraint("unit_price >= 0", name="unit_price_non_negative"),
        Index("ix_price_list_break_price_list_product_id", "price_list_product_id"),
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
    "Discount",
    "PriceList",
    "PriceListBreak",
    "PriceListProduct",
    "PriceListRange",
]
