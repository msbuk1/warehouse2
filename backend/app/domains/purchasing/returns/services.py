"""Purchase return service: the only write path for returns (feature 12).

One write path per aggregate (X-12): routes call
``PurchaseReturnService`` and nothing else writes ``purchase_return*`` /
``debit_note*`` rows. ``post`` is one transaction (P2P-23, R2R-26/48):
validate the original receipt/invoice lines (same purchase order line,
receipt on a posted GRN, invoice line live), enforce cumulative caps —
returned quantity per receipt line and per invoice line, net of prior
POSTED returns, never above what was received/invoiced — resolve the
accounting date through feature 06's AP cutoff
(``resolve_accounting_date("AP", ...)``, R2R-52/54: document date
preserved, late flag when it moves), issue stock OUT through
``StockPostingService`` (location/lot defaulting from the original GRN
line), create the return and its debit note, and post the debit-note
journal with every account resolved through feature 06A: Dr AP at the
original invoice gross, Cr Inventory at the original receipt cost,
Cr VAT Input, and the signed difference (invoice net minus receipt net)
to PPV (R2R-48). Audit + outbox close the transaction.

``reverse`` is the correction path (same reversal rules as receipts):
stock IN back through the stock engine's own reversal, the linked journal
reversed, return and debit note marked REVERSED. Reversed returns no
longer count against the cumulative caps.

``SupplierPerformanceService`` derives performance read-only from posted
records (P2P-24); it writes nothing and holds no editable fields.

Services flush without committing so routes complete the idempotency
record in the same transaction (X-10); any failure rolls back everything.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.finance.dimensions.models import dimension_map_key
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.models import Account, JournalEntry
from app.domains.finance.ledger.service import (
    FiscalCalendarService,
    JournalPostingService,
)
from app.domains.finance.payments.models import PartyCredit, PaymentAllocation
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.inventory.stock.services import MovementLine, StockPostingService
from app.domains.partners.models import Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import ZERO, line_vat, round_line_money, sum_line_totals
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import (
    QuantityError,
    validate_quantity_precision,
)
from app.domains.purchasing.invoices.models import (
    PurchaseInvoice,
    PurchaseInvoiceLine,
)
from app.domains.purchasing.orders.models import PurchaseOrder, PurchaseOrderLine
from app.domains.purchasing.receiving.models import (
    STATUS_POSTED as RECEIPT_STATUS_POSTED,
)
from app.domains.purchasing.receiving.models import GoodsReceipt, GoodsReceiptLine
from app.domains.purchasing.returns.models import (
    PURCHASE_RETURN_STATUSES,
    DebitNote,
    DebitNoteLine,
    PurchaseReturn,
    PurchaseReturnLine,
)
from app.domains.warehouse.models import Location

register_document_prefix("PURCHASE_RETURN", "PRT")
register_document_prefix("DEBIT_NOTE", "DBN")

_TRANSACTION_TYPE = "PURCHASE_INVOICE"

_RETURN_SORT_COLUMNS: dict[str, Any] = {
    "document_number": PurchaseReturn.document_number,
    "document_date": PurchaseReturn.document_date,
    "accounting_date": PurchaseReturn.accounting_date,
    "grand_total": PurchaseReturn.grand_total,
    "created_at": PurchaseReturn.created_at,
}
_RETURN_FILTER_FIELDS = frozenset(
    {"status", "purchase_order_id", "purchase_invoice_id", "supplier_id", "is_late"}
)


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
class ReturnLineInput:
    """One requested return line against original receipt/invoice lines."""

    goods_receipt_line_id: uuid.UUID
    purchase_invoice_line_id: uuid.UUID
    quantity: Decimal
    location_id: uuid.UUID | None = None
    lot_id: uuid.UUID | None = None


@dataclass
class _PreparedReturnLine:
    source: ReturnLineInput
    grn_line: GoodsReceiptLine
    invoice_line: PurchaseInvoiceLine
    po_line: PurchaseOrderLine
    quantity: Decimal
    location_id: uuid.UUID | None
    lot_id: uuid.UUID | None
    lot_number: str | None
    serial_number: str | None
    invoice_unit_cost: Decimal
    receipt_unit_cost: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    inventory_amount: Decimal
    price_variance_amount: Decimal
    vat_account: ResolvedAccount | None = None
    ppv_account: ResolvedAccount | None = None
    inventory_account: ResolvedAccount | None = None


class PurchaseReturnService:
    """Posts and reverses purchase returns with their debit notes."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, purchase_return_id: uuid.UUID) -> PurchaseReturn:
        """Load one return with lines and its debit note, or 404."""
        row = self._session.execute(
            select(PurchaseReturn)
            .where(PurchaseReturn.id == purchase_return_id)
            .options(
                selectinload(PurchaseReturn.lines),
                selectinload(PurchaseReturn.debit_note).selectinload(DebitNote.lines),
            )
        ).scalar_one_or_none()
        if row is None:
            raise NotFoundError("Purchase return not found.")
        return row

    def list_returns(
        self,
        *,
        offset: int,
        limit: int,
        purchase_order_id: uuid.UUID | None = None,
        purchase_invoice_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        status: str | None = None,
        is_late: bool | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[PurchaseReturn], int]:
        """Page of returns (header only; detail loads lines/debit note)."""

        filters: builtins.list[Any] = []
        if purchase_order_id is not None:
            filters.append(PurchaseReturn.purchase_order_id == purchase_order_id)
        if purchase_invoice_id is not None:
            filters.append(PurchaseReturn.purchase_invoice_id == purchase_invoice_id)
        if supplier_id is not None:
            filters.append(PurchaseReturn.supplier_id == supplier_id)
        if status is not None:
            filters.append(PurchaseReturn.status == self._validate_status(status))
        if is_late is not None:
            filters.append(PurchaseReturn.is_late.is_(is_late))
        if search and search.strip():
            filters.append(PurchaseReturn.document_number.ilike(f"%{search.strip()}%"))
        if date_from is not None:
            filters.append(PurchaseReturn.document_date >= date_from)
        if date_to is not None:
            filters.append(PurchaseReturn.document_date <= date_to)
        for field_name, value in parse_filter_terms(filter, _RETURN_FILTER_FIELDS):
            if field_name == "status":
                filters.append(PurchaseReturn.status == self._validate_status(value))
            elif field_name == "purchase_order_id":
                filters.append(
                    PurchaseReturn.purchase_order_id == parse_uuid(value, field="purchase_order_id")
                )
            elif field_name == "purchase_invoice_id":
                filters.append(
                    PurchaseReturn.purchase_invoice_id
                    == parse_uuid(value, field="purchase_invoice_id")
                )
            elif field_name == "supplier_id":
                filters.append(PurchaseReturn.supplier_id == parse_uuid(value, field="supplier_id"))
            elif field_name == "is_late":
                filters.append(PurchaseReturn.is_late.is_(parse_bool(value, field="is_late")))
        total = self._session.execute(
            select(func.count()).select_from(PurchaseReturn).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _RETURN_SORT_COLUMNS,
            default=[PurchaseReturn.document_date.desc(), PurchaseReturn.id],
        )
        rows = (
            self._session.execute(
                select(PurchaseReturn)
                .where(*filters)
                .order_by(*ordering, PurchaseReturn.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(rows), int(total)

    # -- post (P2P-23, R2R-26/48/52/54, X-27) -------------------------------------

    def post(
        self,
        actor: str | ActorContext,
        *,
        lines: builtins.list[ReturnLineInput],
        document_date: date | None = None,
        reference: str | None = None,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PurchaseReturn:
        """Post one purchase return + debit note atomically."""

        login, _user_id = _actor_parts(self._session, actor)
        resolved_today = today or date.today()
        effective_document_date = document_date or resolved_today
        clean_reference = _clean_ref(reference)
        if clean_reference is not None and len(clean_reference) > 100:
            raise UnprocessableError(
                "reference must be at most 100 characters.", details={"field": "reference"}
            )
        # Feature 32 slice 2: the section 15 gate first — refused before any
        # exchange_rate row is read — then the return's currency. A return
        # corrects one purchase invoice, so it takes that invoice's currency
        # (the mirror of a sales credit note taking its original invoice's);
        # a differing currency_code is refused, never silently relabelled.
        currency_service = DocumentCurrencyService(self._session)
        requested_currency = (
            (currency_code or self._source_currency(lines) or "GBP").strip().upper()
        )
        currency_service.require_enabled(
            currency_code=requested_currency,
            explicit_rate=exchange_rate is not None or rate_source is not None,
        )
        minor_units = currency_service.minor_units_for(requested_currency)
        prepared, order, invoice = self._prepare_lines(lines, minor_units=minor_units)
        if requested_currency != invoice.currency_code:
            raise UnprocessableError(
                "A purchase return takes its currency from the purchase invoice "
                "it corrects and cannot be posted in another one.",
                details={
                    "field": "currency_code",
                    "currency_code": requested_currency,
                    "purchase_invoice_currency_code": invoice.currency_code,
                },
            )
        resolved_date = FiscalCalendarService(self._session).resolve_accounting_date(
            "AP", effective_document_date, today=resolved_today
        )
        self._resolve_accounts(order, invoice, prepared, document_date=effective_document_date)

        net_total = sum_line_totals((item.net_amount for item in prepared), minor_units=minor_units)
        vat_total = sum_line_totals((item.vat_amount for item in prepared), minor_units=minor_units)
        inventory_total = sum_line_totals(
            (item.inventory_amount for item in prepared), minor_units=minor_units
        )
        ppv_total = sum_line_totals(
            (item.price_variance_amount for item in prepared), minor_units=minor_units
        )
        grand_total = sum_line_totals([net_total, vat_total], minor_units=minor_units)
        total_quantity = sum((item.quantity for item in prepared), ZERO)
        # Rule B (32B D-B7): the stock-valued twins convert at the receipt's
        # own rate, one rate per source receipt, not at the return's header
        # rate. Rule A totals are converted from their components below.
        receipt_rates = self._receipt_rates(prepared)
        inventory_total_base = sum(
            (
                currency_service.base_amount(item.inventory_amount, receipt_rate)
                for item, receipt_rate in zip(prepared, receipt_rates, strict=True)
            ),
            ZERO,
        )
        ppv_total_base = sum(
            (
                currency_service.base_amount(item.price_variance_amount, receipt_rate)
                for item, receipt_rate in zip(prepared, receipt_rates, strict=True)
            ),
            ZERO,
        )
        assert order.warehouse_id is not None

        documents = DocumentNumberService(self._session)
        return_number = documents.next_number("PURCHASE_RETURN", effective_document_date)
        debit_number = documents.next_number("DEBIT_NOTE", effective_document_date)
        ret = PurchaseReturn(
            document_type="PURCHASE_RETURN",
            document_number=return_number,
            status="POSTED",
            version=1,
            currency_code=requested_currency,
            purchase_order_id=order.id,
            purchase_invoice_id=invoice.id,
            supplier_id=invoice.supplier_id,
            warehouse_id=order.warehouse_id,
            reference=clean_reference,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            is_late=resolved_date.is_late,
            total_quantity=total_quantity,
            net_total=net_total,
            vat_total=vat_total,
            grand_total=grand_total,
            inventory_total=inventory_total,
            ppv_total=ppv_total,
            source_document_type="PURCHASE_INVOICE",
            source_document_id=str(invoice.id),
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
        )
        # 32B section 5: the one write path for the four rate fields, then
        # the header's base twins frozen from the same converted components
        # the journal posts — rule A for net/VAT/grand, rule B for the
        # stock-valued inventory and PPV twins computed above.
        currency_service.apply(
            actor=actor,
            document=ret,
            currency_code=requested_currency,
            document_date=effective_document_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            request_id=request_id,
            audit=self._audit,
        )
        rate = currency_service.header_rate(ret)
        net_total_base = currency_service.base_total((item.net_amount for item in prepared), rate)
        vat_total_base = currency_service.base_total((item.vat_amount for item in prepared), rate)
        ret.net_total_base = net_total_base
        ret.vat_total_base = vat_total_base
        ret.inventory_total_base = inventory_total_base
        ret.ppv_total_base = ppv_total_base
        currency_service.apply_base_twins(
            ret,
            rate,
            (),
            grand_field="grand_total",
            grand_from=("net_total", "vat_total"),
        )
        self._session.add(ret)
        self._session.flush()
        debit = DebitNote(
            document_type="DEBIT_NOTE",
            document_number=debit_number,
            status="POSTED",
            version=1,
            # The debit note mirrors its return exactly: same currency, same
            # snapshotted rate and the same base-currency twin totals.
            currency_code=ret.currency_code,
            exchange_rate=ret.exchange_rate,
            rate_source=ret.rate_source,
            forward_contract_ref=ret.forward_contract_ref,
            purchase_return_id=ret.id,
            purchase_invoice_id=invoice.id,
            supplier_id=invoice.supplier_id,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            is_late=resolved_date.is_late,
            net_total=net_total,
            vat_total=vat_total,
            grand_total=grand_total,
            inventory_total=inventory_total,
            ppv_total=ppv_total,
            net_total_base=ret.net_total_base,
            vat_total_base=ret.vat_total_base,
            grand_total_base=ret.grand_total_base,
            inventory_total_base=ret.inventory_total_base,
            ppv_total_base=ret.ppv_total_base,
            source_document_type="PURCHASE_RETURN",
            source_document_id=str(ret.id),
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
        )
        self._session.add(debit)
        self._session.flush()
        return_lines: builtins.list[PurchaseReturnLine] = []
        for index, item in enumerate(prepared, start=1):
            row = PurchaseReturnLine(
                purchase_return_id=ret.id,
                line_number=index,
                goods_receipt_line_id=item.grn_line.id,
                purchase_invoice_line_id=item.invoice_line.id,
                purchase_order_line_id=item.po_line.id,
                product_id=item.invoice_line.product_id,
                product_sku=item.invoice_line.product_sku,
                product_description=item.invoice_line.product_description,
                product_type_code=item.invoice_line.product_type_code,
                uom_id=item.invoice_line.uom_id,
                uom_code=item.invoice_line.uom_code,
                quantity=item.quantity,
                invoice_unit_cost=item.invoice_unit_cost,
                receipt_unit_cost=item.receipt_unit_cost,
                net_amount=item.net_amount,
                vat_code_id=item.invoice_line.vat_code_id,
                vat_rate_pct=item.invoice_line.vat_rate_pct,
                vat_amount=item.vat_amount,
                gross_amount=round_line_money(item.net_amount + item.vat_amount),
                inventory_amount=item.inventory_amount,
                price_variance_amount=item.price_variance_amount,
                location_id=item.location_id,
                lot_id=item.lot_id,
                lot_number=item.lot_number,
                serial_number=item.serial_number,
            )
            self._session.add(row)
            return_lines.append(row)
        self._session.flush()
        for index, (item, row) in enumerate(zip(prepared, return_lines, strict=True), start=1):
            self._session.add(
                DebitNoteLine(
                    debit_note_id=debit.id,
                    line_number=index,
                    purchase_return_line_id=row.id,
                    goods_receipt_line_id=item.grn_line.id,
                    purchase_invoice_line_id=item.invoice_line.id,
                    purchase_invoice_id=invoice.id,
                    purchase_order_line_id=item.po_line.id,
                    product_id=item.invoice_line.product_id,
                    product_sku=item.invoice_line.product_sku,
                    product_description=item.invoice_line.product_description,
                    quantity=item.quantity,
                    invoice_unit_cost=item.invoice_unit_cost,
                    receipt_unit_cost=item.receipt_unit_cost,
                    net_amount=item.net_amount,
                    vat_code_id=item.invoice_line.vat_code_id,
                    vat_rate_pct=item.invoice_line.vat_rate_pct,
                    vat_amount=item.vat_amount,
                    gross_amount=round_line_money(item.net_amount + item.vat_amount),
                    inventory_amount=item.inventory_amount,
                    price_variance_amount=item.price_variance_amount,
                )
            )
        self._session.flush()

        movement_lines = [
            MovementLine(
                product_id=item.invoice_line.product_id,
                quantity=item.quantity,
                location_id=item.location_id,
                lot_id=item.lot_id,
                lot_number=item.lot_number,
                serial_number=item.serial_number,
                supplier_id=invoice.supplier_id,
                dimensions=item.po_line.dimension_map() or None,
            )
            for item in prepared
        ]
        stock_document = StockPostingService(self._session).post_out(
            actor,
            warehouse_id=order.warehouse_id,
            lines=movement_lines,
            source_type="PURCHASE_RETURN",
            source_id=str(ret.id),
            request_id=request_id,
            today=effective_document_date,
        )
        ret.stock_document_id = stock_document.id

        journal = self._post_journal(
            actor,
            ret=ret,
            debit=debit,
            invoice=invoice,
            prepared=prepared,
            receipt_rates=receipt_rates,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            request_id=request_id,
        )
        if journal is not None:
            ret.journal_entry_id = journal.id
            debit.journal_entry_id = journal.id
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_return.posted",
            entity_type="purchase_return",
            entity_id=str(ret.id),
            after={
                "document_number": return_number,
                "debit_note_number": debit_number,
                "purchase_order_id": str(order.id),
                "purchase_invoice_id": str(invoice.id),
                "supplier_id": str(invoice.supplier_id),
                "document_date": effective_document_date.isoformat(),
                "accounting_date": resolved_date.accounting_date.isoformat(),
                "is_late": resolved_date.is_late,
                "stock_document_id": str(stock_document.id),
                "journal_entry_id": str(journal.id) if journal is not None else None,
                "grand_total": str(grand_total),
                "ppv_total": str(ppv_total),
                "lines": len(prepared),
            },
            source_document_type="PURCHASE_INVOICE",
            source_document_id=str(invoice.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PurchaseReturnPosted",
            aggregate_type="purchase_return",
            aggregate_id=str(ret.id),
            payload={
                "document_number": return_number,
                "debit_note_number": debit_number,
                "purchase_invoice_id": str(invoice.id),
                "grand_total": str(grand_total),
                "is_late": resolved_date.is_late,
            },
            deduplication_key=f"purchase-return:{ret.id}",
        )
        self._session.flush()
        return self.get(ret.id)

    # -- reverse -------------------------------------------------------------------

    def reverse(
        self,
        actor: str | ActorContext,
        purchase_return_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PurchaseReturn:
        """Reverse a posted return: stock IN back, debit-note journal reversed."""

        login, _user_id = _actor_parts(self._session, actor)
        reversal_date = today or date.today()
        clean_reason = _clean_ref(reason)
        if clean_reason is not None and len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        ret = self._session.execute(
            select(PurchaseReturn).where(PurchaseReturn.id == purchase_return_id).with_for_update()
        ).scalar_one_or_none()
        if ret is None:
            raise NotFoundError("Purchase return not found.")
        if ret.status != "POSTED":
            raise ConflictError(
                "Only a posted purchase return can be reversed.",
                details={"field": "status", "reason": "not_posted"},
            )
        # Feature 24 guard (mirrors the feature-11 live-allocation void
        # guard): a debit note already consumed by live DEBIT_NOTE
        # allocations cannot be reversed under them — reverse those
        # allocations first, then the return.
        linked_note = self._session.execute(
            select(DebitNote).where(DebitNote.purchase_return_id == ret.id).with_for_update()
        ).scalar_one_or_none()
        if linked_note is not None:
            live_dn_total = self._session.execute(
                select(func.coalesce(func.sum(PaymentAllocation.amount), ZERO)).where(
                    PaymentAllocation.debit_note_id == linked_note.id,
                    PaymentAllocation.source_type == "DEBIT_NOTE",
                    PaymentAllocation.status == "ACTIVE",
                )
            ).scalar_one()
            if Decimal(str(live_dn_total)) > 0:
                raise ConflictError(
                    "This purchase return's debit note has live allocations and cannot "
                    "be reversed; reverse the allocations first.",
                    details={
                        "field": "status",
                        "reason": "debit_note_has_live_allocations",
                        "debit_note_id": str(linked_note.id),
                    },
                )
        now = datetime.now(UTC)
        reversal_stock_id: uuid.UUID | None = None
        if ret.stock_document_id is not None:
            reversal_document = StockPostingService(self._session).reverse(
                actor,
                ret.stock_document_id,
                request_id=request_id,
                today=reversal_date,
            )
            reversal_stock_id = reversal_document.id
            ret.reversal_stock_document_id = reversal_document.id
        reversal_journal: JournalEntry | None = None
        if ret.journal_entry_id is not None:
            reversal_journal = JournalPostingService(self._session).reverse(
                actor,
                ret.journal_entry_id,
                description=f"Reversal of purchase return {ret.document_number}",
                today=reversal_date,
                request_id=request_id,
            )
            ret.reversal_journal_entry_id = reversal_journal.id
        debit = self._session.execute(
            select(DebitNote).where(DebitNote.purchase_return_id == ret.id).with_for_update()
        ).scalar_one_or_none()
        if debit is not None:
            debit.status = "REVERSED"
            debit.reversed_by = login
            debit.reversed_at = now
            debit.version += 1
            debit.updated_by = login
            if reversal_journal is not None:
                debit.reversal_journal_entry_id = reversal_journal.id
        ret.status = "REVERSED"
        ret.reversed_by = login
        ret.reversed_at = now
        ret.reversal_reason = clean_reason
        ret.version += 1
        ret.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_return.reversed",
            entity_type="purchase_return",
            entity_id=str(ret.id),
            before={"status": "POSTED"},
            after={
                "document_number": ret.document_number,
                "status": "REVERSED",
                "reversal_reason": clean_reason,
                "reversal_stock_document_id": (
                    str(reversal_stock_id) if reversal_stock_id else None
                ),
                "reversal_journal_entry_id": (
                    str(reversal_journal.id) if reversal_journal is not None else None
                ),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PurchaseReturnReversed",
            aggregate_type="purchase_return",
            aggregate_id=str(ret.id),
            payload={
                "document_number": ret.document_number,
                "purchase_invoice_id": str(ret.purchase_invoice_id),
            },
            deduplication_key=f"purchase-return-reversal:{ret.id}",
        )
        self._session.flush()
        return self.get(ret.id)

    # -- preparation -----------------------------------------------------------------

    def _source_currency(self, lines: builtins.list[ReturnLineInput]) -> str | None:
        """Currency of the purchase invoice these lines correct, if found.

        A lightweight pre-read so the section 15 gate can run before anything
        else: ``_prepare_lines`` still owns the single-invoice validation and
        raises the user-facing error when the lines span invoices.
        """
        line_ids = sorted({item.purchase_invoice_line_id for item in lines}, key=str)
        if not line_ids:
            return None
        return self._session.execute(
            select(PurchaseInvoice.currency_code)
            .join(
                PurchaseInvoiceLine,
                PurchaseInvoiceLine.purchase_invoice_id == PurchaseInvoice.id,
            )
            .where(PurchaseInvoiceLine.id.in_(line_ids))
            .limit(1)
        ).scalar_one_or_none()

    def _receipt_rates(
        self, prepared: builtins.list[_PreparedReturnLine]
    ) -> builtins.list[Decimal | None]:
        """The exchange rate snapshotted on each line's source goods receipt.

        32B D-B7 rule B: stock-valued amounts (inventory, PPV) convert at the
        rate the stock was receipted at, never at the return's header rate.
        NULL means that receipt was already base currency.
        """
        receipt_ids = sorted({item.grn_line.goods_receipt_id for item in prepared}, key=str)
        rates: dict[uuid.UUID, Decimal | None] = {}
        if receipt_ids:
            rows = self._session.execute(
                select(GoodsReceipt.id, GoodsReceipt.exchange_rate).where(
                    GoodsReceipt.id.in_(receipt_ids)
                )
            ).all()
            rates = {row.id: row.exchange_rate for row in rows}
        return [rates.get(item.grn_line.goods_receipt_id) for item in prepared]

    def _prepare_lines(
        self, lines: builtins.list[ReturnLineInput], *, minor_units: int = 2
    ) -> tuple[builtins.list[_PreparedReturnLine], PurchaseOrder, PurchaseInvoice]:
        if not lines:
            raise UnprocessableError(
                "A purchase return needs at least one line.", details={"field": "lines"}
            )
        grn_ids = {item.goods_receipt_line_id for item in lines}
        invoice_line_ids = {item.purchase_invoice_line_id for item in lines}
        grn_lines = {
            row.id: row
            for row in self._session.execute(
                select(GoodsReceiptLine)
                .where(GoodsReceiptLine.id.in_(sorted(grn_ids, key=str)))
                .order_by(GoodsReceiptLine.id)
                .with_for_update()
            )
            .scalars()
            .all()
        }
        invoice_lines = {
            row.id: row
            for row in self._session.execute(
                select(PurchaseInvoiceLine)
                .where(PurchaseInvoiceLine.id.in_(sorted(invoice_line_ids, key=str)))
                .order_by(PurchaseInvoiceLine.id)
                .with_for_update()
            )
            .scalars()
            .all()
        }
        receipts = {
            row.id: row
            for row in self._session.execute(
                select(GoodsReceipt).where(
                    GoodsReceipt.id.in_(
                        sorted({row.goods_receipt_id for row in grn_lines.values()}, key=str)
                    )
                )
            )
            .scalars()
            .all()
        }
        invoices = {
            row.id: row
            for row in self._session.execute(
                select(PurchaseInvoice)
                .where(
                    PurchaseInvoice.id.in_(
                        sorted(
                            {row.purchase_invoice_id for row in invoice_lines.values()},
                            key=str,
                        )
                    )
                )
                .with_for_update()
            )
            .scalars()
            .all()
        }
        po_line_ids = {row.purchase_order_line_id for row in grn_lines.values()}
        po_line_ids.update(row.purchase_order_line_id for row in invoice_lines.values())
        po_lines = {
            row.id: row
            for row in self._session.execute(
                select(PurchaseOrderLine)
                .where(PurchaseOrderLine.id.in_(sorted(po_line_ids, key=str)))
                .order_by(PurchaseOrderLine.id)
            )
            .scalars()
            .all()
        }

        pending_grn: dict[uuid.UUID, Decimal] = {
            line_id: self._returned_quantity_for_grn(grn_lines[line_id])
            for line_id in grn_ids
            if line_id in grn_lines
        }
        pending_invoice: dict[uuid.UUID, Decimal] = {
            line_id: self._returned_quantity_for_invoice_line(invoice_lines[line_id])
            for line_id in invoice_line_ids
            if line_id in invoice_lines
        }
        prepared: builtins.list[_PreparedReturnLine] = []
        order: PurchaseOrder | None = None
        invoice: PurchaseInvoice | None = None
        for index, raw in enumerate(lines, start=1):
            grn_line = grn_lines.get(raw.goods_receipt_line_id)
            if grn_line is None:
                raise UnprocessableError(
                    f"Line {index}: goods_receipt_line_id does not exist.",
                    details={"field": "goods_receipt_line_id", "line": index},
                )
            invoice_line = invoice_lines.get(raw.purchase_invoice_line_id)
            if invoice_line is None:
                raise UnprocessableError(
                    f"Line {index}: purchase_invoice_line_id does not exist.",
                    details={"field": "purchase_invoice_line_id", "line": index},
                )
            # Same purchase order line on both originals (X-27).
            if grn_line.purchase_order_line_id != invoice_line.purchase_order_line_id:
                raise UnprocessableError(
                    f"Line {index}: the receipt line and invoice line belong to "
                    "different purchase order lines.",
                    details={
                        "field": "purchase_invoice_line_id",
                        "line": index,
                        "reason": "po_line_mismatch",
                    },
                )
            if (
                invoice_line.goods_receipt_line_id is not None
                and invoice_line.goods_receipt_line_id != grn_line.id
            ):
                raise UnprocessableError(
                    f"Line {index}: the invoice line bills a different goods "
                    "receipt line than the one being returned.",
                    details={
                        "field": "goods_receipt_line_id",
                        "line": index,
                        "reason": "grn_invoice_mismatch",
                    },
                )
            receipt = receipts.get(grn_line.goods_receipt_id)
            if receipt is None or receipt.status != RECEIPT_STATUS_POSTED:
                raise ConflictError(
                    f"Line {index}: goods can only be returned against a posted goods receipt.",
                    details={
                        "field": "goods_receipt_line_id",
                        "line": index,
                        "reason": "grn_not_posted",
                    },
                )
            line_invoice = invoices.get(invoice_line.purchase_invoice_id)
            if line_invoice is None or line_invoice.status == "VOID":
                raise ConflictError(
                    f"Line {index}: goods can only be returned against a live purchase invoice.",
                    details={
                        "field": "purchase_invoice_line_id",
                        "line": index,
                        "reason": "invoice_void",
                    },
                )
            po_line = po_lines.get(invoice_line.purchase_order_line_id)
            assert po_line is not None
            if order is None:
                found_order = self._session.get(PurchaseOrder, receipt.purchase_order_id)
                assert found_order is not None
                order = found_order
                invoice = line_invoice
            else:
                if receipt.purchase_order_id != order.id:
                    raise UnprocessableError(
                        f"Line {index}: all return lines must sit on one purchase order.",
                        details={
                            "field": "goods_receipt_line_id",
                            "line": index,
                            "reason": "mixed_purchase_orders",
                        },
                    )
                if invoice is None or line_invoice.id != invoice.id:
                    raise UnprocessableError(
                        f"Line {index}: all return lines must correct one purchase invoice (v1).",
                        details={
                            "field": "purchase_invoice_line_id",
                            "line": index,
                            "reason": "mixed_purchase_invoices",
                        },
                    )
            uom = self._session.get(Uom, invoice_line.uom_id)
            precision = uom.precision if uom is not None else 4
            try:
                quantity = validate_quantity_precision(
                    raw.quantity, precision, allow_zero=False, allow_negative=False
                )
            except QuantityError as exc:
                raise UnprocessableError(
                    f"Line {index}: {exc}", details={"field": "quantity", "line": index}
                ) from exc
            # Cumulative caps net of prior POSTED returns (P2P-23).
            grn_before = pending_grn[grn_line.id]
            if grn_before + quantity > grn_line.quantity:
                raise UnprocessableError(
                    f"Line {index}: returned quantity {grn_before + quantity} exceeds "
                    f"the received quantity {grn_line.quantity} on the original "
                    "receipt line.",
                    details={
                        "field": "quantity",
                        "line": index,
                        "reason": "return_above_received",
                        "returned_before": str(grn_before),
                        "received_quantity": str(grn_line.quantity),
                    },
                )
            pending_grn[grn_line.id] = grn_before + quantity
            inv_before = pending_invoice[invoice_line.id]
            if inv_before + quantity > invoice_line.quantity:
                raise UnprocessableError(
                    f"Line {index}: returned quantity {inv_before + quantity} exceeds "
                    f"the invoiced quantity {invoice_line.quantity} on the original "
                    "invoice line.",
                    details={
                        "field": "quantity",
                        "line": index,
                        "reason": "return_above_invoiced",
                        "returned_before": str(inv_before),
                        "invoiced_quantity": str(invoice_line.quantity),
                    },
                )
            pending_invoice[invoice_line.id] = inv_before + quantity
            location_id = raw.location_id or grn_line.location_id
            if raw.location_id is not None:
                location = self._session.get(Location, raw.location_id)
                if location is None or location.warehouse_id != receipt.warehouse_id:
                    raise UnprocessableError(
                        f"Line {index}: location does not belong to the receipt warehouse.",
                        details={"field": "location_id", "line": index},
                    )
            net_amount = round_line_money(quantity * invoice_line.unit_cost, minor_units)
            inventory_amount = round_line_money(quantity * grn_line.unit_cost, minor_units)
            prepared.append(
                _PreparedReturnLine(
                    source=raw,
                    grn_line=grn_line,
                    invoice_line=invoice_line,
                    po_line=po_line,
                    quantity=quantity,
                    location_id=location_id,
                    lot_id=raw.lot_id or grn_line.lot_id,
                    lot_number=grn_line.lot_number,
                    serial_number=grn_line.serial_number,
                    invoice_unit_cost=invoice_line.unit_cost,
                    receipt_unit_cost=grn_line.unit_cost,
                    net_amount=net_amount,
                    vat_amount=line_vat(
                        net_amount, invoice_line.vat_rate_pct, minor_units=minor_units
                    ),
                    inventory_amount=inventory_amount,
                    price_variance_amount=round_line_money(
                        net_amount - inventory_amount, minor_units
                    ),
                )
            )
        assert order is not None and invoice is not None
        return prepared, order, invoice

    def _returned_quantity_for_grn(self, grn_line: GoodsReceiptLine) -> Decimal:
        total = self._session.execute(
            select(func.coalesce(func.sum(PurchaseReturnLine.quantity), ZERO))
            .join(PurchaseReturn, PurchaseReturnLine.purchase_return_id == PurchaseReturn.id)
            .where(
                PurchaseReturnLine.goods_receipt_line_id == grn_line.id,
                PurchaseReturn.status == "POSTED",
            )
        ).scalar_one()
        return Decimal(str(total))

    def _returned_quantity_for_invoice_line(self, invoice_line: PurchaseInvoiceLine) -> Decimal:
        total = self._session.execute(
            select(func.coalesce(func.sum(PurchaseReturnLine.quantity), ZERO))
            .join(PurchaseReturn, PurchaseReturnLine.purchase_return_id == PurchaseReturn.id)
            .where(
                PurchaseReturnLine.purchase_invoice_line_id == invoice_line.id,
                PurchaseReturn.status == "POSTED",
            )
        ).scalar_one()
        return Decimal(str(total))

    # -- accounts + journal (06A, R2R-26/48) ------------------------------------------

    def _resolve_accounts(
        self,
        order: PurchaseOrder,
        invoice: PurchaseInvoice,
        prepared: builtins.list[_PreparedReturnLine],
        *,
        document_date: date,
    ) -> None:
        determination = AccountDeterminationService(self._session)
        vat_cache: dict[uuid.UUID | None, ResolvedAccount] = {}
        ppv_cache: dict[uuid.UUID, ResolvedAccount] = {}
        inventory_cache: dict[uuid.UUID, ResolvedAccount] = {}
        for item in prepared:
            if item.invoice_line.vat_code_id not in vat_cache:
                vat_cache[item.invoice_line.vat_code_id] = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="VAT_INPUT",
                        vat_code_id=item.invoice_line.vat_code_id,
                        on_date=document_date,
                    )
                )
            item.vat_account = vat_cache[item.invoice_line.vat_code_id]
            product_id = item.invoice_line.product_id
            if product_id not in ppv_cache:
                ppv_cache[product_id] = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="PURCHASE_PRICE_VARIANCE",
                        warehouse_id=order.warehouse_id,
                        product_id=product_id,
                        supplier_id=invoice.supplier_id,
                        on_date=document_date,
                    )
                )
            item.ppv_account = ppv_cache[product_id]
            product = self._session.get(Product, product_id)
            if product_id not in inventory_cache:
                inventory_cache[product_id] = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="INVENTORY",
                        warehouse_id=order.warehouse_id,
                        product_category_code=product.category_code if product else None,
                        product_id=product_id,
                        on_date=document_date,
                    )
                )
            item.inventory_account = inventory_cache[product_id]

    def _post_journal(
        self,
        actor: str | ActorContext,
        *,
        ret: PurchaseReturn,
        debit: DebitNote,
        invoice: PurchaseInvoice,
        prepared: builtins.list[_PreparedReturnLine],
        receipt_rates: builtins.list[Decimal | None],
        document_date: date,
        accounting_date: date,
        request_id: str | None,
    ) -> JournalEntry | None:
        """Post the debit-note journal, grouped by account/side.

        FX-01: every line is base currency, converted from its
        document-currency component so the grouped sums are exactly the
        header's ``_base`` twins. Dr AP gross at the return's own rate,
        Cr Inventory at the receipt rate (rule B, D-B7), Cr VAT at the
        return's rate, PPV as the signed invoice-vs-receipt difference at
        the receipt rate (rule B) and the rate element to ``FX_REALISED``:

            base(net) = base(inventory) + base(PPV) + FX     (per line)

        so the FX residual is what makes the entry balance to the penny.
        With NULL rates (GBP, the flag-off default) it is exactly zero and
        the account is never resolved, so today's journal is unchanged.
        """

        _ = debit
        determination = AccountDeterminationService(self._session)
        # DIM-05: each line carries its PO line's dimension map (the return
        # lineage pins the original GRN + invoice lines of that PO line),
        # grouped by (account, side, map); AP debits mirror each line's
        # gross under its own map.
        aggregated: dict[tuple[uuid.UUID, str, tuple[tuple[str, str], ...]], list[Any]] = {}

        dimension_validation = DimensionValidationService(self._session)

        def add(
            account: Account | None,
            *,
            debit_amt: Decimal = ZERO,
            credit_amt: Decimal = ZERO,
            dimensions: dict[str, str] | None = None,
        ) -> None:
            if account is None:
                return
            amount = debit_amt if debit_amt else credit_amt
            if amount == 0:
                return
            side = "D" if debit_amt else "C"
            line_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=account.account_type
            )
            key = (account.id, side, dimension_map_key(line_dimensions))
            bucket = aggregated.setdefault(key, [account, ZERO, line_dimensions])
            bucket[1] = bucket[1] + amount

        ppv_by_account: dict[
            tuple[uuid.UUID, tuple[tuple[str, str], ...]], tuple[Account, Decimal, dict[str, str]]
        ] = {}
        # FX-01 / 32B: journal lines stay base-currency only, and each amount
        # converts from its own document-currency component so the grouped
        # sums equal the header's `_base` twins exactly. Rates are FC per GBP,
        # so conversion DIVIDES (FX-02).
        currency_service = DocumentCurrencyService(self._session)
        rate = currency_service.header_rate(ret)

        def base(value: Decimal) -> Decimal:
            return currency_service.base_amount(value, rate)

        def base_at(value: Decimal, document_rate: Decimal | None) -> Decimal:
            return currency_service.base_amount(value, document_rate)

        fx_by_account: dict[
            tuple[uuid.UUID, tuple[tuple[str, str], ...]], tuple[Account, Decimal, dict[str, str]]
        ] = {}
        fx_account: Account | None = None
        for item, receipt_rate in zip(prepared, receipt_rates, strict=True):
            item_dimensions = item.po_line.dimension_map()
            assert item.inventory_account is not None and item.inventory_account.account is not None
            # Rule B (D-B7): the inventory credit keeps the receipt's rate.
            inventory_base = base_at(item.inventory_amount, receipt_rate)
            add(
                item.inventory_account.account,
                credit_amt=inventory_base,
                dimensions=item_dimensions,
            )
            assert item.vat_account is not None and item.vat_account.account is not None
            add(
                item.vat_account.account,
                credit_amt=base(item.vat_amount),
                dimensions=item_dimensions,
            )
            assert item.ppv_account is not None and item.ppv_account.account is not None
            # Rule B again: the stock-valued price difference converts at the
            # receipt rate, so the journal line is the header's ppv_total_base.
            ppv_amount = base_at(item.price_variance_amount, receipt_rate)
            ppv_key = (item.ppv_account.account.id, dimension_map_key(item_dimensions))
            current = ppv_by_account.get(ppv_key)
            total = (current[1] if current else ZERO) + ppv_amount
            ppv_by_account[ppv_key] = (item.ppv_account.account, total, item_dimensions)
            # The rate element (32B section 6.2): what is left of
            # base(net) = base(inventory) + base(PPV) + FX once the rule A and
            # rule B components are booked. Credit-positive, so it carries the
            # sign of the posting direction; exactly zero at equal or NULL
            # rates, which is what keeps GBP-only posting untouched.
            fx_amount = base(item.net_amount) - inventory_base - ppv_amount
            if fx_amount != ZERO:
                if fx_account is None:
                    fx_account = determination.resolve(
                        ResolutionContext(
                            transaction_type=_TRANSACTION_TYPE,
                            role="FX_REALISED",
                            on_date=document_date,
                        )
                    ).account
                assert fx_account is not None
                fx_key = (fx_account.id, dimension_map_key(item_dimensions))
                current_fx = fx_by_account.get(fx_key)
                fx_total = (current_fx[1] if current_fx else ZERO) + fx_amount
                fx_by_account[fx_key] = (fx_account, fx_total, item_dimensions)
        for account, signed_total, ppv_dimensions in ppv_by_account.values():
            if signed_total > 0:
                add(account, credit_amt=signed_total, dimensions=ppv_dimensions)
            elif signed_total < 0:
                add(account, debit_amt=-signed_total, dimensions=ppv_dimensions)
        for account, signed_total, fx_dimensions in fx_by_account.values():
            if signed_total > 0:
                add(account, credit_amt=signed_total, dimensions=fx_dimensions)
            elif signed_total < 0:
                add(account, debit_amt=-signed_total, dimensions=fx_dimensions)
        ap = determination.resolve(
            ResolutionContext(
                transaction_type=_TRANSACTION_TYPE,
                role="AP_CONTROL",
                supplier_id=invoice.supplier_id,
                on_date=document_date,
            )
        )
        assert ap.account is not None
        for item in prepared:
            # Rule A: AP converts at the return's own header rate, mirroring
            # each line's net and VAT contributions map-for-map, so the debits
            # total the header's grand_total_base exactly.
            add(
                ap.account,
                debit_amt=base(item.net_amount) + base(item.vat_amount),
                dimensions=item.po_line.dimension_map(),
            )

        description = f"Debit note {ret.document_number} for purchase return"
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
        if not journal_lines:
            return None
        total_debit = sum((line["debit"] for line in journal_lines), ZERO)
        total_credit = sum((line["credit"] for line in journal_lines), ZERO)
        assert total_debit == total_credit, "debit note journal must balance"
        return JournalPostingService(self._session).post(
            actor,
            journal_lines,
            document_date,
            description,
            accounting_date=accounting_date,
            source={"source_type": "PURCHASE_RETURN", "source_id": str(ret.id)},
            today=accounting_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )

    # -- validators -------------------------------------------------------------------

    @staticmethod
    def _validate_status(status: str) -> str:
        normalised = status.strip().upper()
        if normalised not in PURCHASE_RETURN_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(PURCHASE_RETURN_STATUSES)}.",
                details={"field": "status"},
            )
        return normalised


@dataclass(frozen=True)
class SupplierPerformance:
    """Derived supplier performance metrics (P2P-24); fractions are 0..1."""

    supplier_id: uuid.UUID
    on_time_rate: Decimal | None
    on_time_receipt_lines: int
    receipt_lines_with_expected_date: int
    fill_rate: Decimal | None
    ordered_quantity: Decimal
    received_quantity: Decimal
    price_variance_amount: Decimal
    invoiced_quantity: Decimal
    price_variance_lines: int
    return_rate: Decimal | None
    returned_quantity: Decimal
    credit_on_account: Decimal


class SupplierPerformanceService:
    """Read-only derived supplier performance from posted records (P2P-24).

    Definitions (all from posted records only):
    - fill rate: total received quantity on posted goods receipts divided
      by total ordered quantity (ordered minus closed-short) across the
      supplier's confirmed-or-later, non-cancelled purchase orders.
      Uncapped: over-receipt can exceed 1.
    - on-time rate: share of posted GRN lines whose receipt date is on or
      before their PO line's expected date (lines without an expected
      date excluded from both counts).
    - price variance: sum of stored per-line price variance (invoiced net
      minus expected/receipt net) over live purchase-invoice lines, plus
      the count of lines flagged PRICE_VARIANCE.
    - return rate: total quantity on POSTED purchase-return lines divided
      by total received quantity.
    Rates are Decimal fractions in 0..1 (fill rate may exceed 1), or None
    when the denominator is zero.
    """

    def __init__(self, session: Session) -> None:
        self._session = session

    def get_performance(self, supplier_id: uuid.UUID) -> SupplierPerformance:
        supplier = self._session.get(Supplier, supplier_id)
        if supplier is None:
            raise NotFoundError("Supplier not found.")
        po_lines = builtins.list(
            self._session.execute(
                select(PurchaseOrderLine)
                .join(PurchaseOrder, PurchaseOrderLine.purchase_order_id == PurchaseOrder.id)
                .where(
                    PurchaseOrder.supplier_id == supplier_id,
                    PurchaseOrder.status >= 30,
                    PurchaseOrder.status != 99,
                )
            )
            .scalars()
            .all()
        )
        ordered = sum((max(line.quantity - line.quantity_closed, ZERO) for line in po_lines), ZERO)
        grn_lines = builtins.list(
            self._session.execute(
                select(GoodsReceiptLine, GoodsReceipt.receipt_date, PurchaseOrderLine.expected_date)
                .join(GoodsReceipt, GoodsReceiptLine.goods_receipt_id == GoodsReceipt.id)
                .join(
                    PurchaseOrderLine,
                    GoodsReceiptLine.purchase_order_line_id == PurchaseOrderLine.id,
                )
                .join(PurchaseOrder, GoodsReceipt.purchase_order_id == PurchaseOrder.id)
                .where(
                    PurchaseOrder.supplier_id == supplier_id,
                    GoodsReceipt.status == RECEIPT_STATUS_POSTED,
                )
            ).all()
        )
        received = sum((row[0].quantity for row in grn_lines), ZERO)
        dated = [row for row in grn_lines if row[2] is not None]
        on_time = sum(1 for row in dated if row[1] <= row[2])
        invoice_rows = builtins.list(
            self._session.execute(
                select(PurchaseInvoiceLine)
                .join(
                    PurchaseInvoice, PurchaseInvoiceLine.purchase_invoice_id == PurchaseInvoice.id
                )
                .where(
                    PurchaseInvoice.supplier_id == supplier_id,
                    PurchaseInvoice.status != "VOID",
                )
            )
            .scalars()
            .all()
        )
        invoiced_quantity = sum((row.quantity for row in invoice_rows), ZERO)
        price_variance = sum((row.price_variance_amount for row in invoice_rows), ZERO)
        variance_lines = sum(1 for row in invoice_rows if row.match_result == "PRICE_VARIANCE")
        returned = self._session.execute(
            select(func.coalesce(func.sum(PurchaseReturnLine.quantity), ZERO))
            .join(PurchaseReturn, PurchaseReturnLine.purchase_return_id == PurchaseReturn.id)
            .where(
                PurchaseReturn.supplier_id == supplier_id,
                PurchaseReturn.status == "POSTED",
            )
        ).scalar_one()
        returned_quantity = Decimal(str(returned))
        credit_total = self._session.execute(
            select(
                func.coalesce(func.sum(PartyCredit.amount - PartyCredit.applied_amount), ZERO)
            ).where(
                PartyCredit.supplier_id == supplier_id,
                PartyCredit.party_type == "SUPPLIER",
                PartyCredit.status == "OPEN",
            )
        ).scalar_one()
        return SupplierPerformance(
            supplier_id=supplier_id,
            on_time_rate=(Decimal(on_time) / Decimal(len(dated)) if dated else None),
            on_time_receipt_lines=on_time,
            receipt_lines_with_expected_date=len(dated),
            fill_rate=(received / ordered if ordered > 0 else None),
            ordered_quantity=ordered,
            received_quantity=received,
            price_variance_amount=round_line_money(price_variance),
            invoiced_quantity=invoiced_quantity,
            price_variance_lines=variance_lines,
            return_rate=(returned_quantity / received if received > 0 else None),
            returned_quantity=returned_quantity,
            credit_on_account=round_line_money(Decimal(str(credit_total))),
        )


__all__ = [
    "PurchaseReturnService",
    "ReturnLineInput",
    "SupplierPerformance",
    "SupplierPerformanceService",
]
