"""Goods receipt service: the only write path for receipts (feature 10).

One write path per aggregate (X-12): routes call ``GoodsReceiptService``
and nothing else writes ``goods_receipt*`` rows. ``post`` is one
transaction (P2P-10): validate the locked PO (30/40, P2P-09), create the
GRN, post the Stock IN through ``StockPostingService`` (feature 07/08:
balances, WAC, lots/serials), post the GRNI journal (Dr Inventory /
Cr GRNI at the recorded receipt cost, R2R-25) with both accounts resolved
through feature 06A, roll the PO counters up through
``PurchaseOrderService.record_receipt_progress`` (the PO write path —
receiving never writes PO tables directly), recalculate receipt-level
charges (X-28), raise discrepancies, and write audit + outbox. Services
flush without committing so routes complete the idempotency record in the
same transaction (X-10); any failure rolls the whole receipt back.

Over-receipt tolerance (P2P-11, ADR-0034) lives on the company accounting
settings singleton: cumulative received may exceed
``ordered - closed_short`` by ``max(percent x that quantity, absolute
quantity)`` before a quantity discrepancy is raised. The receipt still
posts either way, with no approval (ADR-0007). Service/charge lines record
received quantity only — no stock IN line and no GRNI. A receipt line must
name a PO line, so unmatched lines are not accepted by this API; a wrong
item delivered against a PO line is a wrong-item discrepancy on that line.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.charges.calculation import ChargeCalculationService
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.finance.dimensions.models import dimension_map_key
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.models import JournalEntry
from app.domains.finance.ledger.service import (
    FiscalCalendarService,
    JournalPostingService,
)
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.inventory.stock.services import MovementLine, StockPostingService
from app.domains.partners.models import Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import HUNDRED, ZERO, round_line_money, to_money
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QuantityError, validate_quantity_precision
from app.domains.purchasing.orders.models import (
    PurchaseOrder,
    PurchaseOrderCharge,
    PurchaseOrderLine,
)
from app.domains.purchasing.orders.services import PurchaseOrderService
from app.domains.purchasing.receiving.models import (
    DISCREPANCY_STATUSES,
    DISCREPANCY_TYPES,
    GOODS_RECEIPT_STATUSES,
    STATUS_POSTED,
    STATUS_REVERSED,
    GoodsReceipt,
    GoodsReceiptCharge,
    GoodsReceiptLine,
    ReceivingDiscrepancy,
)
from app.domains.sales.fulfilment.services import AllocationService
from app.domains.warehouse.models import Location, ProductWarehouse, Warehouse

register_document_prefix("GOODS_RECEIPT", "GRN")

_RECEIPT_SORT_COLUMNS: dict[str, Any] = {
    "document_number": GoodsReceipt.document_number,
    "receipt_date": GoodsReceipt.receipt_date,
    "status": GoodsReceipt.status,
    "created_at": GoodsReceipt.created_at,
}
_RECEIPT_FILTER_FIELDS = frozenset({"status", "purchase_order_id", "warehouse_id", "supplier_id"})
_DISCREPANCY_SORT_COLUMNS: dict[str, Any] = {
    "created_at": ReceivingDiscrepancy.created_at,
    "discrepancy_type": ReceivingDiscrepancy.discrepancy_type,
    "status": ReceivingDiscrepancy.status,
}
_DISCREPANCY_FILTER_FIELDS = frozenset({"status", "discrepancy_type", "purchase_order_id"})


def _actor_parts(session: Session, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id


def _clean_ref(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


@dataclass(frozen=True)
class ReceiptLineInput:
    """One requested receipt line against a PO line (X-27)."""

    purchase_order_line_id: uuid.UUID
    quantity: Decimal
    location_id: uuid.UUID | None = None
    unit_cost: Decimal | None = None
    lot_number: str | None = None
    expiry_date: date | None = None
    serial_number: str | None = None
    discrepancy_type: str | None = None
    discrepancy_notes: str | None = None
    evidence_reference: str | None = None


@dataclass(frozen=True)
class DiscrepancyRow:
    """One discrepancy with its receipt/PO numbers for the list presenter."""

    discrepancy: ReceivingDiscrepancy
    goods_receipt_number: str | None
    goods_receipt_status: int | None
    purchase_order_number: str | None


@dataclass
class _PreparedLine:
    source: ReceiptLineInput
    po_line: PurchaseOrderLine
    product: Product
    quantity: Decimal
    unit_cost: Decimal
    line_net_amount: Decimal
    expected_unit_cost: Decimal
    price_variance: bool
    is_stock_line: bool
    location_id: uuid.UUID | None
    lot_number: str | None
    serial_number: str | None
    effective_ordered: Decimal
    received_before: Decimal
    received_after: Decimal
    excess: Decimal
    outside_tolerance: bool
    discrepancy_notes: str | None
    evidence_reference: str | None


class GoodsReceiptService:
    """Posts and reverses goods receipts; owns discrepancies and GR charges."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, goods_receipt_id: uuid.UUID) -> GoodsReceipt:
        """Load one receipt with lines, charges and discrepancies, or 404."""
        receipt = self._session.execute(
            select(GoodsReceipt)
            .where(GoodsReceipt.id == goods_receipt_id)
            .options(
                selectinload(GoodsReceipt.lines),
                selectinload(GoodsReceipt.charges),
                selectinload(GoodsReceipt.discrepancies),
            )
        ).scalar_one_or_none()
        if receipt is None:
            raise NotFoundError("Goods receipt not found.")
        return receipt

    def list_receipts(
        self,
        *,
        offset: int,
        limit: int,
        purchase_order_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        status: int | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[GoodsReceipt], int]:
        """Page of receipts (header only; detail loads lines/charges)."""

        filters: builtins.list[Any] = []
        if purchase_order_id is not None:
            filters.append(GoodsReceipt.purchase_order_id == purchase_order_id)
        if supplier_id is not None:
            filters.append(GoodsReceipt.supplier_id == supplier_id)
        if warehouse_id is not None:
            filters.append(GoodsReceipt.warehouse_id == warehouse_id)
        if status is not None:
            filters.append(GoodsReceipt.status == self._validate_status(status))
        if search and search.strip():
            filters.append(GoodsReceipt.document_number.ilike(f"%{search.strip()}%"))
        if date_from is not None:
            filters.append(GoodsReceipt.receipt_date >= date_from)
        if date_to is not None:
            filters.append(GoodsReceipt.receipt_date <= date_to)
        for field_name, value in parse_filter_terms(filter, _RECEIPT_FILTER_FIELDS):
            if field_name == "status":
                try:
                    status_value = int(value)
                except ValueError:
                    raise UnprocessableError(
                        "filter status must be an integer status code.",
                        details={"field": "status"},
                    ) from None
                filters.append(GoodsReceipt.status == self._validate_status(status_value))
            elif field_name == "purchase_order_id":
                filters.append(
                    GoodsReceipt.purchase_order_id == parse_uuid(value, field="purchase_order_id")
                )
            elif field_name == "warehouse_id":
                filters.append(GoodsReceipt.warehouse_id == parse_uuid(value, field="warehouse_id"))
            elif field_name == "supplier_id":
                filters.append(GoodsReceipt.supplier_id == parse_uuid(value, field="supplier_id"))
        total = self._session.execute(
            select(func.count()).select_from(GoodsReceipt).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _RECEIPT_SORT_COLUMNS,
            default=[GoodsReceipt.receipt_date.desc(), GoodsReceipt.id],
        )
        rows = (
            self._session.execute(
                select(GoodsReceipt)
                .where(*filters)
                .order_by(*ordering, GoodsReceipt.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(rows), int(total)

    def list_discrepancies(
        self,
        *,
        offset: int,
        limit: int,
        status: str | None = None,
        discrepancy_type: str | None = None,
        purchase_order_id: uuid.UUID | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[DiscrepancyRow], int]:
        """Page of discrepancies with their GRN/PO numbers (P2P-14)."""

        filters: builtins.list[Any] = []
        if status is not None:
            filters.append(ReceivingDiscrepancy.status == self._validate_discrepancy_status(status))
        if discrepancy_type is not None:
            filters.append(
                ReceivingDiscrepancy.discrepancy_type
                == self._validate_discrepancy_type(discrepancy_type)
            )
        if purchase_order_id is not None:
            filters.append(ReceivingDiscrepancy.purchase_order_id == purchase_order_id)
        if date_from is not None:
            filters.append(func.date(ReceivingDiscrepancy.created_at) >= date_from)
        if date_to is not None:
            filters.append(func.date(ReceivingDiscrepancy.created_at) <= date_to)
        for field_name, value in parse_filter_terms(filter, _DISCREPANCY_FILTER_FIELDS):
            if field_name == "status":
                filters.append(
                    ReceivingDiscrepancy.status == self._validate_discrepancy_status(value)
                )
            elif field_name == "discrepancy_type":
                filters.append(
                    ReceivingDiscrepancy.discrepancy_type == self._validate_discrepancy_type(value)
                )
            elif field_name == "purchase_order_id":
                filters.append(
                    ReceivingDiscrepancy.purchase_order_id
                    == parse_uuid(value, field="purchase_order_id")
                )
        join_grn = ReceivingDiscrepancy.goods_receipt_id == GoodsReceipt.id
        join_po = ReceivingDiscrepancy.purchase_order_id == PurchaseOrder.id
        total = self._session.execute(
            select(func.count())
            .select_from(ReceivingDiscrepancy)
            .join(GoodsReceipt, join_grn)
            .join(PurchaseOrder, join_po)
            .where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _DISCREPANCY_SORT_COLUMNS,
            default=[ReceivingDiscrepancy.created_at.desc(), ReceivingDiscrepancy.id],
        )
        rows = self._session.execute(
            select(
                ReceivingDiscrepancy,
                GoodsReceipt.document_number,
                GoodsReceipt.status,
                PurchaseOrder.document_number,
            )
            .join(GoodsReceipt, join_grn)
            .join(PurchaseOrder, join_po)
            .where(*filters)
            .order_by(*ordering, ReceivingDiscrepancy.id)
            .offset(offset)
            .limit(limit)
        ).all()
        return (
            [
                DiscrepancyRow(
                    discrepancy=row[0],
                    goods_receipt_number=row[1],
                    goods_receipt_status=row[2],
                    purchase_order_number=row[3],
                )
                for row in rows
            ],
            int(total),
        )

    # -- post (P2P-09..14, 16; R2R-25) ------------------------------------------

    def post(
        self,
        actor: str | ActorContext,
        *,
        purchase_order_id: uuid.UUID,
        receipt_date: date | None = None,
        reference: str | None = None,
        lines: builtins.list[ReceiptLineInput],
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> GoodsReceipt:
        """Post one goods receipt atomically against a 30/40 PO (P2P-10)."""

        currency_service = DocumentCurrencyService(self._session)
        login, user_id = _actor_parts(self._session, actor)
        effective_date = receipt_date or today or date.today()
        clean_reference = self._clean_reference(reference)
        orders = PurchaseOrderService(self._session)
        order, po_lines, po_charges = orders.lock_for_receipt(purchase_order_id)
        # 32B gap 3: the receipt inherits its purchase order's currency, so an
        # FC order keeps one currency chain (order → receipt → invoice) instead
        # of dropping back to GBP at the goods door.
        requested_currency = (currency_code or order.currency_code or "GBP").strip().upper()
        # Section 15 gate first — refused before any rate row is read — then
        # the document's minor units, so every line rounds the FX-11 way.
        currency_service.require_enabled(
            currency_code=requested_currency,
            explicit_rate=exchange_rate is not None or rate_source is not None,
        )
        # 32B section 5.2: naming a currency other than the order's is an
        # override with or without a rate, so it needs the currency-edit
        # elevation rather than walking around it.
        explicit_currency = (
            currency_code is not None
            and requested_currency != (order.currency_code or "GBP").strip().upper()
        )
        minor_units = currency_service.minor_units_for(requested_currency)
        if order.status not in (30, 40):
            raise ConflictError(
                f"Goods can only be received against a Confirmed (30) or Partially "
                f"Received (40) purchase order; this order is {order.status} "
                f"({order.status_label}).",
                details={"field": "status", "reason": "not_receivable"},
            )
        assert order.warehouse_id is not None
        assert order.supplier_id is not None
        supplier = self._session.get(Supplier, order.supplier_id)
        if supplier is not None and not supplier.is_active:
            raise UnprocessableError(
                f"Supplier {supplier.code!r} is inactive; this purchase order cannot "
                "be received against.",
                details={"field": "supplier_id", "reason": "inactive_supplier"},
            )
        warehouse = self._session.get(Warehouse, order.warehouse_id)
        if warehouse is not None and not warehouse.is_active:
            raise UnprocessableError(
                f"Warehouse {warehouse.code!r} is inactive; this purchase order cannot "
                "be received against.",
                details={"field": "warehouse_id", "reason": "inactive_warehouse"},
            )
        settings = FiscalCalendarService(self._session).get_settings_row()
        tolerance_percent = settings.over_receipt_tolerance_percent or ZERO
        tolerance_quantity = settings.over_receipt_tolerance_quantity or ZERO
        prepared = self._prepare_lines(
            lines,
            po_lines=po_lines,
            warehouse_id=order.warehouse_id,
            supplier_id=order.supplier_id,
            tolerance_percent=tolerance_percent,
            tolerance_quantity=tolerance_quantity,
            minor_units=minor_units,
        )
        stock_prepared = [item for item in prepared if item.is_stock_line]
        # Resolve both GRNI accounts for every stock line before inserting
        # anything (R2R-25): unresolved determination (GLD-12) rejects here.
        groups = self._grni_groups(order, stock_prepared, receipt_date=effective_date)

        number = DocumentNumberService(self._session).next_number("GOODS_RECEIPT", effective_date)
        receipt = GoodsReceipt(
            document_type="GOODS_RECEIPT",
            document_number=number,
            status=STATUS_POSTED,
            version=1,
            currency_code=requested_currency,
            purchase_order_id=order.id,
            supplier_id=order.supplier_id,
            warehouse_id=order.warehouse_id,
            receipt_date=effective_date,
            reference=clean_reference,
            source_document_type="PURCHASE_ORDER",
            source_document_id=str(order.id),
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
            total_quantity=sum((item.quantity for item in prepared), ZERO),
            receipt_net_total=sum((item.line_net_amount for item in stock_prepared), ZERO),
            receipt_net_total_base=ZERO,
        )
        self._session.add(receipt)
        self._session.flush()
        # 32B section 5: the one write path for the four currency fields.
        currency_service.apply(
            actor=actor,
            document=receipt,
            currency_code=requested_currency,
            document_date=effective_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            explicit_currency=explicit_currency,
            request_id=request_id,
            audit=self._audit,
        )
        # 32B D-B6: base twin frozen on the header; rule B — the receipt
        # accrues at the receipt-date rate (FX-05). The same rate converts the
        # unit cost below (section 6.3), so the header and the stock engine
        # read one rate.
        receipt_rate = currency_service.header_rate(receipt)
        currency_service.apply_base_twins(receipt, receipt_rate, ("receipt_net_total",))
        line_rows: builtins.list[GoodsReceiptLine] = []
        for index, item in enumerate(prepared, start=1):
            row = GoodsReceiptLine(
                goods_receipt_id=receipt.id,
                line_number=index,
                purchase_order_line_id=item.po_line.id,
                product_id=item.po_line.product_id,
                product_sku=item.po_line.product_sku,
                product_description=item.po_line.product_description,
                product_type_code=item.po_line.product_type_code,
                uom_id=item.po_line.uom_id,
                uom_code=item.po_line.uom_code,
                quantity=item.quantity,
                unit_cost=item.unit_cost,
                line_net_amount=item.line_net_amount,
                ordered_quantity=item.po_line.quantity,
                quantity_received_before=item.received_before,
                quantity_received_after=item.received_after,
                is_stock_line=item.is_stock_line,
                location_id=item.location_id,
                lot_number=item.lot_number,
                expiry_date=item.source.expiry_date if item.is_stock_line else None,
                serial_number=item.serial_number,
            )
            self._session.add(row)
            line_rows.append(row)
        self._session.flush()

        journals: builtins.list[JournalEntry] = []
        if stock_prepared:
            movement_lines = [
                MovementLine(
                    product_id=item.po_line.product_id,
                    quantity=item.quantity,
                    location_id=item.location_id,
                    # 32B section 6.3: WAC is base-only, so the stock engine is
                    # handed the base-currency unit cost, never the
                    # document-currency one the goods receipt line carries.
                    unit_cost=currency_service.base_unit_cost(item.unit_cost, receipt_rate),
                    lot_number=item.lot_number,
                    expiry_date=item.source.expiry_date,
                    serial_number=item.serial_number,
                    supplier_id=order.supplier_id,
                    received_date=effective_date,
                    # DIM-05: the stock document line snapshots the PO
                    # line's dimension map, like every downstream line.
                    dimensions=item.po_line.dimension_map() or None,
                )
                for item in stock_prepared
            ]
            stock_document = StockPostingService(self._session).post_in(
                actor,
                warehouse_id=order.warehouse_id,
                lines=movement_lines,
                source_type="GOODS_RECEIPT",
                source_id=str(receipt.id),
                request_id=request_id,
                today=effective_date,
            )
            receipt.stock_document_id = stock_document.id
            stock_rows = sorted(stock_document.lines, key=lambda row: row.line_number)
            for item, line_row, stock_row in zip(
                stock_prepared,
                [row for row in line_rows if row.is_stock_line],
                stock_rows,
                strict=True,
            ):
                _ = item
                line_row.lot_id = stock_row.lot_id
                line_row.stock_document_line_id = stock_row.id
            journals = self._post_grni_journals(
                actor,
                receipt=receipt,
                groups=groups,
                document_date=effective_date,
                request_id=request_id,
            )
            if journals:
                receipt.journal_entry_id = journals[0].id
        self._session.flush()

        deltas: dict[uuid.UUID, Decimal] = {}
        for item in prepared:
            deltas[item.po_line.id] = deltas.get(item.po_line.id, ZERO) + item.quantity
        orders.record_receipt_progress(
            actor,
            order.id,
            deltas=deltas,
            request_id=request_id,
            goods_receipt_number=number,
        )

        # Feature 16 (O2C-32): the replenishment receipt auto-allocates to
        # sales-order backorders for each received product/warehouse, in
        # required-date then order-date priority, inside this transaction
        # (after the Stock IN above). Shortfalls never block the receipt.
        allocation_service = AllocationService(self._session)
        auto_allocated: builtins.list[dict[str, Any]] = []
        seen_products: builtins.set[tuple[uuid.UUID, uuid.UUID]] = set()
        for item in stock_prepared:
            key = (item.po_line.product_id, order.warehouse_id)
            if key in seen_products:
                continue
            seen_products.add(key)
            outcome = allocation_service.auto_allocate_on_receipt(
                actor,
                product_id=item.po_line.product_id,
                warehouse_id=order.warehouse_id,
                request_id=request_id,
                today=effective_date,
            )
            auto_allocated.extend(
                {
                    "sales_order_line_id": str(result.line_id),
                    "allocated_quantity": str(result.allocated_quantity),
                }
                for result in outcome.results
                if result.allocated_quantity > 0
            )

        charge_rows = self._recalculate_receipt_charges(
            receipt, po_charges, stock_prepared, minor_units=minor_units
        )
        discrepancy_rows = self._raise_discrepancies(
            receipt,
            line_rows,
            prepared,
            login=login,
            user_id=user_id,
        )
        self._session.flush()
        self._audit.record(
            actor=login,
            action="goods_receipt.posted",
            entity_type="goods_receipt",
            entity_id=str(receipt.id),
            after={
                "document_number": number,
                "purchase_order_id": str(order.id),
                "purchase_order_number": order.document_number,
                "receipt_date": effective_date.isoformat(),
                "stock_document_id": str(receipt.stock_document_id)
                if receipt.stock_document_id
                else None,
                "journal_entry_ids": [str(journal.id) for journal in journals],
                "receipt_net_total": str(receipt.receipt_net_total),
                "lines": len(line_rows),
                "charges": len(charge_rows),
                "discrepancies": len(discrepancy_rows),
                "auto_allocated_to_backorders": auto_allocated,
            },
            source_document_type="PURCHASE_ORDER",
            source_document_id=str(order.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="GoodsReceiptPosted",
            aggregate_type="goods_receipt",
            aggregate_id=str(receipt.id),
            payload={
                "document_number": number,
                "purchase_order_id": str(order.id),
                "purchase_order_number": order.document_number,
                "receipt_net_total": str(receipt.receipt_net_total),
                "discrepancies": len(discrepancy_rows),
            },
            deduplication_key=f"goods-receipt:{receipt.id}",
        )
        self._session.flush()
        return self.get(receipt.id)

    # -- reverse (P2P-15) ---------------------------------------------------------

    def reverse(
        self,
        actor: str | ActorContext,
        goods_receipt_id: uuid.UUID,
        *,
        request_id: str | None = None,
        today: date | None = None,
    ) -> GoodsReceipt:
        """Reverse a posted receipt: stock IN, GRNI journals, PO counters.

        Discrepancies raised by the receipt stay visible (their receipt now
        reads Reversed); they are informational and are never deleted.
        """

        login, _user_id = _actor_parts(self._session, actor)
        reversal_date = today or date.today()
        receipt = self._session.execute(
            select(GoodsReceipt).where(GoodsReceipt.id == goods_receipt_id).with_for_update()
        ).scalar_one_or_none()
        if receipt is None:
            raise NotFoundError("Goods receipt not found.")
        if receipt.status != STATUS_POSTED:
            raise ConflictError(
                "Only a posted goods receipt can be reversed.",
                details={"field": "status", "reason": "not_posted"},
            )
        orders = PurchaseOrderService(self._session)
        order, _po_lines, _po_charges = orders.lock_for_receipt(receipt.purchase_order_id)
        if order.status not in (30, 40, 50):
            raise ConflictError(
                f"This purchase order is {order.status} ({order.status_label}) and its "
                "receipts can no longer be reversed.",
                details={"field": "status", "reason": "order_not_reversible"},
            )
        line_rows = builtins.list(
            self._session.execute(
                select(GoodsReceiptLine)
                .where(GoodsReceiptLine.goods_receipt_id == receipt.id)
                .order_by(GoodsReceiptLine.line_number)
            )
            .scalars()
            .all()
        )
        reversal_stock_id: uuid.UUID | None = None
        if receipt.stock_document_id is not None:
            reversal_document = StockPostingService(self._session).reverse(
                actor,
                receipt.stock_document_id,
                request_id=request_id,
                today=reversal_date,
            )
            reversal_stock_id = reversal_document.id
            receipt.reversal_stock_document_id = reversal_document.id
        journals = builtins.list(
            self._session.execute(
                select(JournalEntry)
                .where(
                    JournalEntry.source_type == "GOODS_RECEIPT",
                    or_(
                        JournalEntry.source_id == str(receipt.id),
                        JournalEntry.source_id.like(f"{receipt.id}:%"),
                    ),
                )
                .order_by(JournalEntry.created_at, JournalEntry.id)
            )
            .scalars()
            .all()
        )
        reversal_journals: builtins.list[JournalEntry] = []
        posting = JournalPostingService(self._session)
        for journal in journals:
            if journal.status == "POSTED":
                reversal_journals.append(
                    posting.reverse(
                        actor,
                        journal.id,
                        description=f"Reversal of goods receipt {receipt.document_number}",
                        today=reversal_date,
                        request_id=request_id,
                    )
                )
        if reversal_journals:
            receipt.reversal_journal_entry_id = reversal_journals[0].id
        deltas: dict[uuid.UUID, Decimal] = {}
        for row in line_rows:
            deltas[row.purchase_order_line_id] = (
                deltas.get(row.purchase_order_line_id, ZERO) - row.quantity
            )
        orders.record_receipt_progress(
            actor,
            receipt.purchase_order_id,
            deltas=deltas,
            request_id=request_id,
            goods_receipt_number=receipt.document_number,
        )
        receipt.status = STATUS_REVERSED
        receipt.reversed_by = login
        receipt.reversed_at = datetime.now(UTC)
        receipt.version += 1
        receipt.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="goods_receipt.reversed",
            entity_type="goods_receipt",
            entity_id=str(receipt.id),
            before={"status": STATUS_POSTED},
            after={
                "document_number": receipt.document_number,
                "status": STATUS_REVERSED,
                "reversal_stock_document_id": str(reversal_stock_id) if reversal_stock_id else None,
                "reversal_journal_entry_ids": [str(journal.id) for journal in reversal_journals],
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="GoodsReceiptReversed",
            aggregate_type="goods_receipt",
            aggregate_id=str(receipt.id),
            payload={
                "document_number": receipt.document_number,
                "purchase_order_id": str(receipt.purchase_order_id),
            },
            deduplication_key=f"goods-receipt-reversal:{receipt.id}",
        )
        self._session.flush()
        return self.get(receipt.id)

    # -- preparation ---------------------------------------------------------------

    def _prepare_lines(
        self,
        lines: builtins.list[ReceiptLineInput],
        *,
        po_lines: builtins.list[PurchaseOrderLine],
        warehouse_id: uuid.UUID,
        supplier_id: uuid.UUID,
        tolerance_percent: Decimal,
        tolerance_quantity: Decimal,
        minor_units: int = 2,
    ) -> builtins.list[_PreparedLine]:
        if not lines:
            raise UnprocessableError(
                "A goods receipt needs at least one line.", details={"field": "lines"}
            )
        _ = supplier_id
        by_id = {line.id: line for line in po_lines}
        pending_received: dict[uuid.UUID, Decimal] = {
            line.id: line.quantity_received for line in po_lines
        }
        prepared: builtins.list[_PreparedLine] = []
        for index, raw in enumerate(lines, start=1):
            po_line = by_id.get(raw.purchase_order_line_id)
            if po_line is None:
                raise UnprocessableError(
                    f"Line {index}: purchase_order_line_id does not belong to this purchase order.",
                    details={
                        "field": "purchase_order_line_id",
                        "line": index,
                        "reason": "po_line_not_found",
                    },
                )
            product = self._session.get(Product, po_line.product_id)
            if product is None:
                raise UnprocessableError(
                    f"Line {index}: product {po_line.product_sku!r} no longer exists.",
                    details={"field": "product_id", "line": index},
                )
            uom = self._session.get(Uom, po_line.uom_id)
            precision = uom.precision if uom is not None else 4
            try:
                quantity = validate_quantity_precision(
                    raw.quantity, precision, allow_zero=False, allow_negative=False
                )
            except QuantityError as exc:
                raise UnprocessableError(
                    f"Line {index}: {exc}",
                    details={"field": "quantity", "line": index},
                ) from exc
            # P2P-16: the PO snapshot cost, net of the line discount, unless
            # the receipt line records a different cost.
            expected_cost = to_money(
                po_line.unit_cost * (Decimal("1") - po_line.discount_percent / HUNDRED)
            )
            if raw.unit_cost is None:
                unit_cost = expected_cost
                price_variance = False
            else:
                unit_cost = to_money(raw.unit_cost)
                if unit_cost < 0:
                    raise UnprocessableError(
                        f"Line {index}: unit_cost must not be negative.",
                        details={"field": "unit_cost", "line": index},
                    )
                price_variance = unit_cost != expected_cost
            is_stock_line = po_line.is_stock_line
            lot_number = _clean_ref(raw.lot_number)
            serial_number = _clean_ref(raw.serial_number)
            location_id: uuid.UUID | None = None
            if is_stock_line:
                location_id = self._resolve_location(
                    raw.location_id,
                    product_id=product.id,
                    warehouse_id=warehouse_id,
                    index=index,
                )
                self._validate_tracked_shape(
                    product,
                    quantity=quantity,
                    lot_number=lot_number,
                    serial_number=serial_number,
                    expiry_date=raw.expiry_date,
                    index=index,
                )
            else:
                if raw.location_id is not None:
                    raise UnprocessableError(
                        f"Line {index}: a service/charge line takes no location; it "
                        "records received quantity only (no stock, no GRNI).",
                        details={"field": "location_id", "line": index},
                    )
                if lot_number is not None or serial_number is not None:
                    raise UnprocessableError(
                        f"Line {index}: a service/charge line takes no lot or serial data.",
                        details={"field": "lot_number", "line": index},
                    )
            discrepancy_notes = self._validate_manual_discrepancy(raw, index=index)
            received_before = pending_received[po_line.id]
            received_after = received_before + quantity
            pending_received[po_line.id] = received_after
            effective_ordered = max(po_line.quantity - po_line.quantity_closed, ZERO)
            excess = received_after - effective_ordered
            allowed_excess = max(
                effective_ordered * tolerance_percent / HUNDRED,
                tolerance_quantity,
            )
            prepared.append(
                _PreparedLine(
                    source=raw,
                    po_line=po_line,
                    product=product,
                    quantity=quantity,
                    unit_cost=unit_cost,
                    line_net_amount=round_line_money(quantity * unit_cost, minor_units),
                    expected_unit_cost=expected_cost,
                    price_variance=price_variance,
                    is_stock_line=is_stock_line,
                    location_id=location_id,
                    lot_number=lot_number,
                    serial_number=serial_number,
                    effective_ordered=effective_ordered,
                    received_before=received_before,
                    received_after=received_after,
                    excess=excess,
                    outside_tolerance=excess > allowed_excess,
                    discrepancy_notes=discrepancy_notes,
                    evidence_reference=_clean_ref(raw.evidence_reference),
                )
            )
        return prepared

    def _resolve_location(
        self,
        location_id: uuid.UUID | None,
        *,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        index: int,
    ) -> uuid.UUID:
        """Supplied location, else the product/warehouse default (P2I-39)."""

        if location_id is None:
            link = self._session.execute(
                select(ProductWarehouse).where(
                    ProductWarehouse.product_id == product_id,
                    ProductWarehouse.warehouse_id == warehouse_id,
                )
            ).scalar_one_or_none()
            if link is not None and link.default_location_id is not None:
                location_id = link.default_location_id
            else:
                raise UnprocessableError(
                    f"Line {index}: a location is required (none supplied and the "
                    "product/warehouse link has no default location, P2I-39).",
                    details={
                        "field": "location_id",
                        "line": index,
                        "reason": "location_required",
                    },
                )
        location = self._session.get(Location, location_id)
        if location is None:
            raise UnprocessableError(
                f"Line {index}: location does not exist.",
                details={"field": "location_id", "line": index},
            )
        if not location.is_active:
            raise UnprocessableError(
                f"Line {index}: location {location.code!r} is inactive.",
                details={"field": "location_id", "line": index, "reason": "inactive_location"},
            )
        if location.warehouse_id != warehouse_id:
            raise UnprocessableError(
                f"Line {index}: location does not belong to the purchase order warehouse.",
                details={"field": "location_id", "line": index},
            )
        return location.id

    def _validate_tracked_shape(
        self,
        product: Product,
        *,
        quantity: Decimal,
        lot_number: str | None,
        serial_number: str | None,
        expiry_date: date | None,
        index: int,
    ) -> None:
        """Mirror the stock engine's tracked-receipt shapes before posting."""

        if product.serial_tracked:
            if quantity != Decimal("1"):
                raise UnprocessableError(
                    f"Line {index}: a serial-tracked product is received one unit per line.",
                    details={
                        "field": "quantity",
                        "line": index,
                        "reason": "serial_quantity_must_be_one",
                    },
                )
            if lot_number is not None:
                raise UnprocessableError(
                    f"Line {index}: a serial-tracked product takes a serial number, "
                    "not a lot number.",
                    details={"field": "lot_number", "line": index},
                )
            if serial_number is None:
                raise UnprocessableError(
                    f"Line {index}: a serial number is required to receive a "
                    "serial-tracked product (P2I-13).",
                    details={
                        "field": "serial_number",
                        "line": index,
                        "reason": "serial_data_required",
                    },
                )
        elif product.lot_tracked:
            if serial_number is not None:
                raise UnprocessableError(
                    f"Line {index}: a lot-tracked product takes a lot number, not a serial number.",
                    details={"field": "serial_number", "line": index},
                )
            if lot_number is None:
                raise UnprocessableError(
                    f"Line {index}: a lot number is required to receive a lot-tracked "
                    "product (P2I-13).",
                    details={"field": "lot_number", "line": index, "reason": "lot_data_required"},
                )
            if product.expiry_tracked and expiry_date is None:
                raise UnprocessableError(
                    f"Line {index}: an expiry date is required to receive an "
                    "expiry-tracked product (P2I-13).",
                    details={"field": "expiry_date", "line": index, "reason": "expiry_required"},
                )
        else:
            if lot_number is not None:
                raise UnprocessableError(
                    f"Line {index}: this product is not lot-tracked; lot_number must not be sent.",
                    details={"field": "lot_number", "line": index},
                )
            if serial_number is not None:
                raise UnprocessableError(
                    f"Line {index}: this product is not serial-tracked; serial_number "
                    "must not be sent.",
                    details={"field": "serial_number", "line": index},
                )

    @staticmethod
    def _validate_manual_discrepancy(raw: ReceiptLineInput, *, index: int) -> str | None:
        if raw.discrepancy_type is None:
            return None
        if raw.discrepancy_type not in ("CONDITION", "WRONG_ITEM"):
            raise UnprocessableError(
                f"Line {index}: discrepancy_type must be CONDITION or WRONG_ITEM; "
                "quantity and price discrepancies are raised automatically.",
                details={"field": "discrepancy_type", "line": index},
            )
        notes = _clean_ref(raw.discrepancy_notes)
        if notes is None:
            raise UnprocessableError(
                f"Line {index}: discrepancy_notes are required with a discrepancy_type (P2I-14).",
                details={"field": "discrepancy_notes", "line": index},
            )
        if len(notes) > 1000:
            raise UnprocessableError(
                f"Line {index}: discrepancy_notes must be at most 1000 characters.",
                details={"field": "discrepancy_notes", "line": index},
            )
        return notes

    # -- GRNI journal ---------------------------------------------------------------

    def _grni_groups(
        self,
        order: PurchaseOrder,
        stock_prepared: builtins.list[_PreparedLine],
        *,
        receipt_date: date,
    ) -> dict[tuple[uuid.UUID, uuid.UUID, tuple[tuple[str, str], ...]], dict[str, Any]]:
        """Resolve Inventory/GRNI per stock line and group the GRNI amounts.

        Lines group by (accounts, PO-line dimension map) so the GRNI
        journal captures each receipt line's map (DIM-05) instead of
        averaging different maps into one total line.
        """

        determination = AccountDeterminationService(self._session)
        cache: dict[tuple[str, uuid.UUID], ResolvedAccount] = {}
        groups: dict[tuple[uuid.UUID, uuid.UUID, tuple[tuple[str, str], ...]], dict[str, Any]] = {}
        grni: ResolvedAccount | None = None
        for item in stock_prepared:
            key = ("INVENTORY", item.product.id)
            if key not in cache:
                cache[key] = determination.resolve(
                    ResolutionContext(
                        transaction_type="GOODS_RECEIPT",
                        role="INVENTORY",
                        warehouse_id=order.warehouse_id,
                        product_category_code=item.product.category_code,
                        product_id=item.product.id,
                    )
                )
            if grni is None:
                grni = determination.resolve(
                    ResolutionContext(
                        transaction_type="GOODS_RECEIPT",
                        role="GRNI",
                        on_date=receipt_date,
                    )
                )
            resolved = cache[key]
            if resolved.account is None or grni.account is None:
                raise UnprocessableError(
                    "Account determination did not resolve the Inventory/GRNI accounts.",
                    details={"field": "role", "reason": "unresolved_determination"},
                )
            dimensions = item.po_line.dimension_map()
            group_key = (resolved.account.id, grni.account.id, dimension_map_key(dimensions))
            group = groups.setdefault(
                group_key,
                {"amount": ZERO, "inventory": resolved, "grni": grni, "dimensions": dimensions},
            )
            group["amount"] = group["amount"] + item.line_net_amount
        return groups

    def _post_grni_journals(
        self,
        actor: str | ActorContext,
        *,
        receipt: GoodsReceipt,
        groups: dict[tuple[uuid.UUID, uuid.UUID, tuple[tuple[str, str], ...]], dict[str, Any]],
        document_date: date,
        request_id: str | None,
    ) -> builtins.list[JournalEntry]:
        """Post one Dr Inventory / Cr GRNI journal per resolved account/map group."""

        posting = JournalPostingService(self._session)
        dimension_validation = DimensionValidationService(self._session)
        # FX-01 / FX-05 (rule B): journal lines stay base-currency only, and
        # GRNI accrues at the receipt-date rate — fc divided by the header
        # rate, a byte-identical pass-through when the rate is NULL (GBP).
        currency_service = DocumentCurrencyService(self._session)
        rate = currency_service.header_rate(receipt)
        journals: builtins.list[JournalEntry] = []
        description = f"Goods receipt {receipt.document_number}"
        for index, ((inventory_id, grni_id, _key), group) in enumerate(
            sorted(groups.items()), start=1
        ):
            amount: Decimal = currency_service.base_amount(group["amount"], rate)
            if amount == 0:
                continue
            resolved: ResolvedAccount = group["inventory"]
            dimensions: dict[str, str] = group["dimensions"]
            # DIM-03: each side keeps only dimensions applicable to its
            # account type (both sides are balance sheet here, so a PL_ONLY
            # entry drops off entirely).
            grni_resolved: ResolvedAccount = group["grni"]
            assert resolved.account is not None and grni_resolved.account is not None
            inventory_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=resolved.account.account_type
            )
            grni_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=grni_resolved.account.account_type
            )
            journals.append(
                posting.post(
                    actor,
                    [
                        {
                            "account_id": inventory_id,
                            "debit": amount,
                            "credit": ZERO,
                            "description": description,
                            "dimensions": inventory_dimensions or None,
                        },
                        {
                            "account_id": grni_id,
                            "debit": ZERO,
                            "credit": amount,
                            "description": description,
                            "dimensions": grni_dimensions or None,
                        },
                    ],
                    document_date,
                    description,
                    source={
                        "source_type": "GOODS_RECEIPT",
                        "source_id": f"{receipt.id}:{index}",
                    },
                    today=document_date,
                    request_id=request_id,
                    allow_control=True,
                    allow_system=True,
                    determination=resolved,
                )
            )
        return journals

    # -- receipt charges (X-28) ------------------------------------------------------

    def _recalculate_receipt_charges(
        self,
        receipt: GoodsReceipt,
        po_charges: builtins.list[PurchaseOrderCharge],
        stock_prepared: builtins.list[_PreparedLine],
        *,
        minor_units: int = 2,
    ) -> builtins.list[GoodsReceiptCharge]:
        """Recalculate RECEIPT-per PO charges on the received stock lines.

        Order-level charges are never recalculated here. The recalculation
        uses the PO charge's snapshotted basis/rate (not the live
        definition), stores the snapshot linked to the source PO charge, and
        posts nothing: receipt charges never change WAC (P2P-12/X-28). A
        receipt with no stock lines recalculates nothing.
        """

        if not stock_prepared:
            return []
        basis_lines: builtins.list[dict[str, Any]] = [
            {
                "product": {
                    "id": item.po_line.product_id,
                    "sku": item.po_line.product_sku,
                    "gross_weight_kg": item.po_line.gross_weight_kg,
                    "unit_volume_m3": item.po_line.unit_volume_m3,
                    "product_type_code": item.po_line.product_type_code,
                },
                "product_type_code": item.po_line.product_type_code,
                "quantity": item.quantity,
            }
            for item in stock_prepared
        ]
        calculation = ChargeCalculationService(self._session)
        rows: builtins.list[GoodsReceiptCharge] = []
        for po_charge in po_charges:
            if po_charge.applies_per != "RECEIPT":
                continue
            outcome = calculation.calculate(
                {"basis": po_charge.basis, "rate": po_charge.rate}, basis_lines
            )
            row = GoodsReceiptCharge(
                goods_receipt_id=receipt.id,
                line_number=len(rows) + 1,
                charge_definition_id=po_charge.charge_definition_id,
                definition_code=po_charge.definition_code,
                definition_name=po_charge.definition_name,
                side=po_charge.side,
                basis=po_charge.basis,
                applies_per=po_charge.applies_per,
                rate=outcome.rate,
                basis_quantity=outcome.basis_quantity,
                amount=round_line_money(outcome.amount, minor_units),
                vat_code_id=po_charge.vat_code_id,
                vat_rate_pct=po_charge.vat_rate_pct,
                account_role=po_charge.account_role,
                resolved_account_id=po_charge.resolved_account_id,
                determination_rule_id=po_charge.determination_rule_id,
                source_fulfilment_type="RECEIPT",
                source_fulfilment_id=str(receipt.id),
                source_charge_id=po_charge.id,
            )
            self._session.add(row)
            rows.append(row)
        self._session.flush()
        return rows

    # -- discrepancies (P2P-11, P2P-14, P2P-16) ---------------------------------------

    def _raise_discrepancies(
        self,
        receipt: GoodsReceipt,
        line_rows: builtins.list[GoodsReceiptLine],
        prepared: builtins.list[_PreparedLine],
        *,
        login: str,
        user_id: uuid.UUID | None,
    ) -> builtins.list[ReceivingDiscrepancy]:
        rows: builtins.list[ReceivingDiscrepancy] = []
        for item, line_row in zip(prepared, line_rows, strict=True):
            if item.outside_tolerance:
                rows.append(
                    self._add_discrepancy(
                        receipt,
                        line_row,
                        item,
                        discrepancy_type="QUANTITY",
                        notes=(
                            f"Received {item.received_after} exceeds the ordered quantity "
                            f"{item.effective_ordered} (after closed-short) by "
                            f"{item.excess}, outside the configured over-receipt "
                            "tolerance; the receipt still posted (P2P-11)."
                        ),
                        login=login,
                        user_id=user_id,
                    )
                )
            if item.price_variance:
                rows.append(
                    self._add_discrepancy(
                        receipt,
                        line_row,
                        item,
                        discrepancy_type="PRICE",
                        notes=(
                            f"Recorded receipt cost {item.unit_cost} differs from the "
                            f"purchase order line cost {item.expected_unit_cost}; the "
                            "recorded cost drives WAC and GRNI (P2P-16)."
                        ),
                        login=login,
                        user_id=user_id,
                    )
                )
            if item.source.discrepancy_type is not None:
                rows.append(
                    self._add_discrepancy(
                        receipt,
                        line_row,
                        item,
                        discrepancy_type=item.source.discrepancy_type,
                        notes=item.discrepancy_notes or "",
                        login=login,
                        user_id=user_id,
                    )
                )
        self._session.flush()
        return rows

    def _add_discrepancy(
        self,
        receipt: GoodsReceipt,
        line_row: GoodsReceiptLine,
        item: _PreparedLine,
        *,
        discrepancy_type: str,
        notes: str,
        login: str,
        user_id: uuid.UUID | None,
    ) -> ReceivingDiscrepancy:
        row = ReceivingDiscrepancy(
            goods_receipt_id=receipt.id,
            goods_receipt_line_id=line_row.id,
            purchase_order_id=receipt.purchase_order_id,
            purchase_order_line_id=item.po_line.id,
            product_id=item.po_line.product_id,
            discrepancy_type=discrepancy_type,
            status="OPEN",
            ordered_quantity=item.effective_ordered,
            received_quantity=item.received_after
            if discrepancy_type == "QUANTITY"
            else item.quantity,
            quantity_variance=item.excess if discrepancy_type == "QUANTITY" else None,
            expected_unit_cost=item.expected_unit_cost if discrepancy_type == "PRICE" else None,
            recorded_unit_cost=item.unit_cost if discrepancy_type == "PRICE" else None,
            notes=notes,
            evidence_reference=item.evidence_reference
            if item.source.discrepancy_type is not None
            else None,
            recorded_by=login,
            recorded_by_user_id=user_id,
        )
        self._session.add(row)
        return row

    # -- helpers -----------------------------------------------------------------------

    @staticmethod
    def _validate_status(status: int) -> int:
        if status not in GOODS_RECEIPT_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(str(s) for s in GOODS_RECEIPT_STATUSES)}.",
                details={"field": "status"},
            )
        return status

    @staticmethod
    def _validate_discrepancy_status(status: str) -> str:
        cleaned = status.strip().upper()
        if cleaned not in DISCREPANCY_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(DISCREPANCY_STATUSES)}.",
                details={"field": "status"},
            )
        return cleaned

    @staticmethod
    def _validate_discrepancy_type(value: str) -> str:
        cleaned = value.strip().upper()
        if cleaned not in DISCREPANCY_TYPES:
            raise UnprocessableError(
                f"discrepancy_type must be one of {', '.join(DISCREPANCY_TYPES)}.",
                details={"field": "discrepancy_type"},
            )
        return cleaned

    @staticmethod
    def _clean_reference(reference: str | None) -> str | None:
        if reference is None:
            return None
        cleaned = reference.strip()
        if not cleaned:
            return None
        if len(cleaned) > 100:
            raise UnprocessableError(
                "reference must be at most 100 characters.", details={"field": "reference"}
            )
        return cleaned


__all__ = [
    "DiscrepancyRow",
    "GoodsReceiptService",
    "ReceiptLineInput",
]
