"""Use cases for the planning domain (feature 18).

``ProductWarehousePolicyService`` reads policy rows through
``ProductWarehouseService`` and writes them only through the single
``update_planning_values`` path. ``ForecastService`` owns demand forecasts
(P2I-01) and accuracy against dispatched shipments (P2I-02).
``InventoryPositionService`` is the single inventory-position calculation
(P2I-07/08). ``SuggestionService`` generates reorder suggestions from
policies, positions and effective reorder points (P2I-09..11, P2I-16);
planned-PO suppression is a port (``PlannedPoSuppressor``) that feature 19
wires for real — the default stub never suppresses.
"""

from __future__ import annotations

import builtins
import calendar
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_CEILING, ROUND_DOWN, ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Protocol

from sqlalchemy import Date, cast, func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, UnprocessableError
from app.domains.catalog.models import ItemSupplier, Product, Uom
from app.domains.inventory.stock.models import InventoryBalance
from app.domains.partners.models import Supplier
from app.domains.planning.models import (
    FORECAST_PERIOD_TYPES,
    FORECAST_SOURCES,
    DemandForecast,
    ReorderSuggestion,
)
from app.domains.platform.audit import AuditService
from app.domains.platform.imports.reader import CsvReader
from app.domains.platform.quantity import (
    QUANTITY_QUANTUM,
    QUANTITY_SCALE,
    QuantityError,
    quantize_quantity,
    validate_quantity_precision,
)
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.purchasing.receiving.models import STATUS_POSTED as RECEIPT_STATUS_POSTED
from app.domains.purchasing.receiving.models import GoodsReceipt, GoodsReceiptLine
from app.domains.sales.fulfilment.models import (
    STATUS_DISPATCHED,
    SalesOrderAllocation,
    Shipment,
    ShipmentLine,
)
from app.domains.sales.orders.models import SalesOrder, SalesOrderLine
from app.domains.warehouse.models import Location, ProductWarehouse, Warehouse
from app.domains.warehouse.service import LocationService, ProductWarehouseService

FORECAST_IMPORT_MAX_ROWS = 10_000
FORECAST_IMPORT_REQUIRED_COLUMNS = (
    "product_code",
    "warehouse_code",
    "period_type",
    "period_start",
    "quantity",
)
FORECAST_IMPORT_COLUMNS = (*FORECAST_IMPORT_REQUIRED_COLUMNS, "confidence", "source")


# ---------------------------------------------------------------------------
# Shared derivations: precisions, forecasts, effective reorder point, lead time
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EffectiveReorderPoint:
    """The reorder point a policy actually uses, plus why it may not exist."""

    effective_reorder_point: Decimal | None
    rop_flags: tuple[str, ...]
    forecast: DemandForecast | None = None


@dataclass(frozen=True)
class PolicyDerivation:
    """Effective ROP plus display-only actual lead time for one policy."""

    effective_reorder_point: Decimal | None
    rop_flags: tuple[str, ...]
    actual_lead_time_days: Decimal | None
    forecast: DemandForecast | None = None


def _month_start(day: date) -> date:
    return date(day.year, day.month, 1)


def _add_month_start(day: date, months: int) -> date:
    month_index = day.month - 1 + months
    return date(day.year + month_index // 12, month_index % 12 + 1, 1)


def _week_start(day: date) -> date:
    return day - timedelta(days=day.weekday())


def _days_in_period(period_type: str, period_start: date) -> int:
    if period_type == "WEEK":
        return 7
    return calendar.monthrange(period_start.year, period_start.month)[1]


def _product_precision_map(
    session: Session, product_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, int]:
    if not product_ids:
        return {}
    rows = session.execute(
        select(Product.id, Uom.precision)
        .join(Uom, Product.uom_id == Uom.id)
        .where(Product.id.in_(list(product_ids)))
    ).all()
    return {product_id: int(precision) for product_id, precision in rows}


def _forecasts_by_pair(
    session: Session, pairs: Sequence[tuple[uuid.UUID, uuid.UUID]]
) -> dict[tuple[uuid.UUID, uuid.UUID], list[DemandForecast]]:
    grouped: dict[tuple[uuid.UUID, uuid.UUID], list[DemandForecast]] = {pair: [] for pair in pairs}
    if not pairs:
        return grouped
    product_ids = {pair[0] for pair in pairs}
    warehouse_ids = {pair[1] for pair in pairs}
    rows = (
        session.execute(
            select(DemandForecast).where(
                DemandForecast.product_id.in_(product_ids),
                DemandForecast.warehouse_id.in_(warehouse_ids),
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        key = (row.product_id, row.warehouse_id)
        if key in grouped:
            grouped[key].append(row)
    return grouped


def _select_forecast(forecasts: Sequence[DemandForecast], today: date) -> DemandForecast | None:
    """Forecast precedence: current MONTH, current WEEK, earliest future MONTH,
    earliest future WEEK. Future means a period_start after the current
    period's start for that type."""

    month_start = _month_start(today)
    week_start = _week_start(today)
    monthly = [row for row in forecasts if row.period_type == "MONTH"]
    weekly = [row for row in forecasts if row.period_type == "WEEK"]
    current_month = next((row for row in monthly if row.period_start == month_start), None)
    if current_month is not None:
        return current_month
    current_week = next((row for row in weekly if row.period_start == week_start), None)
    if current_week is not None:
        return current_week
    future_monthly = [row for row in monthly if row.period_start > month_start]
    if future_monthly:
        return min(future_monthly, key=lambda row: row.period_start)
    future_weekly = [row for row in weekly if row.period_start > week_start]
    if future_weekly:
        return min(future_weekly, key=lambda row: row.period_start)
    return None


def _effective_for_link(
    *,
    link: ProductWarehouse,
    forecasts: Sequence[DemandForecast],
    precision: int,
    today: date,
) -> EffectiveReorderPoint:
    method = (link.planning_method or "MANUAL").strip().upper()
    if method != "CALCULATED":
        if link.reorder_point is None:
            return EffectiveReorderPoint(None, ("ROP_MISSING",))
        return EffectiveReorderPoint(link.reorder_point, ())
    if link.lead_time_days is None:
        return EffectiveReorderPoint(None, ("NO_LEAD_TIME",))
    forecast = _select_forecast(forecasts, today)
    if forecast is None:
        return EffectiveReorderPoint(None, ("NO_FORECAST",))
    days = Decimal(_days_in_period(forecast.period_type, forecast.period_start))
    average_daily_demand = forecast.quantity / days
    effective = quantize_quantity(
        link.safety_stock + average_daily_demand * Decimal(link.lead_time_days),
        precision,
    )
    return EffectiveReorderPoint(effective, (), forecast)


def _actual_lead_time_map(
    session: Session, links: Sequence[ProductWarehouse]
) -> dict[uuid.UUID, Decimal | None]:
    """Mean (receipt_date - PO order_date) days per policy (P2I-06).

    Display-only: never feeds the reorder point. Scope is the policy's
    warehouse via the goods-receipt header warehouse (falling back to the
    PO warehouse when the header warehouse is null), posted receipts only.
    """

    result: dict[uuid.UUID, Decimal | None] = {link.id: None for link in links}
    if not links:
        return result
    pairs = {(link.product_id, link.warehouse_id) for link in links}
    product_ids = {pair[0] for pair in pairs}
    warehouse_ids = {pair[1] for pair in pairs}
    rows = session.execute(
        select(
            GoodsReceiptLine.product_id,
            GoodsReceipt.warehouse_id,
            PurchaseOrder.warehouse_id,
            GoodsReceipt.receipt_date,
            PurchaseOrder.order_date,
        )
        .join(GoodsReceipt, GoodsReceiptLine.goods_receipt_id == GoodsReceipt.id)
        .join(PurchaseOrder, GoodsReceipt.purchase_order_id == PurchaseOrder.id)
        .where(
            GoodsReceipt.status == RECEIPT_STATUS_POSTED,
            GoodsReceiptLine.product_id.in_(product_ids),
            or_(
                GoodsReceipt.warehouse_id.in_(warehouse_ids),
                PurchaseOrder.warehouse_id.in_(warehouse_ids),
            ),
        )
    ).all()
    totals: dict[tuple[uuid.UUID, uuid.UUID], tuple[int, int]] = {}
    for product_id, receipt_warehouse, po_warehouse, receipt_date, order_date in rows:
        effective_warehouse = receipt_warehouse or po_warehouse
        if effective_warehouse is None:
            continue
        key = (product_id, effective_warehouse)
        if key not in pairs:
            continue
        days = (receipt_date - order_date).days
        total, count = totals.get(key, (0, 0))
        totals[key] = (total + days, count + 1)
    for link in links:
        total_count = totals.get((link.product_id, link.warehouse_id))
        if total_count is None:
            continue
        total, count = total_count
        mean = (Decimal(total) / Decimal(count)).quantize(QUANTITY_QUANTUM, rounding=ROUND_HALF_UP)
        result[link.id] = mean
    return result


def ceil_to_multiple(value: Decimal, multiple: Decimal | None) -> Decimal:
    """Round ``value`` up to the nearest multiple of ``multiple`` (or 1)."""

    step = multiple if multiple is not None and multiple > 0 else Decimal("1")
    units = (value / step).to_integral_value(rounding=ROUND_CEILING)
    return units * step


# ---------------------------------------------------------------------------
# Policy service (chunk 1 writes; chunk 2 derivations on reads)
# ---------------------------------------------------------------------------


class ProductWarehousePolicyService:
    """Reorder-policy reads and updates for one product/warehouse row."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._links = ProductWarehouseService(session)

    def get(self, link_id: uuid.UUID) -> ProductWarehouse:
        return self._links.get(link_id)

    def list(
        self,
        *,
        offset: int,
        limit: int,
        product_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
    ) -> tuple[list[ProductWarehouse], int]:
        return self._links.list(
            offset=offset,
            limit=limit,
            product_id=product_id,
            warehouse_id=warehouse_id,
        )

    def update(
        self,
        *,
        actor: str,
        link_id: uuid.UUID,
        values: Mapping[str, object],
        request_id: str | None = None,
    ) -> ProductWarehouse:
        """Apply the sent planning values through the single write path."""
        return self._links.update_planning_values(
            actor=actor,
            link_id=link_id,
            values=values,
            request_id=request_id,
        )

    def effective_for_links(
        self, links: Sequence[ProductWarehouse], *, today: date | None = None
    ) -> dict[uuid.UUID, EffectiveReorderPoint]:
        effective_today = today or date.today()
        if not links:
            return {}
        pairs = [(link.product_id, link.warehouse_id) for link in links]
        precisions = _product_precision_map(
            self._session, list({link.product_id for link in links})
        )
        forecasts = _forecasts_by_pair(self._session, pairs)
        return {
            link.id: _effective_for_link(
                link=link,
                forecasts=forecasts.get((link.product_id, link.warehouse_id), []),
                precision=precisions.get(link.product_id, QUANTITY_SCALE),
                today=effective_today,
            )
            for link in links
        }

    def actual_lead_times_for_links(
        self, links: Sequence[ProductWarehouse]
    ) -> dict[uuid.UUID, Decimal | None]:
        return _actual_lead_time_map(self._session, links)

    def derive_for_links(
        self, links: Sequence[ProductWarehouse], *, today: date | None = None
    ) -> dict[uuid.UUID, PolicyDerivation]:
        effective = self.effective_for_links(links, today=today)
        actuals = _actual_lead_time_map(self._session, links)
        return {
            link.id: PolicyDerivation(
                effective_reorder_point=effective[link.id].effective_reorder_point,
                rop_flags=effective[link.id].rop_flags,
                actual_lead_time_days=actuals.get(link.id),
                forecast=effective[link.id].forecast,
            )
            for link in links
        }


# ---------------------------------------------------------------------------
# Forecasts (P2I-01) and accuracy (P2I-02)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ForecastImportRejected:
    row: int
    message: str


@dataclass(frozen=True)
class ForecastImportOutcome:
    created: int
    updated: int
    unchanged: int
    rejected: list[ForecastImportRejected] = field(default_factory=list)


@dataclass(frozen=True)
class ForecastAccuracyRow:
    product_id: uuid.UUID
    product_code: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    period_type: str
    period_start: date
    forecast_quantity: Decimal
    actual_quantity: Decimal
    accuracy: Decimal | None


def _normalise_period_type(value: object) -> str:
    if not isinstance(value, str) or value.strip().upper() not in FORECAST_PERIOD_TYPES:
        raise UnprocessableError(
            "period_type must be MONTH or WEEK.", details={"field": "period_type"}
        )
    return value.strip().upper()


def _validate_period_start(period_type: str, period_start: date) -> None:
    if period_type == "MONTH" and period_start.day != 1:
        raise UnprocessableError(
            "MONTH period_start must be the first day of the month.",
            details={"field": "period_start"},
        )
    if period_type == "WEEK" and period_start.weekday() != 0:
        raise UnprocessableError(
            "WEEK period_start must be a Monday.",
            details={"field": "period_start"},
        )


def _validate_confidence(value: object) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise UnprocessableError(
            "confidence must be a whole number between 0 and 100.",
            details={"field": "confidence"},
        )
    if value < 0 or value > 100:
        raise UnprocessableError(
            "confidence must be between 0 and 100.", details={"field": "confidence"}
        )
    return value


def _normalise_source(value: object) -> str:
    if not isinstance(value, str) or value.strip().upper() not in FORECAST_SOURCES:
        raise UnprocessableError(
            "source must be MANUAL, STATISTICAL or PROMOTIONAL.",
            details={"field": "source"},
        )
    return value.strip().upper()


def _validate_forecast_quantity(value: Decimal, precision: int) -> Decimal:
    try:
        return validate_quantity_precision(value, precision, allow_zero=True, allow_negative=False)
    except QuantityError as exc:
        raise UnprocessableError(f"quantity: {exc}", details={"field": "quantity"}) from exc


def _enumerate_periods(period_type: str, period_start: date, period_stop: date) -> list[date]:
    """Period starts from ``period_start`` to ``period_stop`` inclusive.

    Both bounds are aligned by validation, so the stop is always exactly
    reachable by stepping whole calendar months or whole weeks.
    """

    starts: list[date] = []
    current = period_start
    while current <= period_stop:
        starts.append(current)
        if period_type == "MONTH":
            current = _add_month_start(current, 1)
        else:
            current = current + timedelta(days=7)
    return starts


def _forecast_snapshot(row: DemandForecast) -> dict[str, object]:
    return {
        "product_id": row.product_id,
        "warehouse_id": row.warehouse_id,
        "period_type": row.period_type,
        "period_start": row.period_start,
        "quantity": row.quantity,
        "confidence": row.confidence,
        "source": row.source,
        "version": row.version,
    }


class ForecastService:
    """Demand-forecast entry, import and accuracy (P2I-01, P2I-02)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, forecast_id: uuid.UUID) -> DemandForecast:
        row = self._session.get(DemandForecast, forecast_id)
        if row is None:
            raise NotFoundError("Demand forecast not found.")
        return row

    def list(
        self,
        *,
        offset: int,
        limit: int,
        product_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        period_type: str | None = None,
        period_start_from: date | None = None,
        period_start_to: date | None = None,
    ) -> tuple[list[DemandForecast], int]:
        filters: list[object] = []
        if product_id is not None:
            filters.append(DemandForecast.product_id == product_id)
        if warehouse_id is not None:
            filters.append(DemandForecast.warehouse_id == warehouse_id)
        if period_type is not None:
            filters.append(DemandForecast.period_type == _normalise_period_type(period_type))
        if period_start_from is not None:
            filters.append(DemandForecast.period_start >= period_start_from)
        if period_start_to is not None:
            filters.append(DemandForecast.period_start <= period_start_to)
        if (
            period_start_from is not None
            and period_start_to is not None
            and period_start_from > period_start_to
        ):
            raise UnprocessableError(
                "period_start_from must not be after period_start_to.",
                details={"field": "period_start_from"},
            )
        total = self._session.execute(
            select(func.count()).select_from(DemandForecast).where(*filters)  # type: ignore[arg-type]
        ).scalar_one()
        rows = (
            self._session.execute(
                select(DemandForecast)
                .where(*filters)  # type: ignore[arg-type]
                .order_by(
                    DemandForecast.period_start,
                    DemandForecast.product_id,
                    DemandForecast.warehouse_id,
                    DemandForecast.id,
                )
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def _precision_for_product(self, product: Product) -> int:
        uom = self._session.get(Uom, product.uom_id)
        return uom.precision if uom is not None else QUANTITY_SCALE

    def upsert(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        period_type: str,
        period_start: date,
        quantity: Decimal,
        confidence: int | None,
        source: str,
        request_id: str | None = None,
    ) -> tuple[DemandForecast, str]:
        """Create or update the live forecast for its unique key.

        Returns ``(row, outcome)`` with outcome ``created``/``updated``/
        ``unchanged``. The version bumps only when a value actually changes.
        """

        product = self._session.get(Product, product_id)
        if product is None:
            raise UnprocessableError("Product does not exist.", details={"field": "product_id"})
        if self._session.get(Warehouse, warehouse_id) is None:
            raise UnprocessableError("Warehouse does not exist.", details={"field": "warehouse_id"})
        checked_type = _normalise_period_type(period_type)
        _validate_period_start(checked_type, period_start)
        checked_quantity = _validate_forecast_quantity(
            quantity, self._precision_for_product(product)
        )
        checked_confidence = _validate_confidence(confidence)
        checked_source = _normalise_source(source)
        existing = self._session.execute(
            select(DemandForecast).where(
                DemandForecast.product_id == product_id,
                DemandForecast.warehouse_id == warehouse_id,
                DemandForecast.period_type == checked_type,
                DemandForecast.period_start == period_start,
            )
        ).scalar_one_or_none()
        if existing is None:
            row = DemandForecast(
                product_id=product_id,
                warehouse_id=warehouse_id,
                period_type=checked_type,
                period_start=period_start,
                quantity=checked_quantity,
                confidence=checked_confidence,
                source=checked_source,
                version=1,
                created_by=actor,
                updated_by=actor,
            )
            self._session.add(row)
            self._session.flush()
            self._audit.record(
                actor=actor,
                action="planning.forecast_created",
                entity_type="demand_forecast",
                entity_id=str(row.id),
                after=_forecast_snapshot(row),
                request_id=request_id,
            )
            self._session.flush()
            return row, "created"
        if (
            existing.quantity == checked_quantity
            and existing.confidence == checked_confidence
            and existing.source == checked_source
        ):
            return existing, "unchanged"
        before = _forecast_snapshot(existing)
        existing.quantity = checked_quantity
        existing.confidence = checked_confidence
        existing.source = checked_source
        existing.version += 1
        existing.updated_by = actor
        self._audit.record(
            actor=actor,
            action="planning.forecast_updated",
            entity_type="demand_forecast",
            entity_id=str(existing.id),
            before=before,
            after=_forecast_snapshot(existing),
            request_id=request_id,
        )
        self._session.flush()
        return existing, "updated"

    def upsert_range(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        period_type: str,
        period_start: date,
        period_stop: date,
        quantity: Decimal,
        confidence: int | None,
        source: str,
        request_id: str | None = None,
    ) -> tuple[builtins.list[DemandForecast], int, int, int]:
        """Upsert one forecast per period across ``[period_start, period_stop]``.

        ``quantity`` is the total for the whole range. Each period is written
        through :meth:`upsert` so validation, audit events and version bumps
        behave exactly like single-period entry. Returns
        ``(rows, created, updated, unchanged)``.
        """

        product = self._session.get(Product, product_id)
        if product is None:
            raise UnprocessableError("Product does not exist.", details={"field": "product_id"})
        if self._session.get(Warehouse, warehouse_id) is None:
            raise UnprocessableError("Warehouse does not exist.", details={"field": "warehouse_id"})
        checked_type = _normalise_period_type(period_type)
        _validate_period_start(checked_type, period_start)
        if checked_type == "MONTH" and period_stop.day != 1:
            raise UnprocessableError(
                "MONTH period_stop must be the first day of the month.",
                details={"field": "period_stop"},
            )
        if checked_type == "WEEK" and period_stop.weekday() != 0:
            raise UnprocessableError(
                "WEEK period_stop must be a Monday.", details={"field": "period_stop"}
            )
        if period_stop < period_start:
            raise UnprocessableError(
                "The stop date must not be before the start date.",
                details={"field": "period_stop"},
            )
        precision = self._precision_for_product(product)
        checked_total = _validate_forecast_quantity(quantity, precision)
        period_starts = _enumerate_periods(checked_type, period_start, period_stop)
        quantum = Decimal(1).scaleb(-precision)
        share = (checked_total / Decimal(len(period_starts))).quantize(quantum, rounding=ROUND_DOWN)
        rows: builtins.list[DemandForecast] = []
        created = updated = unchanged = 0
        last_index = len(period_starts) - 1
        for index, start in enumerate(period_starts):
            # Rows 1..n-1 get the floored share; the final row absorbs
            # total - share * (n - 1) so the rows sum exactly to the total.
            period_quantity = checked_total - share * last_index if index == last_index else share
            row, outcome = self.upsert(
                actor=actor,
                product_id=product_id,
                warehouse_id=warehouse_id,
                period_type=checked_type,
                period_start=start,
                quantity=period_quantity,
                confidence=confidence,
                source=source,
                request_id=request_id,
            )
            rows.append(row)
            if outcome == "created":
                created += 1
            elif outcome == "updated":
                updated += 1
            else:
                unchanged += 1
        return rows, created, updated, unchanged

    def update(
        self,
        *,
        actor: str,
        forecast_id: uuid.UUID,
        values: Mapping[str, object],
        request_id: str | None = None,
    ) -> tuple[DemandForecast, str]:
        """Patch quantity/confidence/source only; bump only on real change."""

        row = self.get(forecast_id)
        product = self._session.get(Product, row.product_id)
        precision = self._precision_for_product(product) if product is not None else QUANTITY_SCALE
        new_quantity = row.quantity
        if "quantity" in values:
            raw = values["quantity"]
            if isinstance(raw, bool) or not isinstance(raw, (Decimal, int)):
                raise UnprocessableError(
                    "quantity must be a number.", details={"field": "quantity"}
                )
            new_quantity = _validate_forecast_quantity(Decimal(raw), precision)
        new_confidence = row.confidence
        if "confidence" in values:
            new_confidence = _validate_confidence(values["confidence"])
        new_source = row.source
        if "source" in values:
            if values["source"] is None:
                raise UnprocessableError("source must not be null.", details={"field": "source"})
            new_source = _normalise_source(values["source"])
        if (
            new_quantity == row.quantity
            and new_confidence == row.confidence
            and new_source == row.source
        ):
            return row, "unchanged"
        before = _forecast_snapshot(row)
        row.quantity = new_quantity
        row.confidence = new_confidence
        row.source = new_source
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="planning.forecast_updated",
            entity_type="demand_forecast",
            entity_id=str(row.id),
            before=before,
            after=_forecast_snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row, "updated"

    def import_csv(
        self, *, actor: str, content: bytes, request_id: str | None = None
    ) -> ForecastImportOutcome:
        """Partial-success CSV import: valid rows commit, bad rows rejected."""

        document = CsvReader(max_rows=FORECAST_IMPORT_MAX_ROWS).read(content)
        lowered_headers = tuple(header.strip().lower() for header in document.headers)
        missing = [c for c in FORECAST_IMPORT_REQUIRED_COLUMNS if c not in lowered_headers]
        if missing or not lowered_headers:
            raise UnprocessableError(
                "Missing required column(s): "
                + ", ".join(missing or list(FORECAST_IMPORT_REQUIRED_COLUMNS))
                + ". Expected columns: "
                + ", ".join(FORECAST_IMPORT_COLUMNS)
                + ".",
                details={
                    "field": "headers",
                    "missing_columns": missing or list(FORECAST_IMPORT_REQUIRED_COLUMNS),
                    "expected_columns": list(FORECAST_IMPORT_COLUMNS),
                },
            )
        if len(set(lowered_headers)) != len(lowered_headers):
            raise UnprocessableError(
                "Duplicate column(s) after lowercasing headers. Expected columns: "
                + ", ".join(FORECAST_IMPORT_COLUMNS)
                + ".",
                details={"field": "headers", "expected_columns": list(FORECAST_IMPORT_COLUMNS)},
            )
        rejected: list[ForecastImportRejected] = []
        for error in document.errors:
            if error.row <= 1:
                raise UnprocessableError(
                    f"Invalid CSV header: {error.message} Expected columns: "
                    + ", ".join(FORECAST_IMPORT_COLUMNS)
                    + ".",
                    details={
                        "field": "headers",
                        "expected_columns": list(FORECAST_IMPORT_COLUMNS),
                    },
                )
            rejected.append(ForecastImportRejected(row=error.row, message=error.message))
        created = updated = unchanged = 0
        product_cache: dict[str, Product | None] = {}
        warehouse_cache: dict[str, Warehouse | None] = {}
        for csv_row in document.rows:
            values = {key.strip().lower(): value for key, value in csv_row.values.items()}
            try:
                product_code = values.get("product_code", "").strip()
                if not product_code:
                    raise UnprocessableError(
                        "product_code is required.", details={"field": "product_code"}
                    )
                warehouse_code = values.get("warehouse_code", "").strip()
                if not warehouse_code:
                    raise UnprocessableError(
                        "warehouse_code is required.", details={"field": "warehouse_code"}
                    )
                product_key = product_code.upper()
                if product_key not in product_cache:
                    product_cache[product_key] = self._session.execute(
                        select(Product).where(func.upper(Product.sku) == product_key)
                    ).scalar_one_or_none()
                product = product_cache[product_key]
                if product is None:
                    raise UnprocessableError(
                        f"Unknown product_code {product_code!r}.",
                        details={"field": "product_code"},
                    )
                warehouse_key = warehouse_code.upper()
                if warehouse_key not in warehouse_cache:
                    warehouse_cache[warehouse_key] = self._session.execute(
                        select(Warehouse).where(func.upper(Warehouse.code) == warehouse_key)
                    ).scalar_one_or_none()
                warehouse = warehouse_cache[warehouse_key]
                if warehouse is None:
                    raise UnprocessableError(
                        f"Unknown warehouse_code {warehouse_code!r}.",
                        details={"field": "warehouse_code"},
                    )
                checked_type = _normalise_period_type(values.get("period_type", ""))
                raw_start = values.get("period_start", "").strip()
                try:
                    period_start = date.fromisoformat(raw_start)
                except ValueError as exc:
                    raise UnprocessableError(
                        f"period_start {raw_start!r} is not a valid date.",
                        details={"field": "period_start"},
                    ) from exc
                raw_quantity = values.get("quantity", "").strip()
                try:
                    quantity = Decimal(raw_quantity)
                except InvalidOperation as exc:
                    raise UnprocessableError(
                        f"quantity {raw_quantity!r} is not a number.",
                        details={"field": "quantity"},
                    ) from exc
                if not quantity.is_finite():
                    raise UnprocessableError(
                        "quantity must be a finite number.", details={"field": "quantity"}
                    )
                raw_confidence = values.get("confidence", "").strip()
                confidence: int | None = None
                if raw_confidence:
                    try:
                        confidence = int(raw_confidence)
                    except ValueError as exc:
                        raise UnprocessableError(
                            f"confidence {raw_confidence!r} is not a whole number.",
                            details={"field": "confidence"},
                        ) from exc
                raw_source = values.get("source", "").strip()
                source = raw_source.upper() if raw_source else "MANUAL"
                _row, outcome = self.upsert(
                    actor=actor,
                    product_id=product.id,
                    warehouse_id=warehouse.id,
                    period_type=checked_type,
                    period_start=period_start,
                    quantity=quantity,
                    confidence=confidence,
                    source=source,
                    request_id=request_id,
                )
            except UnprocessableError as exc:
                rejected.append(ForecastImportRejected(row=csv_row.row_number, message=exc.message))
                continue
            if outcome == "created":
                created += 1
            elif outcome == "updated":
                updated += 1
            else:
                unchanged += 1
        rejected.sort(key=lambda item: item.row)
        return ForecastImportOutcome(
            created=created, updated=updated, unchanged=unchanged, rejected=rejected
        )

    def accuracy(
        self,
        *,
        period_type: str = "MONTH",
        period_from: date | None = None,
        period_to: date | None = None,
        product_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
    ) -> builtins.list[ForecastAccuracyRow]:
        """Forecast vs dispatched-shipment actuals (P2I-02).

        Rows are driven by forecasts in [period_from, period_to]; actuals
        with no forecast are omitted. Actual 0 yields a null accuracy.
        """

        checked_type = _normalise_period_type(period_type)
        if period_from is not None and period_to is not None and period_from > period_to:
            raise UnprocessableError(
                "period_from must not be after period_to.", details={"field": "period_from"}
            )
        forecast_filters: list[object] = [
            DemandForecast.period_type == checked_type,
        ]
        if period_from is not None:
            forecast_filters.append(DemandForecast.period_start >= period_from)
        if period_to is not None:
            forecast_filters.append(DemandForecast.period_start <= period_to)
        if product_id is not None:
            forecast_filters.append(DemandForecast.product_id == product_id)
        if warehouse_id is not None:
            forecast_filters.append(DemandForecast.warehouse_id == warehouse_id)
        forecasts = list(
            self._session.execute(
                select(DemandForecast).where(*forecast_filters)  # type: ignore[arg-type]
            )
            .scalars()
            .all()
        )
        if not forecasts:
            return []
        event_day = func.coalesce(Shipment.dispatch_date, cast(Shipment.dispatched_at, Date))
        bucket = cast(
            func.date_trunc("month" if checked_type == "MONTH" else "week", event_day), Date
        )
        actual_filters: list[object] = [Shipment.status == STATUS_DISPATCHED]
        if period_from is not None:
            actual_filters.append(bucket >= period_from)
        if period_to is not None:
            actual_filters.append(bucket <= period_to)
        if product_id is not None:
            actual_filters.append(ShipmentLine.product_id == product_id)
        if warehouse_id is not None:
            actual_filters.append(Shipment.warehouse_id == warehouse_id)
        actual_rows = self._session.execute(
            select(
                ShipmentLine.product_id,
                Shipment.warehouse_id,
                bucket.label("bucket"),
                func.sum(func.coalesce(ShipmentLine.quantity_shipped, Decimal("0"))),
            )
            .join(Shipment, ShipmentLine.shipment_id == Shipment.id)
            .where(*actual_filters)  # type: ignore[arg-type]
            .group_by(ShipmentLine.product_id, Shipment.warehouse_id, bucket)
        ).all()
        actuals: dict[tuple[uuid.UUID, uuid.UUID, date], Decimal] = {}
        for actual_product, actual_warehouse, actual_bucket, total in actual_rows:
            bucket_date = actual_bucket if isinstance(actual_bucket, date) else None
            if bucket_date is None:
                continue
            actuals[(actual_product, actual_warehouse, bucket_date)] = (
                Decimal(str(total)) if total is not None else Decimal("0")
            )
        product_codes = {
            row.id: row.sku
            for row in self._session.execute(
                select(Product).where(Product.id.in_({row.product_id for row in forecasts}))
            )
            .scalars()
            .all()
        }
        warehouse_codes = {
            row.id: row.code
            for row in self._session.execute(
                select(Warehouse).where(Warehouse.id.in_({row.warehouse_id for row in forecasts}))
            )
            .scalars()
            .all()
        }
        result: builtins.list[ForecastAccuracyRow] = []
        for forecast in forecasts:
            key = (forecast.product_id, forecast.warehouse_id, forecast.period_start)
            actual = actuals.get(key, Decimal("0"))
            accuracy_value: Decimal | None = None
            if actual != 0:
                raw = Decimal("1") - (abs(actual - forecast.quantity) / actual)
                accuracy_value = raw.quantize(QUANTITY_QUANTUM, rounding=ROUND_HALF_UP)
            result.append(
                ForecastAccuracyRow(
                    product_id=forecast.product_id,
                    product_code=product_codes.get(forecast.product_id, ""),
                    warehouse_id=forecast.warehouse_id,
                    warehouse_code=warehouse_codes.get(forecast.warehouse_id, ""),
                    period_type=forecast.period_type,
                    period_start=forecast.period_start,
                    forecast_quantity=forecast.quantity,
                    actual_quantity=actual,
                    accuracy=accuracy_value,
                )
            )
        result.sort(key=lambda row: (row.period_start, row.product_code, row.warehouse_code))
        return result


# ---------------------------------------------------------------------------
# Inventory position (P2I-07, P2I-08)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class InventoryPosition:
    link_id: uuid.UUID | None
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    sellable_on_hand: Decimal
    allocated: Decimal
    available: Decimal
    backordered: Decimal
    committed: Decimal
    on_order: Decimal
    inventory_position: Decimal


class InventoryPositionService:
    """The single inventory-position calculation (P2I-07).

    ``inventory_position = sellable_on_hand - allocated + on_order`` where
    sellable stock excludes virtual locations (P2I-08). ``committed`` is
    allocated + backordered. Bulk paths issue grouped queries only — never
    a per-pair query fan-out.
    """

    def __init__(self, session: Session) -> None:
        self._session = session

    def get(self, product_id: uuid.UUID, warehouse_id: uuid.UUID) -> InventoryPosition:
        return self.bulk([(product_id, warehouse_id)])[(product_id, warehouse_id)]

    def get_for_link(self, link: ProductWarehouse) -> InventoryPosition:
        return self.get(link.product_id, link.warehouse_id)

    def bulk_for_links(
        self, links: Sequence[ProductWarehouse]
    ) -> dict[tuple[uuid.UUID, uuid.UUID], InventoryPosition]:
        return self.bulk([(link.product_id, link.warehouse_id) for link in links])

    def bulk(
        self, pairs: Sequence[tuple[uuid.UUID, uuid.UUID]]
    ) -> dict[tuple[uuid.UUID, uuid.UUID], InventoryPosition]:
        requested: dict[tuple[uuid.UUID, uuid.UUID], None] = {}
        for pair in pairs:
            requested.setdefault(pair, None)
        if not requested:
            return {}
        product_ids = {pair[0] for pair in requested}
        warehouse_ids = {pair[1] for pair in requested}
        zero = Decimal("0")
        # Sellable on hand: house predicate via LocationService (verified in
        # warehouse/service.py: location_type not in VIRTUAL_LOCATION_TYPES,
        # is_virtual false, is_active true).
        sellable: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {pair: zero for pair in requested}
        sellable_filters: list[object] = [
            InventoryBalance.product_id.in_(product_ids),
            Location.warehouse_id.in_(warehouse_ids),
            *LocationService.sellable_location_filter(),
        ]
        for product_id, warehouse_id, total in self._session.execute(
            select(
                InventoryBalance.product_id,
                Location.warehouse_id,
                func.sum(InventoryBalance.on_hand),
            )
            .join(Location, InventoryBalance.location_id == Location.id)
            .where(*sellable_filters)  # type: ignore[arg-type]
            .group_by(InventoryBalance.product_id, Location.warehouse_id)
        ).all():
            key = (product_id, warehouse_id)
            if key in sellable:
                sellable[key] = Decimal(str(total)) if total is not None else zero
        # Allocated: ACTIVE sales-order allocation rows (stock UoM).
        allocated: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {pair: zero for pair in requested}
        for product_id, warehouse_id, total in self._session.execute(
            select(
                SalesOrderAllocation.product_id,
                SalesOrderAllocation.warehouse_id,
                func.sum(SalesOrderAllocation.quantity),
            )
            .where(
                SalesOrderAllocation.state == "ACTIVE",
                SalesOrderAllocation.product_id.in_(product_ids),
                SalesOrderAllocation.warehouse_id.in_(warehouse_ids),
            )
            .group_by(SalesOrderAllocation.product_id, SalesOrderAllocation.warehouse_id)
        ).all():
            key = (product_id, warehouse_id)
            if key in allocated:
                allocated[key] = Decimal(str(total)) if total is not None else zero
        # On order and link identity from the product/warehouse row.
        links_by_pair: dict[tuple[uuid.UUID, uuid.UUID], ProductWarehouse] = {}
        for link_row in (
            self._session.execute(
                select(ProductWarehouse).where(
                    ProductWarehouse.product_id.in_(product_ids),
                    ProductWarehouse.warehouse_id.in_(warehouse_ids),
                )
            )
            .scalars()
            .all()
        ):
            key = (link_row.product_id, link_row.warehouse_id)
            if key in requested:
                links_by_pair[key] = link_row
        # Backordered: expression-for-expression copy of fulfilment's
        # ``auto_allocate_on_receipt`` definition (sales/fulfilment/
        # services.py lines 262-298; ``open_quantity`` at sales/orders/
        # models.py lines 451-454): SO status in (30, 40); stock lines
        # only; warehouse = line warehouse or order warehouse; outstanding
        # (entered UoM) = (quantity - fulfilled - closed) - allocated;
        # stock = outstanding x sales_uom_conversion; clamp per line > 0.
        # Known limitation: status 50+ short-picks are excluded (house v1
        # behaviour) because only statuses 30/40 are candidate orders.
        backordered: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {pair: zero for pair in requested}
        candidate_rows = self._session.execute(
            select(SalesOrderLine, SalesOrder.warehouse_id)
            .join(SalesOrder, SalesOrderLine.sales_order_id == SalesOrder.id)
            .where(
                SalesOrder.status.in_((30, 40)),
                SalesOrderLine.product_id.in_(product_ids),
            )
        ).all()
        for line, order_warehouse_id in candidate_rows:
            if not line.is_stock_line:
                continue
            line_warehouse_id = line.warehouse_id or order_warehouse_id
            if line_warehouse_id is None:
                continue
            key = (line.product_id, line_warehouse_id)
            if key not in requested:
                continue
            outstanding_entered = line.open_quantity - line.quantity_allocated
            if outstanding_entered <= 0:
                continue
            stock_quantity = (outstanding_entered * line.sales_uom_conversion).quantize(
                QUANTITY_QUANTUM, rounding=ROUND_HALF_UP
            )
            if stock_quantity > 0:
                backordered[key] = backordered[key] + stock_quantity
        result: dict[tuple[uuid.UUID, uuid.UUID], InventoryPosition] = {}
        for pair in requested:
            product_id, warehouse_id = pair
            pair_link = links_by_pair.get(pair)
            on_order = pair_link.on_order_qty if pair_link is not None else zero
            available = sellable[pair] - allocated[pair]
            result[pair] = InventoryPosition(
                link_id=pair_link.id if pair_link is not None else None,
                product_id=product_id,
                warehouse_id=warehouse_id,
                sellable_on_hand=sellable[pair],
                allocated=allocated[pair],
                available=available,
                backordered=backordered[pair],
                committed=allocated[pair] + backordered[pair],
                on_order=on_order,
                inventory_position=available + on_order,
            )
        return result


# ---------------------------------------------------------------------------
# Reorder suggestions (P2I-09..11, P2I-16)
# ---------------------------------------------------------------------------


class PlannedPoSuppressor(Protocol):
    """Feature 19 port: True when an active planned PO covers this line."""

    def __call__(
        self,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        supplier_id: uuid.UUID | None,
    ) -> bool: ...


class _NoPlannedPoSuppressor:
    def __call__(
        self,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        supplier_id: uuid.UUID | None,
    ) -> bool:
        return False


@dataclass(frozen=True)
class GenerateSummary:
    horizon_as_at: date
    open_count: int
    suppressed_count: int
    deleted_stale: int
    skipped_no_rop: int


_SUGGESTION_SNAPSHOT_FIELDS = (
    "supplier_id",
    "status",
    "suppression_reason",
    "sellable_on_hand",
    "allocated",
    "backordered",
    "committed",
    "on_order",
    "inventory_position",
    "rop_used",
    "safety_stock",
    "moq",
    "order_multiple",
    "lead_time_days",
    "forecast_period_type",
    "forecast_period_start",
    "forecast_quantity",
    "recommended_qty",
    "horizon_as_at",
)


def _suggestion_snapshot(row: ReorderSuggestion) -> dict[str, object]:
    snapshot: dict[str, object] = {}
    for name in _SUGGESTION_SNAPSHOT_FIELDS:
        snapshot[name] = getattr(row, name)
    snapshot["product_id"] = row.product_id
    snapshot["warehouse_id"] = row.warehouse_id
    snapshot["version"] = row.version
    return snapshot


class SuggestionService:
    """Generate, list and review reorder suggestions (P2I-09..11)."""

    def __init__(
        self,
        session: Session,
        planned_po_suppressor: PlannedPoSuppressor | None = None,
        *,
        suppressor: PlannedPoSuppressor | None = None,
    ) -> None:
        self._session = session
        self._audit = AuditService(session)
        chosen = planned_po_suppressor if planned_po_suppressor is not None else suppressor
        self.planned_po_suppressor: PlannedPoSuppressor = (
            chosen if chosen is not None else _NoPlannedPoSuppressor()
        )
        self.suppressor: PlannedPoSuppressor = self.planned_po_suppressor

    def get(self, suggestion_id: uuid.UUID) -> ReorderSuggestion:
        row = self._session.get(ReorderSuggestion, suggestion_id)
        if row is None:
            raise NotFoundError("Reorder suggestion not found.")
        return row

    def list(
        self,
        *,
        offset: int,
        limit: int,
        status: str | None = None,
        warehouse_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        no_supplier: bool | None = None,
    ) -> tuple[list[ReorderSuggestion], int]:
        filters: list[object] = []
        if status is not None:
            cleaned = status.strip().upper()
            if cleaned not in ("OPEN", "SUPPRESSED", "REVIEWED", "CONVERTED"):
                raise UnprocessableError(
                    "status must be OPEN, SUPPRESSED, REVIEWED or CONVERTED.",
                    details={"field": "status"},
                )
            filters.append(ReorderSuggestion.status == cleaned)
        if warehouse_id is not None:
            filters.append(ReorderSuggestion.warehouse_id == warehouse_id)
        if supplier_id is not None:
            filters.append(ReorderSuggestion.supplier_id == supplier_id)
        if no_supplier is True:
            filters.append(ReorderSuggestion.supplier_id.is_(None))
        elif no_supplier is False:
            filters.append(ReorderSuggestion.supplier_id.is_not(None))
        total = self._session.execute(
            select(func.count()).select_from(ReorderSuggestion).where(*filters)  # type: ignore[arg-type]
        ).scalar_one()
        rows = (
            self._session.execute(
                select(ReorderSuggestion)
                .where(*filters)  # type: ignore[arg-type]
                .order_by(
                    ReorderSuggestion.supplier_id.asc().nulls_last(),
                    ReorderSuggestion.warehouse_id,
                    ReorderSuggestion.product_id,
                    ReorderSuggestion.id,
                )
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def review(
        self,
        *,
        actor: str,
        suggestion_id: uuid.UUID,
        request_id: str | None = None,
    ) -> ReorderSuggestion:
        row = self.get(suggestion_id)
        if row.status == "REVIEWED":
            raise UnprocessableError(
                "This suggestion has already been reviewed.",
                details={"field": "status", "reason": "already_reviewed"},
            )
        if row.status not in ("OPEN", "SUPPRESSED"):
            raise UnprocessableError(
                f"A suggestion at status {row.status} cannot be reviewed.",
                details={"field": "status", "reason": "not_reviewable"},
            )
        before = _suggestion_snapshot(row)
        row.status = "REVIEWED"
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="planning.suggestion_reviewed",
            entity_type="reorder_suggestion",
            entity_id=str(row.id),
            before=before,
            after=_suggestion_snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def _delete_live(self, *, actor: str, row: ReorderSuggestion, request_id: str | None) -> None:
        before = _suggestion_snapshot(row)
        self._session.delete(row)
        self._audit.record(
            actor=actor,
            action="planning.suggestion_deleted",
            entity_type="reorder_suggestion",
            entity_id=str(row.id),
            before=before,
            request_id=request_id,
        )
        self._session.flush()

    def generate(
        self,
        *,
        actor: str,
        warehouse_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> GenerateSummary:
        horizon_as_at = today or date.today()
        if warehouse_id is not None and self._session.get(Warehouse, warehouse_id) is None:
            raise UnprocessableError("Warehouse does not exist.", details={"field": "warehouse_id"})
        if supplier_id is not None and self._session.get(Supplier, supplier_id) is None:
            raise UnprocessableError("Supplier does not exist.", details={"field": "supplier_id"})
        link_filters: list[object] = []
        if warehouse_id is not None:
            link_filters.append(ProductWarehouse.warehouse_id == warehouse_id)
        links = list(
            self._session.execute(
                select(ProductWarehouse)
                .where(*link_filters)  # type: ignore[arg-type]
                .order_by(ProductWarehouse.product_id, ProductWarehouse.warehouse_id)
            )
            .scalars()
            .all()
        )
        # Default supplier per product (bulk): active default item_supplier.
        products = list({link.product_id for link in links})
        supplier_by_product: dict[uuid.UUID, uuid.UUID] = {}
        if products:
            for item_supplier in (
                self._session.execute(
                    select(ItemSupplier).where(
                        ItemSupplier.product_id.in_(products),
                        ItemSupplier.is_default.is_(True),
                        ItemSupplier.is_active.is_(True),
                    )
                )
                .scalars()
                .all()
            ):
                supplier_by_product[item_supplier.product_id] = item_supplier.supplier_id
        if supplier_id is not None:
            links = [
                link for link in links if supplier_by_product.get(link.product_id) == supplier_id
            ]
        pairs = [(link.product_id, link.warehouse_id) for link in links]
        pair_set = set(pairs)
        precisions = _product_precision_map(self._session, products)
        effective_by_link = ProductWarehousePolicyService(self._session).effective_for_links(
            links, today=horizon_as_at
        )
        positions = InventoryPositionService(self._session).bulk(pairs)
        live_by_pair: dict[tuple[uuid.UUID, uuid.UUID], ReorderSuggestion] = {}
        if links:
            live_rows = (
                self._session.execute(
                    select(ReorderSuggestion).where(
                        ReorderSuggestion.status.in_(("OPEN", "SUPPRESSED")),
                        ReorderSuggestion.product_id.in_({pair[0] for pair in pairs}),
                        ReorderSuggestion.warehouse_id.in_({pair[1] for pair in pairs}),
                    )
                )
                .scalars()
                .all()
            )
            for row in live_rows:
                key = (row.product_id, row.warehouse_id)
                if key in pair_set:
                    live_by_pair[key] = row
        open_count = 0
        suppressed_count = 0
        deleted_stale = 0
        skipped_no_rop = 0
        for link in links:
            pair = (link.product_id, link.warehouse_id)
            position = positions[pair]
            effective = effective_by_link[link.id]
            rop = effective.effective_reorder_point
            live = live_by_pair.get(pair)
            if rop is None:
                skipped_no_rop += 1
                if live is not None:
                    self._delete_live(actor=actor, row=live, request_id=request_id)
                    live_by_pair.pop(pair, None)
                    deleted_stale += 1
                continue
            if not position.available < rop:
                if live is not None:
                    self._delete_live(actor=actor, row=live, request_id=request_id)
                    live_by_pair.pop(pair, None)
                    deleted_stale += 1
                continue
            row_supplier_id = supplier_by_product.get(link.product_id)
            precision = precisions.get(link.product_id, QUANTITY_SCALE)
            multiple = link.order_multiple
            if bool(
                self.planned_po_suppressor(link.product_id, link.warehouse_id, row_supplier_id)
            ):
                status = "SUPPRESSED"
                reason: str | None = "PLANNED_PO_ACTIVE"
                if rop - position.inventory_position > 0:
                    base = max(rop - position.inventory_position, link.moq)
                else:
                    base = max(rop - position.available, link.moq)
            elif position.inventory_position < rop:
                status = "OPEN"
                reason = None
                base = max(rop - position.inventory_position, link.moq)
            else:
                status = "SUPPRESSED"
                reason = "OPEN_PO_COVERS_GAP"
                base = max(rop - position.available, link.moq)
            recommended = quantize_quantity(ceil_to_multiple(base, multiple), precision)
            forecast = effective.forecast
            snapshot_values: dict[str, object] = {
                "supplier_id": row_supplier_id,
                "status": status,
                "suppression_reason": reason,
                "sellable_on_hand": position.sellable_on_hand,
                "allocated": position.allocated,
                "backordered": position.backordered,
                "committed": position.committed,
                "on_order": position.on_order,
                "inventory_position": position.inventory_position,
                "rop_used": rop,
                "safety_stock": link.safety_stock,
                "moq": link.moq,
                "order_multiple": link.order_multiple,
                "lead_time_days": link.lead_time_days,
                "forecast_period_type": forecast.period_type if forecast is not None else None,
                "forecast_period_start": forecast.period_start if forecast is not None else None,
                "forecast_quantity": forecast.quantity if forecast is not None else None,
                "recommended_qty": recommended,
                "horizon_as_at": horizon_as_at,
            }
            if status == "OPEN":
                open_count += 1
            else:
                suppressed_count += 1
            if live is None:
                row = ReorderSuggestion(
                    product_id=link.product_id,
                    warehouse_id=link.warehouse_id,
                    generated_at=datetime.now(UTC),
                    generated_by=actor,
                    version=1,
                    created_by=actor,
                    updated_by=actor,
                    **snapshot_values,
                )
                self._session.add(row)
                self._session.flush()
                self._audit.record(
                    actor=actor,
                    action="planning.suggestion_created",
                    entity_type="reorder_suggestion",
                    entity_id=str(row.id),
                    after=_suggestion_snapshot(row),
                    request_id=request_id,
                )
                self._session.flush()
                live_by_pair[pair] = row
                continue
            current_snapshot = _suggestion_snapshot(live)
            changed = any(
                current_snapshot.get(name) != snapshot_values[name]
                for name in _SUGGESTION_SNAPSHOT_FIELDS
            )
            if not changed:
                continue
            before = current_snapshot
            for name, value in snapshot_values.items():
                setattr(live, name, value)
            live.version += 1
            live.updated_by = actor
            live.generated_at = datetime.now(UTC)
            live.generated_by = actor
            self._audit.record(
                actor=actor,
                action="planning.suggestion_updated",
                entity_type="reorder_suggestion",
                entity_id=str(live.id),
                before=before,
                after=_suggestion_snapshot(live),
                request_id=request_id,
            )
            self._session.flush()
        return GenerateSummary(
            horizon_as_at=horizon_as_at,
            open_count=open_count,
            suppressed_count=suppressed_count,
            deleted_stale=deleted_stale,
            skipped_no_rop=skipped_no_rop,
        )


__all__ = [
    "EffectiveReorderPoint",
    "ForecastAccuracyRow",
    "ForecastImportOutcome",
    "ForecastImportRejected",
    "ForecastService",
    "GenerateSummary",
    "InventoryPosition",
    "InventoryPositionService",
    "PlannedPoSuppressor",
    "PolicyDerivation",
    "ProductWarehousePolicyService",
    "SuggestionService",
    "ceil_to_multiple",
]
