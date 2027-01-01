"""Planned purchase order use cases (feature 19).

Create/update in DRAFT, submit for approval through the feature-03
approval machinery, decide through the same machinery, and cancel before
release. Chunk B adds suggestion conversion (grouped DRAFT planned POs)
and transactional release onto a real purchase order at status 20.

Approval sequencing mirrors the identity admin routes: ``ApprovalService``
commits internally on ``request``/``decide``, so this service re-locks and
re-reads the planned PO afterwards and records its own audit/outbox rows
in the caller's (second) transaction, which the route then commits.
``sync_approval_state`` is the lazy reconciliation: it only ever moves a
DRAFT header (to APPROVED, or records a rejection), never ORDERED or
CANCELLED rows, and ``synced_approval_id`` makes it idempotent.
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.identity.approvals import ApprovalPolicyService, ApprovalService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import Approval, AppUser
from app.domains.partners.models import Supplier
from app.domains.planning.models import (
    PLANNED_PO_STATUSES,
    PlannedPurchaseOrder,
    PlannedPurchaseOrderLine,
    ReorderSuggestion,
)
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.money import as_decimal, to_money
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QUANTITY_SCALE, QuantityError, validate_quantity_precision
from app.domains.purchasing.orders.models import PurchaseOrder
from app.domains.purchasing.orders.services import UNSET as _PO_UNSET
from app.domains.purchasing.orders.services import LineInput as PoLineInput
from app.domains.purchasing.orders.services import PurchaseOrderService
from app.domains.purchasing.pricing import (
    PurchasePrice,
    PurchasePricingService,
    settle_price,
)
from app.domains.purchasing.supplier_lines import SupplierLineService
from app.domains.warehouse.models import Warehouse

PLANNED_PO_DOCUMENT_TYPE = "PLANNED_PURCHASE_ORDER"
register_document_prefix(PLANNED_PO_DOCUMENT_TYPE, "PPO")

_ACTIVE_STATUSES = ("DRAFT", "APPROVED")


class _Unset:
    """Sentinel distinguishing an omitted PATCH field from an explicit null."""

    def __repr__(self) -> str:
        return "UNSET"


UNSET = _Unset()


@dataclass(frozen=True)
class PlannedPoLineInput:
    """One requested planned PO line; a blank estimate is filled with the price found."""

    product_id: uuid.UUID
    quantity: Decimal
    required_date: date | None = None
    estimated_unit_cost: Decimal | None = None
    notes: str | None = None
    source_suggestion_id: uuid.UUID | None = None
    find_price: bool = False
    # The saved line this one replaces, so that it can keep its price.
    line_id: uuid.UUID | None = None


@dataclass(frozen=True)
class ConvertedPlannedPo:
    """One planned PO created by suggestion conversion, with its sources."""

    id: uuid.UUID
    document_number: str
    supplier_id: uuid.UUID
    warehouse_id: uuid.UUID
    line_count: int
    suggestion_ids: builtins.list[uuid.UUID]


@dataclass(frozen=True)
class _PreparedLine:
    product_id: uuid.UUID
    quantity: Decimal
    required_date: date | None
    estimated_unit_cost: Decimal | None
    notes: str | None
    source_suggestion_id: uuid.UUID | None
    price_source: str | None

    def as_tuple(self) -> tuple[object, ...]:
        return (
            self.product_id,
            self.quantity,
            self.required_date,
            self.estimated_unit_cost,
            self.notes,
            self.source_suggestion_id,
            self.price_source,
        )


def _actor_login(session: Session, actor: ActorContext | str) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    return login, (user.id if user is not None else None)


def _clean_notes(value: object, *, field: str = "notes") -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise UnprocessableError(f"{field} must be a string.", details={"field": field})
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > 500:
        raise UnprocessableError(
            f"{field} must be at most 500 characters.", details={"field": field}
        )
    return cleaned


def _planned_snapshot(row: PlannedPurchaseOrder) -> dict[str, object]:
    return {
        "document_number": row.document_number,
        "status": row.status,
        "supplier_id": row.supplier_id,
        "warehouse_id": row.warehouse_id,
        "notes": row.notes,
        "requested_date": row.requested_date,
        "approval_id": row.approval_id,
        "synced_approval_id": row.synced_approval_id,
        "released_po_id": row.released_po_id,
        "version": row.version,
        "lines": [
            {
                "line_number": line.line_number,
                "product_id": line.product_id,
                "quantity": line.quantity,
                "required_date": line.required_date,
                "estimated_unit_cost": line.estimated_unit_cost,
                "price_source": line.price_source,
                "source_suggestion_id": line.source_suggestion_id,
            }
            for line in row.lines
        ],
    }


class DbPlannedPoSuppressor:
    """Real suppressor: True when a DRAFT/APPROVED planned PO covers the pair.

    Supplier is ignored by design (the port signature carries it for
    symmetry with feature 18): header warehouse + line product decide.
    """

    def __init__(self, session: Session) -> None:
        self._session = session

    def __call__(
        self,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        supplier_id: uuid.UUID | None = None,
    ) -> bool:
        _ = supplier_id
        found = self._session.execute(
            select(PlannedPurchaseOrder.id)
            .join(
                PlannedPurchaseOrderLine,
                PlannedPurchaseOrderLine.planned_purchase_order_id == PlannedPurchaseOrder.id,
            )
            .where(
                PlannedPurchaseOrder.status.in_(_ACTIVE_STATUSES),
                PlannedPurchaseOrder.warehouse_id == warehouse_id,
                PlannedPurchaseOrderLine.product_id == product_id,
            )
            .limit(1)
        ).first()
        return found is not None


class PlannedPoService:
    """Planned PO lifecycle short of release (feature 19, chunk A)."""

    def __init__(self, session: Session, settings: Settings | None = None) -> None:
        self._session = session
        self._settings = settings or get_settings()
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- lookups -----------------------------------------------------------

    def get(self, planned_po_id: uuid.UUID) -> PlannedPurchaseOrder:
        row = self._session.get(PlannedPurchaseOrder, planned_po_id)
        if row is None:
            raise NotFoundError("Planned purchase order not found.")
        return row

    def _get_locked(self, planned_po_id: uuid.UUID) -> PlannedPurchaseOrder:
        row = self._session.execute(
            select(PlannedPurchaseOrder)
            .where(PlannedPurchaseOrder.id == planned_po_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if row is None:
            raise NotFoundError("Planned purchase order not found.")
        return row

    def _pending_approval(self, planned_po_id: uuid.UUID) -> Approval | None:
        return self._session.execute(
            select(Approval).where(
                Approval.document_type == PLANNED_PO_DOCUMENT_TYPE,
                Approval.document_id == str(planned_po_id),
                Approval.status == "PENDING",
            )
        ).scalar_one_or_none()

    def _latest_approval(self, planned_po_id: uuid.UUID) -> Approval | None:
        return self._session.execute(
            select(Approval)
            .where(
                Approval.document_type == PLANNED_PO_DOCUMENT_TYPE,
                Approval.document_id == str(planned_po_id),
            )
            .order_by(Approval.requested_at.desc(), Approval.id.desc())
            .limit(1)
        ).scalar_one_or_none()

    def get_and_sync(
        self, planned_po_id: uuid.UUID, *, actor_for_audit: str | None = None
    ) -> tuple[PlannedPurchaseOrder, bool]:
        row = self.get(planned_po_id)
        changed = self.sync_approval_state(row, actor_for_audit=actor_for_audit)
        return row, changed

    def list(
        self,
        *,
        offset: int,
        limit: int,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        status: str | None = None,
    ) -> tuple[builtins.list[PlannedPurchaseOrder], int]:
        rows, total, _changed = self.list_and_sync(
            offset=offset,
            limit=limit,
            supplier_id=supplier_id,
            warehouse_id=warehouse_id,
            status=status,
        )
        return rows, total

    def list_and_sync(
        self,
        *,
        offset: int,
        limit: int,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        status: str | None = None,
    ) -> tuple[builtins.list[PlannedPurchaseOrder], int, bool]:
        filters: list[object] = []
        if supplier_id is not None:
            filters.append(PlannedPurchaseOrder.supplier_id == supplier_id)
        if warehouse_id is not None:
            filters.append(PlannedPurchaseOrder.warehouse_id == warehouse_id)
        if status is not None:
            cleaned = status.strip().upper()
            if cleaned not in PLANNED_PO_STATUSES:
                raise UnprocessableError(
                    "status must be DRAFT, APPROVED, ORDERED or CANCELLED.",
                    details={"field": "status"},
                )
            filters.append(PlannedPurchaseOrder.status == cleaned)

        def _fetch() -> tuple[builtins.list[PlannedPurchaseOrder], int]:
            total = self._session.execute(
                select(func.count()).select_from(PlannedPurchaseOrder).where(*filters)  # type: ignore[arg-type]
            ).scalar_one()
            rows = (
                self._session.execute(
                    select(PlannedPurchaseOrder)
                    .where(*filters)  # type: ignore[arg-type]
                    .order_by(
                        PlannedPurchaseOrder.document_number,
                        PlannedPurchaseOrder.id,
                    )
                    .offset(offset)
                    .limit(limit)
                )
                .scalars()
                .all()
            )
            return list(rows), int(total)

        rows, total = _fetch()
        changed = False
        for row in rows:
            changed = self.sync_approval_state(row) or changed
        if changed:
            rows, total = _fetch()
        return rows, total, changed

    # -- approval sync -----------------------------------------------------

    def _approval_for_sync(self, planned: PlannedPurchaseOrder) -> Approval | None:
        """Resolve the approval to sync from, freshly read in this session."""

        approval: Approval | None = None
        if planned.approval_id is not None:
            approval = self._session.execute(
                select(Approval)
                .where(Approval.id == planned.approval_id)
                .execution_options(populate_existing=True)
            ).scalar_one_or_none()
        if approval is None:
            approval = self._session.execute(
                select(Approval)
                .where(
                    Approval.document_type == PLANNED_PO_DOCUMENT_TYPE,
                    Approval.document_id == str(planned.id),
                )
                .order_by(Approval.requested_at.desc(), Approval.id.desc())
                .limit(1)
                .execution_options(populate_existing=True)
            ).scalar_one_or_none()
        return approval

    def _link_approval(self, planned: PlannedPurchaseOrder, approval: Approval) -> bool:
        """Point the header at its approval; changed only when unlinked."""

        if planned.approval_id is not None:
            return False
        planned.approval_id = approval.id
        self._session.flush()
        return True

    def sync_approval_state(
        self,
        planned: PlannedPurchaseOrder,
        *,
        actor_for_audit: str | None = None,
        request_id: str | None = None,
    ) -> bool:
        """Reflect a decided approval onto a DRAFT header. Idempotent.

        Only DRAFT headers are touched — ORDERED and CANCELLED rows are
        never resurrected. The approval is found via the header pointer,
        or, when the pointer is null (crash window between the approval
        commit and the linking transaction), by document type/id lookup.
        Returns whether anything changed (routes commit only then on GET).

        Concurrency (issue 152): parallel list/get requests all passed the
        unsynced check and collided on the outbox deduplication key. A
        decided, unsynced approval therefore locks the header row with
        ``_get_locked`` — the stock-count sync pattern — and re-checks
        after the lock, so exactly one caller syncs and the rest see the
        synced pointer. Callers already holding the row lock re-acquire
        the same row in the same transaction, which PostgreSQL allows.
        """

        if planned.status != "DRAFT":
            return False
        approval = self._approval_for_sync(planned)
        if approval is None:
            return False
        if approval.status == "PENDING" or planned.synced_approval_id == approval.id:
            return self._link_approval(planned, approval)
        row = self._get_locked(planned.id)
        approval = self._approval_for_sync(row)
        if approval is None or row.status != "DRAFT":
            return False
        if approval.status == "PENDING" or row.synced_approval_id == approval.id:
            return self._link_approval(row, approval)
        if row.approval_id is None:
            row.approval_id = approval.id
        actor = approval.decided_by or actor_for_audit or "system"
        before = _planned_snapshot(row)
        row.synced_approval_id = approval.id
        if approval.status == "APPROVED":
            row.status = "APPROVED"
            action = "planning.planned_po_approved"
            event_type = "PlannedPurchaseOrderApproved"
        else:  # REJECTED: stay DRAFT, decision recorded once per approval.
            action = "planning.planned_po_rejected"
            event_type = "PlannedPurchaseOrderRejected"
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action=action,
            entity_type="planned_purchase_order",
            entity_id=str(row.id),
            before=before,
            after=_planned_snapshot(row),
            source_document_type=PLANNED_PO_DOCUMENT_TYPE,
            source_document_id=str(row.id),
            reason=approval.decision_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type=event_type,
            aggregate_type="planned_purchase_order",
            aggregate_id=str(row.id),
            payload={
                "document_number": row.document_number,
                "status": row.status,
                "approval_id": str(approval.id),
                "decided_by": actor,
            },
            deduplication_key=f"planned-po-{approval.status.lower()}:{row.id}:{approval.id}",
        )
        self._session.flush()
        return True

    # -- validation helpers --------------------------------------------------

    def _require_supplier(self, supplier_id: uuid.UUID) -> Supplier:
        supplier = self._session.get(Supplier, supplier_id)
        if supplier is None:
            raise UnprocessableError("Supplier does not exist.", details={"field": "supplier_id"})
        if not supplier.is_active:
            raise UnprocessableError("Supplier is not active.", details={"field": "supplier_id"})
        return supplier

    def _require_warehouse(self, warehouse_id: uuid.UUID) -> Warehouse:
        warehouse = self._session.get(Warehouse, warehouse_id)
        if warehouse is None:
            raise UnprocessableError("Warehouse does not exist.", details={"field": "warehouse_id"})
        if not warehouse.is_active:
            raise UnprocessableError("Warehouse is not active.", details={"field": "warehouse_id"})
        return warehouse

    def _resolve_lead_days(
        self,
        *,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        supplier_id: uuid.UUID,
        suggestion_lead_time_days: int | None = None,
    ) -> int | None:
        """Lead-time chain shared by conversion and release (feature 19).

        Suggestion snapshot → supplier item → the warehouse's own setting for
        the product → the supplier's general one → None when no source has one.
        """

        if suggestion_lead_time_days is not None:
            return suggestion_lead_time_days
        found = SupplierLineService(self._session).find(
            supplier_id=supplier_id, warehouse_id=warehouse_id, product_ids=[product_id]
        )
        return found[product_id].lead_time_days

    def _line_prices(
        self,
        lines: Sequence[PlannedPoLineInput],
        *,
        supplier_id: uuid.UUID,
        held: Sequence[PlannedPurchaseOrderLine],
        same_supplier: bool,
    ) -> builtins.list[PurchasePrice | None]:
        """Settle each line's estimate the way purchase orders do (SIT-03).

        A line that names no saved line is matched by product, in order, unless
        other lines are named: then it is new.
        """

        by_id = {old.id: old for old in held}
        any_named = any(line.line_id is not None for line in lines)
        waiting: dict[uuid.UUID, builtins.list[PlannedPurchaseOrderLine]] = {}
        for old in held:
            waiting.setdefault(old.product_id, []).append(old)
        settled: builtins.list[PurchasePrice | None] = []
        for line in lines:
            same_product = waiting.get(line.product_id)
            match: PlannedPurchaseOrderLine | None = None
            if line.line_id is not None:
                match = by_id.get(line.line_id)
            elif same_product and not any_named:
                match = same_product.pop(0)
            settled.append(
                settle_price(
                    sent=line.estimated_unit_cost,
                    find_again=line.find_price,
                    held=PurchasePrice(match.estimated_unit_cost, match.price_source)
                    if match is not None and match.estimated_unit_cost is not None
                    else None,
                    same_basis=same_supplier
                    and match is not None
                    and match.product_id == line.product_id,
                )
            )
        found = PurchasePricingService(self._session).resolve(
            supplier_id=supplier_id,
            product_ids=[
                line.product_id for line, price in zip(lines, settled, strict=True) if price is None
            ],
        )
        return [
            price or found.get(line.product_id) for line, price in zip(lines, settled, strict=True)
        ]

    def _prepare_lines(
        self,
        lines: Sequence[PlannedPoLineInput],
        *,
        supplier_id: uuid.UUID,
        held: Sequence[PlannedPurchaseOrderLine] = (),
        same_supplier: bool = True,
    ) -> builtins.list[_PreparedLine]:
        if not lines:
            raise UnprocessableError(
                "A planned purchase order needs at least one line.",
                details={"field": "lines"},
            )
        prices = self._line_prices(
            lines, supplier_id=supplier_id, held=held, same_supplier=same_supplier
        )
        prepared: builtins.list[_PreparedLine] = []
        for index, (line, price) in enumerate(zip(lines, prices, strict=True), start=1):
            product = self._session.get(Product, line.product_id)
            if product is None:
                raise UnprocessableError(
                    f"Line {index}: product does not exist.",
                    details={"field": "lines", "line": index},
                )
            if not product.is_active:
                raise UnprocessableError(
                    f"Line {index}: product is not active.",
                    details={"field": "lines", "line": index},
                )
            uom = self._session.get(Uom, product.uom_id)
            precision = uom.precision if uom is not None else QUANTITY_SCALE
            if isinstance(line.quantity, (bool, float)):
                raise UnprocessableError(
                    f"Line {index}: quantity must be a decimal number.",
                    details={"field": "lines", "line": index},
                )
            try:
                quantity = validate_quantity_precision(
                    line.quantity, precision, allow_zero=False, allow_negative=False
                )
            except QuantityError as exc:
                raise UnprocessableError(
                    f"Line {index}: quantity: {exc}",
                    details={"field": "lines", "line": index},
                ) from exc
            estimate: Decimal | None = None
            if price is not None:
                try:
                    raw_estimate = as_decimal(price.unit_cost)
                except ValueError as exc:
                    raise UnprocessableError(
                        f"Line {index}: estimated_unit_cost: {exc}",
                        details={"field": "lines", "line": index},
                    ) from exc
                if raw_estimate < 0:
                    raise UnprocessableError(
                        f"Line {index}: estimated_unit_cost must not be negative.",
                        details={"field": "lines", "line": index},
                    )
                estimate = to_money(raw_estimate)
            if line.source_suggestion_id is not None and (
                self._session.get(ReorderSuggestion, line.source_suggestion_id) is None
            ):
                raise UnprocessableError(
                    f"Line {index}: source suggestion does not exist.",
                    details={"field": "lines", "line": index},
                )
            prepared.append(
                _PreparedLine(
                    product_id=line.product_id,
                    quantity=quantity,
                    required_date=line.required_date,
                    estimated_unit_cost=estimate,
                    notes=_clean_notes(line.notes),
                    source_suggestion_id=line.source_suggestion_id,
                    price_source=price.source if price is not None else None,
                )
            )
        return prepared

    # -- create / update -----------------------------------------------------

    def create(
        self,
        actor: ActorContext | str,
        *,
        supplier_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        lines: Sequence[PlannedPoLineInput],
        notes: str | None = None,
        requested_date: date | None = None,
        request_id: str | None = None,
    ) -> PlannedPurchaseOrder:
        login, user_id = _actor_login(self._session, actor)
        if user_id is None or self._session.get(AppUser, user_id) is None:
            raise UnprocessableError(
                "The creator must be a real application user; a planned purchase "
                "order cannot be created for an unknown login.",
                details={"field": "created_by_user_id"},
            )
        self._require_supplier(supplier_id)
        self._require_warehouse(warehouse_id)
        prepared = self._prepare_lines(lines, supplier_id=supplier_id)
        cleaned_notes = _clean_notes(notes)
        number = DocumentNumberService(self._session).next_number(
            PLANNED_PO_DOCUMENT_TYPE, date.today()
        )
        row = PlannedPurchaseOrder(
            document_number=number,
            status="DRAFT",
            version=1,
            currency_code="GBP",
            supplier_id=supplier_id,
            warehouse_id=warehouse_id,
            notes=cleaned_notes,
            requested_date=requested_date,
            created_by_user_id=user_id,
            created_by=login,
            updated_by=login,
        )
        self._session.add(row)
        self._session.flush()
        for index, line in enumerate(prepared, start=1):
            self._session.add(
                PlannedPurchaseOrderLine(
                    planned_purchase_order_id=row.id,
                    line_number=index,
                    product_id=line.product_id,
                    quantity=line.quantity,
                    required_date=line.required_date,
                    estimated_unit_cost=line.estimated_unit_cost,
                    price_source=line.price_source,
                    notes=line.notes,
                    source_suggestion_id=line.source_suggestion_id,
                )
            )
        self._session.flush()
        self._audit.record(
            actor=login,
            action="planning.planned_po_created",
            entity_type="planned_purchase_order",
            entity_id=str(row.id),
            after=_planned_snapshot(row),
            source_document_type=PLANNED_PO_DOCUMENT_TYPE,
            source_document_id=str(row.id),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def update(
        self,
        actor: ActorContext | str,
        planned_po_id: uuid.UUID,
        *,
        supplier_id: uuid.UUID | _Unset | None = UNSET,
        warehouse_id: uuid.UUID | _Unset | None = UNSET,
        notes: str | _Unset | None = UNSET,
        requested_date: date | _Unset | None = UNSET,
        lines: Sequence[PlannedPoLineInput] | _Unset = UNSET,
        request_id: str | None = None,
    ) -> PlannedPurchaseOrder:
        login, _user_id = _actor_login(self._session, actor)
        row = self._get_locked(planned_po_id)
        self.sync_approval_state(row, actor_for_audit=login, request_id=request_id)
        if row.status != "DRAFT":
            raise ConflictError(
                f"A planned purchase order at status {row.status} cannot be edited."
            )
        if self._pending_approval(row.id) is not None:
            raise ConflictError(
                "A planned purchase order with a pending approval cannot be edited."
            )
        new_supplier_id = row.supplier_id
        if not isinstance(supplier_id, _Unset):
            if supplier_id is None:
                raise UnprocessableError(
                    "supplier_id must not be null.", details={"field": "supplier_id"}
                )
            self._require_supplier(supplier_id)
            new_supplier_id = supplier_id
        new_warehouse_id = row.warehouse_id
        if not isinstance(warehouse_id, _Unset):
            if warehouse_id is None:
                raise UnprocessableError(
                    "warehouse_id must not be null.", details={"field": "warehouse_id"}
                )
            self._require_warehouse(warehouse_id)
            new_warehouse_id = warehouse_id
        new_notes = row.notes if isinstance(notes, _Unset) else _clean_notes(notes)
        new_requested_date = (
            row.requested_date if isinstance(requested_date, _Unset) else requested_date
        )
        prepared: builtins.list[_PreparedLine] | None = None
        lines_changed = False
        same_supplier = new_supplier_id == row.supplier_id
        if isinstance(lines, _Unset) and not same_supplier:
            # Only the supplier changed: keep the lines, but find their prices again.
            lines = [
                PlannedPoLineInput(
                    product_id=line.product_id,
                    quantity=line.quantity,
                    required_date=line.required_date,
                    notes=line.notes,
                    source_suggestion_id=line.source_suggestion_id,
                    line_id=line.id,
                )
                for line in row.lines
            ]
        if not isinstance(lines, _Unset):
            prepared = self._prepare_lines(
                lines,
                supplier_id=new_supplier_id,
                held=row.lines,
                same_supplier=same_supplier,
            )
            current = [
                (
                    line.product_id,
                    line.quantity,
                    line.required_date,
                    line.estimated_unit_cost,
                    line.notes,
                    line.source_suggestion_id,
                    line.price_source,
                )
                for line in row.lines
            ]
            lines_changed = current != [item.as_tuple() for item in prepared]
        changed = (
            new_supplier_id != row.supplier_id
            or new_warehouse_id != row.warehouse_id
            or new_notes != row.notes
            or new_requested_date != row.requested_date
            or lines_changed
        )
        if not changed:
            return row
        before = _planned_snapshot(row)
        row.supplier_id = new_supplier_id
        row.warehouse_id = new_warehouse_id
        row.notes = new_notes
        row.requested_date = new_requested_date
        if prepared is not None and lines_changed:
            # clear() (delete-orphan) both deletes the rows and empties the
            # loaded collection; session.delete() alone leaves stale objects.
            row.lines.clear()
            self._session.flush()
            # Append through the relationship (not the FK scalar) so the
            # already-loaded collection reflects the wholesale replacement.
            for index, line in enumerate(prepared, start=1):
                row.lines.append(
                    PlannedPurchaseOrderLine(
                        line_number=index,
                        product_id=line.product_id,
                        quantity=line.quantity,
                        required_date=line.required_date,
                        estimated_unit_cost=line.estimated_unit_cost,
                        price_source=line.price_source,
                        notes=line.notes,
                        source_suggestion_id=line.source_suggestion_id,
                    )
                )
            self._session.flush()
        row.version += 1
        row.updated_by = login
        self._audit.record(
            actor=login,
            action="planning.planned_po_updated",
            entity_type="planned_purchase_order",
            entity_id=str(row.id),
            before=before,
            after=_planned_snapshot(row),
            source_document_type=PLANNED_PO_DOCUMENT_TYPE,
            source_document_id=str(row.id),
            request_id=request_id,
        )
        self._session.flush()
        return row

    # -- submit / decide / cancel ----------------------------------------------

    def _planned_value(self, row: PlannedPurchaseOrder) -> Decimal:
        total = Decimal("0")
        for line in row.lines:
            total += line.quantity * (line.estimated_unit_cost or Decimal("0"))
        return to_money(total)

    def _adopt_pending(
        self,
        row: PlannedPurchaseOrder,
        pending: Approval,
        *,
        actor: ActorContext,
        request_id: str | None,
        creator_fallback: bool = False,
    ) -> PlannedPurchaseOrder:
        before = _planned_snapshot(row)
        row.approval_id = pending.id
        row.synced_approval_id = None
        row.updated_by = actor.login
        row.version += 1
        after = _planned_snapshot(row)
        after["creator_fallback"] = creator_fallback
        self._audit.record(
            actor=actor.login,
            action="planning.planned_po_submitted",
            entity_type="planned_purchase_order",
            entity_id=str(row.id),
            before=before,
            after=after,
            source_document_type=PLANNED_PO_DOCUMENT_TYPE,
            source_document_id=str(row.id),
            reason=pending.reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PlannedPurchaseOrderSubmitted",
            aggregate_type="planned_purchase_order",
            aggregate_id=str(row.id),
            payload={
                "document_number": row.document_number,
                "status": row.status,
                "approval_id": str(pending.id),
                "submitted_by": actor.login,
            },
            deduplication_key=f"planned-po-submitted:{row.id}:{pending.id}",
        )
        self._session.flush()
        return row

    def submit(
        self,
        actor: ActorContext,
        planned_po_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> PlannedPurchaseOrder:
        if not isinstance(actor, ActorContext):
            raise UnprocessableError(
                "Submitting a planned purchase order requires an authenticated actor.",
                details={"field": "actor"},
            )
        cleaned_reason = (reason or "").strip()
        if len(cleaned_reason) < 3:
            raise UnprocessableError(
                "A reason of at least 3 characters is required to submit for approval.",
                details={"field": "reason"},
            )
        row = self._get_locked(planned_po_id)
        self.sync_approval_state(row, actor_for_audit=actor.login, request_id=request_id)
        if row.status != "DRAFT":
            raise ConflictError(
                f"A planned purchase order at status {row.status} cannot be submitted."
            )
        pending = self._pending_approval(row.id)
        if pending is not None:
            if row.approval_id == pending.id:
                return row
            return self._adopt_pending(row, pending, actor=actor, request_id=request_id)
        value = self._planned_value(row)
        required, threshold = ApprovalPolicyService(self._session).requires_approval(
            PLANNED_PO_DOCUMENT_TYPE, value
        )
        if not required:
            before = _planned_snapshot(row)
            row.status = "APPROVED"
            row.version += 1
            row.updated_by = actor.login
            after = _planned_snapshot(row)
            after["value"] = str(value)
            after["threshold"] = str(threshold) if threshold is not None else None
            self._audit.record(
                actor=actor.login,
                action="planning.planned_po_auto_approved",
                entity_type="planned_purchase_order",
                entity_id=str(row.id),
                before=before,
                after=after,
                source_document_type=PLANNED_PO_DOCUMENT_TYPE,
                source_document_id=str(row.id),
                reason=cleaned_reason,
                request_id=request_id,
            )
            self._outbox.add(
                event_type="PlannedPurchaseOrderAutoApproved",
                aggregate_type="planned_purchase_order",
                aggregate_id=str(row.id),
                payload={
                    "document_number": row.document_number,
                    "status": row.status,
                    "value": str(value),
                    "submitted_by": actor.login,
                },
                deduplication_key=f"planned-po-auto-approved:{row.id}",
            )
            self._session.flush()
            return row
        creator_id = row.created_by_user_id
        creator_fallback = creator_id is None or (self._session.get(AppUser, creator_id) is None)
        if creator_fallback:
            creator_id = actor.user_id
        assert creator_id is not None
        try:
            approval = ApprovalService(self._session, self._settings).request(
                actor=actor,
                document_type=PLANNED_PO_DOCUMENT_TYPE,
                document_id=str(row.id),
                document_created_by_user_id=creator_id,
                value=value,
                reason=cleaned_reason,
                request_id=request_id,
            )
        except ConflictError:
            self._session.rollback()
            row = self._get_locked(planned_po_id)
            pending = self._pending_approval(row.id)
            if pending is None:
                raise
            if row.approval_id == pending.id:
                return row
            return self._adopt_pending(
                row, pending, actor=actor, request_id=request_id, creator_fallback=creator_fallback
            )
        # request() committed: re-lock/re-read before linking in tx2.
        row = self._get_locked(planned_po_id)
        before = _planned_snapshot(row)
        row.approval_id = approval.id
        row.synced_approval_id = None
        row.updated_by = actor.login
        row.version += 1
        after = _planned_snapshot(row)
        after["value"] = str(value)
        after["creator_fallback"] = creator_fallback
        self._audit.record(
            actor=actor.login,
            action="planning.planned_po_submitted",
            entity_type="planned_purchase_order",
            entity_id=str(row.id),
            before=before,
            after=after,
            source_document_type=PLANNED_PO_DOCUMENT_TYPE,
            source_document_id=str(row.id),
            reason=cleaned_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PlannedPurchaseOrderSubmitted",
            aggregate_type="planned_purchase_order",
            aggregate_id=str(row.id),
            payload={
                "document_number": row.document_number,
                "status": row.status,
                "approval_id": str(approval.id),
                "value": str(value),
                "submitted_by": actor.login,
            },
            deduplication_key=f"planned-po-submitted:{row.id}:{approval.id}",
        )
        self._session.flush()
        return row

    def decide(
        self,
        actor: ActorContext,
        planned_po_id: uuid.UUID,
        *,
        decision: str,
        reason: str,
        request_id: str | None = None,
    ) -> PlannedPurchaseOrder:
        if not isinstance(actor, ActorContext):
            raise UnprocessableError(
                "Deciding a planned purchase order requires an authenticated actor.",
                details={"field": "actor"},
            )
        cleaned_reason = (reason or "").strip()
        if len(cleaned_reason) < 3:
            raise UnprocessableError(
                "A reason of at least 3 characters is required for a decision.",
                details={"field": "reason"},
            )
        cleaned_decision = (decision or "").strip().upper()
        if cleaned_decision not in {"APPROVED", "REJECTED"}:
            raise UnprocessableError("Decision must be APPROVED or REJECTED.")
        row = self._get_locked(planned_po_id)
        self.sync_approval_state(row, actor_for_audit=actor.login, request_id=request_id)
        if row.status == "APPROVED":
            return row
        if row.status != "DRAFT":
            raise ConflictError(
                f"A planned purchase order at status {row.status} cannot be decided."
            )
        pending: Approval | None = None
        if row.approval_id is not None:
            linked = self._session.get(Approval, row.approval_id)
            if linked is not None and linked.status == "PENDING":
                pending = linked
        if pending is None:
            pending = self._pending_approval(row.id)
        if pending is None:
            latest = self._latest_approval(row.id)
            if latest is not None and latest.status == cleaned_decision:
                return row
            if latest is not None:
                raise ConflictError("This approval has already been decided.")
            raise ConflictError("There is no pending approval for this planned purchase order.")
        service = ApprovalService(self._session, self._settings)
        service.ensure_document_scope(actor, PLANNED_PO_DOCUMENT_TYPE)
        service.decide(
            actor=actor,
            approval_id=pending.id,
            decision=cleaned_decision,
            reason=cleaned_reason,
            request_id=request_id,
        )
        # decide() committed: re-lock, then sync the outcome onto the header.
        row = self._get_locked(planned_po_id)
        self.sync_approval_state(row, actor_for_audit=actor.login, request_id=request_id)
        return row

    def cancel(
        self,
        actor: ActorContext | str,
        planned_po_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> PlannedPurchaseOrder:
        login, _user_id = _actor_login(self._session, actor)
        cleaned_reason = (reason or "").strip()
        if not cleaned_reason:
            raise UnprocessableError(
                "A reason is required to cancel a planned purchase order.",
                details={"field": "reason"},
            )
        if len(cleaned_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        row = self._get_locked(planned_po_id)
        self.sync_approval_state(row, actor_for_audit=login, request_id=request_id)
        if self._pending_approval(row.id) is not None:
            raise ConflictError(
                "A planned purchase order with a pending approval cannot be cancelled."
            )
        if row.status not in ("DRAFT", "APPROVED"):
            raise ConflictError(
                f"A planned purchase order at status {row.status} cannot be cancelled."
            )
        before = _planned_snapshot(row)
        row.status = "CANCELLED"
        row.cancel_reason = cleaned_reason
        row.cancelled_at = datetime.now(UTC)
        row.cancelled_by = login
        row.version += 1
        row.updated_by = login
        self._audit.record(
            actor=login,
            action="planning.planned_po_cancelled",
            entity_type="planned_purchase_order",
            entity_id=str(row.id),
            before=before,
            after=_planned_snapshot(row),
            source_document_type=PLANNED_PO_DOCUMENT_TYPE,
            source_document_id=str(row.id),
            reason=cleaned_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PlannedPurchaseOrderCancelled",
            aggregate_type="planned_purchase_order",
            aggregate_id=str(row.id),
            payload={
                "document_number": row.document_number,
                "status": row.status,
                "cancelled_by": login,
            },
            deduplication_key=f"planned-po-cancelled:{row.id}",
        )
        self._session.flush()
        return row

    # -- convert suggestions (chunk B) -------------------------------------------

    def convert_suggestions(
        self,
        actor: ActorContext | str,
        suggestion_ids: Sequence[uuid.UUID],
        *,
        request_id: str | None = None,
        today: date | None = None,
    ) -> builtins.list[ConvertedPlannedPo]:
        """Convert selected suggestions into grouped DRAFT planned POs.

        Every selected suggestion is locked FOR UPDATE (deterministic id
        order) and re-validated: any ineligible id rejects the whole batch
        with 422 and creates nothing. Eligible suggestions group by
        (supplier_id, warehouse_id), one DRAFT planned PO per group.
        Cancelling a converted DRAFT later leaves suggestions CONVERTED.
        """

        login, _user_id = _actor_login(self._session, actor)
        effective_today = today or date.today()
        requested = sorted(set(suggestion_ids))
        rows = (
            self._session.execute(
                select(ReorderSuggestion)
                .where(ReorderSuggestion.id.in_(requested))
                .order_by(ReorderSuggestion.id)
                .with_for_update()
            )
            .scalars()
            .all()
        )
        by_id = {row.id: row for row in rows}
        ineligible: builtins.list[dict[str, object]] = []
        for suggestion_id in requested:
            row = by_id.get(suggestion_id)
            reason: str | None = None
            if row is None:
                reason = "not_found"
            elif row.status not in ("OPEN", "REVIEWED"):
                reason = f"status_{row.status.lower()}"
            elif row.supplier_id is None:
                reason = "no_supplier"
            elif row.recommended_qty is None:
                reason = "missing_recommended_qty"
            elif row.recommended_qty <= 0:
                reason = "non_positive_recommended_qty"
            if reason is not None:
                ineligible.append({"suggestion_id": str(suggestion_id), "reason": reason})
        if ineligible:
            raise UnprocessableError(
                "One or more suggestions cannot be converted; no planned purchase "
                "orders were created.",
                details={
                    "field": "suggestion_ids",
                    "ineligible_suggestion_ids": [item["suggestion_id"] for item in ineligible],
                    "ineligible": ineligible,
                },
            )
        groups: dict[tuple[uuid.UUID, uuid.UUID], builtins.list[ReorderSuggestion]] = {}
        for row in rows:
            assert row.supplier_id is not None
            groups.setdefault((row.supplier_id, row.warehouse_id), []).append(row)
        converted: builtins.list[ConvertedPlannedPo] = []
        for supplier_id, warehouse_id in sorted(groups):
            group_rows = groups[(supplier_id, warehouse_id)]
            lines: builtins.list[PlannedPoLineInput] = []
            for suggestion in group_rows:
                assert suggestion.recommended_qty is not None
                lead_days = self._resolve_lead_days(
                    product_id=suggestion.product_id,
                    warehouse_id=warehouse_id,
                    supplier_id=supplier_id,
                    suggestion_lead_time_days=suggestion.lead_time_days,
                )
                required_date = (
                    effective_today + timedelta(days=lead_days) if lead_days is not None else None
                )
                lines.append(
                    PlannedPoLineInput(
                        product_id=suggestion.product_id,
                        quantity=suggestion.recommended_qty,
                        required_date=required_date,
                        notes=None,
                        source_suggestion_id=suggestion.id,
                    )
                )
            planned = self.create(
                actor,
                supplier_id=supplier_id,
                warehouse_id=warehouse_id,
                lines=lines,
                request_id=request_id,
            )
            for suggestion in group_rows:
                before = {
                    "status": suggestion.status,
                    "planned_po_id": suggestion.planned_po_id,
                    "version": suggestion.version,
                }
                suggestion.status = "CONVERTED"
                suggestion.planned_po_id = planned.id
                suggestion.version += 1
                suggestion.updated_by = login
                self._audit.record(
                    actor=login,
                    action="planning.suggestion_converted",
                    entity_type="reorder_suggestion",
                    entity_id=str(suggestion.id),
                    before=before,
                    after={
                        "status": suggestion.status,
                        "planned_po_id": str(planned.id),
                        "planned_po_number": planned.document_number,
                        "version": suggestion.version,
                    },
                    source_document_type=PLANNED_PO_DOCUMENT_TYPE,
                    source_document_id=str(planned.id),
                    request_id=request_id,
                )
            self._session.flush()
            converted.append(
                ConvertedPlannedPo(
                    id=planned.id,
                    document_number=planned.document_number,
                    supplier_id=supplier_id,
                    warehouse_id=warehouse_id,
                    line_count=len(lines),
                    suggestion_ids=[suggestion.id for suggestion in group_rows],
                )
            )
        return converted

    # -- release (chunk B) ---------------------------------------------------------

    def release(
        self,
        actor: ActorContext | str,
        planned_po_id: uuid.UUID,
        *,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PurchaseOrder:
        """Release an APPROVED planned PO onto a real PO at status 20.

        One transaction (the route commits): the planned row locks FOR
        UPDATE first, so concurrent releases serialize and the loser sees
        ORDERED and returns the same PO. On-order quantities are not
        touched — PO creation at 20 applies no deltas (P2I-14).
        """

        login, _user_id = _actor_login(self._session, actor)
        effective_today = today or date.today()
        po_service = PurchaseOrderService(self._session)
        row = self._get_locked(planned_po_id)
        # sync_approval_state is flush-only (verified: it flushes but never
        # commits), so the lazy sync joins this transaction.
        self.sync_approval_state(row, actor_for_audit=login, request_id=request_id)
        if row.status == "ORDERED":
            assert row.released_po_id is not None
            return po_service.get(row.released_po_id)
        if row.status != "APPROVED":
            raise UnprocessableError(
                f"A planned purchase order at status {row.status} cannot be released; "
                "only APPROVED planned purchase orders can be released.",
                details={"field": "status", "reason": "not_approved"},
            )
        po_lines: builtins.list[PoLineInput] = []
        for line in row.lines:
            expected_date = line.required_date
            if expected_date is None:
                suggestion_lead: int | None = None
                if line.source_suggestion_id is not None:
                    suggestion = self._session.get(ReorderSuggestion, line.source_suggestion_id)
                    if suggestion is not None:
                        suggestion_lead = suggestion.lead_time_days
                lead_days = self._resolve_lead_days(
                    product_id=line.product_id,
                    warehouse_id=row.warehouse_id,
                    supplier_id=row.supplier_id,
                    suggestion_lead_time_days=suggestion_lead,
                )
                expected_date = (
                    effective_today + timedelta(days=lead_days)
                    if lead_days is not None
                    else effective_today
                )
            po_lines.append(
                PoLineInput(
                    product_id=line.product_id,
                    quantity=line.quantity,
                    # The approved price, or the price found now if there was none.
                    unit_cost=line.estimated_unit_cost,
                    price_source=line.price_source,
                    discount_percent=Decimal("0"),
                    expected_date=expected_date,
                    vat_code_id=None,
                    dimensions=None,
                    line_id=None,
                    source_document_type=PLANNED_PO_DOCUMENT_TYPE,
                    source_document_id=str(row.id),
                    source_line_id=str(line.id),
                )
            )
        po = po_service.create(
            actor,
            supplier_id=row.supplier_id,
            warehouse_id=row.warehouse_id,
            order_date=effective_today,
            payment_term_id=_PO_UNSET,
            reference=row.document_number,
            initial_status=20,
            lines=po_lines,
            charges=[],
            request_id=request_id,
            today=effective_today,
        )
        po.planned_po_id = row.id
        self._session.flush()
        before = _planned_snapshot(row)
        row.status = "ORDERED"
        row.released_po_id = po.id
        row.version += 1
        row.updated_by = login
        self._audit.record(
            actor=login,
            action="planning.planned_po_released",
            entity_type="planned_purchase_order",
            entity_id=str(row.id),
            before=before,
            after={
                **_planned_snapshot(row),
                "released_po_id": str(po.id),
                "purchase_order_id": str(po.id),
                "purchase_order_number": po.document_number,
            },
            source_document_type=PLANNED_PO_DOCUMENT_TYPE,
            source_document_id=str(row.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PlannedPurchaseOrderReleased",
            aggregate_type="planned_purchase_order",
            aggregate_id=str(row.id),
            payload={
                "document_number": row.document_number,
                "status": row.status,
                "planned_po_id": str(row.id),
                "purchase_order_id": str(po.id),
                "purchase_order_number": po.document_number,
            },
            deduplication_key=f"planned-purchase-order-released:{row.id}:{po.id}",
        )
        self._session.flush()
        return po


__all__ = [
    "PLANNED_PO_DOCUMENT_TYPE",
    "UNSET",
    "ConvertedPlannedPo",
    "DbPlannedPoSuppressor",
    "PlannedPoLineInput",
    "PlannedPoService",
]
