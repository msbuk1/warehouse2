"""Sales return service: the only write path for RMAs (feature 17).

O2C-33..36, R2R-20, R2R-49, DEC-24 (ADR-0042). A return requires an RMA
reference and a reason code; each line is stocked (disposition RESTOCK,
QUARANTINE or SCRAP) or a non-stocked credit-only RMA. Two separate
commands complete a return (R2R-20):

- ``record_receipt`` posts Stock IN through the stock engine at the
  chosen location/lot (exact lot/serial from the shipment allocation for
  traceable items, O2C-36; an untraceable tracked item needs a reason and
  the action is audited) valued at the original COGS unit cost
  (shipment-line snapshot, else stock-document line cost, else current
  WAC), with journal Dr Inventory / Cr COGS. QUARANTINE receives into the
  chosen (quarantine/virtual) location — the stock is on hand but its
  location type keeps it out of sellable pools downstream. SCRAP receives
  nothing and posts no journal: the cost already sits in COGS from the
  original shipment, which is the R2R-49 write-off for a non-restockable
  return (reason code mandatory on the return).
- ``issue_credit`` issues the linked credit note for the return lines
  through ``SalesInvoiceService.issue_credit_note``.

Completeness is derived: complete only when the stock receipt (where a
RESTOCK/QUARANTINE line requires it) and the credit note are both
recorded; non-stocked-only and scrap-only returns complete on credit
alone. Return quantities are capped at invoiced quantity net of prior
returns per sales-order line.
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
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.finance.dimensions.models import dimension_map_key
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
)
from app.domains.finance.ledger.models import Account
from app.domains.finance.ledger.service import JournalPostingService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.inventory.lots.models import InventoryLot
from app.domains.inventory.stock.models import StockDocumentLine
from app.domains.inventory.stock.services import MovementLine, StockPostingService
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.money import ZERO, round_line_money
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QuantityError, validate_quantity_precision
from app.domains.sales.fulfilment.models import SalesOrderAllocation, ShipmentLine
from app.domains.sales.invoices.models import (
    DISPOSITIONS,
    RETURN_STATUSES,
    SalesInvoice,
    SalesInvoiceLine,
    SalesReturn,
    SalesReturnLine,
)
from app.domains.sales.invoices.services import (
    CreditNoteLineInput,
    SalesInvoiceService,
)
from app.domains.sales.orders.models import SalesOrder, SalesOrderLine
from app.domains.sales.orders.services import SalesOrderService
from app.domains.warehouse.models import Location

register_document_prefix("SALES_RETURN", "RMA")

_TRANSACTION_TYPE = "SALES_RETURN"
_RECEIPT_DISPOSITIONS = ("RESTOCK", "QUARANTINE")


def _actor_parts(session: Session, actor: str | ActorContext) -> tuple[str, uuid.UUID | None]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id


def _clean_required(value: str | None, *, field: str, max_length: int) -> str:
    cleaned = value.strip() if isinstance(value, str) else ""
    if not cleaned:
        raise UnprocessableError(
            f"{field} is required.", details={"field": field, "reason": "required"}
        )
    if len(cleaned) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return cleaned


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


@dataclass(frozen=True)
class ReturnLineInput:
    """One requested return line (stocked disposition or non-stocked RMA)."""

    sales_order_line_id: uuid.UUID
    quantity: Decimal
    is_stocked: bool = True
    disposition: str | None = None
    sales_invoice_line_id: uuid.UUID | None = None
    shipment_line_id: uuid.UUID | None = None
    location_id: uuid.UUID | None = None
    lot_id: uuid.UUID | None = None
    lot_number: str | None = None
    serial_number: str | None = None
    untraceable_reason: str | None = None


@dataclass(frozen=True)
class ReceiptLineInput:
    """One physical receipt against a stocked return line."""

    sales_return_line_id: uuid.UUID
    location_id: uuid.UUID
    lot_id: uuid.UUID | None = None
    lot_number: str | None = None
    serial_number: str | None = None


class SalesReturnService:
    """Creates RMAs and records their stock receipt and credit note."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, sales_return_id: uuid.UUID) -> SalesReturn:
        """Load one return with lines, or 404."""
        row = self._session.execute(
            select(SalesReturn)
            .where(SalesReturn.id == sales_return_id)
            .options(selectinload(SalesReturn.lines))
        ).scalar_one_or_none()
        if row is None:
            raise NotFoundError("Sales return not found.")
        return row

    def list_returns(
        self,
        *,
        offset: int,
        limit: int,
        sales_order_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        status: str | None = None,
        search: str | None = None,
    ) -> tuple[builtins.list[SalesReturn], int]:
        """Page of returns (header only; detail loads lines)."""
        filters: builtins.list[Any] = []
        if sales_order_id is not None:
            filters.append(SalesReturn.sales_order_id == sales_order_id)
        if customer_id is not None:
            filters.append(SalesReturn.customer_id == customer_id)
        if status is not None:
            normalised = status.strip().upper()
            if normalised not in RETURN_STATUSES:
                raise UnprocessableError(
                    f"status must be one of {', '.join(RETURN_STATUSES)}.",
                    details={"field": "status"},
                )
            filters.append(SalesReturn.status == normalised)
        if search and search.strip():
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    SalesReturn.document_number.ilike(pattern),
                    SalesReturn.rma_reference.ilike(pattern),
                )
            )
        total = self._session.execute(
            select(func.count()).select_from(SalesReturn).where(*filters)
        ).scalar_one()
        rows = (
            self._session.execute(
                select(SalesReturn)
                .where(*filters)
                .order_by(SalesReturn.created_at.desc(), SalesReturn.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(rows), int(total)

    # -- create (O2C-33) ---------------------------------------------------------

    def create(
        self,
        actor: str | ActorContext,
        *,
        sales_order_id: uuid.UUID,
        rma_reference: str,
        reason_code: str,
        lines: builtins.list[ReturnLineInput],
        sales_invoice_id: uuid.UUID | None = None,
        reason_text: str | None = None,
        request_id: str | None = None,
    ) -> SalesReturn:
        """Open an RMA against a sales order (reason + disposition mandatory)."""

        login, _user_id = _actor_parts(self._session, actor)
        clean_rma = _clean_required(rma_reference, field="rma_reference", max_length=100)
        clean_reason_code = _clean_required(reason_code, field="reason_code", max_length=50)
        clean_reason_text = _clean_optional(reason_text, field="reason_text", max_length=500)
        if not lines:
            raise UnprocessableError(
                "A sales return needs at least one line.", details={"field": "lines"}
            )
        orders = SalesOrderService(self._session)
        order, so_lines, _charges = orders.lock_for_fulfilment(sales_order_id)
        assert order.customer_id is not None
        if sales_invoice_id is not None:
            invoice = self._session.get(SalesInvoice, sales_invoice_id)
            if invoice is None:
                raise UnprocessableError(
                    "sales_invoice_id does not reference an existing sales invoice.",
                    details={"field": "sales_invoice_id"},
                )
            if invoice.sales_order_id != order.id or invoice.invoice_type != "INVOICE":
                raise UnprocessableError(
                    "sales_invoice_id does not belong to this sales order.",
                    details={"field": "sales_invoice_id", "reason": "invoice_mismatch"},
                )
        prepared = self._prepare_create_lines(
            lines, order=order, so_lines=so_lines, sales_invoice_id=sales_invoice_id
        )
        number = DocumentNumberService(self._session).next_number("SALES_RETURN", date.today())
        # 32B sections 4.1 and 5: sales_return is one of the eight headers, so
        # its currency comes from the document it opens against (the sales
        # order) and is written only through DocumentCurrencyService. The table
        # has no date column, so the rate resolves at the creation date.
        currency_service = DocumentCurrencyService(self._session)
        order_currency = (order.currency_code or "GBP").strip().upper()
        currency_service.require_enabled(currency_code=order_currency)
        sales_return = SalesReturn(
            document_type="SALES_RETURN",
            document_number=number,
            status="OPEN",
            version=1,
            currency_code=order_currency,
            sales_order_id=order.id,
            sales_invoice_id=sales_invoice_id,
            customer_id=order.customer_id,
            warehouse_id=order.warehouse_id,
            rma_reference=clean_rma,
            reason_code=clean_reason_code,
            reason_text=clean_reason_text,
            source_document_type="SALES_ORDER",
            source_document_id=str(order.id),
            created_by=login,
            updated_by=login,
        )
        self._session.add(sales_return)
        self._session.flush()
        # 32B section 5: resolve and snapshot the header rate (no-op for the
        # base currency — NULL rate and source, byte-identical to before).
        currency_service.apply(
            actor=login,
            document=sales_return,
            currency_code=order_currency,
            document_date=date.today(),
            request_id=request_id,
            audit=self._audit,
        )
        for index, row in enumerate(prepared, start=1):
            self._session.add(
                SalesReturnLine(
                    sales_return_id=sales_return.id,
                    line_number=index,
                    **row,
                )
            )
        self._session.flush()
        for index, fields in enumerate(prepared, start=1):
            if fields.get("untraceable_reason"):
                self._audit.record(
                    actor=login,
                    action="sales_return.untraceable_line",
                    entity_type="sales_return",
                    entity_id=str(sales_return.id),
                    after={
                        "line_number": index,
                        "sales_order_line_id": str(fields["sales_order_line_id"]),
                        "untraceable_reason": fields["untraceable_reason"],
                    },
                    request_id=request_id,
                )
        self._audit.record(
            actor=login,
            action="sales_return.created",
            entity_type="sales_return",
            entity_id=str(sales_return.id),
            after={
                "document_number": number,
                "sales_order_id": str(order.id),
                "sales_order_number": order.document_number,
                "rma_reference": clean_rma,
                "reason_code": clean_reason_code,
                "sales_invoice_id": str(sales_invoice_id) if sales_invoice_id else None,
                "lines": len(prepared),
            },
            source_document_type="SALES_ORDER",
            source_document_id=str(order.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesReturnCreated",
            aggregate_type="sales_return",
            aggregate_id=str(sales_return.id),
            payload={
                "document_number": number,
                "sales_order_id": str(order.id),
                "rma_reference": clean_rma,
                "reason_code": clean_reason_code,
            },
            deduplication_key=f"sales-return:{sales_return.id}",
        )
        self._session.flush()
        return self.get(sales_return.id)

    def _prepare_create_lines(
        self,
        lines: builtins.list[ReturnLineInput],
        *,
        order: SalesOrder,
        so_lines: builtins.list[SalesOrderLine],
        sales_invoice_id: uuid.UUID | None,
    ) -> builtins.list[dict[str, Any]]:
        by_id = {line.id: line for line in so_lines}
        invoiced_by_so = self._live_invoiced_by_so_line(order.id)
        already_returned = self._already_returned_by_so_line()
        pending: dict[uuid.UUID, Decimal] = {}
        prepared: builtins.list[dict[str, Any]] = []
        for index, raw in enumerate(lines, start=1):
            so_line = by_id.get(raw.sales_order_line_id)
            if so_line is None:
                raise UnprocessableError(
                    f"Line {index}: sales_order_line_id does not belong to this sales order.",
                    details={
                        "field": "sales_order_line_id",
                        "line": index,
                        "reason": "so_line_not_found",
                    },
                )
            disposition = raw.disposition.strip().upper() if raw.disposition else None
            if raw.is_stocked:
                if disposition is None:
                    raise UnprocessableError(
                        f"Line {index}: a stocked return line requires a disposition "
                        "(RESTOCK, QUARANTINE or SCRAP, O2C-33).",
                        details={
                            "field": "disposition",
                            "line": index,
                            "reason": "disposition_required",
                        },
                    )
                if disposition not in DISPOSITIONS:
                    raise UnprocessableError(
                        f"Line {index}: disposition must be one of {', '.join(DISPOSITIONS)}.",
                        details={"field": "disposition", "line": index},
                    )
                if not so_line.is_stock_line:
                    raise UnprocessableError(
                        f"Line {index}: a non-stock line cannot be a stocked return; "
                        "record it as a non-stocked RMA (DEC-24).",
                        details={
                            "field": "is_stocked",
                            "line": index,
                            "reason": "non_stock_line_stocked_return",
                        },
                    )
            elif disposition is not None:
                raise UnprocessableError(
                    f"Line {index}: a non-stocked RMA line takes no disposition "
                    "(credit only, DEC-24).",
                    details={
                        "field": "disposition",
                        "line": index,
                        "reason": "non_stocked_disposition",
                    },
                )
            uom = self._session.get(Uom, so_line.uom_id)
            precision = uom.precision if uom is not None else 4
            try:
                quantity = validate_quantity_precision(
                    raw.quantity, precision, allow_zero=False, allow_negative=False
                )
            except QuantityError as exc:
                raise UnprocessableError(
                    f"Line {index}: {exc}", details={"field": "quantity", "line": index}
                ) from exc
            # Cap: invoiced net of prior returns on this SO line.
            invoiced_qty = invoiced_by_so.get(so_line.id, ZERO)
            returned_before = already_returned.get(so_line.id, ZERO) + pending.get(so_line.id, ZERO)
            if returned_before + quantity > invoiced_qty:
                raise UnprocessableError(
                    f"Line {index}: return quantity {returned_before + quantity} exceeds "
                    f"the invoiced quantity net of prior returns ({invoiced_qty}) for "
                    "this sales order line.",
                    details={
                        "field": "quantity",
                        "line": index,
                        "reason": "return_exceeds_invoiced",
                        "invoiced_quantity": str(invoiced_qty),
                        "returned_before": str(returned_before),
                    },
                )
            pending[so_line.id] = pending.get(so_line.id, ZERO) + quantity

            invoice_line_id = raw.sales_invoice_line_id
            if invoice_line_id is None and sales_invoice_id is not None:
                found = self._session.execute(
                    select(SalesInvoiceLine.id).where(
                        SalesInvoiceLine.sales_invoice_id == sales_invoice_id,
                        SalesInvoiceLine.sales_order_line_id == so_line.id,
                    )
                ).scalar_one_or_none()
                invoice_line_id = found
            if raw.sales_invoice_line_id is not None:
                invoice_line = self._session.get(SalesInvoiceLine, raw.sales_invoice_line_id)
                if invoice_line is None or invoice_line.sales_order_line_id != so_line.id:
                    raise UnprocessableError(
                        f"Line {index}: sales_invoice_line_id does not belong to this "
                        "sales order line.",
                        details={
                            "field": "sales_invoice_line_id",
                            "line": index,
                            "reason": "invoice_line_mismatch",
                        },
                    )
                invoice_line_id = invoice_line.id
            shipment_line_id = raw.shipment_line_id
            lot_id = raw.lot_id
            lot_number = _clean_optional(raw.lot_number, field="lot_number", max_length=100)
            serial_number = _clean_optional(
                raw.serial_number, field="serial_number", max_length=100
            )
            if shipment_line_id is not None:
                shipment_line = self._session.get(ShipmentLine, shipment_line_id)
                if shipment_line is None or shipment_line.sales_order_line_id != so_line.id:
                    raise UnprocessableError(
                        f"Line {index}: shipment_line_id does not belong to this sales order line.",
                        details={
                            "field": "shipment_line_id",
                            "line": index,
                            "reason": "shipment_line_mismatch",
                        },
                    )
                if lot_id is None and lot_number is None and serial_number is None:
                    # Exact lot/serial from the shipped allocation (O2C-36).
                    allocation = self._session.get(
                        SalesOrderAllocation, shipment_line.sales_order_allocation_id
                    )
                    if allocation is not None:
                        lot_id = allocation.lot_id
                        lot_number = allocation.lot_number
                        serial_number = allocation.serial_number
            product = self._session.get(Product, so_line.product_id)
            untraceable_reason = _clean_optional(
                raw.untraceable_reason, field="untraceable_reason", max_length=255
            )
            if (
                product is not None
                and (product.lot_tracked or product.serial_tracked)
                and raw.is_stocked
                and disposition in _RECEIPT_DISPOSITIONS
                and lot_id is None
                and not lot_number
                and not serial_number
                and not untraceable_reason
            ):
                raise UnprocessableError(
                    f"Line {index}: a traceable return must record its lot or serial "
                    "(from the shipment line) or carry an untraceable reason (O2C-36).",
                    details={
                        "field": "lot_number",
                        "line": index,
                        "reason": "traceability_required",
                    },
                )
            if raw.location_id is not None:
                location = self._session.get(Location, raw.location_id)
                if location is None:
                    raise UnprocessableError(
                        f"Line {index}: location_id does not exist.",
                        details={"field": "location_id", "line": index},
                    )
            prepared.append(
                {
                    "sales_order_line_id": so_line.id,
                    "sales_invoice_line_id": invoice_line_id,
                    "shipment_line_id": shipment_line_id,
                    "product_id": so_line.product_id,
                    "product_sku": so_line.product_sku,
                    "product_type_code": so_line.product_type_code,
                    "is_stocked": raw.is_stocked,
                    "disposition": disposition,
                    "quantity": quantity,
                    "quantity_stock_uom": quantity * so_line.sales_uom_conversion,
                    "warehouse_id": so_line.warehouse_id or order.warehouse_id,
                    "location_id": raw.location_id,
                    "lot_id": lot_id,
                    "lot_number": lot_number,
                    "serial_number": serial_number,
                    "untraceable_reason": untraceable_reason,
                    "unit_cost": None,
                    "stock_document_line_id": None,
                    "credited_quantity": ZERO,
                }
            )
        return prepared

    # -- stock receipt (R2R-20/49) ----------------------------------------------------

    def record_receipt(
        self,
        actor: str | ActorContext,
        sales_return_id: uuid.UUID,
        *,
        lines: builtins.list[ReceiptLineInput],
        document_date: date | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesReturn:
        """Receive stocked RESTOCK/QUARANTINE lines into stock (Stock IN)."""

        login, _user_id = _actor_parts(self._session, actor)
        effective_date = document_date or today or date.today()
        sales_return = self._session.execute(
            select(SalesReturn)
            .where(SalesReturn.id == sales_return_id)
            .with_for_update()
            .options(selectinload(SalesReturn.lines))
        ).scalar_one_or_none()
        if sales_return is None:
            raise NotFoundError("Sales return not found.")
        if sales_return.status == "CANCELLED":
            raise ConflictError(
                "A cancelled sales return cannot be received.",
                details={"field": "status", "reason": "return_cancelled"},
            )
        if sales_return.stock_document_id is not None:
            raise ConflictError(
                "This sales return has already been received.",
                details={"field": "status", "reason": "already_received"},
            )
        receivable = [
            line
            for line in sales_return.lines
            if line.is_stocked and line.disposition in _RECEIPT_DISPOSITIONS
        ]
        if not receivable:
            raise UnprocessableError(
                "This return has no stocked lines to receive (SCRAP and non-stocked "
                "lines never restock).",
                details={"field": "lines", "reason": "nothing_to_receive"},
            )
        by_id = {line.id: line for line in receivable}
        requested: dict[uuid.UUID, ReceiptLineInput] = {}
        for index, raw in enumerate(lines, start=1):
            line = by_id.get(raw.sales_return_line_id)
            if line is None:
                raise UnprocessableError(
                    f"Line {index}: sales_return_line_id is not a receivable stocked "
                    "line on this return.",
                    details={
                        "field": "sales_return_line_id",
                        "line": index,
                        "reason": "line_not_receivable",
                    },
                )
            requested[line.id] = raw
        missing = [line.line_number for line in receivable if line.id not in requested]
        if missing:
            raise UnprocessableError(
                f"The receipt must cover every RESTOCK/QUARANTINE line; missing lines {missing}.",
                details={"field": "lines", "reason": "receipt_lines_missing"},
            )

        warehouses = {line.warehouse_id or sales_return.warehouse_id for line in receivable}
        if len(warehouses) != 1 or None in warehouses:
            raise UnprocessableError(
                "Return lines must share one warehouse to receive together.",
                details={"field": "warehouse_id", "reason": "multiple_warehouses"},
            )
        warehouse_id = next(iter(warehouses))
        assert warehouse_id is not None

        movement_lines: builtins.list[MovementLine] = []
        costs: dict[uuid.UUID, Decimal] = {}
        for line in receivable:
            raw = requested[line.id]
            location = self._session.get(Location, raw.location_id)
            if location is None or location.warehouse_id != warehouse_id:
                raise UnprocessableError(
                    f"Return line {line.line_number}: location does not belong to the "
                    "return warehouse.",
                    details={"field": "location_id", "line": line.line_number},
                )
            product = self._session.get(Product, line.product_id)
            assert product is not None
            if product.serial_tracked and line.quantity_stock_uom != Decimal("1"):
                raise UnprocessableError(
                    f"Return line {line.line_number}: a serialised unit returns one unit per line.",
                    details={"field": "quantity", "line": line.line_number},
                )
            cost = self._original_cogs_unit_cost(line, product)
            costs[line.id] = cost
            lot_id = raw.lot_id or line.lot_id
            lot_number = (
                _clean_optional(raw.lot_number, field="lot_number", max_length=100)
                or line.lot_number
            )
            serial_number = (
                _clean_optional(raw.serial_number, field="serial_number", max_length=100)
                or line.serial_number
            )
            expiry_date = None
            if lot_id is not None:
                lot_row = self._session.get(InventoryLot, lot_id)
                expiry_date = lot_row.expiry_date if lot_row is not None else None
            so_line = self._session.get(SalesOrderLine, line.sales_order_line_id)
            movement_lines.append(
                MovementLine(
                    product_id=line.product_id,
                    quantity=line.quantity_stock_uom,
                    location_id=raw.location_id,
                    unit_cost=cost,
                    lot_id=lot_id,
                    lot_number=lot_number,
                    serial_number=serial_number,
                    expiry_date=expiry_date,
                    dimensions=(so_line.dimension_map() or None) if so_line is not None else None,
                )
            )
            line.location_id = raw.location_id
            if lot_id is not None:
                line.lot_id = lot_id
            if lot_number:
                line.lot_number = lot_number
            if serial_number:
                line.serial_number = serial_number
            line.unit_cost = cost

        stock_document = StockPostingService(self._session).post_in(
            actor,
            warehouse_id=warehouse_id,
            lines=movement_lines,
            source_type="SALES_RETURN",
            source_id=str(sales_return.id),
            request_id=request_id,
            today=effective_date,
            allow_existing_serial=True,
        )
        stock_rows = sorted(stock_document.lines, key=lambda row: row.line_number)
        if len(stock_rows) == len(receivable):
            for line, stock_row in zip(receivable, stock_rows, strict=True):
                line.stock_document_line_id = stock_row.id

        journal = self._post_restock_journal(
            actor,
            sales_return=sales_return,
            receivable=receivable,
            costs=costs,
            warehouse_id=warehouse_id,
            document_date=effective_date,
            request_id=request_id,
        )
        now = datetime.now(UTC)
        sales_return.stock_document_id = stock_document.id
        sales_return.stock_journal_entry_id = journal.id if journal is not None else None
        sales_return.received_by = login
        sales_return.received_at = now
        sales_return.version += 1
        sales_return.updated_by = login
        self._refresh_status(sales_return)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_return.received",
            entity_type="sales_return",
            entity_id=str(sales_return.id),
            after={
                "document_number": sales_return.document_number,
                "stock_document_id": str(stock_document.id),
                "stock_journal_entry_id": str(journal.id) if journal is not None else None,
                "status": sales_return.status,
                "lines": len(receivable),
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesReturnReceived",
            aggregate_type="sales_return",
            aggregate_id=str(sales_return.id),
            payload={
                "document_number": sales_return.document_number,
                "stock_document_id": str(stock_document.id),
                "status": sales_return.status,
            },
            deduplication_key=f"sales-return-received:{sales_return.id}",
        )
        self._session.flush()
        return self.get(sales_return.id)

    def _original_cogs_unit_cost(self, line: SalesReturnLine, product: Product) -> Decimal:
        """Original COGS/WAC for restock valuation (R2R-49)."""
        if line.shipment_line_id is not None:
            shipment_line = self._session.get(ShipmentLine, line.shipment_line_id)
            if shipment_line is not None and shipment_line.cogs_unit_cost is not None:
                return shipment_line.cogs_unit_cost
            if shipment_line is not None and shipment_line.stock_document_line_id is not None:
                stock_line = self._session.get(
                    StockDocumentLine, shipment_line.stock_document_line_id
                )
                if stock_line is not None and stock_line.unit_cost is not None:
                    return stock_line.unit_cost
        return product.wac

    def _post_restock_journal(
        self,
        actor: str | ActorContext,
        *,
        sales_return: SalesReturn,
        receivable: builtins.list[SalesReturnLine],
        costs: dict[uuid.UUID, Decimal],
        warehouse_id: uuid.UUID,
        document_date: date,
        request_id: str | None,
    ) -> Any:
        """Dr Inventory / Cr COGS at original COGS, grouped by account/map.

        DIM-05: each line carries its original sales-order line's dimension
        map, grouped by (account, side, map).
        """
        determination = AccountDeterminationService(self._session)
        cache: dict[tuple[str, uuid.UUID], tuple[Account, Account]] = {}
        aggregated: dict[tuple[uuid.UUID, str, tuple[tuple[str, str], ...]], list[Any]] = {}
        so_dimensions: dict[uuid.UUID, dict[str, str]] = {}
        dimension_validation = DimensionValidationService(self._session)

        def add(
            account: Account,
            *,
            debit: Decimal = ZERO,
            credit: Decimal = ZERO,
            dimensions: dict[str, str] | None = None,
        ) -> None:
            amount = debit if debit else credit
            if amount == 0:
                return
            side = "D" if debit else "C"
            line_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=account.account_type
            )
            key = (account.id, side, dimension_map_key(line_dimensions))
            bucket = aggregated.setdefault(key, [account, ZERO, line_dimensions])
            bucket[1] = bucket[1] + amount

        for line in receivable:
            amount = round_line_money(line.quantity_stock_uom * costs[line.id])
            if amount == 0:
                continue
            key = ("X", line.product_id)
            if key not in cache:
                product = self._session.get(Product, line.product_id)
                assert product is not None
                inventory = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="INVENTORY",
                        warehouse_id=warehouse_id,
                        product_category_code=product.category_code,
                        product_id=product.id,
                        on_date=document_date,
                    )
                )
                cogs = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="COGS",
                        warehouse_id=warehouse_id,
                        product_category_code=product.category_code,
                        product_id=product.id,
                        on_date=document_date,
                    )
                )
                assert inventory.account is not None and cogs.account is not None
                cache[key] = (inventory.account, cogs.account)
            inventory_account, cogs_account = cache[key]
            if line.sales_order_line_id not in so_dimensions:
                so_line = self._session.get(SalesOrderLine, line.sales_order_line_id)
                so_dimensions[line.sales_order_line_id] = (
                    so_line.dimension_map() if so_line is not None else {}
                )
            line_dimensions = so_dimensions[line.sales_order_line_id]
            add(inventory_account, debit=amount, dimensions=line_dimensions)
            add(cogs_account, credit=amount, dimensions=line_dimensions)
        if not aggregated:
            return None
        description = f"Sales return restock {sales_return.document_number}"
        journal_lines: builtins.list[dict[str, Any]] = []
        for (account_id, side, _dim_key), (account, amount, line_dimensions) in sorted(
            aggregated.items(), key=lambda pair: (pair[1][0].code, pair[0][1], pair[0][2])
        ):
            _ = account_id
            journal_line: dict[str, Any] = {
                "account_id": account.id,
                "debit": amount if side == "D" else ZERO,
                "credit": amount if side == "C" else ZERO,
                "description": description,
            }
            if line_dimensions:
                journal_line["dimensions"] = dict(line_dimensions)
            journal_lines.append(journal_line)
        return JournalPostingService(self._session).post(
            actor,
            journal_lines,
            document_date,
            description,
            source={"source_type": "SALES_RETURN", "source_id": str(sales_return.id)},
            today=document_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )

    # -- credit note (R2R-20 second half) ------------------------------------------------

    def issue_credit(
        self,
        actor: str | ActorContext,
        sales_return_id: uuid.UUID,
        *,
        document_date: date | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesReturn:
        """Issue the linked credit note for the not-yet-credited lines."""

        login, _user_id = _actor_parts(self._session, actor)
        sales_return = self._session.execute(
            select(SalesReturn)
            .where(SalesReturn.id == sales_return_id)
            .with_for_update()
            .options(selectinload(SalesReturn.lines))
        ).scalar_one_or_none()
        if sales_return is None:
            raise NotFoundError("Sales return not found.")
        if sales_return.status == "CANCELLED":
            raise ConflictError(
                "A cancelled sales return cannot be credited.",
                details={"field": "status", "reason": "return_cancelled"},
            )
        if sales_return.credit_note_id is not None:
            raise ConflictError(
                "This sales return has already been credited.",
                details={"field": "status", "reason": "already_credited"},
            )
        credit_lines_input, original = self._resolve_credit_lines(sales_return)
        credit_note = SalesInvoiceService(self._session).issue_credit_note(
            actor,
            original_invoice_id=original.id,
            lines=credit_lines_input,
            document_date=document_date,
            request_id=request_id,
            today=today,
        )
        now = datetime.now(UTC)
        sales_return.credit_note_id = credit_note.id
        sales_return.credited_by = login
        sales_return.credited_at = now
        for line in sales_return.lines:
            line.credited_quantity = line.quantity
        sales_return.version += 1
        sales_return.updated_by = login
        self._refresh_status(sales_return)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_return.credited",
            entity_type="sales_return",
            entity_id=str(sales_return.id),
            after={
                "document_number": sales_return.document_number,
                "credit_note_id": str(credit_note.id),
                "credit_note_number": credit_note.document_number,
                "status": sales_return.status,
            },
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesReturnCredited",
            aggregate_type="sales_return",
            aggregate_id=str(sales_return.id),
            payload={
                "document_number": sales_return.document_number,
                "credit_note_id": str(credit_note.id),
                "status": sales_return.status,
            },
            deduplication_key=f"sales-return-credited:{sales_return.id}",
        )
        self._session.flush()
        return self.get(sales_return.id)

    def _resolve_credit_lines(
        self, sales_return: SalesReturn
    ) -> tuple[builtins.list[CreditNoteLineInput], SalesInvoice]:
        """Map return lines to original-invoice lines of one invoice."""
        original: SalesInvoice | None = None
        if sales_return.sales_invoice_id is not None:
            original = self._session.get(SalesInvoice, sales_return.sales_invoice_id)
        inputs: builtins.list[CreditNoteLineInput] = []
        candidate_ids: builtins.list[uuid.UUID] = []
        for line in sales_return.lines:
            remaining = line.quantity - line.credited_quantity
            if remaining <= 0:
                continue
            invoice_line_id = line.sales_invoice_line_id
            if invoice_line_id is None:
                # Find this SO line on a live invoice for the order.
                row = self._session.execute(
                    select(SalesInvoiceLine)
                    .join(SalesInvoice, SalesInvoiceLine.sales_invoice_id == SalesInvoice.id)
                    .where(
                        SalesInvoice.sales_order_id == sales_return.sales_order_id,
                        SalesInvoice.invoice_type == "INVOICE",
                        SalesInvoice.status != "VOID",
                        SalesInvoiceLine.sales_order_line_id == line.sales_order_line_id,
                    )
                    .order_by(SalesInvoiceLine.line_number)
                ).scalar_one_or_none()
                if row is None:
                    raise UnprocessableError(
                        f"Return line {line.line_number}: no live sales invoice line "
                        "exists to credit against.",
                        details={
                            "field": "sales_invoice_line_id",
                            "line": line.line_number,
                            "reason": "invoice_line_not_found",
                        },
                    )
                invoice_line_id = row.id
                candidate_ids.append(row.sales_invoice_id)
            else:
                row = self._session.get(SalesInvoiceLine, invoice_line_id)
                assert row is not None
                candidate_ids.append(row.sales_invoice_id)
            inputs.append(
                CreditNoteLineInput(sales_invoice_line_id=invoice_line_id, quantity=remaining)
            )
        if not inputs:
            raise UnprocessableError(
                "This sales return has no uncredited quantity.",
                details={"field": "lines", "reason": "nothing_to_credit"},
            )
        if original is None:
            distinct = set(candidate_ids)
            if len(distinct) != 1:
                raise UnprocessableError(
                    "The return lines span more than one sales invoice; credit each "
                    "invoice separately (record sales_invoice_id per return).",
                    details={"field": "sales_invoice_id", "reason": "multiple_originals"},
                )
            original = self._session.get(SalesInvoice, next(iter(distinct)))
        assert original is not None
        return inputs, original

    # -- helpers ---------------------------------------------------------------------------

    def _refresh_status(self, sales_return: SalesReturn) -> None:
        """Derive OPEN/RECEIVED/CREDITED/COMPLETE (R2R-20)."""
        if sales_return.status == "CANCELLED":
            return
        if sales_return.is_complete:
            sales_return.status = "COMPLETE"
            if sales_return.completed_at is None:
                sales_return.completed_at = datetime.now(UTC)
        elif sales_return.stock_document_id is not None:
            sales_return.status = "RECEIVED"
        elif sales_return.credit_note_id is not None:
            sales_return.status = "CREDITED"
        else:
            sales_return.status = "OPEN"

    def _live_invoiced_by_so_line(self, sales_order_id: uuid.UUID) -> dict[uuid.UUID, Decimal]:
        rows = self._session.execute(
            select(SalesInvoiceLine.sales_order_line_id, SalesInvoiceLine.quantity)
            .join(SalesInvoice, SalesInvoiceLine.sales_invoice_id == SalesInvoice.id)
            .where(
                SalesInvoice.sales_order_id == sales_order_id,
                SalesInvoice.invoice_type == "INVOICE",
                SalesInvoice.status != "VOID",
            )
        ).all()
        totals: dict[uuid.UUID, Decimal] = {}
        for line_id, qty in rows:
            totals[line_id] = totals.get(line_id, ZERO) + Decimal(str(qty))
        return totals

    def _already_returned_by_so_line(self) -> dict[uuid.UUID, Decimal]:
        rows = self._session.execute(
            select(SalesReturnLine.sales_order_line_id, SalesReturnLine.quantity)
            .join(SalesReturn, SalesReturnLine.sales_return_id == SalesReturn.id)
            .where(SalesReturn.status != "CANCELLED")
        ).all()
        totals: dict[uuid.UUID, Decimal] = {}
        for line_id, qty in rows:
            totals[line_id] = totals.get(line_id, ZERO) + Decimal(str(qty))
        return totals


__all__ = [
    "ReceiptLineInput",
    "ReturnLineInput",
    "SalesReturnService",
]
