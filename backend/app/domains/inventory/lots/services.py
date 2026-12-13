"""Lot master service: create/read lots, status changes, trace, reconcile.

Reads and the lot master write path live here; quantities on
``InventoryLotBalance`` are written only by ``StockPostingService`` (the one
stock write path, DEC-06/ADR-0033) in the same transaction as the generic
balance and the stock log (P2I-17). Reconciliation (P2I-34) is a plain
synchronous report over posted balances, like the stock valuation endpoint:
it is a service function the scheduler can call periodically, and the
``GET /lots/reconciliation`` route is its read-only report endpoint.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product
from app.domains.inventory.lots.models import LOT_STATUSES, InventoryLot, InventoryLotBalance
from app.domains.inventory.stock.models import (
    InventoryBalance,
    StockDocument,
    StockDocumentLine,
    StockLog,
)
from app.domains.partners.models import Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.money import ZERO
from app.domains.warehouse.models import Location, Warehouse


@dataclass(frozen=True)
class LotBalanceRow:
    """One lot balance with its display fields."""

    balance_id: uuid.UUID
    lot_id: uuid.UUID
    location_id: uuid.UUID
    location_code: str | None
    warehouse_id: uuid.UUID | None
    warehouse_code: str | None
    qty: Decimal


@dataclass(frozen=True)
class LotDetail:
    """A lot plus its per-location balances."""

    lot: InventoryLot
    balances: builtins.list[LotBalanceRow]


@dataclass(frozen=True)
class TraceMovementRow:
    """One stock log row for the traced lot, with document/location labels."""

    log: StockLog
    document_number: str | None
    location_code: str | None


@dataclass(frozen=True)
class LotTrace:
    """Complete forward/backward trace for one lot or serial (P2I-33)."""

    lot: InventoryLot
    balances: builtins.list[LotBalanceRow]
    documents: builtins.list[StockDocument]
    movements: builtins.list[TraceMovementRow]


@dataclass(frozen=True)
class ReconciliationRow:
    """One product/location where lot and inventory balances disagree."""

    product_id: uuid.UUID
    sku: str
    location_id: uuid.UUID
    location_code: str
    inventory_on_hand: Decimal
    lot_on_hand: Decimal

    @property
    def difference(self) -> Decimal:
        return self.lot_on_hand - self.inventory_on_hand


@dataclass(frozen=True)
class ReconciliationReport:
    """Mismatch rows plus how many product/location pairs were checked."""

    rows: builtins.list[ReconciliationRow]
    checked: int

    @property
    def mismatches(self) -> int:
        return len(self.rows)


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


class LotService:
    """Owns the lot master; lot quantities stay with ``StockPostingService``."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    # -- Master writes ---------------------------------------------------------

    def create_lot(
        self,
        actor_login: str,
        *,
        product_id: uuid.UUID,
        lot_number: str | None = None,
        serial_number: str | None = None,
        expiry_date: date | None = None,
        supplier_id: uuid.UUID | None = None,
        received_date: date | None = None,
        status: str = "SELLABLE",
        request_id: str | None = None,
        today: date | None = None,
    ) -> InventoryLot:
        """Create a lot/serial record for a tracked product (P2I-27, P2I-30)."""

        clean_lot = _clean(lot_number)
        clean_serial = _clean(serial_number)
        product = self._session.get(Product, product_id)
        if product is None:
            raise NotFoundError("Product not found.")
        if not product.is_active:
            raise UnprocessableError(
                "Product is inactive and cannot receive lots.",
                details={"field": "product_id", "reason": "inactive_product"},
            )
        if status not in LOT_STATUSES:
            raise UnprocessableError(
                "status is not a recognised lot status.",
                details={"field": "status"},
            )
        if product.lot_tracked:
            if clean_serial is not None:
                raise UnprocessableError(
                    "A lot-tracked product takes a lot number, not a serial number.",
                    details={"field": "serial_number"},
                )
            if clean_lot is None:
                raise UnprocessableError(
                    "lot_number is required for a lot-tracked product.",
                    details={"field": "lot_number"},
                )
            if product.expiry_tracked and expiry_date is None:
                raise UnprocessableError(
                    "expiry_date is required for an expiry-tracked product (P2I-29).",
                    details={"field": "expiry_date", "reason": "expiry_required"},
                )
        elif product.serial_tracked:
            if clean_lot is not None:
                raise UnprocessableError(
                    "A serial-tracked product takes a serial number, not a lot number.",
                    details={"field": "lot_number"},
                )
            if clean_serial is None:
                raise UnprocessableError(
                    "serial_number is required for a serial-tracked product.",
                    details={"field": "serial_number"},
                )
        else:
            raise UnprocessableError(
                "Product is not lot- or serial-tracked, so it cannot have lots.",
                details={"field": "product_id", "reason": "product_not_tracked"},
            )
        if supplier_id is not None and self._session.get(Supplier, supplier_id) is None:
            raise NotFoundError("Supplier not found.")
        self._assert_unique(product_id, clean_lot, clean_serial)
        lot = InventoryLot(
            product_id=product_id,
            lot_number=clean_lot,
            serial_number=clean_serial,
            expiry_date=expiry_date,
            supplier_id=supplier_id,
            received_date=received_date or today or date.today(),
            status=status,
            created_by=actor_login,
            updated_by=actor_login,
        )
        try:
            with self._session.begin_nested():
                self._session.add(lot)
                self._session.flush()
        except IntegrityError as exc:
            raise self._duplicate_error(product_id, clean_lot, clean_serial) from exc
        self._audit.record(
            actor=actor_login,
            action="inventory.lot_created",
            entity_type="inventory_lot",
            entity_id=str(lot.id),
            after={
                "product_id": str(product_id),
                "lot_number": clean_lot,
                "serial_number": clean_serial,
                "expiry_date": expiry_date.isoformat() if expiry_date else None,
                "supplier_id": str(supplier_id) if supplier_id else None,
                "received_date": lot.received_date.isoformat(),
                "status": status,
            },
            request_id=request_id,
        )
        self._session.flush()
        return lot

    def update_status(
        self,
        actor_login: str,
        lot_id: uuid.UUID,
        *,
        status: str,
        request_id: str | None = None,
    ) -> InventoryLot:
        """Change a lot's status: hold, release, block or expire it (P2I-32)."""

        lot = self.get_lot(lot_id)
        if status not in LOT_STATUSES:
            raise UnprocessableError(
                "status is not a recognised lot status.",
                details={"field": "status"},
            )
        if lot.status == status:
            return lot
        before = lot.status
        lot.status = status
        lot.version += 1
        lot.updated_by = actor_login
        self._session.flush()
        self._audit.record(
            actor=actor_login,
            action="inventory.lot_status_changed",
            entity_type="inventory_lot",
            entity_id=str(lot.id),
            before={"status": before},
            after={"status": status},
            request_id=request_id,
        )
        return lot

    # -- Reads -------------------------------------------------------------------

    def get_lot(self, lot_id: uuid.UUID) -> InventoryLot:
        lot = self._session.get(InventoryLot, lot_id)
        if lot is None:
            raise NotFoundError("Lot not found.")
        return lot

    def get_lot_detail(self, lot_id: uuid.UUID) -> LotDetail:
        lot = self.get_lot(lot_id)
        return LotDetail(lot=lot, balances=self._balances_for_lot(lot.id))

    def get_by_serial(
        self, serial_number: str, *, product_id: uuid.UUID | None = None
    ) -> LotDetail:
        """Resolve one serialised unit by its serial number (P2I-30, P2I-33)."""

        cleaned = _clean(serial_number)
        if cleaned is None:
            raise UnprocessableError("serial must not be empty.", details={"field": "serial"})
        filters: builtins.list[Any] = [InventoryLot.serial_number == cleaned]
        if product_id is not None:
            filters.append(InventoryLot.product_id == product_id)
        matches = (
            self._session.execute(select(InventoryLot).where(*filters).order_by(InventoryLot.id))
            .scalars()
            .all()
        )
        if not matches:
            raise NotFoundError("Serial number not found.")
        if len(matches) > 1:
            raise ConflictError(
                "This serial number exists for more than one product; "
                "specify product_id to disambiguate.",
                details={
                    "field": "serial",
                    "reason": "ambiguous_serial",
                    "matches": len(matches),
                    "product_ids": [str(lot.product_id) for lot in matches],
                },
            )
        lot = matches[0]
        return LotDetail(lot=lot, balances=self._balances_for_lot(lot.id))

    def list_lots(
        self,
        *,
        product_id: uuid.UUID | None = None,
        status: str | None = None,
        offset: int,
        limit: int,
    ) -> tuple[builtins.list[InventoryLot], int]:
        filters: builtins.list[Any] = []
        if product_id is not None:
            filters.append(InventoryLot.product_id == product_id)
        if status is not None:
            normalised = status.strip().upper()
            if normalised not in LOT_STATUSES:
                raise UnprocessableError(
                    "status is not a recognised lot status.",
                    details={"field": "status"},
                )
            filters.append(InventoryLot.status == normalised)
        total = self._session.execute(
            select(func.count()).select_from(InventoryLot).where(*filters)
        ).scalar_one()
        lots = (
            self._session.execute(
                select(InventoryLot)
                .where(*filters)
                .order_by(
                    InventoryLot.received_date.desc(),
                    InventoryLot.created_at.desc(),
                    InventoryLot.id.desc(),
                )
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(lots), int(total)

    def trace_lot(self, lot_id: uuid.UUID) -> LotTrace:
        """Forward/backward trace: documents and movements for one lot (P2I-33)."""

        lot = self.get_lot(lot_id)
        # Order by document, then line, then delta: logs written in one
        # transaction share created_at (now() is transaction start), and a
        # MOVE pair must read source (negative) before destination.
        movement_rows = self._session.execute(
            select(StockLog, StockDocument.document_number, Location.code)
            .join(StockDocument, StockLog.stock_document_id == StockDocument.id)
            .outerjoin(
                StockDocumentLine,
                StockLog.stock_document_line_id == StockDocumentLine.id,
            )
            .outerjoin(Location, StockLog.location_id == Location.id)
            .where(StockLog.lot_id == lot.id)
            .order_by(
                StockDocument.created_at,
                StockDocumentLine.line_number.asc().nulls_last(),
                StockLog.quantity_delta.asc(),
                StockLog.id,
            )
        ).all()
        movements = [
            TraceMovementRow(log=log, document_number=number, location_code=code)
            for log, number, code in movement_rows
        ]
        document_ids = builtins.list(dict.fromkeys(row.log.stock_document_id for row in movements))
        documents: builtins.list[StockDocument] = []
        if document_ids:
            documents = builtins.list(
                self._session.execute(
                    select(StockDocument)
                    .where(StockDocument.id.in_(document_ids))
                    .order_by(StockDocument.created_at, StockDocument.id)
                )
                .scalars()
                .all()
            )
        return LotTrace(
            lot=lot,
            balances=self._balances_for_lot(lot.id),
            documents=documents,
            movements=movements,
        )

    def reconcile(
        self,
        *,
        product_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
    ) -> ReconciliationReport:
        """Compare lot balances to inventory balances per product/location (P2I-34).

        Only lot/serial-tracked products are checked: untracked stock has no
        lot balances by design. Missing rows on either side count as zero.
        """

        tracked = (Product.lot_tracked.is_(True)) | (Product.serial_tracked.is_(True))
        product_filters: builtins.list[Any] = [tracked]
        if product_id is not None:
            product_filters.append(Product.id == product_id)
        tracked_ids = builtins.list(
            self._session.execute(select(Product.id).where(*product_filters)).scalars().all()
        )
        if not tracked_ids:
            return ReconciliationReport(rows=[], checked=0)

        location_filters: builtins.list[Any] = []
        if warehouse_id is not None:
            location_filters.append(Location.warehouse_id == warehouse_id)

        generic: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        labels: dict[tuple[uuid.UUID, uuid.UUID], tuple[str, str]] = {}
        generic_rows = self._session.execute(
            select(
                InventoryBalance.product_id,
                InventoryBalance.location_id,
                InventoryBalance.on_hand,
                Product.sku,
                Location.code,
            )
            .join(Product, InventoryBalance.product_id == Product.id)
            .join(Location, InventoryBalance.location_id == Location.id)
            .where(InventoryBalance.product_id.in_(tracked_ids), *location_filters)
        ).all()
        for pid, lid, on_hand, sku, code in generic_rows:
            generic[(pid, lid)] = Decimal(str(on_hand))
            labels[(pid, lid)] = (str(sku), str(code))

        lot_totals: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        lot_rows = self._session.execute(
            select(
                InventoryLot.product_id,
                InventoryLotBalance.location_id,
                func.coalesce(func.sum(InventoryLotBalance.qty), ZERO),
            )
            .join(InventoryLot, InventoryLotBalance.lot_id == InventoryLot.id)
            .join(Location, InventoryLotBalance.location_id == Location.id)
            .where(InventoryLot.product_id.in_(tracked_ids), *location_filters)
            .group_by(InventoryLot.product_id, InventoryLotBalance.location_id)
        ).all()
        for pid, lid, total in lot_rows:
            lot_totals[(pid, lid)] = Decimal(str(total))

        keys = set(generic) | set(lot_totals)
        for pid, lid in keys - set(labels):
            sku = self._session.execute(select(Product.sku).where(Product.id == pid)).scalar_one()
            code = self._session.execute(
                select(Location.code).where(Location.id == lid)
            ).scalar_one()
            labels[(pid, lid)] = (str(sku), str(code))

        rows: builtins.list[ReconciliationRow] = []
        for pid, lid in sorted(keys, key=lambda key: (labels[key][0], labels[key][1])):
            inventory_on_hand = generic.get((pid, lid), ZERO)
            lot_on_hand = lot_totals.get((pid, lid), ZERO)
            if inventory_on_hand != lot_on_hand:
                sku, code = labels[(pid, lid)]
                rows.append(
                    ReconciliationRow(
                        product_id=pid,
                        sku=sku,
                        location_id=lid,
                        location_code=code,
                        inventory_on_hand=inventory_on_hand,
                        lot_on_hand=lot_on_hand,
                    )
                )
        return ReconciliationReport(rows=rows, checked=len(keys))

    # -- Internals -----------------------------------------------------------------

    def _balances_for_lot(self, lot_id: uuid.UUID) -> builtins.list[LotBalanceRow]:
        rows = self._session.execute(
            select(InventoryLotBalance, Location, Warehouse)
            .join(Location, InventoryLotBalance.location_id == Location.id)
            .join(Warehouse, Location.warehouse_id == Warehouse.id)
            .where(InventoryLotBalance.lot_id == lot_id)
            .order_by(Warehouse.code, Location.code, InventoryLotBalance.id)
        ).all()
        return [
            LotBalanceRow(
                balance_id=balance.id,
                lot_id=balance.lot_id,
                location_id=balance.location_id,
                location_code=location.code,
                warehouse_id=warehouse.id,
                warehouse_code=warehouse.code,
                qty=balance.qty,
            )
            for balance, location, warehouse in rows
        ]

    def _assert_unique(
        self, product_id: uuid.UUID, lot_number: str | None, serial_number: str | None
    ) -> None:
        filters: builtins.list[Any] = [InventoryLot.product_id == product_id]
        if lot_number is not None:
            filters.append(InventoryLot.lot_number == lot_number)
        if serial_number is not None:
            filters.append(InventoryLot.serial_number == serial_number)
        if len(filters) < 2:
            return
        existing = self._session.execute(
            select(InventoryLot.id).where(*filters)
        ).scalar_one_or_none()
        if existing is not None:
            raise self._duplicate_error(product_id, lot_number, serial_number)

    def _duplicate_error(
        self, product_id: uuid.UUID, lot_number: str | None, serial_number: str | None
    ) -> ConflictError:
        del product_id
        if serial_number is not None:
            return ConflictError(
                "This serial number already exists for the product; "
                "serial numbers cannot be reused (P2I-30).",
                details={"field": "serial_number", "reason": "serial_exists"},
            )
        return ConflictError(
            "This lot number already exists for the product (P2I-27).",
            details={"field": "lot_number", "reason": "lot_exists"},
        )


__all__ = [
    "LotBalanceRow",
    "LotDetail",
    "LotService",
    "LotTrace",
    "ReconciliationReport",
    "ReconciliationRow",
    "TraceMovementRow",
]
