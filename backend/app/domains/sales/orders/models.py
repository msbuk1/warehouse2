"""Sales order tables (O2C-01..06, O2C-16, O2C-17, O2C-24, O2C-38, X-25, X-28; feature 15).

``SalesOrder`` uses the shared ``DocumentMixin`` (unique
``(document_type, document_number)``, integer status, version/ETag, GBP
currency, login-string audit fields) with the shared order statuses
``10 Planned, 20 Entered, 30 Acknowledged, 40 Allocated, 50 Packing
(reserved), 60 Shipped, 70 Invoiced, 90 Closed, 99 Cancelled`` (X-25,
O2C-28). A 10 Planned order may be incomplete (nullable customer/warehouse,
no required date, zero lines) as editable work-in-progress, mirroring the
purchase-order model (feature 09); ``enter`` applies full validation.
``20 Entered`` is the strict editable state (X-08); ``30 Acknowledged`` stays
editable only under the fulfilled/allocated-inquantity guard (O2C-23) and
locks from ``40`` onward in this slice's transitions (features 16/17 own
40/60/70; the codes and the line counters they move already exist here).

Lines snapshot SKU, description, type, entered (sales) UoM, stock UoM, the
sales-UoM conversion (O2C-38), weight/volume, warehouse, unit price,
discount, price source, VAT code/rate and the rounded money amounts at entry
(O2C-05, X-06). Each line also carries its own fulfilment state
(``unfulfilled``/``allocated``/``shipped``/``service-completed``/
``invoiced``) and the allocated/fulfilled/invoiced/closed counters features
16/17 maintain through ``SalesOrderService``; non-stock (SERVICE/CHARGE)
lines skip allocation and shipment entirely (GLD-08). The order is closable
(90) once every line is fulfilled or closed short *and* invoiced (O2C-30);
close-short here is the operator shortcut that closes the open remainder.

Charges use ``DocumentChargeMixin`` with one row per charge definition per
order (partial unique index where the definition id is not null), separate
from CHARGE product lines (X-28).

``approval_id`` is the reserved X-26 link to the approval aggregate. Feature
09 shipped purchase-order confirmation with no approval gate (X-26 note), and
feature 15 mirrors that decision: acknowledgment is gated by credit and
customer hold only, so the link stays null until an approval matrix is wired.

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
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PgUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.domains.charges.models import DocumentChargeMixin, document_charge_table_args
from app.domains.finance.dimensions.models import DimensionedLineMixin
from app.domains.platform.models import DocumentMixin, document_table_args
from app.domains.platform.money import ZERO, Money
from app.domains.platform.quantity import Measurement, Quantity
from app.domains.sales.fulfilment_methods.models import (
    ALLOCATION_MODES,
    INVOICE_TIMINGS,
    NON_STOCK_INVOICING_MODES,
    STANDARD_FULFILMENT_METHOD_ID,
)
from app.models.base import Base, TimestampMixin

SALES_ORDER_STATUSES = (10, 20, 30, 40, 50, 60, 70, 90, 99)
_status_sql = ", ".join(str(value) for value in SALES_ORDER_STATUSES)
# Product types that never move stock, so they never allocate or ship (GLD-08).
NON_STOCK_PRODUCT_TYPE_CODES = frozenset({"SERVICE", "CHARGE"})

LINE_FULFILMENT_STATUSES = (
    "unfulfilled",
    "allocated",
    "shipped",
    "service-completed",
    "invoiced",
)
_fulfilment_sql = ", ".join(f"'{value}'" for value in LINE_FULFILMENT_STATUSES)
_alloc_sql = ", ".join(f"'{value}'" for value in ALLOCATION_MODES)
_invoicing_sql = ", ".join(f"'{value}'" for value in NON_STOCK_INVOICING_MODES)
_timing_sql = ", ".join(f"'{value}'" for value in INVOICE_TIMINGS)

STATUS_LABELS: dict[int, str] = {
    10: "Planned",
    20: "Entered",
    30: "Acknowledged",
    40: "Allocated",
    50: "Packing",
    60: "Shipped",
    70: "Invoiced",
    90: "Closed",
    99: "Cancelled",
}


class SalesOrder(Base, DocumentMixin, TimestampMixin):
    """One sales order header with frozen customer/warehouse snapshots."""

    __tablename__ = "sales_order"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer.id", ondelete="RESTRICT"),
        nullable=True,
    )
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )
    order_date: Mapped[date] = mapped_column(Date, nullable=False)
    required_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    payment_term_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("payment_term.id", ondelete="RESTRICT"),
        nullable=True,
    )
    price_list_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("price_list.id", ondelete="RESTRICT"),
        nullable=True,
    )
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Customer postal snapshot, refreshed only when the customer changes (X-33).
    customer_code: Mapped[str | None] = mapped_column(String(30), nullable=True)
    customer_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    customer_city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    customer_county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    customer_postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    customer_country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    # The saved delivery address the snapshot came from (CDA-04). Null means a
    # one-off address, or an order from before feature 39.
    delivery_address_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("customer_delivery_address.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Delivery-address snapshot (X-33, CDA-05): copied from the saved address
    # at entry and never changes retroactively.
    delivery_address_line1: Mapped[str | None] = mapped_column(String(200), nullable=True)
    delivery_address_line2: Mapped[str | None] = mapped_column(String(200), nullable=True)
    delivery_city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    delivery_county: Mapped[str | None] = mapped_column(String(100), nullable=True)
    delivery_postcode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    delivery_country_code: Mapped[str | None] = mapped_column(String(2), nullable=True)
    # Warehouse snapshot, refreshed only when the warehouse changes.
    warehouse_code: Mapped[str | None] = mapped_column(String(30), nullable=True)
    warehouse_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Feature 47 (FFM-01, FFM-13): required fulfilment method reference plus
    # the settings snapshot frozen at entry. Later edits to the method never
    # re-route an order already entered.
    fulfilment_method_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("fulfilment_method.id", ondelete="RESTRICT"),
        nullable=False,
        default=STANDARD_FULFILMENT_METHOD_ID,
        server_default=text(f"'{STANDARD_FULFILMENT_METHOD_ID}'::uuid"),
    )
    fulfilment_method_code: Mapped[str] = mapped_column(
        String(30), nullable=False, default="STANDARD", server_default=text("'STANDARD'")
    )
    fulfilment_method_name: Mapped[str] = mapped_column(
        String(200), nullable=False, default="Standard", server_default=text("'Standard'")
    )
    fulfilment_allocation_mode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="AUTOMATIC", server_default=text("'AUTOMATIC'")
    )
    fulfilment_ship_complete: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    fulfilment_non_stock_invoicing: Mapped[str] = mapped_column(
        String(30), nullable=False, default="WITH_GOODS", server_default=text("'WITH_GOODS'")
    )
    fulfilment_invoice_timing: Mapped[str] = mapped_column(
        String(30), nullable=False, default="ON_DESPATCH", server_default=text("'ON_DESPATCH'")
    )
    fulfilment_despatch_method_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("despatch_method.id", ondelete="RESTRICT"),
        nullable=True,
    )
    fulfilment_default_warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Server-recomputed totals: sums of the rounded line/charge amounts.
    line_net_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    line_vat_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    charge_net_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    charge_vat_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    grand_total: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    # Base-currency twin totals (32B D-B6): frozen on the header, converted
    # from the document-currency total at the header rate (rule A).
    # ``default=ZERO`` so the header can be flushed before the twins are
    # populated — the service fills them straight after the first flush, and
    # without a default the NOT NULL columns reject that INSERT.
    line_net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    line_vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    charge_net_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    charge_vat_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    grand_total_base: Mapped[Decimal] = mapped_column(Money, nullable=False, default=ZERO)
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    acknowledged_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    acknowledged_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("app_user.id", ondelete="SET NULL"),
        nullable=True,
    )
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Credit decision snapshot at acknowledgment (O2C-17): the exposure figure
    # the command decided on, plus the override stamp when one was used.
    credit_exposure_at_acknowledgement: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    credit_override_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    credit_override_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    credit_override_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    approval_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("approval.id", ondelete="RESTRICT"),
        nullable=True,
    )
    cancelled_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    closed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    lines: Mapped[list[SalesOrderLine]] = relationship(
        back_populates="sales_order",
        cascade="all, delete-orphan",
        order_by="SalesOrderLine.line_number",
    )
    charges: Mapped[list[SalesOrderCharge]] = relationship(
        back_populates="sales_order",
        cascade="all, delete-orphan",
        order_by="SalesOrderCharge.line_number",
    )

    __table_args__ = document_table_args(
        CheckConstraint(f"status IN ({_status_sql})", name="status_allowed"),
        CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 100",
            name="reference_present",
        ),
        CheckConstraint(
            "customer_code IS NULL OR length(btrim(customer_code)) BETWEEN 1 AND 30",
            name="customer_code_present",
        ),
        CheckConstraint(
            "customer_name IS NULL OR length(btrim(customer_name)) BETWEEN 1 AND 200",
            name="customer_name_present",
        ),
        CheckConstraint(
            "warehouse_code IS NULL OR length(btrim(warehouse_code)) BETWEEN 1 AND 30",
            name="warehouse_code_present",
        ),
        CheckConstraint(
            "warehouse_name IS NULL OR length(btrim(warehouse_name)) BETWEEN 1 AND 100",
            name="warehouse_name_present",
        ),
        CheckConstraint(
            "length(btrim(fulfilment_method_code)) BETWEEN 1 AND 30",
            name="fulfilment_method_code_present",
        ),
        CheckConstraint(
            "length(btrim(fulfilment_method_name)) BETWEEN 1 AND 200",
            name="fulfilment_method_name_present",
        ),
        CheckConstraint(
            f"fulfilment_allocation_mode IN ({_alloc_sql})",
            name="fulfilment_allocation_mode_allowed",
        ),
        CheckConstraint(
            f"fulfilment_non_stock_invoicing IN ({_invoicing_sql})",
            name="fulfilment_non_stock_invoicing_allowed",
        ),
        CheckConstraint(
            f"fulfilment_invoice_timing IN ({_timing_sql})",
            name="fulfilment_invoice_timing_allowed",
        ),
        CheckConstraint("line_net_total >= 0", name="line_net_total_non_negative"),
        CheckConstraint("line_vat_total >= 0", name="line_vat_total_non_negative"),
        CheckConstraint("charge_net_total >= 0", name="charge_net_total_non_negative"),
        CheckConstraint("charge_vat_total >= 0", name="charge_vat_total_non_negative"),
        CheckConstraint("grand_total >= 0", name="grand_total_non_negative"),
        CheckConstraint(
            "credit_exposure_at_acknowledgement IS NULL OR credit_exposure_at_acknowledgement >= 0",
            name="credit_exposure_non_negative",
        ),
        CheckConstraint(
            "(acknowledged_by IS NULL AND acknowledged_at IS NULL) "
            "OR (length(btrim(acknowledged_by)) > 0 AND acknowledged_at IS NOT NULL)",
            name="acknowledged_consistent",
        ),
        CheckConstraint(
            "(credit_override_reason IS NULL AND credit_override_by IS NULL "
            "AND credit_override_at IS NULL) "
            "OR (length(btrim(credit_override_reason)) BETWEEN 1 AND 500 "
            "AND length(btrim(credit_override_by)) > 0 AND credit_override_at IS NOT NULL)",
            name="credit_override_consistent",
        ),
        CheckConstraint(
            "(cancelled_by IS NULL AND cancelled_at IS NULL AND cancel_reason IS NULL) "
            "OR (length(btrim(cancelled_by)) > 0 AND cancelled_at IS NOT NULL "
            "AND length(btrim(cancel_reason)) BETWEEN 1 AND 500)",
            name="cancel_consistent",
        ),
        CheckConstraint(
            "(closed_by IS NULL AND closed_at IS NULL) "
            "OR (length(btrim(closed_by)) > 0 AND closed_at IS NOT NULL)",
            name="closed_consistent",
        ),
        Index("ix_sales_order_customer_id", "customer_id"),
        Index("ix_sales_order_delivery_address_id", "delivery_address_id"),
        Index("ix_sales_order_warehouse_id", "warehouse_id"),
        Index("ix_sales_order_fulfilment_method_id", "fulfilment_method_id"),
        Index("ix_sales_order_fulfilment_despatch_method_id", "fulfilment_despatch_method_id"),
        Index(
            "ix_sales_order_fulfilment_default_warehouse_id",
            "fulfilment_default_warehouse_id",
        ),
        Index("ix_sales_order_status", "status"),
        Index("ix_sales_order_order_date", "order_date"),
        Index("ix_sales_order_required_date", "required_date"),
        Index("ix_sales_order_payment_term_id", "payment_term_id"),
        Index("ix_sales_order_price_list_id", "price_list_id"),
        Index("ix_sales_order_created_by_user_id", "created_by_user_id"),
        Index("ix_sales_order_acknowledged_by_user_id", "acknowledged_by_user_id"),
        Index("ix_sales_order_approval_id", "approval_id"),
        table_name="sales_order",
    )

    @property
    def status_label(self) -> str:
        """Human label for the shared order status code (X-25)."""
        return STATUS_LABELS.get(self.status, str(self.status))

    @property
    def is_complete(self) -> bool:
        """Whether every line is fulfilled (or closed short) and invoiced (O2C-30).

        Features 16/17 move the fulfilment/invoiced counters; this property is
        the close rule they (and close-short) evaluate against.
        """
        return bool(self.lines) and all(
            line.quantity_fulfilled + line.quantity_closed >= line.quantity
            and line.quantity_invoiced + line.quantity_closed >= line.quantity
            for line in self.lines
        )


class SalesOrderLine(Base, DimensionedLineMixin, TimestampMixin):
    """One sales order line with entry-time product/UoM/VAT/money snapshots."""

    __tablename__ = "sales_order_line"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sales_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id", ondelete="CASCADE"),
        nullable=False,
    )
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_sku: Mapped[str] = mapped_column(String(40), nullable=False)
    product_description: Mapped[str] = mapped_column(String(200), nullable=False)
    product_type_code: Mapped[str] = mapped_column(String(20), nullable=False)
    # The UoM the entered quantity and unit price are expressed in: the
    # product's sales UoM when one is defined, else its stock UoM (O2C-38).
    uom_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    uom_code: Mapped[str] = mapped_column(String(20), nullable=False)
    # The product's stock UoM snapshot; fulfilment and stock use this unit.
    stock_uom_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    stock_uom_code: Mapped[str] = mapped_column(String(20), nullable=False)
    # Stock quantity per one entered (sales) unit, snapshotted at entry;
    # 1 when the product defines no sales UoM (O2C-38).
    sales_uom_conversion: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=Decimal("1"), server_default=text("1")
    )
    gross_weight_kg: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=ZERO, server_default=text("0")
    )
    unit_volume_m3: Mapped[Decimal] = mapped_column(
        Measurement, nullable=False, default=ZERO, server_default=text("0")
    )
    warehouse_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("warehouse.id", ondelete="RESTRICT"),
        nullable=True,
    )
    warehouse_code: Mapped[str | None] = mapped_column(String(30), nullable=True)
    quantity: Mapped[Decimal] = mapped_column(Quantity, nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Money, nullable=False)
    discount_percent: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    price_source: Mapped[str | None] = mapped_column(String(30), nullable=True)
    is_price_override: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    vat_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("vat_code.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vat_rate_pct: Mapped[Decimal | None] = mapped_column(Money, nullable=True)
    net_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    vat_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    gross_amount: Mapped[Decimal] = mapped_column(
        Money, nullable=False, default=ZERO, server_default=text("0")
    )
    fulfilment_status: Mapped[str] = mapped_column(
        String(30), nullable=False, default="unfulfilled", server_default=text("'unfulfilled'")
    )
    quantity_allocated: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    quantity_fulfilled: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    quantity_invoiced: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    # The same invoiced quantity in stock-UoM units (O2C-38, feature 17):
    # quantity_invoiced converted through sales_uom_conversion.
    quantity_invoiced_stock_uom: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    quantity_closed: Mapped[Decimal] = mapped_column(
        Quantity, nullable=False, default=ZERO, server_default=text("0")
    )
    closed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    close_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Typed lineage to the source line (X-27), reserved for downstream stamps.
    source_document_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    source_document_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    source_line_id: Mapped[str | None] = mapped_column(String(64), nullable=True)

    sales_order: Mapped[SalesOrder] = relationship(back_populates="lines")

    __table_args__ = (
        UniqueConstraint(
            "sales_order_id", "line_number", name="uq_sales_order_line_so_line_number"
        ),
        CheckConstraint("line_number > 0", name="line_number_positive"),
        CheckConstraint("quantity > 0", name="quantity_positive"),
        CheckConstraint("unit_price >= 0", name="unit_price_non_negative"),
        CheckConstraint(
            "discount_percent >= 0 AND discount_percent <= 100", name="discount_percent_range"
        ),
        CheckConstraint("sales_uom_conversion > 0", name="sales_uom_conversion_positive"),
        CheckConstraint("gross_weight_kg >= 0", name="gross_weight_non_negative"),
        CheckConstraint("unit_volume_m3 >= 0", name="unit_volume_non_negative"),
        CheckConstraint("vat_rate_pct IS NULL OR vat_rate_pct >= 0", name="vat_rate_non_negative"),
        CheckConstraint(
            f"fulfilment_status IN ({_fulfilment_sql})", name="fulfilment_status_allowed"
        ),
        CheckConstraint("quantity_allocated >= 0", name="quantity_allocated_non_negative"),
        CheckConstraint("quantity_fulfilled >= 0", name="quantity_fulfilled_non_negative"),
        CheckConstraint("quantity_invoiced >= 0", name="quantity_invoiced_non_negative"),
        CheckConstraint(
            "quantity_invoiced_stock_uom >= 0", name="quantity_invoiced_stock_non_negative"
        ),
        CheckConstraint("quantity_closed >= 0", name="quantity_closed_non_negative"),
        CheckConstraint(
            "(closed_by IS NULL AND closed_at IS NULL AND close_reason IS NULL) "
            "OR (length(btrim(closed_by)) > 0 AND closed_at IS NOT NULL "
            "AND length(btrim(close_reason)) BETWEEN 1 AND 500)",
            name="close_consistent",
        ),
        Index("ix_sales_order_line_sales_order_id", "sales_order_id"),
        Index("ix_sales_order_line_product_id", "product_id"),
        Index("ix_sales_order_line_uom_id", "uom_id"),
        Index("ix_sales_order_line_stock_uom_id", "stock_uom_id"),
        Index("ix_sales_order_line_vat_code_id", "vat_code_id"),
        Index("ix_sales_order_line_warehouse_id", "warehouse_id"),
        Index("ix_sales_order_line_fulfilment_status", "fulfilment_status"),
    )

    @property
    def product_type(self) -> str:
        """Alias of ``product_type_code`` (the snapshotted product type)."""
        return self.product_type_code

    @property
    def is_stock_line(self) -> bool:
        """Whether this line moves stock (service/charge types never do)."""
        return self.product_type_code.upper() not in NON_STOCK_PRODUCT_TYPE_CODES

    @property
    def stock_quantity(self) -> Decimal:
        """Entered quantity converted to stock UoM (O2C-38)."""
        return self.quantity * self.sales_uom_conversion

    @property
    def open_quantity(self) -> Decimal:
        """Entered quantity not yet fulfilled or closed short."""
        return self.quantity - self.quantity_fulfilled - self.quantity_closed

    @property
    def is_closed_short(self) -> bool:
        """Whether close-short has frozen part or all of this line."""
        return self.quantity_closed > 0


class SalesOrderCharge(Base, DocumentChargeMixin, TimestampMixin):
    """One snapshotted header charge on a sales order (X-28)."""

    __tablename__ = "sales_order_charge"

    id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    sales_order_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True),
        ForeignKey("sales_order.id", ondelete="CASCADE"),
        nullable=False,
    )

    sales_order: Mapped[SalesOrder] = relationship(back_populates="charges")

    __table_args__ = document_charge_table_args(
        "sales_order_charge",
        UniqueConstraint(
            "sales_order_id", "line_number", name="uq_sales_order_charge_so_line_number"
        ),
        Index(
            "ix_sales_order_charge_sales_order_id",
            "sales_order_id",
        ),
        # At most one row per charge definition per order (partial: manual
        # rows without a definition are not expected, but stay unconstrained).
        Index(
            "uq_sales_order_charge_definition",
            "sales_order_id",
            "charge_definition_id",
            unique=True,
            postgresql_where=text("charge_definition_id IS NOT NULL"),
        ),
    )


__all__ = [
    "LINE_FULFILMENT_STATUSES",
    "NON_STOCK_PRODUCT_TYPE_CODES",
    "SALES_ORDER_STATUSES",
    "STATUS_LABELS",
    "SalesOrder",
    "SalesOrderCharge",
    "SalesOrderLine",
]
