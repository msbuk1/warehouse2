"""Stock-count use cases (feature 20, P2I-22..24, R2R-46).

One write path for counts: routes call ``StockCountService`` only, and the
stock engine (``StockPostingService.post_adjust``) is touched exclusively
by :meth:`StockCountService.post` — a count is a session until then
(DEC-13, ADR-0037). ``ApprovalService.request``/``decide`` commit the
session internally, so every call site is arranged around that: the
submit freeze is flushed before the request, the wrapper's segregation
pre-check is read-only before the decision, and the session row is
re-locked afterwards to adopt the approval pointer / sync the outcome.

Expected quantities are snapshot plus stock-log deltas in
``(snapshot_at, bound]`` where the bound is each line's ``counted_at``
(so movements after a line was counted are preserved, not duplicated)
cross-checked against the locked current balance up to "now" at both
submit and posting; a mismatch means stock moved across the snapshot
boundary in a way the log timestamps cannot explain, and the count must
be cancelled and redone. The governing payloads are blinded in the
routes' single presenter (snapshot values null while counting for
anyone without ``inventory:count:approve``); audit payloads for line
saves carry counted quantity/by only.
"""

from __future__ import annotations

import builtins
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.identity.approvals import ApprovalPolicyService, ApprovalService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import Approval, AppUser
from app.domains.identity.service import UserService
from app.domains.inventory.counts.models import STOCK_COUNT_STATUSES, StockCount, StockCountLine
from app.domains.inventory.lots.models import InventoryLot, InventoryLotBalance
from app.domains.inventory.stock.models import InventoryBalance, StockLog
from app.domains.inventory.stock.services import AdjustmentLine, StockPostingService
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.money import ZERO, round_line_money
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QuantityError, validate_quantity_precision
from app.domains.warehouse.models import Location, Warehouse
from app.domains.warehouse.service import LocationService

register_document_prefix("STOCK_COUNT", "SC")

APPROVE_PERMISSION = "inventory:count:approve"
CREATE_PERMISSION = "inventory:count:create"
EXECUTE_PERMISSION = "inventory:count:execute"
VIEW_PERMISSION = "inventory:count:view"
CANCEL_PERMISSION = "inventory:count:cancel"

_ACTIVE_STATUSES = ("COUNTING", "SUBMITTED", "APPROVED")
_CROSS_CHECK_MESSAGE = "stock moved across the snapshot boundary; cancel and recount"


class _Unset:
    """Sentinel distinguishing an omitted PATCH field from an explicit null."""

    def __repr__(self) -> str:
        return "UNSET"


UNSET = _Unset()


def _serial_or_zero(value: Decimal) -> bool:
    return value in (ZERO, Decimal("1"))


class StockCountService:
    """Owns stock-count sessions; stock moves only through the stock engine."""

    def __init__(self, session: Session, settings: Settings | None = None) -> None:
        self._session = session
        self._settings = settings or get_settings()
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- actor helpers -----------------------------------------------------

    def _actor_parts(self, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
        if isinstance(actor, ActorContext):
            return actor.login, actor.user_id
        login = actor.strip()
        user = self._session.execute(
            select(AppUser).where(AppUser.login == login)
        ).scalar_one_or_none()
        return login, (user.id if user is not None else None)

    def _actor_context(self, actor: str | ActorContext) -> ActorContext:
        """Resolve a usable ActorContext for ApprovalService (routes pass one)."""

        if isinstance(actor, ActorContext):
            return actor
        login, user_id = self._actor_parts(actor)
        user = self._session.get(AppUser, user_id) if user_id is not None else None
        if user is None:
            user = self._session.execute(
                select(AppUser).where(AppUser.login == login)
            ).scalar_one_or_none()
        if user is None:
            raise UnprocessableError(
                "The acting user is not a known user.", details={"field": "actor"}
            )
        access = UserService(self._session, self._settings).effective_access(user.id)
        return ActorContext(
            user_id=user.id,
            login=user.login,
            display_name=user.display_name,
            roles=access.roles,
            permissions=access.permissions,
            explicit_permissions=access.explicit_permissions,
            location_scope=(
                frozenset(user.location_scope) if user.location_scope is not None else None
            ),
            reauthenticated_at=None,
            break_glass_grants=access.break_glass_grants,
        )

    def _db_now(self) -> datetime:
        return self._session.execute(select(func.now())).scalar_one()

    @staticmethod
    def _touch(row: StockCount, login: str) -> None:
        row.version += 1
        row.updated_by = login

    @staticmethod
    def _touch_line(line: StockCountLine, login: str) -> None:
        line.version += 1
        line.updated_by = login

    # -- reads -------------------------------------------------------------

    def get(self, session_id: uuid.UUID) -> StockCount:
        row = self._session.get(StockCount, session_id)
        if row is None:
            raise NotFoundError("Stock count not found.")
        return row

    def _lock_session(self, session_id: uuid.UUID) -> StockCount:
        row = self._session.execute(
            select(StockCount)
            .where(StockCount.id == session_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if row is None:
            raise NotFoundError("Stock count not found.")
        return row

    def line_counts(
        self, session_ids: builtins.list[uuid.UUID]
    ) -> dict[uuid.UUID, tuple[int, int]]:
        """Map session id -> (counted, blank) line counts for presenters."""

        counts: dict[uuid.UUID, tuple[int, int]] = {sid: (0, 0) for sid in session_ids}
        if not session_ids:
            return counts
        counted_rows = self._session.execute(
            select(StockCountLine.stock_count_id, func.count(StockCountLine.id))
            .where(
                StockCountLine.stock_count_id.in_(session_ids),
                StockCountLine.counted_quantity.is_not(None),
            )
            .group_by(StockCountLine.stock_count_id)
        ).all()
        for sid, total in counted_rows:
            counts[sid] = (int(total), counts[sid][1])
        blank_rows = self._session.execute(
            select(StockCountLine.stock_count_id, func.count(StockCountLine.id))
            .where(
                StockCountLine.stock_count_id.in_(session_ids),
                StockCountLine.counted_quantity.is_(None),
            )
            .group_by(StockCountLine.stock_count_id)
        ).all()
        for sid, total in blank_rows:
            counts[sid] = (counts[sid][0], int(total))
        return counts

    def list_sessions(
        self,
        *,
        actor: str | ActorContext,
        offset: int,
        limit: int,
        warehouse_id: uuid.UUID | None = None,
        status: str | None = None,
    ) -> tuple[builtins.list[StockCount], int]:
        """List sessions, lazily syncing any SUBMITTED rows first."""

        if status is not None and status not in STOCK_COUNT_STATUSES:
            raise UnprocessableError(
                "status is not a recognised stock-count status.",
                details={"field": "status"},
            )
        submitted_query = select(StockCount.id).where(StockCount.status == "SUBMITTED")
        if warehouse_id is not None:
            submitted_query = submitted_query.where(StockCount.warehouse_id == warehouse_id)
        for sid in self._session.execute(submitted_query).scalars().all():
            self.sync_approval_state(actor, sid)
        filters: list[Any] = []
        if warehouse_id is not None:
            filters.append(StockCount.warehouse_id == warehouse_id)
        if status is not None:
            filters.append(StockCount.status == status)
        total = self._session.execute(
            select(func.count()).select_from(StockCount).where(*filters)
        ).scalar_one()
        rows = (
            self._session.execute(
                select(StockCount)
                .where(*filters)
                .order_by(StockCount.created_at.desc(), StockCount.document_number.desc())
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def list_lines(
        self,
        session_id: uuid.UUID,
        *,
        offset: int,
        limit: int,
        location_id: uuid.UUID | None = None,
        product_id: uuid.UUID | None = None,
        lot_id: uuid.UUID | None = None,
        counted: str | None = None,
    ) -> tuple[builtins.list[StockCountLine], int]:
        self.get(session_id)
        if counted is not None and counted not in ("only", "missing"):
            raise UnprocessableError(
                "counted must be 'only' or 'missing'.", details={"field": "counted"}
            )
        filters: list[Any] = [StockCountLine.stock_count_id == session_id]
        if location_id is not None:
            filters.append(StockCountLine.location_id == location_id)
        if product_id is not None:
            filters.append(StockCountLine.product_id == product_id)
        if lot_id is not None:
            filters.append(StockCountLine.lot_id == lot_id)
        if counted == "only":
            filters.append(StockCountLine.counted_quantity.is_not(None))
        elif counted == "missing":
            filters.append(StockCountLine.counted_quantity.is_(None))
        total = self._session.execute(
            select(func.count()).select_from(StockCountLine).where(*filters)
        ).scalar_one()
        rows = (
            self._session.execute(
                select(StockCountLine)
                .where(*filters)
                .order_by(
                    StockCountLine.location_id,
                    StockCountLine.product_id,
                    StockCountLine.lot_id.asc().nulls_last(),
                    StockCountLine.id,
                )
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def blank_line_ids(self, session_id: uuid.UUID) -> builtins.list[uuid.UUID]:
        self.get(session_id)
        rows = (
            self._session.execute(
                select(StockCountLine.id)
                .where(
                    StockCountLine.stock_count_id == session_id,
                    StockCountLine.counted_quantity.is_(None),
                )
                .order_by(
                    StockCountLine.location_id,
                    StockCountLine.product_id,
                    StockCountLine.lot_id.asc().nulls_last(),
                    StockCountLine.id,
                )
            )
            .scalars()
            .all()
        )
        return list(rows)

    def approvals_history(
        self, session_id: uuid.UUID, *, offset: int, limit: int
    ) -> tuple[builtins.list[Approval], int]:
        self.get(session_id)
        filters = [
            Approval.document_type == "STOCK_COUNT",
            Approval.document_id == str(session_id),
        ]
        total = self._session.execute(
            select(func.count()).select_from(Approval).where(*filters)
        ).scalar_one()
        rows = (
            self._session.execute(
                select(Approval)
                .where(*filters)
                .order_by(Approval.requested_at.desc(), Approval.id.desc())
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    # -- scope resolution ----------------------------------------------------

    def _resolve_scope_locations(
        self, warehouse_id: uuid.UUID, explicit: builtins.list[uuid.UUID] | None
    ) -> builtins.list[uuid.UUID]:
        if explicit is None:
            return [
                location.id
                for location in LocationService(self._session).sellable_locations(
                    warehouse_id=warehouse_id
                )
            ]
        if not explicit:
            raise UnprocessableError(
                "scope_location_ids must not be empty; omit it to count every "
                "sellable location in the warehouse.",
                details={"field": "scope_location_ids"},
            )
        resolved: builtins.list[uuid.UUID] = []
        for location_id in explicit:
            if location_id in resolved:
                continue
            location = self._session.get(Location, location_id)
            if location is None:
                raise UnprocessableError(
                    "scope_location_ids references a location that does not exist.",
                    details={"field": "scope_location_ids", "location_id": str(location_id)},
                )
            if location.warehouse_id != warehouse_id:
                raise UnprocessableError(
                    "scope_location_ids contains a location outside the count warehouse.",
                    details={"field": "scope_location_ids", "location_id": str(location_id)},
                )
            if not location.is_active:
                raise UnprocessableError(
                    "scope_location_ids contains an inactive location.",
                    details={"field": "scope_location_ids", "location_id": str(location_id)},
                )
            resolved.append(location_id)
        return resolved

    def _resolve_scope_products(
        self, explicit: builtins.list[uuid.UUID] | None
    ) -> builtins.list[uuid.UUID] | None:
        if explicit is None:
            return None
        if not explicit:
            raise UnprocessableError(
                "scope_product_ids must not be empty; omit it to count every product.",
                details={"field": "scope_product_ids"},
            )
        resolved: builtins.list[uuid.UUID] = []
        for product_id in explicit:
            if product_id in resolved:
                continue
            product = self._session.get(Product, product_id)
            if product is None:
                raise UnprocessableError(
                    "scope_product_ids references a product that does not exist.",
                    details={"field": "scope_product_ids", "product_id": str(product_id)},
                )
            if not product.is_active:
                raise UnprocessableError(
                    "scope_product_ids contains an inactive product.",
                    details={"field": "scope_product_ids", "product_id": str(product_id)},
                )
            resolved.append(product_id)
        return resolved

    # -- create / patch ------------------------------------------------------

    def create(
        self,
        actor: str | ActorContext,
        *,
        warehouse_id: uuid.UUID,
        scope_location_ids: builtins.list[uuid.UUID] | None = None,
        scope_product_ids: builtins.list[uuid.UUID] | None = None,
        request_id: str | None = None,
    ) -> StockCount:
        login, user_id = self._actor_parts(actor)
        warehouse = self._session.get(Warehouse, warehouse_id)
        if warehouse is None:
            raise NotFoundError("Warehouse not found.")
        if not warehouse.is_active:
            raise UnprocessableError(
                "Warehouse is inactive and cannot hold a stock count.",
                details={"field": "warehouse_id", "reason": "inactive_warehouse"},
            )
        locations = self._resolve_scope_locations(warehouse_id, scope_location_ids)
        products = self._resolve_scope_products(scope_product_ids)
        number = DocumentNumberService(self._session).next_number("STOCK_COUNT", date.today())
        row = StockCount(
            document_number=number,
            warehouse_id=warehouse_id,
            status="DRAFT",
            scope_location_ids=[str(location_id) for location_id in locations],
            scope_product_ids=(
                [str(product_id) for product_id in products] if products is not None else None
            ),
            created_by=login,
            created_by_user_id=user_id,
            updated_by=login,
        )
        self._session.add(row)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="stock_count.created",
            entity_type="stock_count",
            entity_id=str(row.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(row.id),
            after={
                "document_number": number,
                "warehouse_id": str(warehouse_id),
                "status": "DRAFT",
                "scope_location_ids": [str(location_id) for location_id in locations],
                "scope_product_ids": (
                    [str(product_id) for product_id in products] if products is not None else None
                ),
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    def patch(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        warehouse_id: object = UNSET,
        scope_location_ids: object = UNSET,
        scope_product_ids: object = UNSET,
        request_id: str | None = None,
    ) -> StockCount:
        """DRAFT-only scope changes; the warehouse itself is immutable."""

        login, _user_id = self._actor_parts(actor)
        row = self._lock_session(session_id)
        if row.status != "DRAFT":
            raise UnprocessableError(
                f"A stock count at status {row.status} cannot be edited.",
                details={"field": "status", "reason": "not_draft"},
            )
        if not isinstance(warehouse_id, _Unset) and warehouse_id != row.warehouse_id:
            raise UnprocessableError(
                "The warehouse of a stock count cannot be changed.",
                details={"field": "warehouse_id", "reason": "warehouse_immutable"},
            )
        before = {
            "scope_location_ids": list(row.scope_location_ids or []),
            "scope_product_ids": (
                list(row.scope_product_ids) if row.scope_product_ids is not None else None
            ),
        }
        if not isinstance(scope_location_ids, _Unset):
            locations = self._resolve_scope_locations(
                row.warehouse_id,
                scope_location_ids,  # type: ignore[arg-type]
            )
            row.scope_location_ids = [str(location_id) for location_id in locations]
        if not isinstance(scope_product_ids, _Unset):
            products = self._resolve_scope_products(
                scope_product_ids,  # type: ignore[arg-type]
            )
            row.scope_product_ids = (
                [str(product_id) for product_id in products] if products is not None else None
            )
        self._touch(row, login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="stock_count.scope_updated",
            entity_type="stock_count",
            entity_id=str(row.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(row.id),
            before=before,
            after={
                "scope_location_ids": list(row.scope_location_ids or []),
                "scope_product_ids": (
                    list(row.scope_product_ids) if row.scope_product_ids is not None else None
                ),
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    # -- start / snapshot ------------------------------------------------------

    def start(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> StockCount:
        login, _user_id = self._actor_parts(actor)
        row = self._lock_session(session_id)
        snapshot_at = self._db_now()
        if row.status != "DRAFT":
            raise UnprocessableError(
                f"A stock count at status {row.status} cannot be started.",
                details={"field": "status", "reason": "not_draft"},
            )
        clash = self._session.execute(
            select(StockCount.id).where(
                StockCount.warehouse_id == row.warehouse_id,
                StockCount.status.in_(_ACTIVE_STATUSES),
                StockCount.id != row.id,
            )
        ).first()
        if clash is not None:
            raise ConflictError(
                "Another stock count is already active in this warehouse.",
                details={"field": "warehouse_id", "reason": "active_count_exists"},
            )
        location_ids = [uuid.UUID(value) for value in row.scope_location_ids or []]
        product_filter = (
            [uuid.UUID(value) for value in row.scope_product_ids]
            if row.scope_product_ids is not None
            else None
        )
        lines: builtins.list[StockCountLine] = []
        if location_ids:
            # Lock in the stock engine's order: generic balances by
            # (product, location), then lot balances by (lot, location).
            generic_balances = list(
                self._session.execute(
                    select(InventoryBalance)
                    .where(InventoryBalance.location_id.in_(location_ids))
                    .order_by(InventoryBalance.product_id, InventoryBalance.location_id)
                    .with_for_update()
                )
                .scalars()
                .all()
            )
            lot_balances = list(
                self._session.execute(
                    select(InventoryLotBalance)
                    .where(InventoryLotBalance.location_id.in_(location_ids))
                    .order_by(InventoryLotBalance.lot_id, InventoryLotBalance.location_id)
                    .with_for_update()
                )
                .scalars()
                .all()
            )
            product_ids = {balance.product_id for balance in generic_balances}
            lot_ids = {balance.lot_id for balance in lot_balances}
            products: dict[uuid.UUID, Product] = {}
            if product_ids or lot_ids:
                lot_rows = (
                    list(
                        self._session.execute(
                            select(InventoryLot).where(InventoryLot.id.in_(list(lot_ids)))
                        )
                        .scalars()
                        .all()
                    )
                    if lot_ids
                    else []
                )
                lots = {lot.id: lot for lot in lot_rows}
                product_ids |= {lot.product_id for lot in lot_rows}
                products = {
                    product.id: product
                    for product in self._session.execute(
                        select(Product).where(Product.id.in_(list(product_ids)))
                    )
                    .scalars()
                    .all()
                }
            else:
                lots = {}
            for balance in generic_balances:
                product = products.get(balance.product_id)
                if product is None or not product.is_active:
                    continue
                if product_filter is not None and product.id not in product_filter:
                    continue
                if product.lot_tracked or product.serial_tracked:
                    continue
                if balance.on_hand == ZERO:
                    continue
                lines.append(
                    StockCountLine(
                        stock_count_id=row.id,
                        product_id=product.id,
                        location_id=balance.location_id,
                        lot_id=None,
                        snapshot_qty=balance.on_hand,
                        created_by=login,
                        updated_by=login,
                    )
                )
            for lot_balance in lot_balances:
                lot = lots.get(lot_balance.lot_id)
                if lot is None:
                    continue
                product = products.get(lot.product_id)
                if product is None or not product.is_active:
                    continue
                if product_filter is not None and product.id not in product_filter:
                    continue
                if product.lot_tracked and lot.serial_number is None:
                    if lot_balance.qty == ZERO:
                        continue
                elif product.serial_tracked and lot.serial_number is not None:
                    pass  # snapshot is the lot qty (0 or 1), zero rows included
                else:
                    continue
                lines.append(
                    StockCountLine(
                        stock_count_id=row.id,
                        product_id=product.id,
                        location_id=lot_balance.location_id,
                        lot_id=lot.id,
                        snapshot_qty=lot_balance.qty,
                        created_by=login,
                        updated_by=login,
                    )
                )
        for line in lines:
            self._session.add(line)
        self._session.flush()
        row.snapshot_at = snapshot_at
        row.status = "COUNTING"
        self._touch(row, login)
        try:
            with self._session.begin_nested():
                self._session.flush()
        except IntegrityError as exc:
            raise ConflictError(
                "Another stock count is already active in this warehouse.",
                details={"field": "warehouse_id", "reason": "active_count_exists"},
            ) from exc
        self._audit.record(
            actor=login,
            action="stock_count.started",
            entity_type="stock_count",
            entity_id=str(row.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(row.id),
            before={"status": "DRAFT"},
            after={
                "status": "COUNTING",
                "snapshot_at": snapshot_at.isoformat(),
                "line_count": len(lines),
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    # -- line entry ------------------------------------------------------------

    def _validate_counted(
        self, product: Product, counted: Decimal, *, field: str = "counted_quantity"
    ) -> Decimal:
        uom = self._session.get(Uom, product.uom_id)
        precision = uom.precision if uom is not None else 4
        try:
            validated = validate_quantity_precision(
                counted, precision, allow_zero=True, allow_negative=False
            )
        except QuantityError as exc:
            raise UnprocessableError(str(exc), details={"field": field}) from exc
        if product.serial_tracked and not _serial_or_zero(validated):
            raise UnprocessableError(
                "A serialised unit can only be counted as 0 or 1.",
                details={"field": field, "reason": "serial_counted_must_be_zero_or_one"},
            )
        return validated

    @staticmethod
    def _clean_note(note: object) -> str | None:
        if note is None:
            return None
        cleaned = str(note).strip()
        if not cleaned:
            return None
        if len(cleaned) > 500:
            raise UnprocessableError(
                "note must be at most 500 characters.", details={"field": "note"}
            )
        return cleaned

    def save_line(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        line_id: uuid.UUID,
        *,
        counted_quantity: Decimal,
        note: object = UNSET,
        request_id: str | None = None,
    ) -> StockCountLine:
        """Enter a counted quantity; locks the line row only (no session ETag)."""

        login, user_id = self._actor_parts(actor)
        line = self._session.execute(
            select(StockCountLine)
            .where(
                StockCountLine.id == line_id,
                StockCountLine.stock_count_id == session_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if line is None:
            raise NotFoundError("Stock count line not found.")
        session_row = self.get(session_id)
        if session_row.status != "COUNTING":
            raise UnprocessableError(
                f"Lines can only be counted while the stock count is COUNTING "
                f"(now {session_row.status}).",
                details={"field": "status", "reason": "not_counting"},
            )
        product = self._session.get(Product, line.product_id)
        if product is None:  # pragma: no cover - FK guarantees existence
            raise NotFoundError("Product not found.")
        validated = self._validate_counted(product, counted_quantity)
        before: dict[str, object] | None = None
        if line.counted_quantity is not None:
            before = {
                "counted_quantity": str(line.counted_quantity),
                "counted_by": line.counted_by,
            }
        line.counted_quantity = validated
        line.counted_by = login
        line.counted_by_user_id = user_id
        line.counted_at = self._db_now()
        if not isinstance(note, _Unset):
            line.note = self._clean_note(note)
        self._touch_line(line, login)
        self._session.flush()
        # Audit payloads for line saves carry only counted qty/by (blind-safe).
        self._audit.record(
            actor=login,
            action="stock_count.line_counted",
            entity_type="stock_count_line",
            entity_id=str(line.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(session_id),
            before=before,
            after={"counted_quantity": str(validated), "counted_by": login},
            request_id=request_id,
        )
        self._session.flush()
        return line

    def add_line(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        product_id: uuid.UUID,
        location_id: uuid.UUID,
        lot_id: uuid.UUID | None = None,
        counted_quantity: Decimal | None = None,
        note: str | None = None,
        request_id: str | None = None,
    ) -> StockCountLine:
        login, user_id = self._actor_parts(actor)
        session_row = self.get(session_id)
        if session_row.status != "COUNTING":
            raise UnprocessableError(
                f"Lines can only be added while the stock count is COUNTING "
                f"(now {session_row.status}).",
                details={"field": "status", "reason": "not_counting"},
            )
        location = self._session.get(Location, location_id)
        if location is None:
            raise UnprocessableError(
                "location_id does not reference an existing location.",
                details={"field": "location_id"},
            )
        if location.warehouse_id != session_row.warehouse_id or not location.is_active:
            raise UnprocessableError(
                "location_id must be an active location in the count warehouse.",
                details={"field": "location_id"},
            )
        scope_locations = {str(value) for value in session_row.scope_location_ids or []}
        if str(location_id) not in scope_locations:
            raise UnprocessableError(
                "location_id is outside the stock-count scope.",
                details={"field": "location_id", "reason": "location_out_of_scope"},
            )
        product = self._session.get(Product, product_id)
        if product is None:
            raise UnprocessableError(
                "product_id does not reference an existing product.",
                details={"field": "product_id"},
            )
        if not product.is_active:
            raise UnprocessableError(
                "product_id references an inactive product.",
                details={"field": "product_id", "reason": "inactive_product"},
            )
        if session_row.scope_product_ids is not None and str(product_id) not in set(
            session_row.scope_product_ids
        ):
            raise UnprocessableError(
                "product_id is outside the stock-count scope.",
                details={"field": "product_id", "reason": "product_out_of_scope"},
            )
        if product.lot_tracked:
            if lot_id is None:
                raise UnprocessableError(
                    "lot_id is required for a lot-tracked product.",
                    details={"field": "lot_id"},
                )
            lot = self._session.get(InventoryLot, lot_id)
            if lot is None:
                raise UnprocessableError(
                    "lot_id does not reference an existing lot.",
                    details={"field": "lot_id"},
                )
            if lot.product_id != product_id or lot.serial_number is not None:
                raise UnprocessableError(
                    "lot_id must reference a lot of this product.",
                    details={"field": "lot_id", "reason": "lot_product_mismatch"},
                )
        elif product.serial_tracked:
            if lot_id is None:
                raise UnprocessableError(
                    "lot_id is required for a serial-tracked product.",
                    details={"field": "lot_id"},
                )
            lot = self._session.get(InventoryLot, lot_id)
            if lot is None:
                raise UnprocessableError(
                    "lot_id does not reference an existing serial.",
                    details={"field": "lot_id"},
                )
            if lot.product_id != product_id or lot.serial_number is None:
                raise UnprocessableError(
                    "lot_id must reference a serial row of this product.",
                    details={"field": "lot_id", "reason": "lot_product_mismatch"},
                )
        elif lot_id is not None:
            raise UnprocessableError(
                "lot_id must not be set for an untracked product.",
                details={"field": "lot_id", "reason": "lot_not_allowed_for_untracked"},
            )
        existing_filters = [
            StockCountLine.stock_count_id == session_id,
            StockCountLine.product_id == product_id,
            StockCountLine.location_id == location_id,
        ]
        if lot_id is None:
            existing_filters.append(StockCountLine.lot_id.is_(None))
        else:
            existing_filters.append(StockCountLine.lot_id == lot_id)
        duplicate = self._session.execute(
            select(StockCountLine.id).where(*existing_filters)
        ).first()
        if duplicate is not None:
            raise ConflictError(
                "A line for this product/location/lot already exists in the stock count.",
                details={"field": "lot_id", "reason": "duplicate_line"},
            )
        validated: Decimal | None = None
        if counted_quantity is not None:
            validated = self._validate_counted(product, counted_quantity)
        line = StockCountLine(
            stock_count_id=session_id,
            product_id=product_id,
            location_id=location_id,
            lot_id=lot_id,
            snapshot_qty=ZERO,
            counted_quantity=validated,
            note=self._clean_note(note),
            counted_by=login if validated is not None else None,
            counted_by_user_id=user_id if validated is not None else None,
            counted_at=self._db_now() if validated is not None else None,
            created_by=login,
            updated_by=login,
        )
        try:
            with self._session.begin_nested():
                self._session.add(line)
                self._session.flush()
        except IntegrityError as exc:
            raise ConflictError(
                "A line for this product/location/lot already exists in the stock count.",
                details={"field": "lot_id", "reason": "duplicate_line"},
            ) from exc
        self._audit.record(
            actor=login,
            action="stock_count.line_added",
            entity_type="stock_count_line",
            entity_id=str(line.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(session_id),
            after={
                "counted_quantity": str(validated) if validated is not None else None,
                "counted_by": login if validated is not None else None,
            },
            request_id=request_id,
        )
        self._session.flush()
        return line

    # -- balance locking / expected computation --------------------------------

    def _lock_balance(
        self, product_id: uuid.UUID, location_id: uuid.UUID, *, login: str
    ) -> InventoryBalance:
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
            created_by=login,
            updated_by=login,
        )
        try:
            with self._session.begin_nested():
                self._session.add(balance)
                self._session.flush()
        except IntegrityError:
            balance = self._session.execute(statement).scalar_one()
        return balance

    def _lock_lot_balance(
        self, lot_id: uuid.UUID, location_id: uuid.UUID, *, login: str
    ) -> InventoryLotBalance:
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
            created_by=login,
            updated_by=login,
        )
        try:
            with self._session.begin_nested():
                self._session.add(balance)
                self._session.flush()
        except IntegrityError:
            balance = self._session.execute(statement).scalar_one()
        return balance

    def _lock_counted_balances(
        self, lines: builtins.list[StockCountLine], *, login: str
    ) -> tuple[
        dict[tuple[uuid.UUID, uuid.UUID], InventoryBalance],
        dict[tuple[uuid.UUID, uuid.UUID], InventoryLotBalance],
    ]:
        """Lock generic balances (product, location) then lot balances (lot, location)."""

        generic: dict[tuple[uuid.UUID, uuid.UUID], InventoryBalance] = {}
        for product_id, location_id in sorted(
            {(line.product_id, line.location_id) for line in lines}
        ):
            generic[(product_id, location_id)] = self._lock_balance(
                product_id, location_id, login=login
            )
        lots: dict[tuple[uuid.UUID, uuid.UUID], InventoryLotBalance] = {}
        for lot_id, location_id in sorted(
            {(line.lot_id, line.location_id) for line in lines if line.lot_id is not None}
        ):
            lots[(lot_id, location_id)] = self._lock_lot_balance(lot_id, location_id, login=login)
        return generic, lots

    @staticmethod
    def _current_for_line(
        line: StockCountLine,
        generic: dict[tuple[uuid.UUID, uuid.UUID], InventoryBalance],
        lots: dict[tuple[uuid.UUID, uuid.UUID], InventoryLotBalance],
    ) -> Decimal:
        if line.lot_id is not None:
            return lots[(line.lot_id, line.location_id)].qty
        return generic[(line.product_id, line.location_id)].on_hand

    def _log_delta(
        self,
        line: StockCountLine,
        *,
        after: datetime,
        upto: datetime,
    ) -> Decimal:
        filters = [
            StockLog.product_id == line.product_id,
            StockLog.location_id == line.location_id,
            StockLog.created_at > after,
            StockLog.created_at <= upto,
        ]
        if line.lot_id is not None:
            filters.append(StockLog.lot_id == line.lot_id)
        else:
            filters.append(StockLog.lot_id.is_(None))
        value = self._session.execute(
            select(func.coalesce(func.sum(StockLog.quantity_delta), ZERO)).where(*filters)
        ).scalar_one()
        return Decimal(str(value)) if value is not None else ZERO

    def _expected(self, line: StockCountLine, *, snapshot_at: datetime, upto: datetime) -> Decimal:
        return line.snapshot_qty + self._log_delta(line, after=snapshot_at, upto=upto)

    def _cross_check(
        self,
        line: StockCountLine,
        *,
        snapshot_at: datetime,
        upto: datetime,
        current: Decimal,
    ) -> None:
        recomputed = self._expected(line, snapshot_at=snapshot_at, upto=upto)
        if recomputed != current:
            raise UnprocessableError(
                _CROSS_CHECK_MESSAGE,
                details={
                    "field": "status",
                    "reason": "snapshot_boundary_mismatch",
                    "product_id": str(line.product_id),
                    "location_id": str(line.location_id),
                    "lot_id": str(line.lot_id) if line.lot_id is not None else None,
                },
            )

    def _lines_for(self, session_id: uuid.UUID) -> builtins.list[StockCountLine]:
        return list(
            self._session.execute(
                select(StockCountLine)
                .where(StockCountLine.stock_count_id == session_id)
                .order_by(
                    StockCountLine.product_id,
                    StockCountLine.location_id,
                    StockCountLine.lot_id.asc().nulls_last(),
                    StockCountLine.id,
                )
            )
            .scalars()
            .all()
        )

    # -- approval resolution / sync ----------------------------------------------

    def _resolve_approval(self, row: StockCount) -> Approval | None:
        if row.approval_id is not None:
            approval = self._session.get(Approval, row.approval_id)
            if approval is not None:
                return approval
        return self._session.execute(
            select(Approval)
            .where(
                Approval.document_type == "STOCK_COUNT",
                Approval.document_id == str(row.id),
            )
            .order_by(Approval.requested_at.desc(), Approval.id.desc())
            .limit(1)
        ).scalar_one_or_none()

    def _latest_pending_approval(self, row: StockCount) -> Approval | None:
        return self._session.execute(
            select(Approval)
            .where(
                Approval.document_type == "STOCK_COUNT",
                Approval.document_id == str(row.id),
                Approval.status == "PENDING",
            )
            .order_by(Approval.requested_at.desc(), Approval.id.desc())
            .limit(1)
        ).scalar_one_or_none()

    @staticmethod
    def _clear_frozen(row: StockCount, lines: builtins.list[StockCountLine], login: str) -> None:
        for line in lines:
            line.expected_at_submit = None
            line.variance_at_submit = None
            line.variance_value_at_submit = None
            line.expected_at_posting = None
            line.variance_at_posting = None
            line.allocated_at_submit = None
            line.version += 1
            line.updated_by = login
        row.variance_value_at_submit = None
        row.submitted_at = None

    def _decider_is_counter_or_creator(
        self, decider_login: str | None, row: StockCount, lines: builtins.list[StockCountLine]
    ) -> bool:
        if not decider_login:
            return False
        decider = self._session.execute(
            select(AppUser).where(AppUser.login == decider_login)
        ).scalar_one_or_none()
        if decider is None:
            decider = self._session.execute(
                select(AppUser).where(func.lower(AppUser.login) == decider_login.lower())
            ).scalar_one_or_none()
        counter_ids = {
            line.counted_by_user_id for line in lines if line.counted_by_user_id is not None
        }
        counter_logins = {line.counted_by for line in lines if line.counted_by}
        if decider is not None:
            if decider.id in counter_ids:
                return True
            if row.created_by_user_id is not None and decider.id == row.created_by_user_id:
                return True
        return decider_login in counter_logins or decider_login == row.created_by

    def _sync_locked(
        self, row: StockCount, login: str, *, request_id: str | None = None
    ) -> StockCount:
        """Sync a locked SUBMITTED row from its approval record (once: it leaves SUBMITTED)."""

        if row.status != "SUBMITTED":
            return row
        approval = self._resolve_approval(row)
        if approval is None or approval.status == "PENDING":
            if approval is not None and row.approval_id is None:
                row.approval_id = approval.id
                self._session.flush()
            return row
        if row.approval_id is None:
            row.approval_id = approval.id
        lines = self._lines_for(row.id)
        if approval.status == "APPROVED" and not self._decider_is_counter_or_creator(
            approval.decided_by, row, lines
        ):
            row.status = "APPROVED"
            self._touch(row, login)
            self._session.flush()
            self._audit.record(
                actor=login,
                action="stock_count.approval_synced",
                entity_type="stock_count",
                entity_id=str(row.id),
                source_document_type="STOCK_COUNT",
                source_document_id=str(row.id),
                before={"status": "SUBMITTED"},
                after={
                    "status": "APPROVED",
                    "approval_id": str(approval.id),
                    "decided_by": approval.decided_by,
                },
                request_id=request_id,
            )
            self._session.flush()
            return row
        # REJECTED, or APPROVED by a counter/creator: treated as a rejection.
        sod = approval.status == "APPROVED"
        self._clear_frozen(row, lines, login)
        row.status = "COUNTING"
        self._touch(row, login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="stock_count.approval_synced_sod_rejected"
            if sod
            else "stock_count.approval_synced_rejected",
            entity_type="stock_count",
            entity_id=str(row.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(row.id),
            before={"status": "SUBMITTED"},
            after={
                "status": "COUNTING",
                "approval_id": str(approval.id),
                "approval_status": approval.status,
                "decided_by": approval.decided_by,
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    def sync_approval_state(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> StockCount:
        """Lazily move a SUBMITTED session to APPROVED/COUNTING per its approval."""

        login, _user_id = self._actor_parts(actor)
        row = self._lock_session(session_id)
        return self._sync_locked(row, login, request_id=request_id)

    # -- submit -------------------------------------------------------------------

    @staticmethod
    def _is_threshold_race(exc: UnprocessableError) -> bool:
        details = exc.details or {}
        if "threshold" in details:
            return True
        return "Approval is not required" in exc.message

    def submit(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
    ) -> StockCount:
        login, user_id = self._actor_parts(actor)
        row = self._lock_session(session_id)
        if row.status == "SUBMITTED":
            row = self._sync_locked(row, login, request_id=request_id)
            if row.status == "SUBMITTED":
                # Crash-recovery retry: a pending approval already exists.
                pending = self._latest_pending_approval(row)
                if pending is not None:
                    if row.approval_id is None:
                        row.approval_id = pending.id
                        self._session.flush()
                    return row
        if row.status != "COUNTING":
            raise UnprocessableError(
                f"A stock count at status {row.status} cannot be submitted.",
                details={"field": "status", "reason": "not_counting"},
            )
        if row.snapshot_at is None:  # pragma: no cover - COUNTING implies snapshot
            raise UnprocessableError(
                "The stock count has no snapshot.", details={"field": "status"}
            )
        snapshot_at = row.snapshot_at
        lines = self._lines_for(row.id)
        counted_lines = [line for line in lines if line.counted_quantity is not None]
        if not counted_lines:
            raise UnprocessableError(
                "A stock count needs at least one counted line to submit.",
                details={"field": "lines", "reason": "no_counted_lines"},
            )
        generic, lots = self._lock_counted_balances(counted_lines, login=login)
        now_db = self._db_now()
        total_value = ZERO
        for line in counted_lines:
            assert line.counted_quantity is not None
            assert line.counted_at is not None
            product = self._session.get(Product, line.product_id)
            if product is None:  # pragma: no cover - FK guarantees existence
                raise NotFoundError("Product not found.")
            current = self._current_for_line(line, generic, lots)
            self._cross_check(line, snapshot_at=snapshot_at, upto=now_db, current=current)
            expected = self._expected(line, snapshot_at=snapshot_at, upto=line.counted_at)
            variance = line.counted_quantity - expected
            value = round_line_money(abs(variance) * product.wac)
            line.expected_at_submit = expected
            line.variance_at_submit = variance
            line.variance_value_at_submit = value
            line.allocated_at_submit = generic[(line.product_id, line.location_id)].allocated
            self._touch_line(line, login)
            total_value += value
        total_value = round_line_money(total_value)
        row.variance_value_at_submit = total_value
        row.submitted_at = now_db
        row.status = "SUBMITTED"
        self._touch(row, login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="stock_count.submitted",
            entity_type="stock_count",
            entity_id=str(row.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(row.id),
            before={"status": "COUNTING"},
            after={
                "status": "SUBMITTED",
                "variance_value_at_submit": str(total_value),
                "counted_lines": len(counted_lines),
            },
            request_id=request_id,
        )
        self._session.flush()

        required, _threshold = ApprovalPolicyService(self._session).requires_approval(
            "STOCK_COUNT", total_value
        )
        if not required:
            row.status = "APPROVED"
            self._session.flush()
            self._audit.record(
                actor=login,
                action="stock_count.auto_approved",
                entity_type="stock_count",
                entity_id=str(row.id),
                source_document_type="STOCK_COUNT",
                source_document_id=str(row.id),
                before={"status": "SUBMITTED"},
                after={"status": "APPROVED", "variance_value_at_submit": str(total_value)},
                request_id=request_id,
            )
            self._session.flush()
            return row

        creator_id = row.created_by_user_id
        creator = self._session.get(AppUser, creator_id) if creator_id is not None else None
        effective_creator_id = creator_id
        if creator is None:
            effective_creator_id = user_id
            self._audit.record(
                actor=login,
                action="stock_count.approval_creator_fallback",
                entity_type="stock_count",
                entity_id=str(row.id),
                source_document_type="STOCK_COUNT",
                source_document_id=str(row.id),
                after={
                    "created_by": row.created_by,
                    "created_by_user_id": str(creator_id) if creator_id is not None else None,
                    "effective_creator_user_id": (
                        str(effective_creator_id) if effective_creator_id is not None else None
                    ),
                },
                request_id=request_id,
            )
            self._session.flush()
        if effective_creator_id is None:
            raise UnprocessableError(
                "The stock-count creator is not a known user.",
                details={"field": "created_by_user_id"},
            )
        approval_reason = (reason.strip() if reason else "") or (
            f"Stock count {row.document_number} approval"
        )
        approval_service = ApprovalService(self._session, self._settings)
        try:
            approval = approval_service.request(
                actor=self._actor_context(actor),
                document_type="STOCK_COUNT",
                document_id=str(row.id),
                document_created_by_user_id=effective_creator_id,
                value=total_value,
                reason=approval_reason,
                request_id=request_id,
            )
        except ConflictError:
            pending = self._latest_pending_approval(row)
            if pending is None:
                raise
            approval = pending
        except UnprocessableError as exc:
            if not self._is_threshold_race(exc):
                raise
            # The threshold moved between the check and the request: the
            # value no longer needs approval, so approve in this transaction.
            row.status = "APPROVED"
            self._session.flush()
            self._audit.record(
                actor=login,
                action="stock_count.auto_approved",
                entity_type="stock_count",
                entity_id=str(row.id),
                source_document_type="STOCK_COUNT",
                source_document_id=str(row.id),
                before={"status": "SUBMITTED"},
                after={
                    "status": "APPROVED",
                    "variance_value_at_submit": str(total_value),
                    "reason": "threshold_race",
                },
                request_id=request_id,
            )
            self._session.flush()
            return row
        # request() committed internally; re-lock and adopt its pointer.
        row = self._lock_session(row.id)
        row.approval_id = approval.id
        self._session.flush()
        return row

    # -- approve / reject wrapper -----------------------------------------------------

    def decide(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        decision: str,
        reason: str,
        request_id: str | None = None,
    ) -> StockCount:
        """Wrapper decision: read-only SoD pre-check, then decide + sync."""

        actor_context = self._actor_context(actor)
        login = actor_context.login
        row = self.get(session_id)
        lines = self._lines_for(row.id)
        approval = self._resolve_approval(row)
        if approval is not None and approval.status in ("APPROVED", "REJECTED"):
            return self.sync_approval_state(actor_context, session_id, request_id=request_id)
        if row.status != "SUBMITTED":
            raise UnprocessableError(
                f"A stock count at status {row.status} has no pending approval to decide.",
                details={"field": "status", "reason": "not_submitted"},
            )
        if approval is None:
            raise UnprocessableError(
                "The stock count has no approval record.",
                details={"field": "approval_id", "reason": "no_approval"},
            )
        if approval.status != "PENDING":  # pragma: no cover - handled above
            return self.sync_approval_state(actor_context, session_id, request_id=request_id)
        # Read-only SoD pre-check: nothing has been written in this
        # transaction, so refusing here flushes nothing before decide()
        # (which commits internally).
        if self._decider_is_counter_or_creator(login, row, lines):
            raise UnprocessableError(
                "The counter and approver must differ: the creator and anyone "
                "who counted a line cannot decide this stock count.",
                details={"field": "approver", "reason": "counter_and_approver_must_differ"},
            )
        ApprovalService(self._session, self._settings).decide(
            actor=actor_context,
            approval_id=approval.id,
            decision=decision,
            reason=reason,
            request_id=request_id,
        )
        return self.sync_approval_state(actor_context, session_id, request_id=request_id)

    # -- cancel -----------------------------------------------------------------------

    def cancel(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> StockCount:
        login, user_id = self._actor_parts(actor)
        clean_reason = reason.strip() if reason else ""
        if not clean_reason:
            raise UnprocessableError(
                "A reason is required to cancel a stock count.",
                details={"field": "reason"},
            )
        if len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        row = self._lock_session(session_id)
        row = self._sync_locked(row, login, request_id=request_id)
        if row.status == "SUBMITTED":
            raise ConflictError(
                "A submitted stock count with a pending approval cannot be cancelled.",
                details={"field": "status", "reason": "pending_approval"},
            )
        if row.status not in ("DRAFT", "COUNTING", "APPROVED"):
            raise UnprocessableError(
                f"A stock count at status {row.status} cannot be cancelled.",
                details={"field": "status", "reason": "not_cancellable"},
            )
        before = row.status
        row.status = "CANCELLED"
        row.cancelled_by = login
        row.cancelled_by_user_id = user_id
        row.cancelled_at = self._db_now()
        row.cancellation_reason = clean_reason
        self._touch(row, login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="stock_count.cancelled",
            entity_type="stock_count",
            entity_id=str(row.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(row.id),
            before={"status": before},
            after={"status": "CANCELLED"},
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return row

    # -- post ---------------------------------------------------------------------------

    def post(
        self,
        actor: str | ActorContext,
        session_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
    ) -> StockCount:
        login, _user_id = self._actor_parts(actor)
        row = self._lock_session(session_id)
        row = self._sync_locked(row, login, request_id=request_id)
        if row.status == "POSTED":
            return row
        if row.status != "APPROVED":
            raise UnprocessableError(
                "Only an APPROVED stock count can be posted; variances cannot "
                "post without approval.",
                details={"field": "status", "reason": "not_approved"},
            )
        clean_reason = (reason.strip() if reason else "") or (f"Stock count {row.document_number}")
        if len(clean_reason) > 255:
            raise UnprocessableError(
                "reason must be at most 255 characters.", details={"field": "reason"}
            )
        if row.snapshot_at is None:  # pragma: no cover - APPROVED implies snapshot
            raise UnprocessableError(
                "The stock count has no snapshot.", details={"field": "status"}
            )
        snapshot_at = row.snapshot_at
        lines = self._lines_for(row.id)
        counted_lines = [line for line in lines if line.counted_quantity is not None]
        generic, lots = self._lock_counted_balances(counted_lines, login=login)
        now_db = self._db_now()
        prepared: builtins.list[tuple[StockCountLine, Decimal, Decimal, Decimal]] = []
        for line in counted_lines:
            assert line.counted_quantity is not None
            assert line.counted_at is not None
            product = self._session.get(Product, line.product_id)
            if product is None or not product.is_active:
                raise UnprocessableError(
                    "A counted product is now inactive and the stock count cannot post.",
                    details={
                        "field": "product_id",
                        "product_id": str(line.product_id),
                        "reason": "inactive_product",
                    },
                )
            current = self._current_for_line(line, generic, lots)
            self._cross_check(line, snapshot_at=snapshot_at, upto=now_db, current=current)
            expected = self._expected(line, snapshot_at=snapshot_at, upto=line.counted_at)
            variance = line.counted_quantity - expected
            target = current + variance
            if product.serial_tracked and not _serial_or_zero(target):
                raise UnprocessableError(
                    "A serialised unit can only post to a quantity of 0 or 1.",
                    details={
                        "field": "counted_quantity",
                        "product_id": str(line.product_id),
                        "location_id": str(line.location_id),
                        "reason": "serial_target_must_be_zero_or_one",
                    },
                )
            if target < ZERO:
                raise UnprocessableError(
                    "Posting this variance would drive a balance below zero.",
                    details={
                        "field": "counted_quantity",
                        "product_id": str(line.product_id),
                        "location_id": str(line.location_id),
                        "reason": "target_below_zero",
                    },
                )
            prepared.append((line, expected, variance, target))
        for line, expected, variance, _target in prepared:
            line.expected_at_posting = expected
            line.variance_at_posting = variance
            self._touch_line(line, login)
        self._session.flush()
        adjustment_lines = [
            AdjustmentLine(
                product_id=line.product_id,
                location_id=line.location_id,
                counted_quantity=target,
                lot_id=line.lot_id,
                dimensions=None,
            )
            for line, _expected, variance, target in prepared
            if variance != ZERO
        ]
        document_id: uuid.UUID | None = None
        document_number: str | None = None
        if adjustment_lines:
            document = StockPostingService(self._session).post_adjust(
                actor,
                warehouse_id=row.warehouse_id,
                lines=adjustment_lines,
                reason=clean_reason,
                source_type="STOCK_COUNT",
                source_id=str(row.id),
                request_id=request_id,
                today=date.today(),
            )
            document_id = document.id
            document_number = document.document_number
            row.stock_document_id = document.id
        else:
            row.stock_document_id = None
        row.status = "POSTED"
        self._touch(row, login)
        self._session.flush()
        blank_count = len(lines) - len(counted_lines)
        self._audit.record(
            actor=login,
            action="stock_count.posted",
            entity_type="stock_count",
            entity_id=str(row.id),
            source_document_type="STOCK_COUNT",
            source_document_id=str(row.id),
            before={"status": "APPROVED"},
            after={
                "status": "POSTED",
                "stock_document_id": str(document_id) if document_id is not None else None,
                "stock_document_number": document_number,
                "reason": clean_reason,
                "counted_lines": len(counted_lines),
                "blank_lines_skipped": blank_count,
            },
            request_id=request_id,
        )
        self._session.flush()
        self._outbox.add(
            event_type="StockCountPosted",
            aggregate_type="stock_count",
            aggregate_id=str(row.id),
            payload={
                "stock_count_id": str(row.id),
                "document_number": row.document_number,
                "warehouse_id": str(row.warehouse_id),
                "stock_document_id": str(document_id) if document_id is not None else None,
                "counted_lines": len(counted_lines),
                "blank_lines_skipped": blank_count,
            },
            deduplication_key=f"stock-count-posted:{row.id}",
        )
        self._session.flush()
        return row


__all__ = [
    "APPROVE_PERMISSION",
    "CANCEL_PERMISSION",
    "CREATE_PERMISSION",
    "EXECUTE_PERMISSION",
    "UNSET",
    "VIEW_PERMISSION",
    "StockCountService",
]
