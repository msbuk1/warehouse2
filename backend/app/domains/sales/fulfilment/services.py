"""Allocation and shipment services: the only fulfilment write paths (feature 16).

One write path per aggregate (X-12), services flush without committing so
routes complete the idempotency record in the same transaction (X-10):

- ``AllocationService`` owns ``sales_order_allocation`` rows. It selects
  locations (product-warehouse default first, then a single location that
  covers the full outstanding quantity, then a zone/rack/shelf split -
  O2C-19/P2I-39), lots FEFO/FIFO or specific serials, locks balances, calls
  the stock engine ``reserve`` primitive and writes allocation rows - it
  never writes a ``StockLog`` row (O2C-18). SO line counters move only
  through ``SalesOrderService`` (acknowledgment applies the port outcome;
  manual/auto allocation and releases call ``record_allocation_progress``).
- ``StockSalesAllocationAdapter`` is the real ``SalesAllocationPort`` wired
  as the ``SalesOrderService`` default: acknowledgment and 30/40 edits
  allocate through it (shortfalls never block), cancellation/close-short
  release through it. The port carries no actor, so the sales service sets
  the adapter's ``actor`` login before calling.
- ``ShipmentService`` owns ``shipment*`` rows: creation from ACTIVE
  allocations (one shipment per warehouse, O2C-25), partial/short picks with
  audited release of the unfulfilled remainder (O2C-26), packages, and
  dispatch - Stock OUT per warehouse through the stock engine, order
  fulfilment through ``record_fulfilment_progress``, one COGS journal per
  shipment at shipped qty x WAC via determination (R2R-15), and
  shipment-level charge recalculation with no GL (X-28).

Dispatch ordering note: the stock engine's OUT availability check is
``on_hand - allocated`` (P2I-19), so a shipment first releases its own
reservation through the stock ``release`` primitive (no log row) and then
posts the OUT with the allocation's lot/serial pinned - the committed end
state is allocated down by the shipped quantity and on-hand down by the
shipped quantity, exactly as O2C-25 requires.
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, ProductBarcode, Uom
from app.domains.charges.calculation import ChargeCalculationService
from app.domains.finance.dimensions.models import dimension_map_key
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.service import JournalPostingService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.inventory.lots.models import InventoryLot, InventoryLotBalance
from app.domains.inventory.stock.models import InventoryBalance
from app.domains.inventory.stock.services import MovementLine, StockPostingService
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_sort
from app.domains.platform.money import ZERO, round_line_money
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import (
    QUANTITY_QUANTUM,
    QuantityError,
    validate_quantity_precision,
)
from app.domains.sales.fulfilment.models import (
    STATUS_DISPATCHED,
    STATUS_PACKED,
    SalesOrderAllocation,
    Shipment,
    ShipmentCharge,
    ShipmentLine,
    ShipmentPackage,
)
from app.domains.sales.orders.models import (
    SalesOrder,
    SalesOrderCharge,
    SalesOrderLine,
)
from app.domains.sales.orders.ports import (
    AllocationLineResult,
    AllocationOutcome,
    AllocationRequestLine,
)
from app.domains.sales.orders.services import SalesOrderService
from app.domains.warehouse.models import (
    VIRTUAL_LOCATION_TYPES,
    Location,
    ProductWarehouse,
    Warehouse,
)

register_document_prefix("SHIPMENT", "SHP")

_SHIPMENT_SORT_COLUMNS: dict[str, Any] = {
    "document_number": Shipment.document_number,
    "dispatch_date": Shipment.dispatch_date,
    "status": Shipment.status,
    "created_at": Shipment.created_at,
}


def _actor_parts(session: Session, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id


def _entered_from_stock(stock_quantity: Decimal, conversion: Decimal) -> Decimal:
    """Convert a stock quantity back to entered (sales-UoM) units, capped-safe."""

    return (stock_quantity / conversion).quantize(QUANTITY_QUANTUM, rounding=ROUND_HALF_UP)


def derived_allocation_state(line: SalesOrderLine) -> str:
    """Unallocated / partially allocated / fully allocated, from counters (O2C-21)."""

    open_quantity = line.open_quantity
    if line.quantity_allocated <= 0 or open_quantity <= 0:
        return "unallocated"
    if line.quantity_allocated >= open_quantity:
        return "fully allocated"
    return "partially allocated"


def _clean_optional(value: str | None, *, field: str, max_length: int) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return cleaned


def _effective_lot_policy(product: Product) -> str:
    if product.lot_policy:
        return product.lot_policy
    return "FEFO" if product.expiry_tracked else "FIFO"


class AllocationService:
    """Owns allocation rows; stock quantities move only via reserve/release."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def list_for_order(self, sales_order_id: uuid.UUID) -> builtins.list[SalesOrderAllocation]:
        """All allocation rows for one order, oldest first (the worklist)."""

        return builtins.list(
            self._session.execute(
                select(SalesOrderAllocation)
                .where(SalesOrderAllocation.sales_order_id == sales_order_id)
                .order_by(SalesOrderAllocation.created_at, SalesOrderAllocation.id)
            )
            .scalars()
            .all()
        )

    # -- manual allocate (endpoint + auto-allocation share this) ----------------

    def allocate_for_order(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        request_id: str | None = None,
        today: date | None = None,
    ) -> AllocationOutcome:
        """Allocate every stock line's outstanding quantity; counters via the seam.

        The order must be Acknowledged (30) or Allocated (40). Shortfalls are
        reported per line, never raised (O2C-20).
        """

        login, _user_id = _actor_parts(self._session, actor)
        orders = SalesOrderService(self._session)
        order, lines, _charges = orders.lock_for_fulfilment(sales_order_id)
        if order.status not in (30, 40):
            raise ConflictError(
                f"A sales order at status {order.status} ({order.status_label}) cannot "
                "be allocated; acknowledge it first.",
                details={"field": "status", "reason": "not_allocatable"},
            )
        effective_today = today or date.today()
        results: builtins.list[AllocationLineResult] = []
        deltas: dict[uuid.UUID, Decimal] = {}
        for line in lines:
            if not line.is_stock_line:
                continue
            outstanding_entered = line.open_quantity - line.quantity_allocated
            if outstanding_entered <= 0:
                continue
            warehouse_id = line.warehouse_id or order.warehouse_id
            if warehouse_id is None:  # pragma: no cover - strict orders have one
                continue
            requested_stock = outstanding_entered * line.sales_uom_conversion
            allocated_stock = self._allocate_line_stock(
                actor=actor,
                line=line,
                warehouse_id=warehouse_id,
                requested_stock=requested_stock,
                today=effective_today,
                request_id=request_id,
            )
            if allocated_stock > 0:
                entered = _entered_from_stock(allocated_stock, line.sales_uom_conversion)
                if entered > outstanding_entered:
                    entered = outstanding_entered
                if entered > 0:
                    deltas[line.id] = entered
            results.append(
                AllocationLineResult(
                    line_id=line.id,
                    line_number=line.line_number,
                    requested_quantity=requested_stock,
                    allocated_quantity=allocated_stock,
                )
            )
        if deltas:
            orders.record_allocation_progress(actor, order.id, deltas=deltas, request_id=request_id)
        _ = login
        return AllocationOutcome(results=tuple(results))

    def auto_allocate_on_receipt(
        self,
        actor: str | ActorContext,
        *,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        request_id: str | None = None,
        today: date | None = None,
    ) -> AllocationOutcome:
        """Allocate replenished stock to backorders (O2C-32), called by receiving.

        Backordered stock lines for the product/warehouse on Acknowledged or
        Allocated orders are served by required date (nulls last), then order
        date. One order failing a domain check never aborts the receipt:
        allocation itself is shortfall-tolerant, so only pre-write validation
        errors are skipped here.
        """

        rows = self._session.execute(
            select(SalesOrderLine, SalesOrder)
            .join(SalesOrder, SalesOrderLine.sales_order_id == SalesOrder.id)
            .where(
                SalesOrderLine.product_id == product_id,
                SalesOrder.status.in_((30, 40)),
            )
            .order_by(
                SalesOrder.required_date.is_(None),
                SalesOrder.required_date.asc(),
                SalesOrder.order_date.asc(),
                SalesOrder.created_at.asc(),
                SalesOrderLine.line_number.asc(),
            )
        ).all()
        orders = SalesOrderService(self._session)
        effective_today = today or date.today()
        by_order: dict[uuid.UUID, None] = {}
        for _line, order in rows:
            by_order.setdefault(order.id, None)
        results: builtins.list[AllocationLineResult] = []
        for order_id in by_order:
            try:
                order, lines, _charges = orders.lock_for_fulfilment(order_id)
            except (NotFoundError, UnprocessableError):  # pragma: no cover - race guard
                continue
            deltas: dict[uuid.UUID, Decimal] = {}
            for line in lines:
                if not line.is_stock_line or line.product_id != product_id:
                    continue
                line_warehouse = line.warehouse_id or order.warehouse_id
                if line_warehouse != warehouse_id:
                    continue
                outstanding_entered = line.open_quantity - line.quantity_allocated
                if outstanding_entered <= 0:
                    continue
                requested_stock = outstanding_entered * line.sales_uom_conversion
                try:
                    allocated_stock = self._allocate_line_stock(
                        actor=actor,
                        line=line,
                        warehouse_id=warehouse_id,
                        requested_stock=requested_stock,
                        today=effective_today,
                        request_id=request_id,
                    )
                except UnprocessableError:
                    continue
                if allocated_stock > 0:
                    entered = _entered_from_stock(allocated_stock, line.sales_uom_conversion)
                    if entered > outstanding_entered:
                        entered = outstanding_entered
                    if entered > 0:
                        deltas[line.id] = entered
                results.append(
                    AllocationLineResult(
                        line_id=line.id,
                        line_number=line.line_number,
                        requested_quantity=requested_stock,
                        allocated_quantity=allocated_stock,
                    )
                )
            if deltas:
                try:
                    orders.record_allocation_progress(
                        actor, order.id, deltas=deltas, request_id=request_id
                    )
                except (ConflictError, UnprocessableError):  # pragma: no cover - race guard
                    continue
        return AllocationOutcome(results=tuple(results))

    # -- release ----------------------------------------------------------------

    def release(
        self,
        actor: str | ActorContext,
        allocation_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> SalesOrderAllocation:
        """Release one ACTIVE allocation back to available stock (O2C-22)."""

        login, _user_id = _actor_parts(self._session, actor)
        allocation = self._session.execute(
            select(SalesOrderAllocation)
            .where(SalesOrderAllocation.id == allocation_id)
            .with_for_update()
        ).scalar_one_or_none()
        if allocation is None:
            raise NotFoundError("Allocation not found.")
        if allocation.state == "FULFILLED":
            raise ConflictError(
                "A fulfilled allocation cannot be released.",
                details={"field": "state", "reason": "allocation_fulfilled"},
            )
        if allocation.state == "RELEASED":
            raise ConflictError(
                "This allocation has already been released.",
                details={"field": "state", "reason": "allocation_released"},
            )
        packed = self._session.execute(
            select(ShipmentLine.id)
            .join(Shipment, ShipmentLine.shipment_id == Shipment.id)
            .where(
                ShipmentLine.sales_order_allocation_id == allocation.id,
                Shipment.status == STATUS_PACKED,
            )
        ).scalar_one_or_none()
        if packed is not None:
            raise ConflictError(
                "This allocation is on a packed shipment; record the short-pick "
                "through picking instead of releasing it directly.",
                details={"field": "state", "reason": "allocation_on_packed_shipment"},
            )
        line = self._session.get(SalesOrderLine, allocation.sales_order_line_id)
        released_stock = allocation.quantity
        self._release_row(actor, allocation, request_id=request_id)
        if line is not None and line.quantity_allocated > 0:
            order = self._session.get(SalesOrder, allocation.sales_order_id)
            if order is not None and order.status in (30, 40):
                entered = _entered_from_stock(released_stock, line.sales_uom_conversion)
                if entered > line.quantity_allocated:
                    entered = line.quantity_allocated
                if entered > 0:
                    SalesOrderService(self._session).record_allocation_progress(
                        actor,
                        allocation.sales_order_id,
                        deltas={line.id: -entered},
                        request_id=request_id,
                    )
        _ = login
        self._session.flush()
        return allocation

    def release_active_for_lines(
        self,
        actor_login: str,
        line_ids: Sequence[uuid.UUID],
        *,
        request_id: str | None = None,
    ) -> builtins.list[SalesOrderAllocation]:
        """Release every ACTIVE allocation for the lines (adapter path).

        Used by cancellation/close-short through the port, where the sales
        service zeroes/adjusts the counters itself afterwards.
        """

        if not line_ids:
            return []
        rows = builtins.list(
            self._session.execute(
                select(SalesOrderAllocation)
                .where(
                    SalesOrderAllocation.sales_order_line_id.in_(list(line_ids)),
                    SalesOrderAllocation.state == "ACTIVE",
                )
                .order_by(SalesOrderAllocation.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        for row in rows:
            self._release_row(actor_login, row, request_id=request_id)
        self._session.flush()
        return rows

    def _release_row(
        self,
        actor: str | ActorContext,
        allocation: SalesOrderAllocation,
        *,
        request_id: str | None,
    ) -> None:
        login, _user_id = _actor_parts(self._session, actor)
        StockPostingService(self._session).release(
            actor,
            product_id=allocation.product_id,
            location_id=allocation.location_id,
            quantity=allocation.quantity,
            request_id=request_id,
        )
        allocation.state = "RELEASED"
        allocation.released_at = datetime.now(UTC)
        allocation.released_by = login
        allocation.version += 1
        self._audit.record(
            actor=login,
            action="sales_order_allocation.released",
            entity_type="sales_order_allocation",
            entity_id=str(allocation.id),
            after={
                "sales_order_id": str(allocation.sales_order_id),
                "sales_order_line_id": str(allocation.sales_order_line_id),
                "product_id": str(allocation.product_id),
                "warehouse_id": str(allocation.warehouse_id),
                "location_id": str(allocation.location_id),
                "quantity": str(allocation.quantity),
                "state": "RELEASED",
            },
            request_id=request_id,
        )
        self._session.flush()

    # -- core allocation ----------------------------------------------------------

    def _allocate_line_stock(
        self,
        *,
        actor: str | ActorContext,
        line: SalesOrderLine,
        warehouse_id: uuid.UUID,
        requested_stock: Decimal,
        today: date,
        request_id: str | None,
    ) -> Decimal:
        """Reserve up to ``requested_stock`` for one line; returns stock allocated.

        Location choice (O2C-19): the product-warehouse default location
        first, then a single location covering the full remaining quantity,
        then a zone/rack/shelf split. Balances are row-locked before any
        reserve call (generic balances, then lot balances - the stock
        engine's lock order), so concurrent allocators serialise and the
        loser sees the winner's committed reservation as a shortfall.
        """

        if not line.is_stock_line:
            return ZERO
        product = self._session.get(Product, line.product_id)
        if product is None:  # pragma: no cover - FK guarantees existence
            return ZERO
        outstanding_stock = (
            line.open_quantity - line.quantity_allocated
        ) * line.sales_uom_conversion
        target = min(requested_stock, outstanding_stock)
        if target <= 0:
            return ZERO
        uom = self._session.get(Uom, product.uom_id)
        precision = uom.precision if uom is not None else 4
        try:
            target = validate_quantity_precision(
                target, precision, allow_zero=False, allow_negative=False
            )
        except QuantityError as exc:
            raise UnprocessableError(
                f"Allocated stock quantity does not satisfy the stock UoM precision ({exc}).",
                details={"field": "quantity", "reason": "stock_precision"},
            ) from exc

        locations = self._sellable_locations(warehouse_id)
        if not locations:
            return ZERO
        location_ids = [location.id for location in locations]
        balances = self._lock_balances(product.id, location_ids)

        def generic_available(location_id: uuid.UUID) -> Decimal:
            balance = balances.get(location_id)
            if balance is None:
                return ZERO
            available = balance.on_hand - balance.allocated
            return available if available > 0 else ZERO

        tracked = product.lot_tracked or product.serial_tracked
        # Mutable per-(lot, location) sellable availability, net of ACTIVE
        # allocations, computed under the lot-balance locks.
        lot_available: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        lot_candidates: dict[uuid.UUID, builtins.list[InventoryLot]] = {}
        if tracked:
            lot_candidates, lot_available = self._lot_availability(
                product, location_ids, today=today
            )

        def location_total(location_id: uuid.UUID) -> Decimal:
            generic = generic_available(location_id)
            if not tracked:
                return generic
            lots_total = sum(
                (
                    lot_available.get((lot.id, location_id), ZERO)
                    for lot in lot_candidates.get(location_id, [])
                ),
                ZERO,
            )
            return min(generic, lots_total)

        login, user_id = _actor_parts(self._session, actor)
        stock_service = StockPostingService(self._session)
        allocated_total = ZERO

        def reserve_chunk(location: Location, quantity: Decimal, lot: InventoryLot | None) -> bool:
            try:
                stock_service.reserve(
                    actor,
                    product_id=product.id,
                    location_id=location.id,
                    quantity=quantity,
                    request_id=request_id,
                    lot_id=lot.id if lot is not None else None,
                    today=today,
                )
            except UnprocessableError:
                return False
            row = SalesOrderAllocation(
                sales_order_id=line.sales_order_id,
                sales_order_line_id=line.id,
                product_id=product.id,
                warehouse_id=warehouse_id,
                location_id=location.id,
                lot_id=lot.id if lot is not None else None,
                lot_number=lot.lot_number if lot is not None else None,
                serial_number=lot.serial_number if lot is not None else None,
                quantity=quantity,
                state="ACTIVE",
                created_by=login,
                created_by_user_id=user_id,
            )
            self._session.add(row)
            self._session.flush()
            self._audit.record(
                actor=login,
                action="sales_order_allocation.created",
                entity_type="sales_order_allocation",
                entity_id=str(row.id),
                after={
                    "sales_order_id": str(line.sales_order_id),
                    "sales_order_line_id": str(line.id),
                    "line_number": line.line_number,
                    "product_id": str(product.id),
                    "warehouse_id": str(warehouse_id),
                    "location_id": str(location.id),
                    "lot_id": str(lot.id) if lot is not None else None,
                    "lot_number": lot.lot_number if lot is not None else None,
                    "serial_number": lot.serial_number if lot is not None else None,
                    "quantity": str(quantity),
                    "state": "ACTIVE",
                },
                request_id=request_id,
            )
            self._session.flush()
            return True

        def take_from(location: Location, want: Decimal) -> Decimal:
            nonlocal allocated_total
            if want <= 0:
                return ZERO
            taken_here = ZERO
            if product.serial_tracked:
                for lot in lot_candidates.get(location.id, []):
                    if taken_here >= want:
                        break
                    key = (lot.id, location.id)
                    per_serial = min(
                        want - taken_here,
                        lot_available.get(key, ZERO),
                        generic_available(location.id),
                        Decimal("1"),
                    )
                    if per_serial <= 0:
                        continue
                    if reserve_chunk(location, per_serial, lot):
                        lot_available[key] = lot_available.get(key, ZERO) - per_serial
                        taken_here += per_serial
            elif product.lot_tracked:
                for lot in lot_candidates.get(location.id, []):
                    if taken_here >= want:
                        break
                    key = (lot.id, location.id)
                    chunk = min(
                        want - taken_here,
                        lot_available.get(key, ZERO),
                        generic_available(location.id),
                    )
                    if chunk <= 0:
                        continue
                    if reserve_chunk(location, chunk, lot):
                        lot_available[key] = lot_available.get(key, ZERO) - chunk
                        taken_here += chunk
            else:
                chunk = min(want, generic_available(location.id))
                if chunk > 0 and reserve_chunk(location, chunk, None):
                    taken_here += chunk
            allocated_total += taken_here
            return taken_here

        remaining = target
        default_location_id = self._default_location_id(product.id, warehouse_id)
        by_id = {location.id: location for location in locations}
        # 1. Default location first (P2I-39).
        if default_location_id is not None and default_location_id in by_id:
            default_location = by_id[default_location_id]
            take = take_from(default_location, min(remaining, location_total(default_location.id)))
            remaining -= take
        # 2. One location for the full remaining quantity.
        if remaining > 0:
            for location in locations:
                if location.id == default_location_id:
                    continue
                if location_total(location.id) >= remaining:
                    remaining -= take_from(location, remaining)
                    break
        # 3. Split across locations in zone/rack/shelf order.
        if remaining > 0:
            for location in locations:
                if remaining <= 0:
                    break
                remaining -= take_from(location, min(remaining, location_total(location.id)))
        return allocated_total

    def _sellable_locations(self, warehouse_id: uuid.UUID) -> builtins.list[Location]:
        rows = builtins.list(
            self._session.execute(
                select(Location).where(
                    Location.warehouse_id == warehouse_id,
                    Location.is_active.is_(True),
                    Location.is_virtual.is_(False),
                )
            )
            .scalars()
            .all()
        )
        sellable = [row for row in rows if row.location_type not in VIRTUAL_LOCATION_TYPES]
        sellable.sort(
            key=lambda row: (
                row.zone is None,
                row.zone or "",
                row.rack is None,
                row.rack or "",
                row.shelf is None,
                row.shelf or "",
                row.code,
                str(row.id),
            )
        )
        return sellable

    def _default_location_id(
        self, product_id: uuid.UUID, warehouse_id: uuid.UUID
    ) -> uuid.UUID | None:
        link = self._session.execute(
            select(ProductWarehouse).where(
                ProductWarehouse.product_id == product_id,
                ProductWarehouse.warehouse_id == warehouse_id,
            )
        ).scalar_one_or_none()
        return link.default_location_id if link is not None else None

    def _lock_balances(
        self, product_id: uuid.UUID, location_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, InventoryBalance]:
        rows = builtins.list(
            self._session.execute(
                select(InventoryBalance)
                .where(
                    InventoryBalance.product_id == product_id,
                    InventoryBalance.location_id.in_(list(location_ids)),
                )
                .order_by(InventoryBalance.location_id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        return {row.location_id: row for row in rows}

    def _lot_availability(
        self,
        product: Product,
        location_ids: Sequence[uuid.UUID],
        *,
        today: date,
    ) -> tuple[
        dict[uuid.UUID, builtins.list[InventoryLot]], dict[tuple[uuid.UUID, uuid.UUID], Decimal]
    ]:
        """Sellable lot quantity per location, net of ACTIVE allocations.

        Lot balance rows are locked first (in lot/location order), so a
        concurrent allocator for the same lot waits and then re-reads the
        winner's allocation rows under READ COMMITTED.
        """

        locked_balances = builtins.list(
            self._session.execute(
                select(InventoryLotBalance)
                .join(InventoryLot, InventoryLotBalance.lot_id == InventoryLot.id)
                .where(
                    InventoryLot.product_id == product.id,
                    InventoryLotBalance.location_id.in_(list(location_ids)),
                    InventoryLotBalance.qty > 0,
                )
                .order_by(InventoryLotBalance.lot_id, InventoryLotBalance.location_id)
                .with_for_update(of=InventoryLotBalance)
            )
            .scalars()
            .all()
        )
        active_rows = builtins.list(
            self._session.execute(
                select(SalesOrderAllocation).where(
                    SalesOrderAllocation.product_id == product.id,
                    SalesOrderAllocation.state == "ACTIVE",
                    SalesOrderAllocation.lot_id.is_not(None),
                )
            )
            .scalars()
            .all()
        )
        active_sums: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        for row in active_rows:
            if row.lot_id is None:
                continue
            key = (row.lot_id, row.location_id)
            active_sums[key] = active_sums.get(key, ZERO) + row.quantity

        candidates: dict[uuid.UUID, builtins.list[tuple[InventoryLotBalance, InventoryLot]]] = {}
        for balance in locked_balances:
            lot = self._session.get(InventoryLot, balance.lot_id)
            if lot is None or not lot.is_sellable(today):
                continue
            candidates.setdefault(balance.location_id, []).append((balance, lot))
        policy = _effective_lot_policy(product)

        def sort_key(
            pair: tuple[InventoryLotBalance, InventoryLot],
        ) -> tuple[Any, ...]:
            lot = pair[1]
            if product.serial_tracked or policy == "FIFO":
                return (lot.received_date, lot.created_at, str(lot.id))
            return (
                lot.expiry_date is None,
                lot.expiry_date or date.max,
                lot.received_date,
                lot.created_at,
                str(lot.id),
            )

        by_location: dict[uuid.UUID, builtins.list[InventoryLot]] = {}
        available: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        for location_id, pairs in candidates.items():
            pairs.sort(key=sort_key)
            by_location[location_id] = [lot for _balance, lot in pairs]
            for balance, lot in pairs:
                remaining = balance.qty - active_sums.get((lot.id, location_id), ZERO)
                available[(lot.id, location_id)] = remaining if remaining > 0 else ZERO
        return by_location, available


class StockSalesAllocationAdapter:
    """Real ``SalesAllocationPort`` over ``AllocationService`` (feature 16).

    ``actor`` is the login the sales service is acting as (set by
    ``SalesOrderService`` before each port call). Allocation here does not
    move SO counters - acknowledgment/edits apply the returned outcome;
    releases mark rows RELEASED and return the stock, with the sales
    service zeroing counters on its own paths.
    """

    def __init__(self, session: Session) -> None:
        self._session = session
        self._allocations = AllocationService(session)
        self.actor: str = "system"

    def allocate_for_order(
        self,
        *,
        sales_order_id: uuid.UUID,
        lines: Sequence[AllocationRequestLine],
    ) -> AllocationOutcome:
        results: builtins.list[AllocationLineResult] = []
        effective_today = date.today()
        for request in lines:
            line = self._session.get(SalesOrderLine, request.line_id)
            if line is None:  # pragma: no cover - FK guarantees existence
                results.append(
                    AllocationLineResult(
                        line_id=request.line_id,
                        line_number=request.line_number,
                        requested_quantity=request.quantity,
                        allocated_quantity=ZERO,
                    )
                )
                continue
            allocated = self._allocations._allocate_line_stock(
                actor=self.actor,
                line=line,
                warehouse_id=request.warehouse_id,
                requested_stock=request.quantity,
                today=effective_today,
                request_id=None,
            )
            results.append(
                AllocationLineResult(
                    line_id=request.line_id,
                    line_number=request.line_number,
                    requested_quantity=request.quantity,
                    allocated_quantity=allocated,
                )
            )
        _ = sales_order_id
        return AllocationOutcome(results=tuple(results))

    def release_for_order(
        self,
        *,
        sales_order_id: uuid.UUID,
        lines: Sequence[AllocationRequestLine],
    ) -> AllocationOutcome:
        released = self._allocations.release_active_for_lines(
            self.actor, [line.line_id for line in lines]
        )
        _ = released
        _ = sales_order_id
        return AllocationOutcome(
            results=tuple(
                AllocationLineResult(
                    line_id=line.line_id,
                    line_number=line.line_number,
                    requested_quantity=line.quantity,
                    allocated_quantity=ZERO,
                )
                for line in lines
            )
        )


@dataclass(frozen=True)
class PickInput:
    """One recorded pick against a shipment line (stock quantity)."""

    shipment_line_id: uuid.UUID
    quantity_picked: Decimal
    short_pick_reason: str | None = None
    barcode: str | None = None


@dataclass(frozen=True)
class PackageInput:
    """One package to register on a shipment."""

    weight_kg: Decimal
    length_m: Decimal | None = None
    width_m: Decimal | None = None
    height_m: Decimal | None = None
    dimensions_text: str | None = None


class ShipmentService:
    """Owns shipments, picks, packages and dispatch (O2C-25..28, R2R-15, X-28)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, shipment_id: uuid.UUID) -> Shipment:
        shipment = self._session.execute(
            select(Shipment)
            .where(Shipment.id == shipment_id)
            .options(
                selectinload(Shipment.lines),
                selectinload(Shipment.packages),
                selectinload(Shipment.charges),
            )
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if shipment is None:
            raise NotFoundError("Shipment not found.")
        return shipment

    def list_shipments(
        self,
        *,
        offset: int,
        limit: int,
        sales_order_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        status: str | None = None,
        search: str | None = None,
        sort: str | None = None,
    ) -> tuple[builtins.list[Shipment], int]:
        from sqlalchemy import or_

        filters: builtins.list[Any] = []
        if sales_order_id is not None:
            filters.append(Shipment.sales_order_id == sales_order_id)
        if warehouse_id is not None:
            filters.append(Shipment.warehouse_id == warehouse_id)
        if status is not None:
            cleaned = status.strip().upper()
            if cleaned not in (STATUS_PACKED, STATUS_DISPATCHED):
                raise UnprocessableError(
                    "status must be PACKED or DISPATCHED.", details={"field": "status"}
                )
            filters.append(Shipment.status == cleaned)
        if search and search.strip():
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    Shipment.document_number.ilike(pattern),
                    Shipment.tracking_number.ilike(pattern),
                    Shipment.carrier.ilike(pattern),
                )
            )
        total = self._session.execute(
            select(func.count()).select_from(Shipment).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _SHIPMENT_SORT_COLUMNS, default=[Shipment.created_at.desc(), Shipment.id]
        )
        rows = builtins.list(
            self._session.execute(
                select(Shipment)
                .where(*filters)
                .options(
                    selectinload(Shipment.lines),
                    selectinload(Shipment.packages),
                    selectinload(Shipment.charges),
                )
                .order_by(*ordering, Shipment.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .unique()
            .all()
        )
        return rows, int(total)

    # -- create -----------------------------------------------------------------

    def create_shipments_for_order(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        warehouse_id: uuid.UUID | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> builtins.list[Shipment]:
        """Create one PACKED shipment per warehouse from ACTIVE allocations."""

        login, user_id = _actor_parts(self._session, actor)
        orders = SalesOrderService(self._session)
        order, lines, _charges = orders.lock_for_fulfilment(sales_order_id)
        if order.status not in (30, 40):
            raise ConflictError(
                f"A sales order at status {order.status} ({order.status_label}) cannot "
                "be shipped; it must be Acknowledged or Allocated.",
                details={"field": "status", "reason": "not_shippable"},
            )
        line_by_id = {line.id: line for line in lines}
        filters: builtins.list[Any] = [
            SalesOrderAllocation.sales_order_id == order.id,
            SalesOrderAllocation.state == "ACTIVE",
        ]
        if warehouse_id is not None:
            filters.append(SalesOrderAllocation.warehouse_id == warehouse_id)
        allocations = builtins.list(
            self._session.execute(
                select(SalesOrderAllocation)
                .where(*filters)
                .order_by(
                    SalesOrderAllocation.sales_order_line_id,
                    SalesOrderAllocation.created_at,
                    SalesOrderAllocation.id,
                )
                .with_for_update()
            )
            .scalars()
            .all()
        )
        # Order allocations by their SO line number for shipment line order.
        allocations.sort(
            key=lambda row: (
                line_by_id[row.sales_order_line_id].line_number
                if row.sales_order_line_id in line_by_id
                else 0,
                row.created_at,
                str(row.id),
            )
        )
        already_line_ids = set(
            self._session.execute(select(ShipmentLine.sales_order_allocation_id)).scalars().all()
        )
        allocations = [row for row in allocations if row.id not in already_line_ids]
        if not allocations:
            raise UnprocessableError(
                "This sales order has no active allocations to ship.",
                details={"field": "allocations", "reason": "no_active_allocations"},
            )
        groups: dict[uuid.UUID, builtins.list[SalesOrderAllocation]] = {}
        for row in allocations:
            groups.setdefault(row.warehouse_id, []).append(row)

        effective_today = today or date.today()
        shipments: builtins.list[Shipment] = []
        for group_warehouse_id, group in groups.items():
            warehouse = self._session.get(Warehouse, group_warehouse_id)
            number = DocumentNumberService(self._session).next_number("SHIPMENT", effective_today)
            shipment = Shipment(
                document_type="SHIPMENT",
                document_number=number,
                status=STATUS_PACKED,
                version=1,
                sales_order_id=order.id,
                customer_id=order.customer_id,
                customer_name=order.customer_name,
                warehouse_id=group_warehouse_id,
                warehouse_code=warehouse.code if warehouse is not None else None,
                delivery_address_line1=order.delivery_address_line1,
                delivery_address_line2=order.delivery_address_line2,
                delivery_city=order.delivery_city,
                delivery_county=order.delivery_county,
                delivery_postcode=order.delivery_postcode,
                delivery_country_code=order.delivery_country_code,
                created_by=login,
                updated_by=login,
                created_by_user_id=user_id,
            )
            self._session.add(shipment)
            self._session.flush()
            for index, allocation in enumerate(group, start=1):
                so_line = line_by_id.get(allocation.sales_order_line_id)
                if so_line is None:  # pragma: no cover - FK + same order lock
                    continue
                self._session.add(
                    ShipmentLine(
                        shipment_id=shipment.id,
                        line_number=index,
                        sales_order_id=order.id,
                        sales_order_line_id=allocation.sales_order_line_id,
                        sales_order_allocation_id=allocation.id,
                        product_id=allocation.product_id,
                        product_sku=so_line.product_sku,
                        product_type_code=so_line.product_type_code,
                        quantity_allocated=allocation.quantity,
                    )
                )
            self._session.flush()
            self._audit.record(
                actor=login,
                action="shipment.created",
                entity_type="shipment",
                entity_id=str(shipment.id),
                after={
                    "document_number": number,
                    "sales_order_id": str(order.id),
                    "sales_order_number": order.document_number,
                    "warehouse_id": str(group_warehouse_id),
                    "status": STATUS_PACKED,
                    "lines": len(group),
                },
                source_document_type="SALES_ORDER",
                source_document_id=order.document_number,
                request_id=request_id,
            )
            self._outbox.add(
                event_type="ShipmentCreated",
                aggregate_type="shipment",
                aggregate_id=str(shipment.id),
                payload={
                    "document_number": number,
                    "sales_order_id": str(order.id),
                    "warehouse_id": str(group_warehouse_id),
                    "lines": len(group),
                },
                deduplication_key=f"shipment-created:{shipment.id}",
            )
            self._session.flush()
            shipments.append(shipment)
        return [self.get(shipment.id) for shipment in shipments]

    # -- pick -------------------------------------------------------------------

    def record_pick(
        self,
        actor: str | ActorContext,
        shipment_id: uuid.UUID,
        picks: Sequence[PickInput],
        *,
        request_id: str | None = None,
    ) -> Shipment:
        """Record picked quantities; short-picks release the remainder (O2C-26)."""

        login, _user_id = _actor_parts(self._session, actor)
        shipment = self._lock_shipment(shipment_id)
        if shipment.status != STATUS_PACKED:
            raise ConflictError(
                f"Shipment {shipment.document_number!r} is {shipment.status} and can "
                "no longer be picked.",
                details={"field": "status", "reason": "not_packed"},
            )
        if not picks:
            raise UnprocessableError("A pick needs at least one line.", details={"field": "lines"})
        line_by_id = {line.id: line for line in shipment.lines}
        allocation_ids = [
            line_by_id[pick.shipment_line_id].sales_order_allocation_id
            for pick in picks
            if pick.shipment_line_id in line_by_id
        ]
        allocations = {
            row.id: row
            for row in self._session.execute(
                select(SalesOrderAllocation)
                .where(SalesOrderAllocation.id.in_(allocation_ids))
                .order_by(SalesOrderAllocation.id)
                .with_for_update()
            )
            .scalars()
            .all()
        }
        so_lines = {
            line_id: self._session.get(SalesOrderLine, line_id)
            for line_id in {row.sales_order_line_id for row in allocations.values()}
        }
        # Validation phase: every pick is checked before any stock moves.
        prepared: builtins.list[
            tuple[ShipmentLine, SalesOrderAllocation, Decimal, str | None, str | None]
        ] = []
        for index, pick in enumerate(picks, start=1):
            sline = line_by_id.get(pick.shipment_line_id)
            if sline is None:
                raise UnprocessableError(
                    f"Pick {index}: shipment_line_id does not belong to this shipment.",
                    details={"field": "shipment_line_id", "line": index},
                )
            allocation = allocations.get(sline.sales_order_allocation_id)
            if allocation is None or allocation.state != "ACTIVE":
                raise ConflictError(
                    f"Pick {index}: the allocation for this line is not active.",
                    details={"field": "shipment_line_id", "line": index, "reason": "not_active"},
                )
            product = self._session.get(Product, sline.product_id)
            uom = self._session.get(Uom, product.uom_id) if product is not None else None
            precision = uom.precision if uom is not None else 4
            try:
                quantity = validate_quantity_precision(
                    pick.quantity_picked, precision, allow_zero=True, allow_negative=False
                )
            except QuantityError as exc:
                raise UnprocessableError(
                    f"Pick {index}: {exc}",
                    details={"field": "quantity_picked", "line": index},
                ) from exc
            if quantity > allocation.quantity:
                raise UnprocessableError(
                    f"Pick {index}: picked quantity ({quantity}) exceeds the allocated "
                    f"quantity ({allocation.quantity}).",
                    details={
                        "field": "quantity_picked",
                        "line": index,
                        "reason": "exceeds_allocation",
                    },
                )
            barcode = _clean_optional(pick.barcode, field="barcode", max_length=100)
            if barcode is not None:
                self._validate_barcode(barcode, product_id=sline.product_id, index=index)
            reason: str | None = None
            if quantity < allocation.quantity:
                reason = _clean_optional(
                    pick.short_pick_reason, field="short_pick_reason", max_length=500
                )
                if reason is None:
                    raise UnprocessableError(
                        f"Pick {index}: a short_pick_reason is required when picking "
                        "less than allocated (O2C-26).",
                        details={"field": "short_pick_reason", "line": index},
                    )
            prepared.append((sline, allocation, quantity, reason, barcode))

        counter_deltas: dict[uuid.UUID, Decimal] = {}
        stock_service = StockPostingService(self._session)
        for sline, allocation, quantity, reason, barcode in prepared:
            so_line = so_lines.get(allocation.sales_order_line_id)
            if quantity < allocation.quantity:
                released = allocation.quantity - quantity
                stock_service.release(
                    actor,
                    product_id=allocation.product_id,
                    location_id=allocation.location_id,
                    quantity=released,
                    request_id=request_id,
                )
                if quantity == 0:
                    allocation.state = "RELEASED"
                    allocation.released_at = datetime.now(UTC)
                    allocation.released_by = login
                else:
                    allocation.quantity = quantity
                allocation.version += 1
                if so_line is not None:
                    entered = _entered_from_stock(released, so_line.sales_uom_conversion)
                    if entered > 0:
                        counter_deltas[so_line.id] = counter_deltas.get(so_line.id, ZERO) - entered
                self._audit.record(
                    actor=login,
                    action="shipment.short_picked",
                    entity_type="shipment",
                    entity_id=str(shipment.id),
                    after={
                        "shipment_line_id": str(sline.id),
                        "sales_order_line_id": str(sline.sales_order_line_id),
                        "quantity_allocated_stock": str(sline.quantity_allocated),
                        "quantity_picked_stock": str(quantity),
                        "quantity_released_stock": str(released),
                        "short_pick_reason": reason,
                    },
                    reason=reason,
                    source_document_type="SHIPMENT",
                    source_document_id=shipment.document_number,
                    request_id=request_id,
                )
            sline.quantity_picked = quantity
            if reason is not None:
                sline.short_pick_reason = reason
            if barcode is not None:
                sline.scanned_barcode = barcode
            self._audit.record(
                actor=login,
                action="shipment.picked",
                entity_type="shipment",
                entity_id=str(shipment.id),
                after={
                    "shipment_line_id": str(sline.id),
                    "sales_order_line_id": str(sline.sales_order_line_id),
                    "quantity_picked_stock": str(quantity),
                    "barcode": barcode,
                },
                source_document_type="SHIPMENT",
                source_document_id=shipment.document_number,
                request_id=request_id,
            )
        shipment.version += 1
        shipment.updated_by = login
        self._session.flush()
        if counter_deltas:
            SalesOrderService(self._session).record_allocation_progress(
                actor,
                shipment.sales_order_id,
                deltas=counter_deltas,
                request_id=request_id,
                source_number=shipment.document_number,
            )
        return self.get(shipment.id)

    def _validate_barcode(self, barcode: str, *, product_id: uuid.UUID, index: int) -> None:
        row = self._session.execute(
            select(ProductBarcode).where(
                ProductBarcode.barcode == barcode,
                ProductBarcode.is_active.is_(True),
            )
        ).scalar_one_or_none()
        if row is None:
            raise UnprocessableError(
                f"Pick {index}: barcode {barcode!r} does not resolve to a product (P2I-37).",
                details={"field": "barcode", "line": index, "reason": "barcode_not_found"},
            )
        if row.product_id != product_id:
            raise UnprocessableError(
                f"Pick {index}: barcode {barcode!r} resolves to a different product.",
                details={"field": "barcode", "line": index, "reason": "barcode_product_mismatch"},
            )

    # -- packages -----------------------------------------------------------------

    def register_packages(
        self,
        actor: str | ActorContext,
        shipment_id: uuid.UUID,
        packages: Sequence[PackageInput],
        *,
        request_id: str | None = None,
    ) -> Shipment:
        """Register packed packages with weights/dimensions (O2C-27)."""

        login, _user_id = _actor_parts(self._session, actor)
        shipment = self._lock_shipment(shipment_id)
        if shipment.status != STATUS_PACKED:
            raise ConflictError(
                f"Shipment {shipment.document_number!r} is {shipment.status} and can "
                "no longer be packed.",
                details={"field": "status", "reason": "not_packed"},
            )
        if not packages:
            raise UnprocessableError(
                "At least one package is required.", details={"field": "packages"}
            )
        existing = builtins.list(
            self._session.execute(
                select(ShipmentPackage).where(ShipmentPackage.shipment_id == shipment.id)
            )
            .scalars()
            .all()
        )
        next_index = max((row.package_index for row in existing), default=0) + 1
        created: builtins.list[ShipmentPackage] = []
        for index, package in enumerate(packages, start=1):
            if package.weight_kg is None or package.weight_kg <= 0:
                raise UnprocessableError(
                    f"Package {index}: weight_kg must be greater than zero.",
                    details={"field": "weight_kg", "line": index},
                )
            for field_name, value in (
                ("length_m", package.length_m),
                ("width_m", package.width_m),
                ("height_m", package.height_m),
            ):
                if value is not None and value < 0:
                    raise UnprocessableError(
                        f"Package {index}: {field_name} must not be negative.",
                        details={"field": field_name, "line": index},
                    )
            row = ShipmentPackage(
                shipment_id=shipment.id,
                package_index=next_index,
                weight_kg=package.weight_kg,
                length_m=package.length_m,
                width_m=package.width_m,
                height_m=package.height_m,
                dimensions_text=_clean_optional(
                    package.dimensions_text, field="dimensions_text", max_length=200
                ),
            )
            next_index += 1
            self._session.add(row)
            created.append(row)
        self._session.flush()
        shipment.version += 1
        shipment.updated_by = login
        self._audit.record(
            actor=login,
            action="shipment.package_registered",
            entity_type="shipment",
            entity_id=str(shipment.id),
            after={
                "document_number": shipment.document_number,
                "packages": [
                    {
                        "package_index": row.package_index,
                        "weight_kg": str(row.weight_kg),
                        "dimensions_text": row.dimensions_text,
                    }
                    for row in created
                ],
                "total_weight_kg": str(sum((row.weight_kg for row in created), ZERO)),
            },
            source_document_type="SHIPMENT",
            source_document_id=shipment.document_number,
            request_id=request_id,
        )
        self._session.flush()
        return self.get(shipment.id)

    # -- dispatch -------------------------------------------------------------------

    def dispatch(
        self,
        actor: str | ActorContext,
        shipment_id: uuid.UUID,
        *,
        carrier: str | None = None,
        tracking_number: str | None = None,
        dispatch_date: date | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> Shipment:
        """Dispatch a packed shipment: Stock OUT, COGS journal, charges (O2C-25/27/28)."""

        login, _user_id = _actor_parts(self._session, actor)
        shipment = self._lock_shipment(shipment_id)
        if shipment.status == STATUS_DISPATCHED:
            raise ConflictError(
                f"Shipment {shipment.document_number!r} has already been dispatched.",
                details={"field": "status", "reason": "already_dispatched"},
            )
        orders = SalesOrderService(self._session)
        order, so_lines, so_charges = orders.lock_for_fulfilment(shipment.sales_order_id)
        so_line_by_id = {line.id: line for line in so_lines}
        shipment_lines = sorted(shipment.lines, key=lambda row: row.line_number)
        allocations = (
            {
                row.id: row
                for row in self._session.execute(
                    select(SalesOrderAllocation)
                    .where(
                        SalesOrderAllocation.id.in_(
                            [row.sales_order_allocation_id for row in shipment_lines]
                        )
                    )
                    .order_by(SalesOrderAllocation.id)
                    .with_for_update()
                )
                .scalars()
                .all()
            }
            if shipment_lines
            else {}
        )
        effective_date = dispatch_date or today or date.today()
        clean_carrier = _clean_optional(carrier, field="carrier", max_length=100)
        clean_tracking = _clean_optional(tracking_number, field="tracking_number", max_length=100)

        plan: builtins.list[tuple[ShipmentLine, SalesOrderAllocation, Decimal]] = []
        for sline in shipment_lines:
            allocation = allocations.get(sline.sales_order_allocation_id)
            if allocation is None:  # pragma: no cover - FK guarantees existence
                continue
            if allocation.state == "RELEASED":
                sline.quantity_shipped = ZERO
                continue
            if allocation.state != "ACTIVE":
                raise ConflictError(
                    "A fulfilled allocation cannot be dispatched again.",
                    details={"field": "state", "reason": "allocation_not_active"},
                )
            shipped = (
                sline.quantity_picked if sline.quantity_picked is not None else allocation.quantity
            )
            if shipped > allocation.quantity:
                raise UnprocessableError(
                    "Picked quantity exceeds the allocated quantity.",
                    details={"field": "quantity_picked", "reason": "exceeds_allocation"},
                )
            if shipped <= 0:
                sline.quantity_shipped = ZERO
                continue
            plan.append((sline, allocation, shipped))
        if not plan:
            raise UnprocessableError(
                "This shipment has no picked quantity to dispatch.",
                details={"field": "lines", "reason": "nothing_to_dispatch"},
            )

        # COGS resolution + amounts first (R2R-15): shipped qty x WAC at
        # shipment, grouped by resolved COGS/Inventory accounts and the SO
        # line's dimension map (DIM-05), one journal.
        products: dict[uuid.UUID, Product] = {}
        per_product_qty: dict[
            tuple[uuid.UUID, tuple[tuple[str, str], ...]], tuple[Decimal, dict[str, str]]
        ] = {}
        for sline, allocation, shipped in plan:
            so_line = so_line_by_id.get(sline.sales_order_line_id)
            line_dimensions = so_line.dimension_map() if so_line is not None else {}
            qty_key = (allocation.product_id, dimension_map_key(line_dimensions))
            current_qty, current_dimensions = per_product_qty.get(qty_key, (ZERO, line_dimensions))
            per_product_qty[qty_key] = (current_qty + shipped, current_dimensions)
        for product_id, _dim_key in per_product_qty:
            product = self._session.get(Product, product_id)
            if product is not None:  # pragma: no cover - FK guarantees existence
                products[product_id] = product
        determination = AccountDeterminationService(self._session)
        cache: dict[tuple[str, uuid.UUID], ResolvedAccount] = {}

        def resolve_role(role: str, product: Product) -> ResolvedAccount:
            key = (role, product.id)
            if key not in cache:
                cache[key] = determination.resolve(
                    ResolutionContext(
                        transaction_type="SHIPMENT",
                        role=role,
                        warehouse_id=shipment.warehouse_id,
                        product_category_code=product.category_code,
                        product_id=product.id,
                        on_date=effective_date,
                    )
                )
            return cache[key]

        groups: dict[tuple[uuid.UUID, uuid.UUID, tuple[tuple[str, str], ...]], dict[str, Any]] = {}
        for (product_id, dim_key), (quantity, line_dimensions) in per_product_qty.items():
            product = products[product_id]
            amount = round_line_money(quantity * product.wac)
            if amount == 0:
                continue
            cogs = resolve_role("COGS", product)
            inventory = resolve_role("INVENTORY", product)
            if cogs.account is None or inventory.account is None:
                raise UnprocessableError(
                    "Account determination did not resolve the COGS/Inventory accounts.",
                    details={"field": "role", "reason": "unresolved_determination"},
                )
            group_key = (cogs.account.id, inventory.account.id, dim_key)
            group = groups.setdefault(
                group_key,
                {
                    "amount": ZERO,
                    "inventory": inventory,
                    "cogs": cogs,
                    "dimensions": line_dimensions,
                },
            )
            group["amount"] = group["amount"] + amount

        now = datetime.now(UTC)
        stock_service = StockPostingService(self._session)
        for _sline, allocation, shipped in plan:
            stock_service.release(
                actor,
                product_id=allocation.product_id,
                location_id=allocation.location_id,
                quantity=shipped,
                request_id=request_id,
            )
        movement_lines = builtins.list[MovementLine]()
        for sline, allocation, shipped in plan:
            so_line = so_line_by_id.get(sline.sales_order_line_id)
            movement_lines.append(
                MovementLine(
                    product_id=allocation.product_id,
                    quantity=shipped,
                    location_id=allocation.location_id,
                    lot_id=allocation.lot_id,
                    dimensions=so_line.dimension_map() if so_line is not None else None,
                )
            )
        stock_document = stock_service.post_out(
            actor,
            warehouse_id=shipment.warehouse_id,
            lines=movement_lines,
            source_type="SHIPMENT",
            source_id=str(shipment.id),
            request_id=request_id,
            today=effective_date,
        )
        stock_rows = sorted(stock_document.lines, key=lambda row: row.line_number)
        if len(stock_rows) == len(plan):
            for (sline, _allocation, _shipped), stock_row in zip(plan, stock_rows, strict=True):
                sline.stock_document_line_id = stock_row.id
        for sline, allocation, shipped in plan:
            allocation.state = "FULFILLED"
            allocation.fulfilled_at = now
            allocation.fulfilled_by = login
            allocation.version += 1
            sline.quantity_shipped = shipped
            shipped_product = products.get(allocation.product_id)
            sline.cogs_unit_cost = shipped_product.wac if shipped_product is not None else None
            if sline.quantity_picked is None:
                sline.quantity_picked = shipped

        journal = None
        if groups:
            dimension_validation = DimensionValidationService(self._session)
            journal_lines: builtins.list[dict[str, Any]] = []
            for (cogs_id, inventory_id, _dim_key), group in sorted(groups.items()):
                group_amount: Decimal = group["amount"]
                group_dimensions: dict[str, str] = group["dimensions"]
                # DIM-03: COGS (P&L) keeps the full copied map; Inventory
                # (balance sheet) keeps only applicable dimensions.
                cogs_resolved: ResolvedAccount = group["cogs"]
                inventory_resolved: ResolvedAccount = group["inventory"]
                assert cogs_resolved.account is not None
                assert inventory_resolved.account is not None
                cogs_dimensions = dimension_validation.filter_applicable_map(
                    group_dimensions, account_type=cogs_resolved.account.account_type
                )
                inventory_dimensions = dimension_validation.filter_applicable_map(
                    group_dimensions, account_type=inventory_resolved.account.account_type
                )
                journal_lines.append(
                    {
                        "account_id": cogs_id,
                        "debit": group_amount,
                        "credit": ZERO,
                        "description": f"COGS shipment {shipment.document_number}",
                        "dimensions": cogs_dimensions or None,
                    }
                )
                journal_lines.append(
                    {
                        "account_id": inventory_id,
                        "debit": ZERO,
                        "credit": group_amount,
                        "description": f"COGS shipment {shipment.document_number}",
                        "dimensions": inventory_dimensions or None,
                    }
                )
            first_inventory: ResolvedAccount = next(iter(groups.values()))["inventory"]
            journal = JournalPostingService(self._session).post(
                actor,
                journal_lines,
                effective_date,
                f"COGS shipment {shipment.document_number}",
                source={"source_type": "SHIPMENT", "source_id": str(shipment.id)},
                today=effective_date,
                request_id=request_id,
                allow_control=True,
                allow_system=True,
                determination=first_inventory,
            )
            shipment.journal_entry_id = journal.id
        shipment.stock_document_id = stock_document.id

        charge_rows = self._recalculate_shipment_charges(shipment, so_charges, plan, so_line_by_id)

        shipment.status = STATUS_DISPATCHED
        if clean_carrier is not None:
            shipment.carrier = clean_carrier
        if clean_tracking is not None:
            shipment.tracking_number = clean_tracking
        shipment.dispatch_date = effective_date
        shipment.dispatched_at = now
        shipment.dispatched_by = login
        shipment.version += 1
        shipment.updated_by = login
        self._session.flush()

        fulfilled_deltas: dict[uuid.UUID, Decimal] = {}
        allocated_deltas: dict[uuid.UUID, Decimal] = {}
        stock_by_line: dict[uuid.UUID, Decimal] = {}
        for sline, _allocation, shipped in plan:
            stock_by_line[sline.sales_order_line_id] = (
                stock_by_line.get(sline.sales_order_line_id, ZERO) + shipped
            )
        for line_id, stock_qty in stock_by_line.items():
            so_line = so_line_by_id[line_id]
            entered = _entered_from_stock(stock_qty, so_line.sales_uom_conversion)
            fulfilled_deltas[line_id] = entered
            allocated_deltas[line_id] = -entered
        orders.record_fulfilment_progress(
            actor,
            order.id,
            fulfilled_deltas=fulfilled_deltas,
            allocated_deltas=allocated_deltas,
            request_id=request_id,
            shipment_number=shipment.document_number,
        )

        self._audit.record(
            actor=login,
            action="shipment.dispatched",
            entity_type="shipment",
            entity_id=str(shipment.id),
            before={"status": STATUS_PACKED},
            after={
                "document_number": shipment.document_number,
                "status": STATUS_DISPATCHED,
                "sales_order_id": str(order.id),
                "sales_order_number": order.document_number,
                "warehouse_id": str(shipment.warehouse_id),
                "carrier": shipment.carrier,
                "tracking_number": shipment.tracking_number,
                "dispatch_date": effective_date.isoformat(),
                "stock_document_id": str(stock_document.id),
                "stock_document_number": stock_document.document_number,
                "journal_entry_id": str(journal.id) if journal is not None else None,
                "charges": len(charge_rows),
                "lines": len(plan),
            },
            source_document_type="SALES_ORDER",
            source_document_id=order.document_number,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="ShipmentDispatched",
            aggregate_type="shipment",
            aggregate_id=str(shipment.id),
            payload={
                "document_number": shipment.document_number,
                "sales_order_id": str(order.id),
                "warehouse_id": str(shipment.warehouse_id),
                "stock_document_id": str(stock_document.id),
                "journal_entry_id": str(journal.id) if journal is not None else None,
                "dispatch_date": effective_date.isoformat(),
            },
            deduplication_key=f"shipment-dispatched:{shipment.id}",
        )
        self._session.flush()
        return self.get(shipment.id)

    def _recalculate_shipment_charges(
        self,
        shipment: Shipment,
        so_charges: builtins.list[SalesOrderCharge],
        plan: builtins.list[tuple[ShipmentLine, SalesOrderAllocation, Decimal]],
        so_line_by_id: dict[uuid.UUID, SalesOrderLine],
    ) -> builtins.list[ShipmentCharge]:
        """Recalculate SHIPMENT-level SO charges on the shipped lines (X-28).

        Uses the SO charge's snapshotted rate; packed weight/volume where
        captured replaces the product-derived basis. Order-level charges are
        untouched and no GL posts here.
        """

        shipment_level = [row for row in so_charges if row.applies_per == "SHIPMENT"]
        if not shipment_level:
            return []
        basis_lines: builtins.list[dict[str, Any]] = []
        for sline, _allocation, shipped in plan:
            so_line = so_line_by_id[sline.sales_order_line_id]
            basis_lines.append(
                {
                    "product": {
                        "id": so_line.product_id,
                        "sku": so_line.product_sku,
                        "gross_weight_kg": so_line.gross_weight_kg,
                        "unit_volume_m3": so_line.unit_volume_m3,
                        "product_type_code": so_line.product_type_code,
                    },
                    "product_type_code": so_line.product_type_code,
                    "quantity": shipped,
                }
            )
        packages = builtins.list(shipment.packages)
        packed_weight = sum((row.weight_kg for row in packages), ZERO)
        packed_volume = ZERO
        if packages and all(row.volume_m3 is not None for row in packages):
            packed_volume = sum((row.volume_m3 or ZERO for row in packages), ZERO)
        calculation = ChargeCalculationService(self._session)
        rows: builtins.list[ShipmentCharge] = []
        for so_charge in shipment_level:
            if so_charge.basis == "WEIGHT" and packed_weight > 0:
                basis_quantity = packed_weight.quantize(QUANTITY_QUANTUM, rounding=ROUND_HALF_UP)
                amount = round_line_money(so_charge.rate * basis_quantity)
            elif so_charge.basis == "VOLUME" and packed_volume > 0:
                basis_quantity = packed_volume.quantize(QUANTITY_QUANTUM, rounding=ROUND_HALF_UP)
                amount = round_line_money(so_charge.rate * basis_quantity)
            else:
                outcome = calculation.calculate(
                    {"basis": so_charge.basis, "rate": so_charge.rate}, basis_lines
                )
                basis_quantity = outcome.basis_quantity
                amount = outcome.amount
            row = ShipmentCharge(
                shipment_id=shipment.id,
                line_number=len(rows) + 1,
                charge_definition_id=so_charge.charge_definition_id,
                definition_code=so_charge.definition_code,
                definition_name=so_charge.definition_name,
                side=so_charge.side,
                basis=so_charge.basis,
                applies_per=so_charge.applies_per,
                rate=so_charge.rate,
                basis_quantity=basis_quantity,
                amount=amount,
                vat_code_id=so_charge.vat_code_id,
                vat_rate_pct=so_charge.vat_rate_pct,
                account_role=so_charge.account_role,
                resolved_account_id=so_charge.resolved_account_id,
                determination_rule_id=so_charge.determination_rule_id,
                source_fulfilment_type="SHIPMENT",
                source_fulfilment_id=str(shipment.id),
                source_charge_id=so_charge.id,
            )
            self._session.add(row)
            rows.append(row)
        self._session.flush()
        return rows

    # -- locking --------------------------------------------------------------------

    def _lock_shipment(self, shipment_id: uuid.UUID) -> Shipment:
        shipment = self._session.execute(
            select(Shipment).where(Shipment.id == shipment_id).with_for_update()
        ).scalar_one_or_none()
        if shipment is None:
            raise NotFoundError("Shipment not found.")
        # Populate relationships inside the lock (no selectinload with FOR UPDATE).
        _ = list(shipment.lines)
        _ = list(shipment.packages)
        _ = list(shipment.charges)
        return shipment


__all__ = [
    "AllocationService",
    "PackageInput",
    "PickInput",
    "ShipmentService",
    "StockSalesAllocationAdapter",
    "derived_allocation_state",
]
