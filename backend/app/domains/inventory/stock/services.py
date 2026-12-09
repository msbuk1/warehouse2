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
from app.domains.finance.dimensions.models import write_dimension_map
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
from app.domains.inventory.stock.models import (
    MOVEMENT_TYPES,
    InventoryBalance,
    StockDocument,
    StockDocumentLine,
    StockLog,
)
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
    ) -> StockDocument:
        """Post a receipt: on-hand up, log IN, blend global WAC (P2I-17)."""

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
            balance.on_hand = balance.on_hand + item.quantity
            self._touch_balance(balance, actor_login=login)
            line_row = self._add_line(
                document=document,
                line_number=index,
                product_id=item.product.id,
                source_location_id=None,
                destination_location_id=item.location.id,
                quantity=item.quantity,
                counted_quantity=None,
                unit_cost=item.line.unit_cost,
                lot_id=item.line.lot_id,
                dimension_map=item.dimension_map,
            )
            self._write_log(
                actor_login=login,
                product_id=item.product.id,
                location_id=item.location.id,
                lot_id=item.line.lot_id,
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
        request_id: str | None = None,
        today: date | None = None,
    ) -> StockDocument:
        """Post an issue: on-hand down at the product's current WAC (P2I-19)."""

        login, _user_id = _actor_parts(self._session, actor)
        document_date = today or date.today()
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
        for index, item in enumerate(prepared, start=1):
            assert item.location is not None
            balance = balances[(item.product.id, item.location.id)]
            available = balance.on_hand - balance.allocated
            if item.quantity > available:
                if not self._allow_negative_stock(item.product.id, warehouse_id):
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
            line_row = self._add_line(
                document=document,
                line_number=index,
                product_id=item.product.id,
                source_location_id=item.location.id,
                destination_location_id=None,
                quantity=item.quantity,
                counted_quantity=None,
                unit_cost=item.product.wac,
                lot_id=item.line.lot_id,
                dimension_map=item.dimension_map,
            )
            self._write_log(
                actor_login=login,
                product_id=item.product.id,
                location_id=item.location.id,
                lot_id=item.line.lot_id,
                delta=-item.quantity,
                movement_type="OUT",
                document=document,
                line=line_row,
                unit_cost=item.product.wac,
            )
        self._record_posted(
            actor_login=login, document=document, request_id=request_id, extra_after={}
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
            source_balance.on_hand = source_balance.on_hand - item.quantity
            self._touch_balance(source_balance, actor_login=login)
            destination_balance.on_hand = destination_balance.on_hand + item.quantity
            self._touch_balance(destination_balance, actor_login=login)
            line_row = self._add_line(
                document=document,
                line_number=index,
                product_id=item.product.id,
                source_location_id=item.source_location.id,
                destination_location_id=item.destination_location.id,
                quantity=item.quantity,
                counted_quantity=None,
                unit_cost=item.product.wac,
                lot_id=item.line.lot_id,
                dimension_map=item.dimension_map,
            )
            self._write_log(
                actor_login=login,
                product_id=item.product.id,
                location_id=item.source_location.id,
                lot_id=item.line.lot_id,
                delta=-item.quantity,
                movement_type="MOVE",
                document=document,
                line=line_row,
                unit_cost=item.product.wac,
            )
            self._write_log(
                actor_login=login,
                product_id=item.product.id,
                location_id=item.destination_location.id,
                lot_id=item.line.lot_id,
                delta=item.quantity,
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
        (GLD-12) rejects the whole adjustment.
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
            prepared.append(
                _PreparedAdjustment(
                    line=line,
                    product=product,
                    location=location,
                    counted=counted,
                    dimension_map=dimension_map,
                )
            )
        balances = self._lock_balances(
            [(item.product.id, item.location.id) for item in prepared], actor_login=login
        )
        document = self._new_document(
            actor_login=login,
            document_type="ADJUST",
            warehouse_id=warehouse_id,
            source_type=source_type,
            source_id=source_id,
            reason=clean_reason,
            document_date=document_date,
        )
        variances: builtins.list[tuple[Product, Decimal]] = []
        for index, item in enumerate(prepared, start=1):
            balance = balances[(item.product.id, item.location.id)]
            variance = item.counted - balance.on_hand
            wac = item.product.wac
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
            variances.append((item.product, variance))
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
        variances: Sequence[tuple[Product, Decimal]],
        document_date: date,
        request_id: str | None,
    ) -> builtins.list[JournalEntry]:
        """Post one net balanced journal per resolved account group (R2R-46)."""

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
                        product_category_id=product.category_id,
                        product_id=product.id,
                    )
                )
            return cache[key]

        groups: dict[tuple[uuid.UUID, uuid.UUID], dict[str, Any]] = {}
        for product, variance in variances:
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
            group_key = (inventory.account.id, expense.account.id)
            group = groups.setdefault(
                group_key,
                {
                    "increase": ZERO,
                    "decrease": ZERO,
                    "inventory": inventory,
                    "expense": expense,
                },
            )
            if variance > 0:
                group["increase"] = group["increase"] + amount
            else:
                group["decrease"] = group["decrease"] + amount

        posting = JournalPostingService(self._session)
        journals: builtins.list[JournalEntry] = []
        for index, ((inventory_id, expense_id), group) in enumerate(
            sorted(groups.items()), start=1
        ):
            net: Decimal = group["increase"] - group["decrease"]
            if net == 0:
                continue
            if net > 0:
                journal_lines: builtins.list[dict[str, Any]] = [
                    {
                        "account_id": inventory_id,
                        "debit": net,
                        "credit": ZERO,
                        "description": f"Stock adjustment {document.document_number}",
                    },
                    {
                        "account_id": expense_id,
                        "debit": ZERO,
                        "credit": net,
                        "description": f"Stock adjustment {document.document_number}",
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
                    },
                    {
                        "account_id": inventory_id,
                        "debit": ZERO,
                        "credit": amount,
                        "description": f"Stock adjustment {document.document_number}",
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
    ) -> InventoryBalance:
        """Allocate stock without moving it: change ``allocated`` only."""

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
            prepared.append(item)
        return prepared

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
    "AdjustmentLine",
    "BalanceRow",
    "MovementLine",
    "StockPostingService",
    "ValuationReport",
    "ValuationRow",
    "blended_wac",
]
