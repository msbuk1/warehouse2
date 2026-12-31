"""Stock posting service: the only write path for stock quantities.

One write path per aggregate (X-12): routes and owning use cases call
``StockPostingService`` and nothing writes ``InventoryBalance`` or
``StockLog`` rows directly. Every quantity change updates the locked
balance row and appends its ``StockLog`` row in the same transaction
(P2I-17); posted documents are immutable and corrections post a linked
reversal (P2I-18). Services flush without committing so routes complete
the idempotency record in the same transaction (X-10).

Rules carried here: OUT checks sellable availability and may only go
negative at a location when ``product_warehouse.allow_negative_stock``
permits it, never below zero at the warehouse total (P2I-19, ADR-0027);
MOVE never dips into allocated stock and writes two logs with no GL
(P2I-20); ADJUST posts the variance at WAC through feature 06A account
determination (P2I-21, R2R-46); goods receipt blends the global product
WAC at 4 dp and the purchase invoice never re-blends it (DEC-02,
ADR-0028); valuation is on-hand x WAC with negative rows called out
(R2R-43).

Feature 08 (P2I-27..34): for lot-tracked products a receipt creates or
reuses the one lot row per ``(product, lot_number)`` and requires an
expiry date exactly when the product is expiry-tracked; issue consumes
lot balances FEFO/FIFO per the product policy (DEC-04), move transfers
them, and adjust pins one lot and sets its absolute counted quantity.
Serial-tracked products move one serialised unit per line (quantity 1)
and serial numbers are never reused (P2I-30). Every tracked movement
updates the generic balance and the lot balance together in this
transaction (DEC-06, ADR-0033); an issue split across lots expands into
one document line and log row per lot slice. Expired or blocked lots
are excluded from issue unless the caller passes the audited supervisor
override (``inventory:lot:override`` plus a reason, P2I-32). Tracked
products never take a location balance negative through issue: lot
stock is the floor. Non-tracked products behave exactly as before.
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.finance.dimensions.models import dimension_map_key, write_dimension_map
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.models import JournalEntry
from app.domains.finance.ledger.service import JournalPostingService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.inventory.lots.models import InventoryLot, InventoryLotBalance
from app.domains.inventory.stock.models import (
    MOVEMENT_TYPES,
    InventoryBalance,
    StockDocument,
    StockDocumentLine,
    StockLog,
)
from app.domains.partners.models import Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.money import ZERO, round_line_money, to_money
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QuantityError, validate_quantity_precision
from app.domains.warehouse.models import (
    VIRTUAL_LOCATION_TYPES,
    Location,
    ProductWarehouse,
    Warehouse,
)

register_document_prefix("STOCK_IN", "STI")
register_document_prefix("STOCK_OUT", "STO")
register_document_prefix("STOCK_MOVE", "STM")
register_document_prefix("STOCK_ADJUST", "STA")

CAPACITY_OVERRIDE_PERMISSION = "inventory:stock:capacity_override"
LOT_OVERRIDE_PERMISSION = "inventory:lot:override"

_DOCUMENT_NUMBER_TYPES: dict[str, str] = {
    "IN": "STOCK_IN",
    "OUT": "STOCK_OUT",
    "MOVE": "STOCK_MOVE",
    "ADJUST": "STOCK_ADJUST",
}


def blended_wac(
    on_hand_before: Decimal, current_wac: Decimal, quantity: Decimal, receipt_cost: Decimal
) -> Decimal:
    """Blend the global product WAC at goods receipt (DEC-02, ADR-0028).

    ``new_wac = ((on_hand x wac) + (received_qty x receipt_cost)) /
    (on_hand + received_qty)`` at 4 dp ``ROUND_HALF_UP``; a denominator of
    zero or less yields zero. ``on_hand_before`` is the product's global
    on-hand across every location (global WAC in v1).
    """

    denominator = on_hand_before + quantity
    if denominator <= 0:
        return to_money(ZERO)
    return to_money(((on_hand_before * current_wac) + (quantity * receipt_cost)) / denominator)


@dataclass(frozen=True)
class MovementLine:
    """One requested IN/OUT/MOVE line."""

    product_id: uuid.UUID
    quantity: Decimal
    location_id: uuid.UUID | None = None
    source_location_id: uuid.UUID | None = None
    destination_location_id: uuid.UUID | None = None
    unit_cost: Decimal | None = None
    lot_id: uuid.UUID | None = None
    lot_number: str | None = None
    expiry_date: date | None = None
    serial_number: str | None = None
    supplier_id: uuid.UUID | None = None
    received_date: date | None = None
    dimensions: Any = None


@dataclass(frozen=True)
class AdjustmentLine:
    """One requested ADJUST line carrying an absolute counted quantity."""

    product_id: uuid.UUID
    location_id: uuid.UUID
    counted_quantity: Decimal
    lot_id: uuid.UUID | None = None
    dimensions: Any = None


@dataclass(frozen=True)
class BalanceRow:
    """One balance with its display fields for the stock-on-hand list."""

    product_id: uuid.UUID
    sku: str
    product_name: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    on_hand: Decimal
    allocated: Decimal

    @property
    def available(self) -> Decimal:
        return self.on_hand - self.allocated


@dataclass(frozen=True)
class ValuationRow:
    """One valuation row; value is rounded to 2 dp per row (R2R-43)."""

    product_id: uuid.UUID
    sku: str
    warehouse_id: uuid.UUID
    warehouse_code: str
    location_id: uuid.UUID
    location_code: str
    location_type: str
    on_hand: Decimal
    allocated: Decimal
    wac: Decimal
    value: Decimal
    negative_quantity: bool


@dataclass(frozen=True)
class ValuationReport:
    """Valuation rows plus the total (sum of the rounded row values)."""

    rows: builtins.list[ValuationRow]
    total: Decimal


def _actor_parts(session: Session, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id


@dataclass
class _PreparedMovement:
    line: MovementLine
    product: Product
    location: Location | None = None
    source_location: Location | None = None
    destination_location: Location | None = None
    quantity: Decimal = ZERO
    dimension_map: dict[str, str] | None = None


@dataclass
class _PreparedAdjustment:
    line: AdjustmentLine
    product: Product
    location: Location
    counted: Decimal
    dimension_map: dict[str, str] | None = None
    lot: InventoryLot | None = None


class StockPostingService:
    """Posts IN/OUT/MOVE/ADJUST documents and owns balances and the log."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- IN (goods receipt; blends global WAC, DEC-02) ----------------------

    def post_in(
        self,
        actor: str | ActorContext,
        *,
        warehouse_id: uuid.UUID,
        lines: Sequence[MovementLine],
        source_type: str | None = None,
        source_id: str | None = None,
        capacity_override: bool = False,
        request_id: str | None = None,
        today: date | None = None,
        allow_existing_serial: bool = False,
    ) -> StockDocument:
        """Post a receipt: on-hand up, log IN, blend global WAC (P2I-17).

        ``allow_existing_serial`` is the sales-return seam (feature 17): a
        physical serial unit coming back from a customer is the *same*
        unit whose serial row already exists, so its lot row is re-credited
        instead of the never-reuse rejection (P2I-30) that guards ordinary
        goods receipts against duplicate new units.
        """

        login, _user_id = _actor_parts(self._session, actor)
        document_date = today or date.today()
        self._require_warehouse(warehouse_id)
        prepared = self._prepare_movements(lines, warehouse_id=warehouse_id, kind="IN")
        balances = self._lock_balances(
            [(item.product.id, item.location.id) for item in prepared if item.location is not None],
            actor_login=login,
        )
        document = self._new_document(
            actor_login=login,
            document_type="IN",
            warehouse_id=warehouse_id,
            source_type=source_type,
            source_id=source_id,
            document_date=document_date,
        )
        pending_weight: dict[uuid.UUID, Decimal] = {}
        pending_volume: dict[uuid.UUID, Decimal] = {}
        for index, item in enumerate(prepared, start=1):
            assert item.location is not None
            assert item.line.unit_cost is not None
            self._assert_capacity(
                location=item.location,
                product=item.product,
                quantity=item.quantity,
                pending_weight=pending_weight,
                pending_volume=pending_volume,
                capacity_override=capacity_override,
                actor_login=login,
                request_id=request_id,
                line_number=index,
            )
            balance = balances[(item.product.id, item.location.id)]
            # Serialise concurrent receipts of this product so the blend
            # reads a stable global on-hand and WAC. Lock by id column:
            # Product's joined relationships make an entity-wide
            # FOR UPDATE invalid ("nullable side of an outer join").
            self._session.execute(
                select(Product.id).where(Product.id == item.product.id).with_for_update()
            ).scalar_one()
            locked_product = item.product
            self._session.flush()
            on_hand_before = self._global_on_hand(item.product.id)
            old_wac = locked_product.wac
            new_wac = blended_wac(on_hand_before, old_wac, item.quantity, item.line.unit_cost)
            if new_wac != old_wac:
                locked_product.wac = new_wac
                locked_product.version += 1
                locked_product.updated_by = login
                self._audit.record(
                    actor=login,
                    action="stock.wac_updated",
                    entity_type="product",
                    entity_id=str(locked_product.id),
                    before={"wac": str(old_wac)},
                    after={"wac": str(new_wac)},
                    request_id=request_id,
                )
            # Tracked receipt: create-or-reuse the lot (or the serial unit)
            # and credit its lot balance in this same transaction (DEC-06).
            lot: InventoryLot | None = None
            if item.product.lot_tracked or item.product.serial_tracked:
                lot = self._resolve_receipt_lot(
                    item,
                    index=index,
                    actor_login=login,
                    document_date=document_date,
                    allow_existing_serial=allow_existing_serial,
                )
            balance.on_hand = balance.on_hand + item.quantity
            self._touch_balance(balance, actor_login=login)
            if lot is not None:
                lot_balance = self._lock_lot_balance(lot.id, item.location.id, actor_login=login)
                lot_balance.qty = lot_balance.qty + item.quantity
                self._touch_lot_balance(lot_balance, actor_login=login)
            resolved_lot_id = lot.id if lot is not None else item.line.lot_id
            line_row = self._add_line(
                document=document,
                line_number=index,
                product_id=item.product.id,
                source_location_id=None,
                destination_location_id=item.location.id,
                quantity=item.quantity,
                counted_quantity=None,
                unit_cost=item.line.unit_cost,
                lot_id=resolved_lot_id,
                dimension_map=item.dimension_map,
            )
            self._write_log(
                actor_login=login,
                product_id=item.product.id,
                location_id=item.location.id,
                lot_id=resolved_lot_id,
                delta=item.quantity,
                movement_type="IN",
                document=document,
                line=line_row,
                unit_cost=item.line.unit_cost,
            )
        self._record_posted(
            actor_login=login, document=document, request_id=request_id, extra_after={}
        )
        return document

    # -- OUT (availability-checked; negative only by policy, P2I-19) -------

    def post_out(
        self,
        actor: str | ActorContext,
        *,
        warehouse_id: uuid.UUID,
        lines: Sequence[MovementLine],
        source_type: str | None = None,
        source_id: str | None = None,
        lot_override: bool = False,
        lot_override_reason: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> StockDocument:
        """Post an issue: on-hand down at the product's current WAC (P2I-19).

        Tracked products consume lot balances per their FEFO/FIFO policy
        (P2I-29), expanding into one line and log per lot slice; expired or
        blocked lots join the pool only when ``lot_override`` is set with a
        reason (the route enforces the ``inventory:lot:override`` scope),
        and every blocked lot actually consumed is audited (P2I-32).
        """

        login, _user_id = _actor_parts(self._session, actor)
        document_date = today or date.today()
        clean_override_reason = lot_override_reason.strip() if lot_override_reason else ""
        if lot_override and not clean_override_reason:
            raise UnprocessableError(
                "A reason is required to override a blocked lot (P2I-32).",
                details={"field": "lot_override_reason", "reason": "override_reason_required"},
            )
        if len(clean_override_reason) > 255:
            raise UnprocessableError(
                "lot_override_reason must be at most 255 characters.",
                details={"field": "lot_override_reason"},
            )
        self._require_warehouse(warehouse_id)
        prepared = self._prepare_movements(lines, warehouse_id=warehouse_id, kind="OUT")
        balances = self._lock_balances(
            [(item.product.id, item.location.id) for item in prepared if item.location is not None],
            actor_login=login,
        )
        document = self._new_document(
            actor_login=login,
            document_type="OUT",
            warehouse_id=warehouse_id,
            source_type=source_type,
            source_id=source_id,
            document_date=document_date,
        )
        line_number = 0
        override_used: builtins.list[dict[str, Any]] = []
        for index, item in enumerate(prepared, start=1):
            assert item.location is not None
            balance = balances[(item.product.id, item.location.id)]
            available = balance.on_hand - balance.allocated
            tracked = item.product.lot_tracked or item.product.serial_tracked
            if item.quantity > available and (
                tracked or not self._allow_negative_stock(item.product.id, warehouse_id)
            ):
                raise UnprocessableError(
                    f"Line {index}: insufficient available stock at this location "
                    f"(available {available}, requested {item.quantity}).",
                    details={
                        "field": "quantity",
                        "line": index,
                        "available": str(available),
                        "reason": "insufficient_available_stock",
                    },
                )
            slices: Sequence[tuple[InventoryLot | None, Decimal]]
            if tracked:
                slices = self._consumption_slices(
                    item.product,
                    item.location.id,
                    item.quantity,
                    index=index,
                    today=document_date,
                    allow_blocked=lot_override,
                    pin_lot_id=item.line.lot_id,
                    pin_lot_number=_clean_ref(item.line.lot_number),
                    pin_serial_number=_clean_ref(item.line.serial_number),
                )
            else:
                slices = [(None, item.quantity)]
            lot_balances: dict[tuple[uuid.UUID, uuid.UUID], InventoryLotBalance] = {}
            if tracked:
                lot_balances = self._lock_lot_balances(
                    [(lot.id, item.location.id) for lot, _qty in slices if lot is not None],
                    actor_login=login,
                )
            if item.quantity > available:
                # Untracked negative-stock branch (P2I-19, ADR-0027).
                balance.on_hand = balance.on_hand - item.quantity
                self._touch_balance(balance, actor_login=login)
                self._session.flush()
                # The warehouse floor is always enforced (ADR-0027): the
                # product total across the warehouse may not go negative.
                # Raising here rolls the whole posting back.
                warehouse_total = self._warehouse_on_hand(item.product.id, warehouse_id)
                if warehouse_total < 0:
                    raise UnprocessableError(
                        f"Line {index}: the warehouse total for this product would go "
                        f"negative ({warehouse_total}).",
                        details={
                            "field": "quantity",
                            "line": index,
                            "warehouse_total": str(warehouse_total),
                            "reason": "warehouse_total_negative",
                        },
                    )
            else:
                balance.on_hand = balance.on_hand - item.quantity
                self._touch_balance(balance, actor_login=login)
            for lot, slice_quantity in slices:
                if lot is not None:
                    lot_balance = lot_balances[(lot.id, item.location.id)]
                    lot_balance.qty = lot_balance.qty - slice_quantity
                    self._touch_lot_balance(lot_balance, actor_login=login)
                    if not lot.is_sellable(document_date):
                        override_used.append(
                            {
                                "lot_id": str(lot.id),
                                "lot_number": lot.lot_number,
                                "serial_number": lot.serial_number,
                                "status": lot.status,
                                "expiry_date": lot.expiry_date.isoformat()
                                if lot.expiry_date
                                else None,
                                "quantity": str(slice_quantity),
                            }
                        )
                        self._audit.record(
                            actor=login,
                            action="stock.lot_override_used",
                            entity_type="inventory_lot",
                            entity_id=str(lot.id),
                            after={
                                "document_number": document.document_number,
                                "quantity": str(slice_quantity),
                                "status": lot.status,
                                "expiry_date": lot.expiry_date.isoformat()
                                if lot.expiry_date
                                else None,
                                "reason": clean_override_reason,
                            },
                            request_id=request_id,
                            privileged=True,
                        )
                line_number += 1
                line_row = self._add_line(
                    document=document,
                    line_number=line_number,
                    product_id=item.product.id,
                    source_location_id=item.location.id,
                    destination_location_id=None,
                    quantity=slice_quantity,
                    counted_quantity=None,
                    unit_cost=item.product.wac,
                    lot_id=lot.id if lot is not None else item.line.lot_id,
                    dimension_map=item.dimension_map,
                )
                self._write_log(
                    actor_login=login,
                    product_id=item.product.id,
                    location_id=item.location.id,
                    lot_id=lot.id if lot is not None else item.line.lot_id,
                    delta=-slice_quantity,
                    movement_type="OUT",
                    document=document,
                    line=line_row,
                    unit_cost=item.product.wac,
                )
        extra_after: dict[str, Any] = {}
        if override_used:
            extra_after = {
                "lot_override": True,
                "lot_override_reason": clean_override_reason,
                "lot_override_lots": override_used,
            }
        self._record_posted(
            actor_login=login, document=document, request_id=request_id, extra_after=extra_after
        )
        return document

    # -- MOVE / transfer (two logs, no GL, P2I-20) --------------------------

    def post_move(
        self,
        actor: str | ActorContext,
        *,
        warehouse_id: uuid.UUID,
        lines: Sequence[MovementLine],
        interwarehouse: bool = False,
        source_type: str | None = None,
        source_id: str | None = None,
        capacity_override: bool = False,
        request_id: str | None = None,
        today: date | None = None,
    ) -> StockDocument:
        """Move stock source -> destination with two MOVE logs (P2I-20).

        The movement type is ``MOVE`` on both logs (one at each location);
        standalone issues and receipts are OUT/IN. MOVE never dips into
        allocated stock at the source, regardless of the negative-stock
        flag. Transfers create no GL entry.
        """

        login, _user_id = _actor_parts(self._session, actor)
        document_date = today or date.today()
        self._require_warehouse(warehouse_id)
        prepared = self._prepare_movements(
            lines, warehouse_id=warehouse_id, kind="MOVE", interwarehouse=interwarehouse
        )
        keys: builtins.list[tuple[uuid.UUID, uuid.UUID]] = []
        for item in prepared:
            assert item.source_location is not None and item.destination_location is not None
            keys.append((item.product.id, item.source_location.id))
            keys.append((item.product.id, item.destination_location.id))
        balances = self._lock_balances(keys, actor_login=login)
        document = self._new_document(
            actor_login=login,
            document_type="MOVE",
            warehouse_id=warehouse_id,
            source_type=source_type,
            source_id=source_id,
            document_date=document_date,
        )
        pending_weight: dict[uuid.UUID, Decimal] = {}
        pending_volume: dict[uuid.UUID, Decimal] = {}
        line_number = 0
        for index, item in enumerate(prepared, start=1):
            assert item.source_location is not None and item.destination_location is not None
            source_balance = balances[(item.product.id, item.source_location.id)]
            available = source_balance.on_hand - source_balance.allocated
            if item.quantity > available:
                raise UnprocessableError(
                    f"Line {index}: insufficient available stock at the source location "
                    f"(available {available}, requested {item.quantity}); "
                    "a move may not dip into allocated stock.",
                    details={
                        "field": "quantity",
                        "line": index,
                        "available": str(available),
                        "reason": "insufficient_available_stock",
                    },
                )
            self._assert_capacity(
                location=item.destination_location,
                product=item.product,
                quantity=item.quantity,
                pending_weight=pending_weight,
                pending_volume=pending_volume,
                capacity_override=capacity_override,
                actor_login=login,
                request_id=request_id,
                line_number=index,
            )
            destination_balance = balances[(item.product.id, item.destination_location.id)]
            tracked = item.product.lot_tracked or item.product.serial_tracked
            slices: Sequence[tuple[InventoryLot | None, Decimal]]
            lot_balances: dict[tuple[uuid.UUID, uuid.UUID], InventoryLotBalance] = {}
            if tracked:
                # Moves are not blocked by lot status (P2I-32 blocks issue):
                # moving a held lot into QC is a normal operation.
                slices = self._consumption_slices(
                    item.product,
                    item.source_location.id,
                    item.quantity,
                    index=index,
                    today=document_date,
                    allow_blocked=True,
                    pin_lot_id=item.line.lot_id,
                    pin_lot_number=_clean_ref(item.line.lot_number),
                    pin_serial_number=_clean_ref(item.line.serial_number),
                )
                slice_keys = [
                    (lot.id, item.source_location.id) for lot, _qty in slices if lot is not None
                ] + [
                    (lot.id, item.destination_location.id)
                    for lot, _qty in slices
                    if lot is not None
                ]
                lot_balances = self._lock_lot_balances(slice_keys, actor_login=login)
            else:
                slices = [(None, item.quantity)]
            source_balance.on_hand = source_balance.on_hand - item.quantity
            self._touch_balance(source_balance, actor_login=login)
            destination_balance.on_hand = destination_balance.on_hand + item.quantity
            self._touch_balance(destination_balance, actor_login=login)
            for lot, slice_quantity in slices:
                if lot is not None:
                    source_lot_balance = lot_balances[(lot.id, item.source_location.id)]
                    source_lot_balance.qty = source_lot_balance.qty - slice_quantity
                    self._touch_lot_balance(source_lot_balance, actor_login=login)
                    destination_lot_balance = lot_balances[(lot.id, item.destination_location.id)]
                    destination_lot_balance.qty = destination_lot_balance.qty + slice_quantity
                    self._touch_lot_balance(destination_lot_balance, actor_login=login)
                line_number += 1
                line_row = self._add_line(
                    document=document,
                    line_number=line_number,
                    product_id=item.product.id,
                    source_location_id=item.source_location.id,
                    destination_location_id=item.destination_location.id,
                    quantity=slice_quantity,
                    counted_quantity=None,
                    unit_cost=item.product.wac,
                    lot_id=lot.id if lot is not None else item.line.lot_id,
                    dimension_map=item.dimension_map,
                )
                self._write_log(
                    actor_login=login,
                    product_id=item.product.id,
                    location_id=item.source_location.id,
                    lot_id=lot.id if lot is not None else item.line.lot_id,
                    delta=-slice_quantity,
                    movement_type="MOVE",
                    document=document,
                    line=line_row,
                    unit_cost=item.product.wac,
                )
                self._write_log(
                    actor_login=login,
                    product_id=item.product.id,
                    location_id=item.destination_location.id,
                    lot_id=lot.id if lot is not None else item.line.lot_id,
                    delta=slice_quantity,
                    movement_type="MOVE",
                    document=document,
                    line=line_row,
                    unit_cost=item.product.wac,
                )
        self._record_posted(
            actor_login=login,
            document=document,
            request_id=request_id,
            extra_after={"interwarehouse": interwarehouse},
        )
        return document

    def _assert_serials_not_on_hand_elsewhere(
        self, prepared: builtins.list[_PreparedAdjustment]
    ) -> None:
        """Reject counting a serial as 1 while it is on hand elsewhere (DL-07).

        Runs before any adjustment write, after the generic balances are
        locked. A serial line counted as 1 whose lot has a positive lot
        balance at a different location rejects the whole adjustment;
        counting 1 where the serial already is (zero variance) and
        counting 0 anywhere stay allowed, and a 0+1 pair in one
        adjustment cannot simulate a MOVE (use ``post_move``). The same
        serial counted as 1 at two locations within this adjustment is
        rejected even when no location holds it yet. Positive lot
        balances for the candidate lots are locked in
        ``(lot_id, location_id)`` order, matching ``_lock_lot_balances``.
        """

        candidates = [
            (index, item)
            for index, item in enumerate(prepared, start=1)
            if item.product.serial_tracked and item.lot is not None and item.counted == Decimal("1")
        ]
        if not candidates:
            return

        def reject(index: int, item: _PreparedAdjustment) -> UnprocessableError:
            assert item.lot is not None
            label = item.lot.serial_number or item.lot.lot_number or str(item.lot.id)
            return UnprocessableError(
                f"Line {index}: serial {label} is on hand at another location "
                "and cannot be counted as 1 here; use MOVE to relocate it.",
                details={
                    "field": "counted_quantity",
                    "line": index,
                    "reason": "serial_on_hand_elsewhere",
                },
            )

        seen_at: dict[uuid.UUID, uuid.UUID] = {}
        for index, item in candidates:
            assert item.lot is not None
            first_location = seen_at.get(item.lot.id)
            if first_location is not None and first_location != item.location.id:
                raise reject(index, item)
            seen_at[item.lot.id] = item.location.id

        lot_ids = {item.lot.id for _index, item in candidates if item.lot is not None}
        rows = (
            self._session.execute(
                select(InventoryLotBalance)
                .where(
                    InventoryLotBalance.lot_id.in_(lot_ids),
                    InventoryLotBalance.qty > ZERO,
                )
                .order_by(InventoryLotBalance.lot_id, InventoryLotBalance.location_id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        on_hand_at: dict[uuid.UUID, builtins.list[uuid.UUID]] = {}
        for row in rows:
            on_hand_at.setdefault(row.lot_id, []).append(row.location_id)
        for index, item in candidates:
            assert item.lot is not None
            if any(
                location_id != item.location.id for location_id in on_hand_at.get(item.lot.id, [])
            ):
                raise reject(index, item)

    # -- ADJUST (absolute count; variance to GL at WAC, P2I-21/R2R-46) ------

    def post_adjust(
        self,
        actor: str | ActorContext,
        *,
        warehouse_id: uuid.UUID,
        lines: Sequence[AdjustmentLine],
        reason: str | None,
        source_type: str | None = None,
        source_id: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> StockDocument:
        """Set absolute counted quantities; variance posts to the GL (P2I-21).

        Lines are grouped by their resolved ``(INVENTORY,
        STOCK_ADJUSTMENT_EXPENSE)`` accounts; each group posts one balanced
        journal netting its increases against its decreases (a single
        direction is the common case). The document stores the first
        journal's id; every journal id is recorded in the posting audit.
        Zero-variance lines write no log and no GL amounts; a group whose
        net amount is zero posts no journal. Unresolved determination
        (GLD-12) rejects the whole adjustment. A serial counted as 1
        while on hand at a different location rejects the whole
        adjustment (DL-07; see ``_assert_serials_not_on_hand_elsewhere``).
        """

        login, _user_id = _actor_parts(self._session, actor)
        document_date = today or date.today()
        clean_reason = reason.strip() if reason else ""
        if not clean_reason:
            raise UnprocessableError(
                "A reason is required for a stock adjustment.",
                details={"field": "reason"},
            )
        if len(clean_reason) > 255:
            raise UnprocessableError(
                "reason must be at most 255 characters.", details={"field": "reason"}
            )
        self._require_warehouse(warehouse_id)
        if not lines:
            raise UnprocessableError(
                "An adjustment needs at least one line.", details={"field": "lines"}
            )
        prepared: builtins.list[_PreparedAdjustment] = []
        for index, line in enumerate(lines, start=1):
            product = self._require_product(line.product_id)
            location = self._require_location(line.location_id)
            if location.warehouse_id != warehouse_id:
                raise UnprocessableError(
                    f"Line {index}: location does not belong to the document warehouse.",
                    details={"field": "location_id", "line": index},
                )
            counted = self._validate_quantity(
                product, line.counted_quantity, field="counted_quantity", allow_zero=True
            )
            dimension_map = self._validated_dimensions(f"Line {index}", line.dimensions)
            lot: InventoryLot | None = None
            if product.lot_tracked or product.serial_tracked:
                # P2I-31: an adjustment of tracked stock preserves lot
                # identity -- the counted quantity is the lot's own quantity
                # at the location, and the mandatory reason (P2I-21) covers
                # the disposition of any variance.
                lot = self._require_line_lot(line.lot_id, product, index=index)
                if product.serial_tracked and counted not in (ZERO, Decimal("1")):
                    raise UnprocessableError(
                        f"Line {index}: a serialised unit can only be counted as 0 or 1.",
                        details={
                            "field": "counted_quantity",
                            "line": index,
                            "reason": "serial_counted_must_be_zero_or_one",
                        },
                    )
            elif line.lot_id is not None:
                self._require_line_lot(line.lot_id, product, index=index)
            prepared.append(
                _PreparedAdjustment(
                    line=line,
                    product=product,
                    location=location,
                    counted=counted,
                    dimension_map=dimension_map,
                    lot=lot,
                )
            )
        balances = self._lock_balances(
            [(item.product.id, item.location.id) for item in prepared], actor_login=login
        )
        self._assert_serials_not_on_hand_elsewhere(prepared)
        document = self._new_document(
            actor_login=login,
            document_type="ADJUST",
            warehouse_id=warehouse_id,
            source_type=source_type,
            source_id=source_id,
            reason=clean_reason,
            document_date=document_date,
        )
        variances: builtins.list[tuple[Product, Decimal, dict[str, str] | None]] = []
        for index, item in enumerate(prepared, start=1):
            balance = balances[(item.product.id, item.location.id)]
            wac = item.product.wac
            if item.lot is not None:
                # Counted is the lot's absolute quantity at this location;
                # the generic balance moves by the lot variance only, so the
                # other lots at the location are untouched (P2I-31, DEC-06).
                lot_balance = self._lock_lot_balance(
                    item.lot.id, item.location.id, actor_login=login
                )
                variance = item.counted - lot_balance.qty
                lot_balance.qty = item.counted
                self._touch_lot_balance(lot_balance, actor_login=login)
                balance.on_hand = balance.on_hand + variance
            else:
                variance = item.counted - balance.on_hand
                balance.on_hand = item.counted
            self._touch_balance(balance, actor_login=login)
            line_row = self._add_line(
                document=document,
                line_number=index,
                product_id=item.product.id,
                source_location_id=None,
                destination_location_id=item.location.id,
                quantity=item.counted,
                counted_quantity=item.counted,
                unit_cost=wac,
                lot_id=item.line.lot_id,
                dimension_map=item.dimension_map,
            )
            if variance != 0:
                self._write_log(
                    actor_login=login,
                    product_id=item.product.id,
                    location_id=item.location.id,
                    lot_id=item.line.lot_id,
                    delta=variance,
                    movement_type="ADJUST",
                    document=document,
                    line=line_row,
                    unit_cost=wac,
                )
            variances.append((item.product, variance, item.dimension_map))
        journals = self._post_adjustment_journals(
            actor=actor,
            actor_login=login,
            document=document,
            warehouse_id=warehouse_id,
            variances=variances,
            document_date=document_date,
            request_id=request_id,
        )
        if journals:
            document.journal_entry_id = journals[0].id
        self._session.flush()
        self._record_posted(
            actor_login=login,
            document=document,
            request_id=request_id,
            extra_after={
                "reason": clean_reason,
                "journal_entry_ids": [str(journal.id) for journal in journals],
            },
        )
        return document

    def _post_adjustment_journals(
        self,
        *,
        actor: str | ActorContext,
        actor_login: str,
        document: StockDocument,
        warehouse_id: uuid.UUID,
        variances: Sequence[tuple[Product, Decimal, dict[str, str] | None]],
        document_date: date,
        request_id: str | None,
    ) -> builtins.list[JournalEntry]:
        """Post one net balanced journal per resolved account/map group (R2R-46, DIM-05)."""

        del actor_login  # audit/actor handling lives in JournalPostingService
        determination = AccountDeterminationService(self._session)
        cache: dict[tuple[str, uuid.UUID], ResolvedAccount] = {}

        def resolve_role(role: str, product: Product) -> ResolvedAccount:
            key = (role, product.id)
            if key not in cache:
                # resolve() raises 422 when nothing resolves (GLD-12), which
                # aborts the whole adjustment -- the required behaviour.
                cache[key] = determination.resolve(
                    ResolutionContext(
                        transaction_type="STOCK_ADJUSTMENT",
                        role=role,
                        warehouse_id=warehouse_id,
                        product_category_code=product.category_code,
                        product_id=product.id,
                    )
                )
            return cache[key]

        groups: dict[tuple[uuid.UUID, uuid.UUID, tuple[tuple[str, str], ...]], dict[str, Any]] = {}
        for product, variance, line_dimensions in variances:
            if variance == 0:
                continue
            amount = round_line_money(abs(variance) * product.wac)
            if amount == 0:
                continue
            inventory = resolve_role("INVENTORY", product)
            expense = resolve_role("STOCK_ADJUSTMENT_EXPENSE", product)
            if inventory.account is None or expense.account is None:
                raise UnprocessableError(
                    "Account determination did not resolve the stock adjustment accounts.",
                    details={"field": "role", "reason": "unresolved_determination"},
                )
            dimensions = line_dimensions or {}
            group_key = (inventory.account.id, expense.account.id, dimension_map_key(dimensions))
            group = groups.setdefault(
                group_key,
                {
                    "increase": ZERO,
                    "decrease": ZERO,
                    "inventory": inventory,
                    "expense": expense,
                    "dimensions": dimensions,
                },
            )
            if variance > 0:
                group["increase"] = group["increase"] + amount
            else:
                group["decrease"] = group["decrease"] + amount

        posting = JournalPostingService(self._session)
        dimension_validation = DimensionValidationService(self._session)
        journals: builtins.list[JournalEntry] = []
        for index, ((inventory_id, expense_id, _dim_key), group) in enumerate(
            sorted(groups.items()), start=1
        ):
            net: Decimal = group["increase"] - group["decrease"]
            if net == 0:
                continue
            dimensions = group["dimensions"]
            # DIM-03: each side keeps only dimensions applicable to its
            # account type (Inventory drops PL_ONLY; the expense keeps it).
            inventory_resolved: ResolvedAccount = group["inventory"]
            expense_resolved: ResolvedAccount = group["expense"]
            assert inventory_resolved.account is not None
            assert expense_resolved.account is not None
            inventory_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=inventory_resolved.account.account_type
            )
            expense_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=expense_resolved.account.account_type
            )
            inventory_payload: dict[str, str] | None = inventory_dimensions or None
            expense_payload: dict[str, str] | None = expense_dimensions or None
            if net > 0:
                journal_lines: builtins.list[dict[str, Any]] = [
                    {
                        "account_id": inventory_id,
                        "debit": net,
                        "credit": ZERO,
                        "description": f"Stock adjustment {document.document_number}",
                        "dimensions": inventory_payload,
                    },
                    {
                        "account_id": expense_id,
                        "debit": ZERO,
                        "credit": net,
                        "description": f"Stock adjustment {document.document_number}",
                        "dimensions": expense_payload,
                    },
                ]
                resolved: ResolvedAccount = group["inventory"]
            else:
                amount = -net
                journal_lines = [
                    {
                        "account_id": expense_id,
                        "debit": amount,
                        "credit": ZERO,
                        "description": f"Stock adjustment {document.document_number}",
                        "dimensions": expense_payload,
                    },
                    {
                        "account_id": inventory_id,
                        "debit": ZERO,
                        "credit": amount,
                        "description": f"Stock adjustment {document.document_number}",
                        "dimensions": inventory_payload,
                    },
                ]
                resolved = group["expense"]
            # One journal per group: the source id carries the group index
            # (kept short for the 100-char source_id column) so
            # JournalPostingService's source de-duplication cannot merge
            # distinct groups of the same document into the first journal.
            journals.append(
                posting.post(
                    actor,
                    journal_lines,
                    document_date,
                    f"Stock adjustment {document.document_number}",
                    source={
                        "source_type": "STOCK_DOCUMENT",
                        "source_id": f"{document.id}:{index}",
                    },
                    today=document_date,
                    request_id=request_id,
                    allow_control=True,
                    allow_system=True,
                    determination=resolved,
                )
            )
        return journals

    # -- Reversal (P2I-18) ----------------------------------------------------

    def reverse(
        self,
        actor: str | ActorContext,
        document_id: uuid.UUID,
        *,
        request_id: str | None = None,
        today: date | None = None,
    ) -> StockDocument:
        """Post the linked mirror of a posted document (P2I-18).

        Inverse deltas are applied under the same sorted balance locks as a
        normal posting, but bypassing availability, negative-stock and
        capacity checks on purpose: a correction must exactly undo the
        original posting even if stock has since moved. WAC is never
        changed by a reversal. An ADJUST reversal also reverses each of
        the original's journals.
        """

        login, _user_id = _actor_parts(self._session, actor)
        document_date = today or date.today()
        original = self._session.execute(
            select(StockDocument).where(StockDocument.id == document_id).with_for_update()
        ).scalar_one_or_none()
        if original is None:
            raise NotFoundError("Stock document not found.")
        if original.status != "POSTED":
            raise ConflictError(
                "Only a posted stock document can be reversed.",
                details={"field": "status", "reason": "not_posted"},
            )
        if original.reverses_id is not None:
            raise ConflictError(
                "A reversal document cannot itself be reversed.",
                details={"field": "reverses_id", "reason": "already_a_reversal"},
            )
        original_lines = builtins.list(
            self._session.execute(
                select(StockDocumentLine)
                .where(StockDocumentLine.stock_document_id == original.id)
                .order_by(StockDocumentLine.line_number)
            )
            .scalars()
            .all()
        )
        original_logs = builtins.list(
            self._session.execute(
                select(StockLog)
                .where(StockLog.stock_document_id == original.id)
                .order_by(StockLog.created_at, StockLog.id)
            )
            .scalars()
            .all()
        )
        balances = self._lock_balances(
            [(log.product_id, log.location_id) for log in original_logs], actor_login=login
        )
        # Lot balances mirror the generic ones (DEC-06): lock every lot the
        # original posting touched so the reversal undoes both together.
        lot_balances = self._lock_lot_balances(
            [(log.lot_id, log.location_id) for log in original_logs if log.lot_id is not None],
            actor_login=login,
        )
        reversal_reason = (
            original.reason
            if original.document_type == "ADJUST"
            else f"Reversal of {original.document_number}"
        )
        reversal = self._new_document(
            actor_login=login,
            document_type=original.document_type,
            warehouse_id=original.warehouse_id,
            source_type=original.source_type,
            source_id=original.source_id,
            reason=reversal_reason,
            reverses_id=original.id,
            document_date=document_date,
        )
        mirrored_lines: dict[uuid.UUID, StockDocumentLine] = {}
        for source_line in original_lines:
            mirrored = self._add_line(
                document=reversal,
                line_number=source_line.line_number,
                product_id=source_line.product_id,
                source_location_id=source_line.source_location_id,
                destination_location_id=source_line.destination_location_id,
                quantity=source_line.quantity,
                counted_quantity=source_line.counted_quantity,
                unit_cost=source_line.unit_cost,
                lot_id=source_line.lot_id,
                dimension_map=source_line.dimension_map() or None,
            )
            mirrored_lines[source_line.id] = mirrored
        for log in original_logs:
            balance = balances[(log.product_id, log.location_id)]
            balance.on_hand = balance.on_hand - log.quantity_delta
            self._touch_balance(balance, actor_login=login)
            if log.lot_id is not None:
                lot_balance = lot_balances[(log.lot_id, log.location_id)]
                lot_balance.qty = lot_balance.qty - log.quantity_delta
                self._touch_lot_balance(lot_balance, actor_login=login)
            mirrored_line = mirrored_lines.get(log.stock_document_line_id)  # type: ignore[arg-type]
            self._write_log(
                actor_login=login,
                product_id=log.product_id,
                location_id=log.location_id,
                lot_id=log.lot_id,
                delta=-log.quantity_delta,
                movement_type=log.movement_type,
                document=reversal,
                line=mirrored_line,
                unit_cost=log.unit_cost,
            )
        reversal_journals: builtins.list[JournalEntry] = []
        if original.document_type == "ADJUST":
            journals = builtins.list(
                self._session.execute(
                    select(JournalEntry)
                    .where(
                        JournalEntry.source_type == "STOCK_DOCUMENT",
                        or_(
                            JournalEntry.source_id == str(original.id),
                            JournalEntry.source_id.like(f"{original.id}:%"),
                        ),
                    )
                    .order_by(JournalEntry.created_at, JournalEntry.id)
                )
                .scalars()
                .all()
            )
            posting = JournalPostingService(self._session)
            for journal in journals:
                if journal.status == "POSTED":
                    reversal_journals.append(
                        posting.reverse(
                            actor,
                            journal.id,
                            description=f"Reversal of stock adjustment {original.document_number}",
                            today=document_date,
                            request_id=request_id,
                        )
                    )
        if reversal_journals:
            reversal.journal_entry_id = reversal_journals[0].id
        original.status = "REVERSED"
        original.reversed_by_id = reversal.id
        original.version += 1
        original.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="stock.document_reversed",
            entity_type="stock_document",
            entity_id=str(reversal.id),
            after={
                "document_number": reversal.document_number,
                "document_type": reversal.document_type,
                "status": reversal.status,
                "reverses_id": str(original.id),
                "reverses_number": original.document_number,
                "journal_entry_ids": [str(journal.id) for journal in reversal_journals],
            },
            request_id=request_id,
        )
        self._audit.record(
            actor=login,
            action="stock.document_marked_reversed",
            entity_type="stock_document",
            entity_id=str(original.id),
            before={"status": "POSTED"},
            after={"status": "REVERSED", "reversed_by_id": str(reversal.id)},
            request_id=request_id,
        )
        self._outbox.add(
            event_type="StockDocumentReversed",
            aggregate_type="stock_document",
            aggregate_id=str(reversal.id),
            payload={
                "document_number": reversal.document_number,
                "reverses_id": str(original.id),
            },
            deduplication_key=f"stock-document-reversal:{original.id}",
        )
        self._session.flush()
        return reversal

    # -- Allocation primitive (feature 16 consumes; P2I-25) -----------------

    def reserve(
        self,
        actor: str | ActorContext,
        *,
        product_id: uuid.UUID,
        location_id: uuid.UUID,
        quantity: Decimal,
        request_id: str | None = None,
        lot_id: uuid.UUID | None = None,
        today: date | None = None,
    ) -> InventoryBalance:
        """Allocate stock without moving it: change ``allocated`` only.

        Feature 16 seam: ``lot_id`` pins the reservation to one lot/serial
        row. The lot must belong to the product, be sellable on ``today``
        (expired/QC-held/blocked lots are never allocatable, P2I-32) and
        hold at least ``quantity`` at the location. The generic balance is
        locked before the lot balance (the order the allocation service
        pre-locks in), so concurrent reservations serialise on both rows.
        Callers without ``lot_id`` keep the pre-feature-16 generic behaviour.
        """

        login, _user_id = _actor_parts(self._session, actor)
        product = self._require_product(product_id)
        location = self._require_location(location_id)
        if location.location_type in VIRTUAL_LOCATION_TYPES or location.is_virtual:
            raise UnprocessableError(
                "Stock can only be reserved at a sellable location; virtual "
                "locations are excluded from sellable stock (DEC-21).",
                details={"field": "location_id", "reason": "virtual_location"},
            )
        qty = self._validate_quantity(product, quantity, field="quantity")
        lot: InventoryLot | None = None
        if lot_id is not None:
            lot = self._session.get(InventoryLot, lot_id)
            if lot is None or lot.product_id != product.id:
                raise UnprocessableError(
                    "lot_id does not reference a lot of this product.",
                    details={"field": "lot_id", "reason": "lot_not_found"},
                )
            if not lot.is_sellable(today or date.today()):
                raise UnprocessableError(
                    "The lot is not sellable (expired, QC-held or blocked) and "
                    "cannot be reserved (P2I-32).",
                    details={
                        "field": "lot_id",
                        "lot_id": str(lot.id),
                        "lot_number": lot.lot_number,
                        "serial_number": lot.serial_number,
                        "status": lot.status,
                        "expiry_date": lot.expiry_date.isoformat() if lot.expiry_date else None,
                        "reason": "lot_blocked",
                    },
                )
        balance = self._lock_balance(product_id, location_id, actor_login=login)
        available = balance.on_hand - balance.allocated
        if qty > available:
            raise UnprocessableError(
                f"Insufficient sellable stock to reserve (available {available}, requested {qty}).",
                details={
                    "field": "quantity",
                    "available": str(available),
                    "reason": "insufficient_available_stock",
                },
            )
        if lot is not None:
            lot_balance = self._lock_lot_balance(lot.id, location_id, actor_login=login)
            if qty > lot_balance.qty:
                raise UnprocessableError(
                    f"Insufficient stock in the pinned lot at this location "
                    f"(available {lot_balance.qty}, requested {qty}).",
                    details={
                        "field": "lot_id",
                        "lot_id": str(lot.id),
                        "available": str(lot_balance.qty),
                        "reason": "insufficient_lot_stock",
                    },
                )
        balance.allocated = balance.allocated + qty
        self._touch_balance(balance, actor_login=login)
        self._audit.record(
            actor=login,
            action="stock.allocation_reserved",
            entity_type="inventory_balance",
            entity_id=str(balance.id),
            after={
                "product_id": str(product_id),
                "location_id": str(location_id),
                "quantity": str(qty),
                "allocated": str(balance.allocated),
                **({"lot_id": str(lot.id)} if lot is not None else {}),
            },
            request_id=request_id,
        )
        self._session.flush()
        return balance

    def release(
        self,
        actor: str | ActorContext,
        *,
        product_id: uuid.UUID,
        location_id: uuid.UUID,
        quantity: Decimal,
        request_id: str | None = None,
    ) -> InventoryBalance:
        """Release an allocation; ``allocated`` may never go below zero."""

        login, _user_id = _actor_parts(self._session, actor)
        product = self._require_product(product_id)
        self._require_location(location_id)
        qty = self._validate_quantity(product, quantity, field="quantity")
        balance = self._lock_balance(product_id, location_id, actor_login=login)
        if qty > balance.allocated:
            raise UnprocessableError(
                f"Cannot release {qty}; only {balance.allocated} is allocated.",
                details={
                    "field": "quantity",
                    "allocated": str(balance.allocated),
                    "reason": "release_exceeds_allocated",
                },
            )
        balance.allocated = balance.allocated - qty
        self._touch_balance(balance, actor_login=login)
        self._audit.record(
            actor=login,
            action="stock.allocation_released",
            entity_type="inventory_balance",
            entity_id=str(balance.id),
            after={
                "product_id": str(product_id),
                "location_id": str(location_id),
                "quantity": str(qty),
                "allocated": str(balance.allocated),
            },
            request_id=request_id,
        )
        self._session.flush()
        return balance

    # -- Reads ----------------------------------------------------------------

    def get_document(self, document_id: uuid.UUID) -> StockDocument:
        document = self._session.execute(
            select(StockDocument).where(StockDocument.id == document_id).options()
        ).scalar_one_or_none()
        if document is None:
            raise NotFoundError("Stock document not found.")
        _ = list(document.lines)
        return document

    def list_balances(
        self,
        *,
        product_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        location_id: uuid.UUID | None = None,
        negative_only: bool = False,
        offset: int,
        limit: int,
    ) -> tuple[builtins.list[BalanceRow], int]:
        filters: builtins.list[Any] = []
        if product_id is not None:
            filters.append(InventoryBalance.product_id == product_id)
        if location_id is not None:
            filters.append(InventoryBalance.location_id == location_id)
        if warehouse_id is not None:
            filters.append(Location.warehouse_id == warehouse_id)
        if negative_only:
            filters.append(InventoryBalance.on_hand < 0)
        count_statement = (
            select(func.count())
            .select_from(InventoryBalance)
            .join(Location, InventoryBalance.location_id == Location.id)
            .where(*filters)
        )
        total = self._session.execute(count_statement).scalar_one()
        statement = (
            select(InventoryBalance, Product, Warehouse, Location)
            .join(Product, InventoryBalance.product_id == Product.id)
            .join(Location, InventoryBalance.location_id == Location.id)
            .join(Warehouse, Location.warehouse_id == Warehouse.id)
            .where(*filters)
            .order_by(Product.sku, Warehouse.code, Location.code, InventoryBalance.id)
            .offset(offset)
            .limit(limit)
        )
        rows = [
            BalanceRow(
                product_id=balance.product_id,
                sku=product.sku,
                product_name=product.description,
                warehouse_id=warehouse.id,
                warehouse_code=warehouse.code,
                location_id=location.id,
                location_code=location.code,
                location_type=location.location_type,
                on_hand=balance.on_hand,
                allocated=balance.allocated,
            )
            for balance, product, warehouse, location in self._session.execute(statement).all()
        ]
        return rows, int(total)

    def list_log(
        self,
        *,
        product_id: uuid.UUID | None = None,
        location_id: uuid.UUID | None = None,
        movement_type: str | None = None,
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        offset: int,
        limit: int,
    ) -> tuple[builtins.list[StockLog], int]:
        filters: builtins.list[Any] = []
        if product_id is not None:
            filters.append(StockLog.product_id == product_id)
        if location_id is not None:
            filters.append(StockLog.location_id == location_id)
        if movement_type is not None:
            normalised = movement_type.strip().upper()
            if normalised not in MOVEMENT_TYPES:
                raise UnprocessableError(
                    "movement_type is not a recognised movement type.",
                    details={"field": "movement_type"},
                )
            filters.append(StockLog.movement_type == normalised)
        if date_from is not None:
            filters.append(StockLog.created_at >= date_from)
        if date_to is not None:
            filters.append(StockLog.created_at <= date_to)
        total = self._session.execute(
            select(func.count()).select_from(StockLog).where(*filters)
        ).scalar_one()
        logs = (
            self._session.execute(
                select(StockLog)
                .where(*filters)
                .order_by(StockLog.created_at.desc(), StockLog.id.desc())
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(logs), int(total)

    def valuation(
        self,
        *,
        warehouse_id: uuid.UUID | None = None,
        as_of: date | None = None,
    ) -> ValuationReport:
        """Value stock at on-hand x WAC per row (R2R-43).

        ``as_of`` is accepted for interface compatibility and ignored in
        v1: valuation always uses current balances. Each row value is
        rounded to 2 dp and the total is the sum of the rounded rows.
        Negative rows are included and flagged via ``negative_quantity``.
        """

        del as_of
        filters: builtins.list[Any] = []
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
        rows: builtins.list[ValuationRow] = []
        total = ZERO
        for balance, product, warehouse, location in self._session.execute(statement).all():
            value = round_line_money(balance.on_hand * product.wac)
            total += value
            rows.append(
                ValuationRow(
                    product_id=product.id,
                    sku=product.sku,
                    warehouse_id=warehouse.id,
                    warehouse_code=warehouse.code,
                    location_id=location.id,
                    location_code=location.code,
                    location_type=location.location_type,
                    on_hand=balance.on_hand,
                    allocated=balance.allocated,
                    wac=product.wac,
                    value=value,
                    negative_quantity=balance.on_hand < 0,
                )
            )
        return ValuationReport(rows=rows, total=round_line_money(total))

    # -- Preparation and validation -------------------------------------------

    def _prepare_movements(
        self,
        lines: Sequence[MovementLine],
        *,
        warehouse_id: uuid.UUID,
        kind: str,
        interwarehouse: bool = False,
    ) -> builtins.list[_PreparedMovement]:
        if not lines:
            raise UnprocessableError(
                "A stock document needs at least one line.", details={"field": "lines"}
            )
        prepared: builtins.list[_PreparedMovement] = []
        for index, line in enumerate(lines, start=1):
            product = self._require_product(line.product_id)
            quantity = self._validate_quantity(product, line.quantity, field="quantity")
            dimension_map = self._validated_dimensions(f"Line {index}", line.dimensions)
            item = _PreparedMovement(
                line=line, product=product, quantity=quantity, dimension_map=dimension_map
            )
            if kind in {"IN", "OUT"}:
                if line.location_id is None:
                    raise UnprocessableError(
                        f"Line {index}: location_id is required for a {kind} movement.",
                        details={"field": "location_id", "line": index},
                    )
                location = self._require_location(line.location_id)
                if location.warehouse_id != warehouse_id:
                    raise UnprocessableError(
                        f"Line {index}: location does not belong to the document warehouse.",
                        details={"field": "location_id", "line": index},
                    )
                item.location = location
                if kind == "IN":
                    if line.unit_cost is None:
                        raise UnprocessableError(
                            f"Line {index}: unit_cost is required for a receipt (P2I-17).",
                            details={"field": "unit_cost", "line": index},
                        )
                    if line.unit_cost < 0:
                        raise UnprocessableError(
                            f"Line {index}: unit_cost must not be negative.",
                            details={"field": "unit_cost", "line": index},
                        )
            else:  # MOVE
                if line.source_location_id is None or line.destination_location_id is None:
                    raise UnprocessableError(
                        f"Line {index}: source_location_id and destination_location_id "
                        "are required for a move.",
                        details={"field": "source_location_id", "line": index},
                    )
                if line.source_location_id == line.destination_location_id:
                    raise UnprocessableError(
                        f"Line {index}: source and destination locations must differ.",
                        details={"field": "destination_location_id", "line": index},
                    )
                source = self._require_location(line.source_location_id)
                destination = self._require_location(line.destination_location_id)
                if source.warehouse_id != warehouse_id:
                    raise UnprocessableError(
                        f"Line {index}: source location does not belong to the document warehouse.",
                        details={"field": "source_location_id", "line": index},
                    )
                if not interwarehouse and destination.warehouse_id != warehouse_id:
                    raise UnprocessableError(
                        f"Line {index}: destination location does not belong to the "
                        "document warehouse; use a transfer for inter-warehouse moves.",
                        details={"field": "destination_location_id", "line": index},
                    )
                item.source_location = source
                item.destination_location = destination
            self._validate_lot_shape(item, index=index, kind=kind)
            prepared.append(item)
        return prepared

    def _validate_lot_shape(self, item: _PreparedMovement, *, index: int, kind: str) -> None:
        """Enforce the tracked-stock line shapes before any posting (P2I-29..31)."""

        line = item.line
        product = item.product
        lot_number = _clean_ref(line.lot_number)
        serial_number = _clean_ref(line.serial_number)

        def reject(message: str, field: str, reason: str) -> None:
            raise UnprocessableError(
                message, details={"field": field, "line": index, "reason": reason}
            )

        if product.serial_tracked:
            if item.quantity != Decimal("1"):
                reject(
                    f"Line {index}: a serial-tracked product moves one unit per line.",
                    "quantity",
                    "serial_quantity_must_be_one",
                )
            if lot_number is not None:
                reject(
                    f"Line {index}: a serial-tracked product takes a serial "
                    "number, not a lot number.",
                    "lot_number",
                    "tracking_mismatch",
                )
            if line.lot_id is None and serial_number is None:
                reject(
                    f"Line {index}: a serial number (or the serial's lot id) "
                    "is required for a serial-tracked product.",
                    "serial_number",
                    "serial_data_required",
                )
        elif product.lot_tracked:
            if serial_number is not None:
                reject(
                    f"Line {index}: a lot-tracked product takes a lot number, not a serial number.",
                    "serial_number",
                    "tracking_mismatch",
                )
            if kind == "IN":
                if line.lot_id is None and lot_number is None:
                    reject(
                        f"Line {index}: a lot number (or lot id) is required to "
                        "receive a lot-tracked product (P2I-31).",
                        "lot_number",
                        "lot_data_required",
                    )
                if product.expiry_tracked and line.expiry_date is None:
                    reject(
                        f"Line {index}: an expiry date is required to receive an "
                        "expiry-tracked product (P2I-29).",
                        "expiry_date",
                        "expiry_required",
                    )
        else:
            if lot_number is not None:
                reject(
                    f"Line {index}: this product is not lot-tracked; lot_number must not be sent.",
                    "lot_number",
                    "tracking_mismatch",
                )
            if serial_number is not None:
                reject(
                    f"Line {index}: this product is not serial-tracked; "
                    "serial_number must not be sent.",
                    "serial_number",
                    "tracking_mismatch",
                )
        if line.lot_id is not None:
            lot = self._session.get(InventoryLot, line.lot_id)
            if lot is None:
                reject(
                    f"Line {index}: lot_id does not reference a known lot.",
                    "lot_id",
                    "lot_not_found",
                )
            assert lot is not None  # for mypy after reject() raises
            if lot.product_id != product.id:
                reject(
                    f"Line {index}: the lot belongs to a different product.",
                    "lot_id",
                    "lot_product_mismatch",
                )
            if lot_number is not None and lot.lot_number != lot_number:
                reject(
                    f"Line {index}: lot_number does not match the pinned lot.",
                    "lot_number",
                    "lot_number_mismatch",
                )
            if serial_number is not None and lot.serial_number != serial_number:
                reject(
                    f"Line {index}: serial_number does not match the pinned lot.",
                    "serial_number",
                    "serial_number_mismatch",
                )

    def _require_line_lot(
        self, lot_id: uuid.UUID | None, product: Product, *, index: int
    ) -> InventoryLot:
        """Resolve the lot an adjustment line pins, with line-level errors."""

        if lot_id is None:
            raise UnprocessableError(
                f"Line {index}: lot_id is required to adjust tracked stock; "
                "the counted quantity is the lot's own quantity (P2I-31).",
                details={"field": "lot_id", "line": index, "reason": "lot_required"},
            )
        lot = self._session.get(InventoryLot, lot_id)
        if lot is None:
            raise UnprocessableError(
                f"Line {index}: lot_id does not reference a known lot.",
                details={"field": "lot_id", "line": index, "reason": "lot_not_found"},
            )
        if lot.product_id != product.id:
            raise UnprocessableError(
                f"Line {index}: the lot belongs to a different product.",
                details={"field": "lot_id", "line": index, "reason": "lot_product_mismatch"},
            )
        return lot

    def _resolve_pin_lot(
        self,
        product: Product,
        *,
        index: int,
        pin_lot_id: uuid.UUID | None,
        pin_lot_number: str | None,
        pin_serial_number: str | None,
    ) -> InventoryLot | None:
        """Resolve an issue/move pin (lot id, lot number or serial) to its lot row."""

        lot: InventoryLot | None = None
        field = "lot_id"
        if pin_lot_id is not None:
            lot = self._session.get(InventoryLot, pin_lot_id)
        elif pin_serial_number is not None:
            field = "serial_number"
            lot = self._session.execute(
                select(InventoryLot).where(
                    InventoryLot.product_id == product.id,
                    InventoryLot.serial_number == pin_serial_number,
                )
            ).scalar_one_or_none()
        elif pin_lot_number is not None:
            field = "lot_number"
            lot = self._session.execute(
                select(InventoryLot).where(
                    InventoryLot.product_id == product.id,
                    InventoryLot.lot_number == pin_lot_number,
                )
            ).scalar_one_or_none()
        if (
            pin_lot_id is not None or pin_serial_number is not None or pin_lot_number is not None
        ) and lot is None:
            raise UnprocessableError(
                f"Line {index}: the pinned lot or serial does not exist for this product.",
                details={"field": field, "line": index, "reason": "lot_not_found"},
            )
        if lot is not None and lot.product_id != product.id:
            raise UnprocessableError(
                f"Line {index}: the pinned lot belongs to a different product.",
                details={"field": "lot_id", "line": index, "reason": "lot_product_mismatch"},
            )
        return lot

    def _consumption_slices(
        self,
        product: Product,
        location_id: uuid.UUID,
        quantity: Decimal,
        *,
        index: int,
        today: date,
        allow_blocked: bool,
        pin_lot_id: uuid.UUID | None,
        pin_lot_number: str | None,
        pin_serial_number: str | None,
    ) -> builtins.list[tuple[InventoryLot, Decimal]]:
        """Plan how an issue/move consumes lot balances at one location.

        Serialised units consume their specific unit; lot-tracked stock
        consumes per the product policy -- FEFO (earliest expiry, nulls
        last, then received date) or FIFO -- across the lots holding stock
        at the location (P2I-29). Blocked lots (P2I-32) are excluded unless
        ``allow_blocked`` (a move, or an audited override issue).
        """

        pin = self._resolve_pin_lot(
            product,
            index=index,
            pin_lot_id=pin_lot_id,
            pin_lot_number=pin_lot_number,
            pin_serial_number=pin_serial_number,
        )
        if product.serial_tracked:
            assert pin is not None  # _validate_lot_shape requires a pin
            row = self._session.execute(
                select(InventoryLotBalance).where(
                    InventoryLotBalance.lot_id == pin.id,
                    InventoryLotBalance.location_id == location_id,
                )
            ).scalar_one_or_none()
            on_hand = row.qty if row is not None else ZERO
            if on_hand < quantity:
                raise UnprocessableError(
                    f"Line {index}: serial {pin.serial_number} is not on hand "
                    f"at this location (available {on_hand}).",
                    details={
                        "field": "lot_id",
                        "line": index,
                        "reason": "insufficient_lot_stock",
                        "serial_number": pin.serial_number,
                        "available": str(on_hand),
                    },
                )
            if not allow_blocked and not pin.is_sellable(today):
                self._raise_lot_blocked(index, pin, today)
            return [(pin, quantity)]

        candidates = builtins.list(
            self._session.execute(
                select(InventoryLotBalance, InventoryLot)
                .join(InventoryLot, InventoryLotBalance.lot_id == InventoryLot.id)
                .where(
                    InventoryLot.product_id == product.id,
                    InventoryLotBalance.location_id == location_id,
                    InventoryLotBalance.qty > 0,
                )
            ).all()
        )
        if pin is not None:
            candidates = [pair for pair in candidates if pair[1].id == pin.id]
            if not allow_blocked and not pin.is_sellable(today):
                self._raise_lot_blocked(index, pin, today)
            available = sum((pair[0].qty for pair in candidates), ZERO)
            if available < quantity:
                raise UnprocessableError(
                    f"Line {index}: insufficient stock in the pinned lot at this "
                    f"location (available {available}, requested {quantity}).",
                    details={
                        "field": "lot_id",
                        "line": index,
                        "reason": "insufficient_lot_stock",
                        "lot_id": str(pin.id),
                        "available": str(available),
                    },
                )
            return [(pin, quantity)]

        sellable_pairs = [pair for pair in candidates if pair[1].is_sellable(today)]
        pool = candidates if allow_blocked else sellable_pairs
        pool.sort(key=_consumption_order_key(_effective_lot_policy(product)))
        slices: builtins.list[tuple[InventoryLot, Decimal]] = []
        remaining = quantity
        for balance_row, lot in pool:
            if remaining <= 0:
                break
            taken = min(balance_row.qty, remaining)
            slices.append((lot, taken))
            remaining -= taken
        if remaining > 0:
            sellable_total = sum((pair[0].qty for pair in sellable_pairs), ZERO)
            total_on_hand = sum((pair[0].qty for pair in candidates), ZERO)
            if not allow_blocked and sellable_total < quantity <= total_on_hand:
                raise UnprocessableError(
                    f"Line {index}: only blocked lots (expired, QC-held or blocked) "
                    f"can cover the remaining {remaining}; issuing them needs the "
                    f"{LOT_OVERRIDE_PERMISSION} override with a reason (P2I-32).",
                    details={
                        "field": "lot_id",
                        "line": index,
                        "reason": "lot_blocked",
                        "available_sellable": str(sellable_total),
                        "available_blocked": str(total_on_hand - sellable_total),
                    },
                )
            raise UnprocessableError(
                f"Line {index}: insufficient lot stock at this location "
                f"(sellable lot stock {sellable_total}, requested {quantity}).",
                details={
                    "field": "quantity",
                    "line": index,
                    "reason": "insufficient_lot_stock",
                    "available": str(sellable_total if not allow_blocked else total_on_hand),
                },
            )
        return slices

    def _raise_lot_blocked(self, index: int, lot: InventoryLot, today: date) -> None:
        del today  # the stored status / expiry detail is reported as-is
        label = lot.serial_number or lot.lot_number or str(lot.id)
        raise UnprocessableError(
            f"Line {index}: lot {label} is not sellable (status {lot.status}"
            + (
                f", expiry {lot.expiry_date.isoformat()}"
                if lot.expiry_date is not None and lot.status == "SELLABLE"
                else ""
            )
            + f"); issuing it needs the {LOT_OVERRIDE_PERMISSION} override "
            "with a reason (P2I-32).",
            details={
                "field": "lot_id",
                "line": index,
                "reason": "lot_blocked",
                "lot_id": str(lot.id),
                "lot_number": lot.lot_number,
                "serial_number": lot.serial_number,
                "status": lot.status,
                "expiry_date": lot.expiry_date.isoformat() if lot.expiry_date else None,
            },
        )

    def _resolve_receipt_lot(
        self,
        item: _PreparedMovement,
        *,
        index: int,
        actor_login: str,
        document_date: date,
        allow_existing_serial: bool = False,
    ) -> InventoryLot:
        """Create-or-reuse the lot (or serial unit) a tracked receipt credits."""

        line = item.line
        product = item.product

        def reject(message: str, field: str, reason: str, extra: dict[str, Any]) -> None:
            raise UnprocessableError(
                message, details={"field": field, "line": index, "reason": reason, **extra}
            )

        if line.supplier_id is not None and self._session.get(Supplier, line.supplier_id) is None:
            reject(
                f"Line {index}: supplier_id does not reference a known supplier.",
                "supplier_id",
                "supplier_not_found",
                {},
            )
        received = line.received_date or document_date
        if product.serial_tracked:
            serial = _clean_ref(line.serial_number)
            if line.lot_id is not None:
                pinned = self._session.get(InventoryLot, line.lot_id)
                assert pinned is not None  # _validate_lot_shape checked it
                if allow_existing_serial:
                    # Feature 17 return seam: the same physical unit coming
                    # back re-credits its existing serial row (see post_in).
                    return pinned
                reject(
                    f"Line {index}: serial {pinned.serial_number} already exists; "
                    "serial numbers cannot be reused (P2I-30).",
                    "serial_number",
                    "serial_reused",
                    {"serial_number": pinned.serial_number, "lot_id": str(pinned.id)},
                )
            assert serial is not None  # _validate_lot_shape required a pin
            existing = self._session.execute(
                select(InventoryLot).where(
                    InventoryLot.product_id == product.id,
                    InventoryLot.serial_number == serial,
                )
            ).scalar_one_or_none()
            if existing is not None:
                if allow_existing_serial:
                    return existing
                reject(
                    f"Line {index}: serial {serial} already exists; "
                    "serial numbers cannot be reused (P2I-30).",
                    "serial_number",
                    "serial_reused",
                    {"serial_number": serial, "lot_id": str(existing.id)},
                )
            serial_lot = InventoryLot(
                product_id=product.id,
                lot_number=None,
                serial_number=serial,
                expiry_date=line.expiry_date,
                supplier_id=line.supplier_id,
                received_date=received,
                status="SELLABLE",
                created_by=actor_login,
                updated_by=actor_login,
            )
            try:
                with self._session.begin_nested():
                    self._session.add(serial_lot)
                    self._session.flush()
            except IntegrityError as exc:
                raise UnprocessableError(
                    f"Line {index}: serial {serial} already exists; "
                    "serial numbers cannot be reused (P2I-30).",
                    details={
                        "field": "serial_number",
                        "line": index,
                        "reason": "serial_reused",
                        "serial_number": serial,
                    },
                ) from exc
            return serial_lot

        lot_number = _clean_ref(line.lot_number)
        lot: InventoryLot | None = None
        if line.lot_id is not None:
            lot = self._session.get(InventoryLot, line.lot_id)  # checked in prepare
        by_number: InventoryLot | None = None
        if lot_number is not None:
            by_number = self._session.execute(
                select(InventoryLot).where(
                    InventoryLot.product_id == product.id,
                    InventoryLot.lot_number == lot_number,
                )
            ).scalar_one_or_none()
        if lot is not None and by_number is not None and lot.id != by_number.id:
            reject(
                f"Line {index}: lot_id and lot_number reference different lots.",
                "lot_number",
                "lot_number_mismatch",
                {},
            )
        if lot is not None and lot_number is not None and lot.lot_number != lot_number:
            reject(
                f"Line {index}: lot_number does not match the pinned lot.",
                "lot_number",
                "lot_number_mismatch",
                {},
            )
        lot = lot or by_number
        if lot is not None:
            if line.expiry_date is not None:
                if lot.expiry_date is None:
                    lot.expiry_date = line.expiry_date
                    lot.version += 1
                    lot.updated_by = actor_login
                    self._session.flush()
                elif lot.expiry_date != line.expiry_date:
                    reject(
                        f"Line {index}: expiry_date {line.expiry_date} does not match "
                        f"the existing lot expiry {lot.expiry_date}.",
                        "expiry_date",
                        "expiry_mismatch",
                        {
                            "lot_id": str(lot.id),
                            "lot_expiry_date": lot.expiry_date.isoformat(),
                        },
                    )
            return lot
        assert lot_number is not None  # _validate_lot_shape required it for IN
        new_lot = InventoryLot(
            product_id=product.id,
            lot_number=lot_number,
            serial_number=None,
            expiry_date=line.expiry_date,
            supplier_id=line.supplier_id,
            received_date=received,
            status="SELLABLE",
            created_by=actor_login,
            updated_by=actor_login,
        )
        try:
            with self._session.begin_nested():
                self._session.add(new_lot)
                self._session.flush()
        except IntegrityError:
            # A concurrent receipt created the lot first; reuse that row.
            raced = self._session.execute(
                select(InventoryLot).where(
                    InventoryLot.product_id == product.id,
                    InventoryLot.lot_number == lot_number,
                )
            ).scalar_one_or_none()
            if raced is None:
                raise
            return raced
        return new_lot

    def _validated_dimensions(self, line_label: str, raw: Any) -> dict[str, str] | None:
        if raw is None:
            return None
        pairs = DimensionValidationService(self._session).validate_map(raw, line_label=line_label)
        if not pairs:
            return None
        return {str(dimension.id): str(value.id) for dimension, value in pairs}

    def _validate_quantity(
        self,
        product: Product,
        quantity: Decimal,
        *,
        field: str,
        allow_zero: bool = False,
    ) -> Decimal:
        uom = self._session.get(Uom, product.uom_id)
        precision = uom.precision if uom is not None else 4
        try:
            return validate_quantity_precision(
                quantity, precision, allow_zero=allow_zero, allow_negative=False
            )
        except QuantityError as exc:
            raise UnprocessableError(str(exc), details={"field": field}) from exc

    def _require_warehouse(self, warehouse_id: uuid.UUID) -> Warehouse:
        warehouse = self._session.get(Warehouse, warehouse_id)
        if warehouse is None:
            raise NotFoundError("Warehouse not found.")
        return warehouse

    def _require_product(self, product_id: uuid.UUID) -> Product:
        product = self._session.get(Product, product_id)
        if product is None:
            raise NotFoundError("Product not found.")
        if not product.is_active:
            raise UnprocessableError(
                "Product is inactive and cannot be moved.", details={"field": "product_id"}
            )
        return product

    def _require_location(self, location_id: uuid.UUID) -> Location:
        location = self._session.get(Location, location_id)
        if location is None:
            raise NotFoundError("Location not found.")
        return location

    def _allow_negative_stock(self, product_id: uuid.UUID, warehouse_id: uuid.UUID) -> bool:
        link = self._session.execute(
            select(ProductWarehouse).where(
                ProductWarehouse.product_id == product_id,
                ProductWarehouse.warehouse_id == warehouse_id,
            )
        ).scalar_one_or_none()
        return bool(link is not None and link.allow_negative_stock)

    # -- Locking ----------------------------------------------------------------

    def _lock_balance(
        self, product_id: uuid.UUID, location_id: uuid.UUID, *, actor_login: str
    ) -> InventoryBalance:
        """Lock one balance row, creating it when missing (P2I-17).

        The create runs in a nested transaction; a concurrent creator that
        wins the unique-constraint race is re-selected and locked instead.
        """

        statement = (
            select(InventoryBalance)
            .where(
                InventoryBalance.product_id == product_id,
                InventoryBalance.location_id == location_id,
            )
            .with_for_update()
        )
        balance = self._session.execute(statement).scalar_one_or_none()
        if balance is not None:
            return balance
        balance = InventoryBalance(
            product_id=product_id,
            location_id=location_id,
            on_hand=ZERO,
            allocated=ZERO,
            created_by=actor_login,
            updated_by=actor_login,
        )
        try:
            with self._session.begin_nested():
                self._session.add(balance)
                self._session.flush()
        except IntegrityError:
            balance = self._session.execute(statement).scalar_one()
        return balance

    def _lock_balances(
        self,
        keys: Iterable[tuple[uuid.UUID, uuid.UUID]],
        *,
        actor_login: str,
    ) -> dict[tuple[uuid.UUID, uuid.UUID], InventoryBalance]:
        """Lock every balance in (product, location) order to avoid deadlocks."""

        locked: dict[tuple[uuid.UUID, uuid.UUID], InventoryBalance] = {}
        for product_id, location_id in sorted(set(keys)):
            locked[(product_id, location_id)] = self._lock_balance(
                product_id, location_id, actor_login=actor_login
            )
        return locked

    def _lock_lot_balance(
        self, lot_id: uuid.UUID, location_id: uuid.UUID, *, actor_login: str
    ) -> InventoryLotBalance:
        """Lock one lot balance row, creating it when missing (P2I-28)."""

        statement = (
            select(InventoryLotBalance)
            .where(
                InventoryLotBalance.lot_id == lot_id,
                InventoryLotBalance.location_id == location_id,
            )
            .with_for_update()
        )
        balance = self._session.execute(statement).scalar_one_or_none()
        if balance is not None:
            return balance
        balance = InventoryLotBalance(
            lot_id=lot_id,
            location_id=location_id,
            qty=ZERO,
            created_by=actor_login,
            updated_by=actor_login,
        )
        try:
            with self._session.begin_nested():
                self._session.add(balance)
                self._session.flush()
        except IntegrityError:
            balance = self._session.execute(statement).scalar_one()
        return balance

    def _lock_lot_balances(
        self,
        keys: Iterable[tuple[uuid.UUID, uuid.UUID]],
        *,
        actor_login: str,
    ) -> dict[tuple[uuid.UUID, uuid.UUID], InventoryLotBalance]:
        """Lock every lot balance in (lot, location) order to avoid deadlocks."""

        locked: dict[tuple[uuid.UUID, uuid.UUID], InventoryLotBalance] = {}
        for lot_id, location_id in sorted(set(keys)):
            locked[(lot_id, location_id)] = self._lock_lot_balance(
                lot_id, location_id, actor_login=actor_login
            )
        return locked

    @staticmethod
    def _touch_lot_balance(balance: InventoryLotBalance, *, actor_login: str) -> None:
        balance.version += 1
        balance.updated_by = actor_login

    # -- Capacity -----------------------------------------------------------------

    def _assert_capacity(
        self,
        *,
        location: Location,
        product: Product,
        quantity: Decimal,
        pending_weight: dict[uuid.UUID, Decimal],
        pending_volume: dict[uuid.UUID, Decimal],
        capacity_override: bool,
        actor_login: str,
        request_id: str | None,
        line_number: int,
    ) -> None:
        """Validate weight/volume headroom at a receipt destination (P2I-25).

        Current totals sum ``on_hand`` x the product's gross weight / unit
        volume over the location; ``pending_*`` accumulates this posting's
        earlier lines so a multi-line receipt cannot slip past the limit
        one line at a time. Exceeding a configured (> 0) capacity needs the
        caller's override flag, which the route only passes when the actor
        holds ``inventory:stock:capacity_override``; relying on it is
        audited as privileged.
        """

        weight_delta = quantity * product.gross_weight_kg
        volume_delta = quantity * product.unit_volume_m3
        exceeded: builtins.list[tuple[str, Decimal, Decimal]] = []
        if location.capacity_weight_kg is not None and location.capacity_weight_kg > 0:
            current_weight, _current_volume = self._location_totals(location.id)
            projected = current_weight + pending_weight.get(location.id, ZERO) + weight_delta
            if projected > location.capacity_weight_kg:
                exceeded.append(("capacity_weight_kg", projected, location.capacity_weight_kg))
        if location.capacity_volume_m3 is not None and location.capacity_volume_m3 > 0:
            _current_weight, current_volume = self._location_totals(location.id)
            projected_volume = current_volume + pending_volume.get(location.id, ZERO) + volume_delta
            if projected_volume > location.capacity_volume_m3:
                exceeded.append(
                    ("capacity_volume_m3", projected_volume, location.capacity_volume_m3)
                )
        if exceeded:
            field_name, projected_value, capacity_value = exceeded[0]
            if not capacity_override:
                raise UnprocessableError(
                    f"Line {line_number}: receiving this quantity would exceed the "
                    f"location {field_name} capacity ({projected_value} > {capacity_value}).",
                    details={
                        "field": field_name,
                        "line": line_number,
                        "projected": str(projected_value),
                        "capacity": str(capacity_value),
                        "reason": "capacity_exceeded",
                    },
                )
            self._audit.record(
                actor=actor_login,
                action="stock.capacity_overridden",
                entity_type="location",
                entity_id=str(location.id),
                after={
                    "field": field_name,
                    "projected": str(projected_value),
                    "capacity": str(capacity_value),
                    "line": line_number,
                },
                request_id=request_id,
                privileged=True,
            )
        pending_weight[location.id] = pending_weight.get(location.id, ZERO) + weight_delta
        pending_volume[location.id] = pending_volume.get(location.id, ZERO) + volume_delta

    def _location_totals(self, location_id: uuid.UUID) -> tuple[Decimal, Decimal]:
        self._session.flush()
        rows = self._session.execute(
            select(
                InventoryBalance.on_hand,
                Product.gross_weight_kg,
                Product.unit_volume_m3,
            )
            .join(Product, InventoryBalance.product_id == Product.id)
            .where(InventoryBalance.location_id == location_id)
        ).all()
        weight = ZERO
        volume = ZERO
        for on_hand, gross_weight, unit_volume in rows:
            weight += Decimal(str(on_hand)) * Decimal(str(gross_weight))
            volume += Decimal(str(on_hand)) * Decimal(str(unit_volume))
        return weight, volume

    # -- Totals -------------------------------------------------------------------

    def _global_on_hand(self, product_id: uuid.UUID) -> Decimal:
        total = self._session.execute(
            select(func.coalesce(func.sum(InventoryBalance.on_hand), ZERO)).where(
                InventoryBalance.product_id == product_id
            )
        ).scalar_one()
        return Decimal(str(total)) if total is not None else ZERO

    def _warehouse_on_hand(self, product_id: uuid.UUID, warehouse_id: uuid.UUID) -> Decimal:
        total = self._session.execute(
            select(func.coalesce(func.sum(InventoryBalance.on_hand), ZERO))
            .join(Location, InventoryBalance.location_id == Location.id)
            .where(
                InventoryBalance.product_id == product_id,
                Location.warehouse_id == warehouse_id,
            )
        ).scalar_one()
        return Decimal(str(total)) if total is not None else ZERO

    # -- Document/log writers -------------------------------------------------------

    def _new_document(
        self,
        *,
        actor_login: str,
        document_type: str,
        warehouse_id: uuid.UUID,
        source_type: str | None,
        source_id: str | None,
        reason: str | None = None,
        reverses_id: uuid.UUID | None = None,
        document_date: date,
    ) -> StockDocument:
        number = DocumentNumberService(self._session).next_number(
            _DOCUMENT_NUMBER_TYPES[document_type], document_date
        )
        document = StockDocument(
            document_number=number,
            document_type=document_type,
            status="POSTED",
            reverses_id=reverses_id,
            reversed_by_id=None,
            warehouse_id=warehouse_id,
            source_type=_clean_optional(source_type, field="source_type"),
            source_id=_clean_optional(source_id, field="source_id"),
            reason=reason,
            journal_entry_id=None,
            created_by=actor_login,
            updated_by=actor_login,
        )
        self._session.add(document)
        self._session.flush()
        return document

    def _add_line(
        self,
        *,
        document: StockDocument,
        line_number: int,
        product_id: uuid.UUID,
        source_location_id: uuid.UUID | None,
        destination_location_id: uuid.UUID | None,
        quantity: Decimal,
        counted_quantity: Decimal | None,
        unit_cost: Decimal | None,
        lot_id: uuid.UUID | None,
        dimension_map: dict[str, str] | None,
    ) -> StockDocumentLine:
        line_row = StockDocumentLine(
            stock_document_id=document.id,
            line_number=line_number,
            product_id=product_id,
            source_location_id=source_location_id,
            destination_location_id=destination_location_id,
            quantity=quantity,
            counted_quantity=counted_quantity,
            unit_cost=unit_cost,
            lot_id=lot_id,
        )
        if dimension_map:
            write_dimension_map(line_row, dimension_map)
        self._session.add(line_row)
        self._session.flush()
        return line_row

    def _write_log(
        self,
        *,
        actor_login: str,
        product_id: uuid.UUID,
        location_id: uuid.UUID,
        lot_id: uuid.UUID | None,
        delta: Decimal,
        movement_type: str,
        document: StockDocument,
        line: StockDocumentLine | None,
        unit_cost: Decimal | None,
    ) -> StockLog:
        log = StockLog(
            product_id=product_id,
            location_id=location_id,
            lot_id=lot_id,
            quantity_delta=delta,
            movement_type=movement_type,
            stock_document_id=document.id,
            stock_document_line_id=line.id if line is not None else None,
            unit_cost=unit_cost,
            source_type=document.source_type,
            source_id=document.source_id,
            created_by=actor_login,
        )
        self._session.add(log)
        self._session.flush()
        return log

    def _record_posted(
        self,
        *,
        actor_login: str,
        document: StockDocument,
        request_id: str | None,
        extra_after: dict[str, Any],
    ) -> None:
        after: dict[str, Any] = {
            "document_number": document.document_number,
            "document_type": document.document_type,
            "status": document.status,
            "warehouse_id": str(document.warehouse_id),
            **extra_after,
        }
        self._audit.record(
            actor=actor_login,
            action="stock.document_posted",
            entity_type="stock_document",
            entity_id=str(document.id),
            after=after,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="StockDocumentPosted",
            aggregate_type="stock_document",
            aggregate_id=str(document.id),
            payload={
                "document_number": document.document_number,
                "document_type": document.document_type,
            },
            deduplication_key=f"stock-document:{document.id}",
        )
        self._session.flush()

    @staticmethod
    def _touch_balance(balance: InventoryBalance, *, actor_login: str) -> None:
        balance.version += 1
        balance.updated_by = actor_login


def _clean_ref(value: str | None) -> str | None:
    """Normalise an optional lot/serial reference from a movement line."""

    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def _effective_lot_policy(product: Product) -> str:
    """The product's consumption policy: configured value, else DEC-04 default."""

    if product.lot_policy:
        return product.lot_policy
    return "FEFO" if product.expiry_tracked else "FIFO"


def _consumption_order_key(
    policy: str,
) -> Any:
    """Sort key ordering (lot balance, lot) pairs for issue (P2I-29).

    FEFO: earliest expiry first, null expiry last, then received date.
    FIFO: earliest received date first. Both tie-break on creation order
    and id so the consumption order is total and stable.
    """

    if policy == "FEFO":

        def fefo(pair: tuple[InventoryLotBalance, InventoryLot]) -> Any:
            lot = pair[1]
            return (
                lot.expiry_date is None,
                lot.expiry_date or date.max,
                lot.received_date,
                lot.created_at,
                str(lot.id),
            )

        return fefo

    def fifo(pair: tuple[InventoryLotBalance, InventoryLot]) -> Any:
        lot = pair[1]
        return (lot.received_date, lot.created_at, str(lot.id))

    return fifo


def _clean_optional(value: str | None, *, field: str) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    max_length = 30 if field == "source_type" else 100
    if len(cleaned) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return cleaned


__all__ = [
    "CAPACITY_OVERRIDE_PERMISSION",
    "LOT_OVERRIDE_PERMISSION",
    "AdjustmentLine",
    "BalanceRow",
    "MovementLine",
    "StockPostingService",
    "ValuationReport",
    "ValuationRow",
    "blended_wac",
]
