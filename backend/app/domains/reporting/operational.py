"""Operational report services (feature 21, chunk 3).

Read-only services over current operational data. No audit rows are
written for operational runs (locked decision): routes never commit.

Pinned semantics:

- Inventory valuation is CURRENT only (``meta.semantics == "CURRENT"``,
  ``as_of`` is today): each row value is ``round2(on_hand x WAC)`` exactly
  as the stock valuation service computes it; totals are sums of the
  rounded rows, with negative-quantity rows called out separately.
- Stock position population is the product/warehouse links; the page of
  links is sliced first and ``InventoryPositionService.bulk_for_links``
  runs for that page only. When the ``below_rop`` filter is requested,
  evaluating the flag needs positions for the whole filtered population,
  so the bulk call runs over that population before slicing (documented
  deviation, filter mode only). ``projected`` is the service's
  ``inventory_position`` (available + on order) returned as-is: the
  planning service exposes no separate ``projected`` field.
- Dormant stock: current balances with ``on_hand > 0`` whose latest
  ``StockLog`` movement (any type) is older than ``today - days`` or
  which have no movement at all.
- PO status: default population is ``status != 99`` (Planned 10 included);
  a ``status`` parameter overrides to that exact status.
  ``open_quantity_total`` sums the model's ``line.open_quantity``
  (quantity - received - closed) over ALL lines, stock and non-stock.
  ``received_pct`` is the purchasing service's own derivation.
- SO fulfilment: default population ``status != 99``, exact override.
  Quantities are stock lines only, converted to stock UoM per line via
  ``sales_uom_conversion`` (``qty_ordered`` uses ``line.stock_quantity``;
  allocated/fulfilled/open are converted the same way so the columns
  share one unit). ``backordered_qty`` is the planning backorder
  definition copied expression-for-expression: orders in status 30/40
  only, outstanding entered quantity (``open_quantity - allocated``)
  times conversion, quantized per line and clamped above zero.
- Supplier performance (grouped here; the per-supplier
  ``SupplierPerformanceService`` is untouched): fill rate = posted GRN
  quantity in the window / ordered quantity over POs in status >= 30
  and != 99 (CURRENT status population, all-time);
  on-time rate = GRN lines with ``receipt_date <= expected_date`` over
  dated GRN lines in the window; price variance = sum of stored
  ``price_variance_amount`` over non-VOID invoice lines in the window
  plus the ``PRICE_VARIANCE`` line count; return rate = POSTED
  purchase-return quantity in the window / received quantity in the
  window. Rates are ``None`` when the denominator is zero. Activity
  windows: GRN by ``receipt_date``, invoices by ``document_date``,
  returns by ``document_date``; both bounds optional (all time).
- Sales analysis: revenue ex-VAT = line nets plus charge effective
  amounts; credit notes subtract in their issue (document-date) period;
  VOID and opening documents excluded. VAT = stored line VAT plus, per
  charge row, ``line_vat(effective_amount, vat_rate_pct)`` (chosen for
  consistency with journals). Header charges carry no product, so under
  product grouping charges are excluded from both revenue and VAT and
  the meta says so.
- Purchase analysis mirrors sales analysis; POSTED debit notes are the
  single subtraction source in their document-date period.

Services never commit.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import UnprocessableError
from app.domains.catalog.models import Product, ProductCategory
from app.domains.inventory.stock.models import InventoryBalance, StockLog
from app.domains.partners.models import Customer, Supplier
from app.domains.planning.service import (
    InventoryPositionService,
    ProductWarehousePolicyService,
)
from app.domains.platform.money import ZERO, line_vat, round_line_money
from app.domains.platform.quantity import QUANTITY_QUANTUM
from app.domains.purchasing.invoices.models import PurchaseInvoice, PurchaseInvoiceLine
from app.domains.purchasing.orders.models import (
    PURCHASE_ORDER_STATUSES,
    PurchaseOrder,
    PurchaseOrderLine,
)
from app.domains.purchasing.orders.services import received_pct
from app.domains.purchasing.receiving.models import (
    STATUS_POSTED as RECEIPT_STATUS_POSTED,
)
from app.domains.purchasing.receiving.models import GoodsReceipt, GoodsReceiptLine
from app.domains.purchasing.returns.models import (
    DebitNote,
    PurchaseReturn,
    PurchaseReturnLine,
)
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.orders.models import (
    SALES_ORDER_STATUSES,
    SalesOrder,
)
from app.domains.warehouse.models import Location, ProductWarehouse, Warehouse

INVENTORY_VALUATION_SEMANTICS = "CURRENT"
_SUPPLIER_PERFORMANCE_NOTE = (
    "Fill-rate denominator is the CURRENT population of purchase orders in "
    "status >= 30 and != 99 (all-time); received, invoice and return "
    "activity is windowed by receipt_date / document_date. Rates are null "
    "when the denominator is zero."
)
_SALES_ANALYSIS_NOTE = (
    "Revenue ex-VAT is stored line nets plus charge effective amounts; VAT "
    "is stored line VAT plus line_vat(effective_amount, vat_rate_pct) per "
    "charge. Credit notes subtract in their issue period. VOID and "
    "opening documents are excluded. Under product grouping header "
    "charges are excluded (they carry no product)."
)
_PURCHASE_ANALYSIS_NOTE = (
    "Net amount is stored line nets plus charge effective amounts; VAT is "
    "stored line VAT plus line_vat(effective_amount, vat_rate_pct) per "
    "charge. POSTED debit notes subtract in their document-date period. "
    "VOID and opening documents are excluded. Under product grouping "
    "header charges are excluded (they carry no product)."
)


def _validate_window(from_date: date | None, to_date: date | None, *, field: str) -> None:
    if from_date is not None and to_date is not None and from_date > to_date:
        raise UnprocessableError(
            "from_date must be on or before to_date.", details={"field": field}
        )


# ---------------------------------------------------------------------------
# 1. Inventory valuation
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class InventoryValuationRow:
    product_id: uuid.UUID
    product_code: str
    product_name: str
    category_code: str | None
    category_name: str | None
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    qty_on_hand: Decimal
    wac: Decimal
    value: Decimal
    is_negative: bool


@dataclass(frozen=True)
class InventoryValuationResult:
    rows: list[InventoryValuationRow]
    total_value: Decimal
    negative_value_total: Decimal
    positive_value_total: Decimal
    meta: dict[str, Any]


# ---------------------------------------------------------------------------
# 2. Stock position
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class StockPositionRow:
    link_id: uuid.UUID
    product_id: uuid.UUID
    product_code: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    warehouse_name: str
    sellable_on_hand: Decimal
    allocated: Decimal
    available: Decimal
    backordered: Decimal
    committed: Decimal
    on_order: Decimal
    inventory_position: Decimal
    projected: Decimal
    effective_reorder_point: Decimal | None
    rop_flags: list[str]
    below_rop: bool


@dataclass(frozen=True)
class StockPositionResult:
    rows: list[StockPositionRow]
    total: int
    meta: dict[str, Any]


# ---------------------------------------------------------------------------
# 3. Dormant stock
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class DormantStockRow:
    product_id: uuid.UUID
    product_code: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    qty_on_hand: Decimal
    wac: Decimal
    value: Decimal
    last_movement_at: datetime | None


@dataclass(frozen=True)
class DormantStockResult:
    rows: list[DormantStockRow]
    total: int
    meta: dict[str, Any]


# ---------------------------------------------------------------------------
# 4. PO status
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PurchaseOrderStatusRow:
    purchase_order_id: uuid.UUID
    document_number: str
    supplier_id: uuid.UUID | None
    supplier_code: str | None
    supplier_name: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    order_date: date
    status: int
    status_label: str
    total: Decimal
    received_pct: Decimal
    open_quantity_total: Decimal
    line_count: int


@dataclass(frozen=True)
class PurchaseOrderStatusResult:
    rows: list[PurchaseOrderStatusRow]
    total: int
    meta: dict[str, Any]


# ---------------------------------------------------------------------------
# 5. SO fulfilment
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SalesOrderFulfilmentRow:
    sales_order_id: uuid.UUID
    document_number: str
    customer_id: uuid.UUID | None
    customer_code: str | None
    customer_name: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    warehouse_name: str | None
    status: int
    status_label: str
    line_count: int
    qty_ordered: Decimal
    qty_allocated: Decimal
    qty_fulfilled: Decimal
    qty_open: Decimal
    backordered_qty: Decimal


@dataclass(frozen=True)
class SalesOrderFulfilmentResult:
    rows: list[SalesOrderFulfilmentRow]
    total: int
    meta: dict[str, Any]


# ---------------------------------------------------------------------------
# 6. Supplier performance (grouped list)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SupplierPerformanceRow:
    supplier_id: uuid.UUID
    supplier_code: str | None
    supplier_name: str | None
    fill_rate: Decimal | None
    ordered_quantity: Decimal
    received_quantity: Decimal
    on_time_rate: Decimal | None
    on_time_receipt_lines: int
    receipt_lines_with_expected_date: int
    price_variance_total: Decimal
    variance_line_count: int
    return_rate: Decimal | None
    returned_quantity: Decimal


@dataclass(frozen=True)
class SupplierPerformanceResult:
    rows: list[SupplierPerformanceRow]
    total: int
    meta: dict[str, Any]


# ---------------------------------------------------------------------------
# 7/8. Sales / purchase analysis
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class AnalysisRow:
    """One grouped analysis row (party or product key)."""

    party_id: uuid.UUID | None
    party_code: str | None
    party_name: str | None
    product_id: uuid.UUID | None
    product_code: str | None
    product_name: str | None
    category_code: str | None
    category_name: str | None
    net_amount: Decimal
    vat_amount: Decimal
    document_count: int


@dataclass(frozen=True)
class AnalysisResult:
    rows: list[AnalysisRow]
    total: int
    meta: dict[str, Any]


class OperationalReportService:
    """Operational reports over current operational data (read-only)."""

    def __init__(self, session: Session) -> None:
        self._session = session

    # -- 1. inventory valuation ---------------------------------------------

    def inventory_valuation(
        self,
        *,
        warehouse_id: uuid.UUID | None = None,
        category_code: str | None = None,
        today: date | None = None,
    ) -> InventoryValuationResult:
        """CURRENT valuation: round2(on_hand x WAC) per balance row."""
        filters: list[Any] = []
        if warehouse_id is not None:
            filters.append(Location.warehouse_id == warehouse_id)
        if category_code is not None:
            filters.append(Product.category_code == category_code)
        statement = (
            select(InventoryBalance, Product, Warehouse, Location, ProductCategory)
            .join(Product, InventoryBalance.product_id == Product.id)
            .join(Location, InventoryBalance.location_id == Location.id)
            .join(Warehouse, Location.warehouse_id == Warehouse.id)
            .join(ProductCategory, Product.category_code == ProductCategory.code)
            .where(*filters)
            .order_by(Product.sku, Warehouse.code, Location.code, InventoryBalance.id)
        )
        rows: list[InventoryValuationRow] = []
        total_value = ZERO
        negative_total = ZERO
        positive_total = ZERO
        for balance, product, warehouse, location, category in self._session.execute(
            statement
        ).all():
            value = round_line_money(balance.on_hand * product.wac)
            total_value += value
            if balance.on_hand < 0:
                negative_total += value
            elif balance.on_hand > 0:
                positive_total += value
            rows.append(
                InventoryValuationRow(
                    product_id=product.id,
                    product_code=product.sku,
                    product_name=product.description,
                    category_code=category.code,
                    category_name=category.name,
                    warehouse_id=warehouse.id,
                    warehouse_code=warehouse.code,
                    location_id=location.id,
                    location_code=location.code,
                    location_type=location.location_type,
                    qty_on_hand=balance.on_hand,
                    wac=product.wac,
                    value=value,
                    is_negative=balance.on_hand < 0,
                )
            )
        as_of = today or date.today()
        return InventoryValuationResult(
            rows=rows,
            total_value=round_line_money(total_value),
            negative_value_total=round_line_money(negative_total),
            positive_value_total=round_line_money(positive_total),
            meta={
                "report_key": "inventory_valuation",
                "semantics": INVENTORY_VALUATION_SEMANTICS,
                "as_of": as_of,
                "warehouse_id": warehouse_id,
                "category_code": category_code,
            },
        )

    # -- 2. stock position ----------------------------------------------------

    def stock_position(
        self,
        *,
        warehouse_id: uuid.UUID | None = None,
        product_id: uuid.UUID | None = None,
        below_rop_only: bool = False,
        offset: int = 0,
        limit: int = 50,
    ) -> StockPositionResult:
        """Product/warehouse links sliced first, bulk position for the page."""
        filters: list[Any] = []
        if warehouse_id is not None:
            filters.append(ProductWarehouse.warehouse_id == warehouse_id)
        if product_id is not None:
            filters.append(ProductWarehouse.product_id == product_id)
        base = (
            select(ProductWarehouse, Product, Warehouse)
            .join(Product, ProductWarehouse.product_id == Product.id)
            .join(Warehouse, ProductWarehouse.warehouse_id == Warehouse.id)
            .where(*filters)
            .order_by(Warehouse.code, Product.sku, ProductWarehouse.id)
        )
        policy_service = ProductWarehousePolicyService(self._session)
        # Positions computed once below; in below_rop mode the flag needs
        # positions for the whole filtered population (documented
        # deviation from slice-first), otherwise only for the page.
        all_positions: dict[tuple[uuid.UUID, uuid.UUID], Any] = {}
        if below_rop_only:
            all_rows = list(self._session.execute(base).all())
            links = [row[0] for row in all_rows]
            effective_all = policy_service.effective_for_links(links)
            all_positions = InventoryPositionService(self._session).bulk_for_links(links)
            kept = []
            for row in all_rows:
                link = row[0]
                eff = effective_all.get(link.id)
                if eff is None or eff.effective_reorder_point is None:
                    continue
                position = all_positions.get((link.product_id, link.warehouse_id))
                pos_qty = position.inventory_position if position else ZERO
                if pos_qty < eff.effective_reorder_point:
                    kept.append(row)
            total = len(kept)
            page_rows = kept[offset : offset + limit]
        else:
            total = int(
                self._session.execute(
                    select(func.count()).select_from(ProductWarehouse).where(*filters)
                ).scalar_one()
            )
            page_rows = list(self._session.execute(base.offset(offset).limit(limit)).all())
        page_links = [row[0] for row in page_rows]
        positions = (
            all_positions
            if below_rop_only
            else InventoryPositionService(self._session).bulk_for_links(page_links)
        )
        effective = policy_service.effective_for_links(page_links)
        rows: list[StockPositionRow] = []
        for link, product, warehouse in page_rows:
            position = positions.get((link.product_id, link.warehouse_id))
            eff = effective.get(link.id)
            rop = eff.effective_reorder_point if eff is not None else None
            rop_flags = list(eff.rop_flags) if eff is not None else []
            inventory_position = position.inventory_position if position else ZERO
            rows.append(
                StockPositionRow(
                    link_id=link.id,
                    product_id=link.product_id,
                    product_code=product.sku,
                    product_name=product.description,
                    warehouse_id=link.warehouse_id,
                    warehouse_code=warehouse.code,
                    warehouse_name=warehouse.name,
                    sellable_on_hand=position.sellable_on_hand if position else ZERO,
                    allocated=position.allocated if position else ZERO,
                    available=position.available if position else ZERO,
                    backordered=position.backordered if position else ZERO,
                    committed=position.committed if position else ZERO,
                    on_order=position.on_order if position else ZERO,
                    inventory_position=inventory_position,
                    projected=inventory_position,
                    effective_reorder_point=rop,
                    rop_flags=rop_flags,
                    below_rop=rop is not None and inventory_position < rop,
                )
            )
        return StockPositionResult(
            rows=rows,
            total=total,
            meta={
                "report_key": "stock_position",
                "warehouse_id": warehouse_id,
                "product_id": product_id,
                "below_rop": below_rop_only,
            },
        )

    # -- 3. dormant stock -----------------------------------------------------

    def dormant_stock(
        self,
        *,
        days: int,
        warehouse_id: uuid.UUID | None = None,
        offset: int = 0,
        limit: int = 50,
        today: date | None = None,
    ) -> DormantStockResult:
        """Balances qty > 0 with no movement newer than today - days."""
        as_of = today or date.today()
        cutoff = datetime.combine(as_of - timedelta(days=days), time.min, tzinfo=UTC)
        filters: list[Any] = [InventoryBalance.on_hand > 0]
        if warehouse_id is not None:
            filters.append(Location.warehouse_id == warehouse_id)
        statement = (
            select(InventoryBalance, Product, Warehouse, Location)
            .join(Product, InventoryBalance.product_id == Product.id)
            .join(Location, InventoryBalance.location_id == Location.id)
            .join(Warehouse, Location.warehouse_id == Warehouse.id)
            .where(*filters)
            .order_by(Product.sku, Warehouse.code, Location.code, InventoryBalance.id)
        )
        balance_rows = list(self._session.execute(statement).all())
        latest: dict[tuple[uuid.UUID, uuid.UUID], datetime] = {}
        if balance_rows:
            product_ids = {row[0].product_id for row in balance_rows}
            location_ids = {row[0].location_id for row in balance_rows}
            for product_id, location_id, last_at in self._session.execute(
                select(
                    StockLog.product_id,
                    StockLog.location_id,
                    func.max(StockLog.created_at),
                )
                .where(
                    StockLog.product_id.in_(product_ids),
                    StockLog.location_id.in_(location_ids),
                )
                .group_by(StockLog.product_id, StockLog.location_id)
            ).all():
                if last_at is not None:
                    latest[(product_id, location_id)] = last_at
        dormant: list[DormantStockRow] = []
        for balance, product, warehouse, location in balance_rows:
            last_at = latest.get((balance.product_id, balance.location_id))
            if last_at is not None and last_at >= cutoff:
                continue
            dormant.append(
                DormantStockRow(
                    product_id=product.id,
                    product_code=product.sku,
                    product_name=product.description,
                    warehouse_id=warehouse.id,
                    warehouse_code=warehouse.code,
                    location_id=location.id,
                    location_code=location.code,
                    location_type=location.location_type,
                    qty_on_hand=balance.on_hand,
                    wac=product.wac,
                    value=round_line_money(balance.on_hand * product.wac),
                    last_movement_at=last_at,
                )
            )
        page = dormant[offset : offset + limit]
        return DormantStockResult(
            rows=page,
            total=len(dormant),
            meta={
                "report_key": "dormant_stock",
                "days": days,
                "cutoff": cutoff.date(),
                "as_of": as_of,
                "warehouse_id": warehouse_id,
            },
        )

    # -- 4. PO status ---------------------------------------------------------

    def purchase_order_status(
        self,
        *,
        status: int | None = None,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> PurchaseOrderStatusResult:
        if status is not None and status not in PURCHASE_ORDER_STATUSES:
            raise UnprocessableError(
                "status is not a recognised purchase-order status.",
                details={"field": "status"},
            )
        filters: list[Any] = []
        if status is not None:
            filters.append(PurchaseOrder.status == status)
        else:
            filters.append(PurchaseOrder.status != 99)
        if supplier_id is not None:
            filters.append(PurchaseOrder.supplier_id == supplier_id)
        if warehouse_id is not None:
            filters.append(PurchaseOrder.warehouse_id == warehouse_id)
        total = int(
            self._session.execute(
                select(func.count()).select_from(PurchaseOrder).where(*filters)
            ).scalar_one()
        )
        orders = list(
            self._session.execute(
                select(PurchaseOrder)
                .where(*filters)
                .order_by(
                    PurchaseOrder.order_date,
                    PurchaseOrder.document_number,
                    PurchaseOrder.id,
                )
                .offset(offset)
                .limit(limit)
                .options(selectinload(PurchaseOrder.lines))
            )
            .scalars()
            .unique()
            .all()
        )
        rows: list[PurchaseOrderStatusRow] = []
        for order in orders:
            lines = list(order.lines)
            rows.append(
                PurchaseOrderStatusRow(
                    purchase_order_id=order.id,
                    document_number=order.document_number,
                    supplier_id=order.supplier_id,
                    supplier_code=order.supplier_code,
                    supplier_name=order.supplier_name,
                    warehouse_id=order.warehouse_id,
                    warehouse_code=order.warehouse_code,
                    warehouse_name=order.warehouse_name,
                    order_date=order.order_date,
                    status=order.status,
                    status_label=order.status_label,
                    total=order.grand_total,
                    received_pct=received_pct(lines),
                    open_quantity_total=sum((line.open_quantity for line in lines), ZERO),
                    line_count=len(lines),
                )
            )
        return PurchaseOrderStatusResult(
            rows=rows,
            total=total,
            meta={
                "report_key": "purchase_order_status",
                "status": status,
                "supplier_id": supplier_id,
                "warehouse_id": warehouse_id,
            },
        )

    # -- 5. SO fulfilment -----------------------------------------------------

    def sales_order_fulfilment(
        self,
        *,
        status: int | None = None,
        customer_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> SalesOrderFulfilmentResult:
        if status is not None and status not in SALES_ORDER_STATUSES:
            raise UnprocessableError(
                "status is not a recognised sales-order status.",
                details={"field": "status"},
            )
        filters: list[Any] = []
        if status is not None:
            filters.append(SalesOrder.status == status)
        else:
            filters.append(SalesOrder.status != 99)
        if customer_id is not None:
            filters.append(SalesOrder.customer_id == customer_id)
        if warehouse_id is not None:
            filters.append(SalesOrder.warehouse_id == warehouse_id)
        total = int(
            self._session.execute(
                select(func.count()).select_from(SalesOrder).where(*filters)
            ).scalar_one()
        )
        orders = list(
            self._session.execute(
                select(SalesOrder)
                .where(*filters)
                .order_by(
                    SalesOrder.order_date,
                    SalesOrder.document_number,
                    SalesOrder.id,
                )
                .offset(offset)
                .limit(limit)
                .options(selectinload(SalesOrder.lines))
            )
            .scalars()
            .unique()
            .all()
        )
        rows: list[SalesOrderFulfilmentRow] = []
        for order in orders:
            lines = list(order.lines)
            stock_lines = [line for line in lines if line.is_stock_line]
            qty_ordered = sum((line.stock_quantity for line in stock_lines), ZERO)
            qty_allocated = sum(
                (line.quantity_allocated * line.sales_uom_conversion for line in stock_lines),
                ZERO,
            )
            qty_fulfilled = sum(
                (line.quantity_fulfilled * line.sales_uom_conversion for line in stock_lines),
                ZERO,
            )
            qty_open = sum(
                (line.open_quantity * line.sales_uom_conversion for line in stock_lines),
                ZERO,
            )
            backordered = ZERO
            if order.status in (30, 40):
                for line in stock_lines:
                    outstanding = line.open_quantity - line.quantity_allocated
                    if outstanding <= 0:
                        continue
                    stock_qty = (outstanding * line.sales_uom_conversion).quantize(
                        QUANTITY_QUANTUM, rounding=ROUND_HALF_UP
                    )
                    if stock_qty > 0:
                        backordered += stock_qty
            rows.append(
                SalesOrderFulfilmentRow(
                    sales_order_id=order.id,
                    document_number=order.document_number,
                    customer_id=order.customer_id,
                    customer_code=order.customer_code,
                    customer_name=order.customer_name,
                    warehouse_id=order.warehouse_id,
                    warehouse_code=order.warehouse_code,
                    warehouse_name=order.warehouse_name,
                    status=order.status,
                    status_label=order.status_label,
                    line_count=len(lines),
                    qty_ordered=qty_ordered,
                    qty_allocated=qty_allocated,
                    qty_fulfilled=qty_fulfilled,
                    qty_open=qty_open,
                    backordered_qty=backordered,
                )
            )
        return SalesOrderFulfilmentResult(
            rows=rows,
            total=total,
            meta={
                "report_key": "sales_order_fulfilment",
                "status": status,
                "customer_id": customer_id,
                "warehouse_id": warehouse_id,
            },
        )

    # -- 6. supplier performance ---------------------------------------------

    def supplier_performance(
        self,
        *,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> SupplierPerformanceResult:
        _validate_window(from_date, to_date, field="from_date")
        session = self._session
        # Ordered population: CURRENT POs status >= 30, != 99 (all-time).
        ordered_by_supplier: dict[uuid.UUID, Decimal] = {}
        for supplier_id, total in session.execute(
            select(
                PurchaseOrder.supplier_id,
                func.coalesce(
                    func.sum(
                        func.greatest(
                            PurchaseOrderLine.quantity - PurchaseOrderLine.quantity_closed,
                            ZERO,
                        )
                    ),
                    ZERO,
                ),
            )
            .join(PurchaseOrderLine, PurchaseOrderLine.purchase_order_id == PurchaseOrder.id)
            .where(
                PurchaseOrder.supplier_id.is_not(None),
                PurchaseOrder.status >= 30,
                PurchaseOrder.status != 99,
            )
            .group_by(PurchaseOrder.supplier_id)
        ).all():
            if supplier_id is not None:
                ordered_by_supplier[supplier_id] = Decimal(str(total))
        # Received + on-time in the window (posted GRN by receipt_date).
        received_by_supplier: dict[uuid.UUID, Decimal] = {}
        dated_by_supplier: dict[uuid.UUID, int] = {}
        on_time_by_supplier: dict[uuid.UUID, int] = {}
        grn_filters: list[Any] = [GoodsReceipt.status == RECEIPT_STATUS_POSTED]
        if from_date is not None:
            grn_filters.append(GoodsReceipt.receipt_date >= from_date)
        if to_date is not None:
            grn_filters.append(GoodsReceipt.receipt_date <= to_date)
        for supplier_id, quantity, receipt_date, expected_date in session.execute(
            select(
                PurchaseOrder.supplier_id,
                GoodsReceiptLine.quantity,
                GoodsReceipt.receipt_date,
                PurchaseOrderLine.expected_date,
            )
            .join(GoodsReceipt, GoodsReceiptLine.goods_receipt_id == GoodsReceipt.id)
            .join(
                PurchaseOrderLine,
                GoodsReceiptLine.purchase_order_line_id == PurchaseOrderLine.id,
            )
            .join(PurchaseOrder, GoodsReceipt.purchase_order_id == PurchaseOrder.id)
            .where(*grn_filters)
        ).all():
            if supplier_id is None:
                continue
            received_by_supplier[supplier_id] = received_by_supplier.get(
                supplier_id, ZERO
            ) + Decimal(str(quantity))
            if expected_date is not None:
                dated_by_supplier[supplier_id] = dated_by_supplier.get(supplier_id, 0) + 1
                if receipt_date <= expected_date:
                    on_time_by_supplier[supplier_id] = on_time_by_supplier.get(supplier_id, 0) + 1
        # Price variance in the window (non-VOID invoices by document_date).
        variance_by_supplier: dict[uuid.UUID, Decimal] = {}
        variance_lines_by_supplier: dict[uuid.UUID, int] = {}
        invoice_filters: list[Any] = [PurchaseInvoice.status != "VOID"]
        if from_date is not None:
            invoice_filters.append(PurchaseInvoice.document_date >= from_date)
        if to_date is not None:
            invoice_filters.append(PurchaseInvoice.document_date <= to_date)
        for supplier_id, total, variance_count in session.execute(
            select(
                PurchaseInvoice.supplier_id,
                func.coalesce(func.sum(PurchaseInvoiceLine.price_variance_amount), ZERO),
                func.coalesce(
                    func.sum(
                        case(
                            (PurchaseInvoiceLine.match_result == "PRICE_VARIANCE", 1),
                            else_=0,
                        )
                    ),
                    0,
                ),
            )
            .join(
                PurchaseInvoice,
                PurchaseInvoiceLine.purchase_invoice_id == PurchaseInvoice.id,
            )
            .where(*invoice_filters)
            .group_by(PurchaseInvoice.supplier_id)
        ).all():
            variance_by_supplier[supplier_id] = Decimal(str(total))
            variance_lines_by_supplier[supplier_id] = int(variance_count)
        # Returns in the window (POSTED by document_date).
        returned_by_supplier: dict[uuid.UUID, Decimal] = {}
        return_filters: list[Any] = [PurchaseReturn.status == "POSTED"]
        if from_date is not None:
            return_filters.append(PurchaseReturn.document_date >= from_date)
        if to_date is not None:
            return_filters.append(PurchaseReturn.document_date <= to_date)
        for supplier_id, total in session.execute(
            select(
                PurchaseReturn.supplier_id,
                func.coalesce(func.sum(PurchaseReturnLine.quantity), ZERO),
            )
            .join(
                PurchaseReturn,
                PurchaseReturnLine.purchase_return_id == PurchaseReturn.id,
            )
            .where(*return_filters)
            .group_by(PurchaseReturn.supplier_id)
        ).all():
            returned_by_supplier[supplier_id] = Decimal(str(total))

        supplier_ids = (
            set(ordered_by_supplier)
            | set(received_by_supplier)
            | set(variance_by_supplier)
            | set(returned_by_supplier)
        )
        labels: dict[uuid.UUID, tuple[str | None, str | None]] = {}
        if supplier_ids:
            for supplier in session.execute(
                select(Supplier).where(Supplier.id.in_(supplier_ids))
            ).scalars():
                labels[supplier.id] = (supplier.code, supplier.name)
        rows: list[SupplierPerformanceRow] = []
        for supplier_id in supplier_ids:
            ordered = ordered_by_supplier.get(supplier_id, ZERO)
            received = received_by_supplier.get(supplier_id, ZERO)
            dated = dated_by_supplier.get(supplier_id, 0)
            on_time = on_time_by_supplier.get(supplier_id, 0)
            returned = returned_by_supplier.get(supplier_id, ZERO)
            code, name = labels.get(supplier_id, (None, None))
            rows.append(
                SupplierPerformanceRow(
                    supplier_id=supplier_id,
                    supplier_code=code,
                    supplier_name=name,
                    fill_rate=(received / ordered if ordered > 0 else None),
                    ordered_quantity=ordered,
                    received_quantity=received,
                    on_time_rate=(Decimal(on_time) / Decimal(dated) if dated else None),
                    on_time_receipt_lines=on_time,
                    receipt_lines_with_expected_date=dated,
                    price_variance_total=round_line_money(
                        variance_by_supplier.get(supplier_id, ZERO)
                    ),
                    variance_line_count=variance_lines_by_supplier.get(supplier_id, 0),
                    return_rate=(returned / received if received > 0 else None),
                    returned_quantity=returned,
                )
            )
        rows.sort(key=lambda r: (r.supplier_code or "", str(r.supplier_id)))
        return SupplierPerformanceResult(
            rows=rows,
            total=len(rows),
            meta={
                "report_key": "supplier_performance",
                "from_date": from_date,
                "to_date": to_date,
                "population_current_only": True,
                "semantics_note": _SUPPLIER_PERFORMANCE_NOTE,
            },
        )

    # -- 7. sales analysis ----------------------------------------------------

    def sales_analysis(
        self,
        *,
        from_date: date | None = None,
        to_date: date | None = None,
        group_by: str = "customer",
    ) -> AnalysisResult:
        _validate_window(from_date, to_date, field="from_date")
        filters: list[Any] = [
            SalesInvoice.is_opening.is_(False),
            SalesInvoice.status != "VOID",
        ]
        if from_date is not None:
            filters.append(SalesInvoice.document_date >= from_date)
        if to_date is not None:
            filters.append(SalesInvoice.document_date <= to_date)
        invoices = list(
            self._session.execute(
                select(SalesInvoice)
                .where(*filters)
                .options(
                    selectinload(SalesInvoice.lines),
                    selectinload(SalesInvoice.charges),
                )
            )
            .scalars()
            .unique()
            .all()
        )
        accs: dict[Any, _AnalysisAcc] = {}
        for invoice in invoices:
            sign = Decimal("-1") if invoice.invoice_type == "CREDIT_NOTE" else Decimal("1")
            if group_by == "customer":
                acc = accs.setdefault(invoice.customer_id, _AnalysisAcc())
                for line in invoice.lines:
                    acc.add(sign * line.net_amount, sign * line.vat_amount)
                for charge in invoice.charges:
                    acc.add(
                        sign * charge.effective_amount,
                        sign * _charge_vat(charge),
                    )
                acc.documents.add(invoice.id)
            else:
                for line in invoice.lines:
                    acc = accs.setdefault(line.product_id, _AnalysisAcc())
                    acc.add(sign * line.net_amount, sign * line.vat_amount)
                    acc.documents.add(invoice.id)
        rows = self._analysis_rows(accs, group_by=group_by, party_model=Customer)
        return AnalysisResult(
            rows=rows,
            total=len(rows),
            meta={
                "report_key": "sales_analysis",
                "from_date": from_date,
                "to_date": to_date,
                "group_by": group_by,
                "semantics_note": _SALES_ANALYSIS_NOTE,
            },
        )

    # -- 8. purchase analysis -------------------------------------------------

    def purchase_analysis(
        self,
        *,
        from_date: date | None = None,
        to_date: date | None = None,
        group_by: str = "supplier",
    ) -> AnalysisResult:
        _validate_window(from_date, to_date, field="from_date")
        filters: list[Any] = [
            PurchaseInvoice.is_opening.is_(False),
            PurchaseInvoice.status != "VOID",
        ]
        if from_date is not None:
            filters.append(PurchaseInvoice.document_date >= from_date)
        if to_date is not None:
            filters.append(PurchaseInvoice.document_date <= to_date)
        invoices = list(
            self._session.execute(
                select(PurchaseInvoice)
                .where(*filters)
                .options(
                    selectinload(PurchaseInvoice.lines),
                    selectinload(PurchaseInvoice.charges),
                )
            )
            .scalars()
            .unique()
            .all()
        )
        debit_filters: list[Any] = [DebitNote.status == "POSTED"]
        if from_date is not None:
            debit_filters.append(DebitNote.document_date >= from_date)
        if to_date is not None:
            debit_filters.append(DebitNote.document_date <= to_date)
        debit_notes = list(
            self._session.execute(
                select(DebitNote).where(*debit_filters).options(selectinload(DebitNote.lines))
            )
            .scalars()
            .unique()
            .all()
        )
        accs: dict[Any, _AnalysisAcc] = {}
        for invoice in invoices:
            if group_by == "supplier":
                acc = accs.setdefault(invoice.supplier_id, _AnalysisAcc())
                for line in invoice.lines:
                    acc.add(line.net_amount, line.vat_amount)
                for charge in invoice.charges:
                    acc.add(charge.effective_amount, _charge_vat(charge))
                acc.documents.add(invoice.id)
            else:
                for line in invoice.lines:
                    acc = accs.setdefault(line.product_id, _AnalysisAcc())
                    acc.add(line.net_amount, line.vat_amount)
                    acc.documents.add(invoice.id)
        for note in debit_notes:
            if group_by == "supplier":
                acc = accs.setdefault(note.supplier_id, _AnalysisAcc())
                for dline in note.lines:
                    acc.add(-dline.net_amount, -dline.vat_amount)
                acc.documents.add(note.id)
            else:
                for dline in note.lines:
                    acc = accs.setdefault(dline.product_id, _AnalysisAcc())
                    acc.add(-dline.net_amount, -dline.vat_amount)
                    acc.documents.add(note.id)
        rows = self._analysis_rows(accs, group_by=group_by, party_model=Supplier)
        return AnalysisResult(
            rows=rows,
            total=len(rows),
            meta={
                "report_key": "purchase_analysis",
                "from_date": from_date,
                "to_date": to_date,
                "group_by": group_by,
                "semantics_note": _PURCHASE_ANALYSIS_NOTE,
            },
        )

    # -- shared analysis assembly ---------------------------------------------

    def _analysis_rows(
        self,
        accs: dict[Any, _AnalysisAcc],
        *,
        group_by: str,
        party_model: Any,
    ) -> list[AnalysisRow]:
        party_labels: dict[uuid.UUID, tuple[str | None, str | None]] = {}
        product_labels: dict[uuid.UUID, tuple[str, str, str | None, str | None]] = {}
        if group_by != "product" and accs:
            for party in self._session.execute(
                select(party_model).where(party_model.id.in_(list(accs)))
            ).scalars():
                party_labels[party.id] = (party.code, party.name)
        if group_by == "product" and accs:
            for product, category in self._session.execute(
                select(Product, ProductCategory)
                .join(ProductCategory, Product.category_code == ProductCategory.code)
                .where(Product.id.in_(list(accs)))
            ).all():
                product_labels[product.id] = (
                    product.sku,
                    product.description,
                    category.code,
                    category.name,
                )
        rows: list[AnalysisRow] = []
        for key, acc in accs.items():
            if group_by == "product":
                p_code, p_name, category_code, category_name = product_labels.get(
                    key, (str(key), str(key), None, None)
                )
                rows.append(
                    AnalysisRow(
                        party_id=None,
                        party_code=None,
                        party_name=None,
                        product_id=key,
                        product_code=p_code,
                        product_name=p_name,
                        category_code=category_code,
                        category_name=category_name,
                        net_amount=round_line_money(acc.net),
                        vat_amount=round_line_money(acc.vat),
                        document_count=len(acc.documents),
                    )
                )
            else:
                party_code, party_name = party_labels.get(key, (None, None))
                rows.append(
                    AnalysisRow(
                        party_id=key,
                        party_code=party_code,
                        party_name=party_name,
                        product_id=None,
                        product_code=None,
                        product_name=None,
                        category_code=None,
                        category_name=None,
                        net_amount=round_line_money(acc.net),
                        vat_amount=round_line_money(acc.vat),
                        document_count=len(acc.documents),
                    )
                )
        rows.sort(
            key=lambda r: (
                -r.net_amount,
                r.party_code or r.product_code or "",
                str(r.party_id or r.product_id or ""),
            )
        )
        return rows


def _charge_vat(charge: Any) -> Decimal:
    """VAT for one charge row via ``line_vat`` (null rate counts as zero)."""
    if charge.vat_rate_pct is None:
        return ZERO
    return line_vat(charge.effective_amount, charge.vat_rate_pct)


class _AnalysisAcc:
    def __init__(self) -> None:
        self.net = ZERO
        self.vat = ZERO
        self.documents: set[uuid.UUID] = set()

    def add(self, net: Decimal, vat: Decimal) -> None:
        self.net += net
        self.vat += vat


__all__ = [
    "INVENTORY_VALUATION_SEMANTICS",
    "AnalysisResult",
    "AnalysisRow",
    "DormantStockResult",
    "DormantStockRow",
    "InventoryValuationResult",
    "InventoryValuationRow",
    "OperationalReportService",
    "PurchaseOrderStatusResult",
    "PurchaseOrderStatusRow",
    "SalesOrderFulfilmentResult",
    "SalesOrderFulfilmentRow",
    "StockPositionResult",
    "StockPositionRow",
    "SupplierPerformanceResult",
    "SupplierPerformanceRow",
]
