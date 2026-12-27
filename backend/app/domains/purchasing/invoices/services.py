"""Purchase invoice service: the only write path for invoices (feature 11).

One write path per aggregate (X-12): routes call ``PurchaseInvoiceService``
and nothing else writes ``purchase_invoice*`` rows. ``record`` is one
transaction (R2R-23, ADR-0007): validate the locked PO (stock lines need a
40/50 PO, non-stock lines may invoice from 30 Confirmed — ADR-0010), check
the duplicate supplier reference (P2P-18), run the three-way match
(P2P-17..19), resolve the accounting date through feature 06's
``FiscalCalendarService.resolve_accounting_date("AP", ...)`` (R2R-52/54),
create the invoice/lines/charges, copy the open PO charges with source
links (X-28/P2P-25), post the journal in the accounting period (stock:
Dr GRNI / Dr VAT Input / Dr-Cr PPV / Cr AP, R2R-25; non-stock and charges:
Dr expense / Dr VAT Input / Cr AP), roll the PO counters up through
``PurchaseOrderService.record_invoice_progress`` and write audit + outbox.
Inventory is never debited again and WAC never changes (P2P-20, DEC-25):
the receipt already debited Inventory at receipt cost.

Match semantics: quantity above the cap is rejected before matching —
stock lines are capped at cumulative received quantity, non-stock lines
at cumulative ordered-minus-closed quantity. The per-line expected cost
is the GRN line's recorded receipt cost when linked (P2P-16), else the PO
line's discounted snapshot cost; a difference beyond the configured
``invoice_price_tolerance_percent`` flags ``PRICE_VARIANCE`` (never
blocked, ADR-0007). ``QUANTITY_VARIANCE``/``UNMATCHED`` remain in the
result set but are unreachable while over-quantity lines are rejected.

Services flush without committing so routes complete the idempotency
record in the same transaction (X-10); any failure rolls back everything.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.charges.document import DocumentChargeService
from app.domains.charges.models import ChargeDefinition
from app.domains.charges.service import require_vat_code
from app.domains.finance.currency.conversion import DocumentCurrencyService, grni_split
from app.domains.finance.dimensions.models import common_dimension_map, dimension_map_key
from app.domains.finance.dimensions.services import DimensionValidationService
from app.domains.finance.ledger.determination import (
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.models import Account, JournalEntry, VatCode
from app.domains.finance.ledger.service import (
    FiscalCalendarService,
    JournalPostingService,
    VatRateService,
)
from app.domains.finance.payments.services import live_allocation_exists
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import PaymentTerm, Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import (
    HUNDRED,
    ZERO,
    MoneyError,
    line_vat,
    round_line_money,
    sum_line_totals,
    to_money,
)
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QuantityError, validate_quantity_precision
from app.domains.purchasing.invoices.models import (
    MATCH_RESULTS,
    PURCHASE_INVOICE_STATUSES,
    PurchaseInvoice,
    PurchaseInvoiceCharge,
    PurchaseInvoiceLine,
)
from app.domains.purchasing.orders.models import (
    PurchaseOrder,
    PurchaseOrderCharge,
    PurchaseOrderLine,
)
from app.domains.purchasing.orders.services import PurchaseOrderService
from app.domains.purchasing.receiving.models import (
    STATUS_POSTED as RECEIPT_STATUS_POSTED,
)
from app.domains.purchasing.receiving.models import (
    GoodsReceipt,
    GoodsReceiptCharge,
    GoodsReceiptLine,
)

register_document_prefix("PURCHASE_INVOICE", "PIN")

_TRANSACTION_TYPE = "PURCHASE_INVOICE"

_INVOICE_SORT_COLUMNS: dict[str, Any] = {
    "document_number": PurchaseInvoice.document_number,
    "document_date": PurchaseInvoice.document_date,
    "accounting_date": PurchaseInvoice.accounting_date,
    "grand_total": PurchaseInvoice.grand_total,
    "created_at": PurchaseInvoice.created_at,
}
_INVOICE_FILTER_FIELDS = frozenset(
    {"status", "purchase_order_id", "supplier_id", "match_result", "is_late"}
)

_CHARGE_SNAPSHOT_FIELDS = (
    "charge_definition_id",
    "definition_code",
    "definition_name",
    "side",
    "basis",
    "applies_per",
    "rate",
    "basis_quantity",
    "vat_code_id",
    "vat_rate_pct",
    "account_role",
    "source_fulfilment_type",
    "source_fulfilment_id",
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
class InvoiceLineInput:
    """One requested invoice line against a PO line (X-27)."""

    purchase_order_line_id: uuid.UUID
    quantity: Decimal
    unit_cost: Decimal
    goods_receipt_line_id: uuid.UUID | None = None
    vat_code_id: uuid.UUID | None = None


@dataclass(frozen=True)
class ChargeOverrideInput:
    """One copied-charge amount override; a reason is mandatory (X-28)."""

    override_amount: Decimal
    override_reason: str | None = None
    source_charge_id: uuid.UUID | None = None
    source_receipt_charge_id: uuid.UUID | None = None


@dataclass
class _PreparedLine:
    source: InvoiceLineInput
    po_line: PurchaseOrderLine
    quantity: Decimal
    unit_cost: Decimal
    expected_unit_cost: Decimal
    is_stock_line: bool
    goods_receipt_line_id: uuid.UUID | None
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    grni_amount: Decimal
    price_variance_amount: Decimal
    match_result: str
    vat_account: ResolvedAccount | None = None
    ppv_account: ResolvedAccount | None = None
    expense_account: ResolvedAccount | None = None


@dataclass
class _PreparedCharge:
    fields: dict[str, Any]
    source_charge_id: uuid.UUID | None
    source_receipt_charge_id: uuid.UUID | None
    amount: Decimal
    override_amount: Decimal | None
    override_reason: str | None
    override_by: str | None
    override_at: datetime | None
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal | None
    resolved_account: ResolvedAccount | None = None
    vat_account: ResolvedAccount | None = None

    @property
    def effective_amount(self) -> Decimal:
        return self.override_amount if self.override_amount is not None else self.amount

    @property
    def vat_amount(self) -> Decimal:
        if self.vat_rate_pct is None:
            return ZERO
        return line_vat(self.effective_amount, self.vat_rate_pct)


class PurchaseInvoiceService:
    """Records and voids purchase invoices; runs the three-way match."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, purchase_invoice_id: uuid.UUID) -> PurchaseInvoice:
        """Load one invoice with lines and charges, or 404."""
        invoice = self._session.execute(
            select(PurchaseInvoice)
            .where(PurchaseInvoice.id == purchase_invoice_id)
            .options(
                selectinload(PurchaseInvoice.lines),
                selectinload(PurchaseInvoice.charges),
            )
        ).scalar_one_or_none()
        if invoice is None:
            raise NotFoundError("Purchase invoice not found.")
        return invoice

    def get_match(self, purchase_invoice_id: uuid.UUID) -> PurchaseInvoice:
        """Load one invoice for its stored match result (P2P-19)."""
        return self.get(purchase_invoice_id)

    def list_invoices(
        self,
        *,
        offset: int,
        limit: int,
        purchase_order_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        status: str | None = None,
        match_result: str | None = None,
        is_late: bool | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[PurchaseInvoice], int]:
        """Page of invoices (header only; detail loads lines/charges)."""

        filters: builtins.list[Any] = []
        if purchase_order_id is not None:
            filters.append(PurchaseInvoice.purchase_order_id == purchase_order_id)
        if supplier_id is not None:
            filters.append(PurchaseInvoice.supplier_id == supplier_id)
        if status is not None:
            filters.append(PurchaseInvoice.status == self._validate_status(status))
        if match_result is not None:
            filters.append(PurchaseInvoice.match_result == self._validate_match(match_result))
        if is_late is not None:
            filters.append(PurchaseInvoice.is_late.is_(is_late))
        if search and search.strip():
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    PurchaseInvoice.document_number.ilike(pattern),
                    PurchaseInvoice.invoice_reference.ilike(pattern),
                )
            )
        if date_from is not None:
            filters.append(PurchaseInvoice.document_date >= date_from)
        if date_to is not None:
            filters.append(PurchaseInvoice.document_date <= date_to)
        for field_name, value in parse_filter_terms(filter, _INVOICE_FILTER_FIELDS):
            if field_name == "status":
                filters.append(PurchaseInvoice.status == self._validate_status(value))
            elif field_name == "match_result":
                filters.append(PurchaseInvoice.match_result == self._validate_match(value))
            elif field_name == "purchase_order_id":
                filters.append(
                    PurchaseInvoice.purchase_order_id
                    == parse_uuid(value, field="purchase_order_id")
                )
            elif field_name == "supplier_id":
                filters.append(
                    PurchaseInvoice.supplier_id == parse_uuid(value, field="supplier_id")
                )
            elif field_name == "is_late":
                filters.append(PurchaseInvoice.is_late.is_(parse_bool(value, field="is_late")))
        total = self._session.execute(
            select(func.count()).select_from(PurchaseInvoice).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _INVOICE_SORT_COLUMNS,
            default=[PurchaseInvoice.document_date.desc(), PurchaseInvoice.id],
        )
        rows = (
            self._session.execute(
                select(PurchaseInvoice)
                .where(*filters)
                .order_by(*ordering, PurchaseInvoice.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(rows), int(total)

    # -- record (P2P-17..20, P2P-25, R2R-21..25, 52, 54) -------------------------

    def record(
        self,
        actor: str | ActorContext,
        *,
        purchase_order_id: uuid.UUID,
        invoice_reference: str,
        lines: builtins.list[InvoiceLineInput],
        document_date: date | None = None,
        charge_overrides: builtins.list[ChargeOverrideInput] | None = None,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PurchaseInvoice:
        """Record one supplier invoice atomically against a received PO."""

        login, _user_id = _actor_parts(self._session, actor)
        resolved_today = today or date.today()
        effective_document_date = document_date or resolved_today
        clean_reference = _clean_ref(invoice_reference)
        if clean_reference is None or len(clean_reference) > 100:
            raise UnprocessableError(
                "invoice_reference must be present and at most 100 characters.",
                details={"field": "invoice_reference"},
            )
        orders = PurchaseOrderService(self._session)
        order, po_lines, po_charges = orders.lock_for_invoice(purchase_order_id)
        assert order.supplier_id is not None
        supplier = self._session.get(Supplier, order.supplier_id)
        if supplier is not None and not supplier.is_active:
            raise UnprocessableError(
                f"Supplier {supplier.code!r} is inactive; this purchase order cannot "
                "be invoiced against.",
                details={"field": "supplier_id", "reason": "inactive_supplier"},
            )
        calendar = FiscalCalendarService(self._session)
        settings = calendar.get_settings_row()
        tolerance_percent = settings.invoice_price_tolerance_percent or ZERO
        self._require_unique_reference(order.supplier_id, clean_reference)
        # Feature 32 slice 2: section 15 gate first (no exchange_rate row is
        # read while the flag is off), then the invoice's currency, which it
        # takes from its purchase order — the receipt, order and invoice are
        # one currency chain, only the rates differ by date (FX-05).
        currency_service = DocumentCurrencyService(self._session)
        requested_currency = (currency_code or order.currency_code or "GBP").strip().upper()
        currency_service.require_enabled(
            currency_code=requested_currency,
            explicit_rate=exchange_rate is not None or rate_source is not None,
        )
        if requested_currency != order.currency_code:
            raise UnprocessableError(
                "A purchase invoice takes its currency from the purchase order "
                "and cannot be recorded in another one.",
                details={
                    "field": "currency_code",
                    "currency_code": requested_currency,
                    "purchase_order_currency_code": order.currency_code,
                },
            )
        minor_units = currency_service.minor_units_for(requested_currency)
        prepared = self._prepare_lines(
            lines,
            order=order,
            po_lines=po_lines,
            document_date=effective_document_date,
            tolerance_percent=tolerance_percent,
            minor_units=minor_units,
        )
        resolved_date = calendar.resolve_accounting_date(
            "AP", effective_document_date, today=resolved_today
        )
        charges = self._prepare_charges(
            order=order,
            po_charges=po_charges,
            overrides=charge_overrides or [],
            login=login,
            document_date=effective_document_date,
        )
        self._resolve_line_accounts(order, prepared, document_date=effective_document_date)
        for charge in charges:
            self._resolve_charge_accounts(charge, document_date=effective_document_date)

        overall_match = (
            "PRICE_VARIANCE"
            if any(item.match_result == "PRICE_VARIANCE" for item in prepared)
            else "MATCHED"
        )
        line_net_total = sum_line_totals(
            (item.net_amount for item in prepared), minor_units=minor_units
        )
        line_vat_total = sum_line_totals(
            (item.vat_amount for item in prepared), minor_units=minor_units
        )
        charge_net_total = sum_line_totals(
            (charge.effective_amount for charge in charges), minor_units=minor_units
        )
        charge_vat_total = sum_line_totals(
            (charge.vat_amount for charge in charges), minor_units=minor_units
        )
        grand_total = sum_line_totals(
            [line_net_total, line_vat_total, charge_net_total, charge_vat_total],
            minor_units=minor_units,
        )

        number = DocumentNumberService(self._session).next_number(
            "PURCHASE_INVOICE", effective_document_date
        )
        invoice = PurchaseInvoice(
            document_type="PURCHASE_INVOICE",
            document_number=number,
            status="RECORDED",
            version=1,
            currency_code=requested_currency,
            purchase_order_id=order.id,
            supplier_id=order.supplier_id,
            warehouse_id=order.warehouse_id,
            invoice_reference=clean_reference,
            document_date=effective_document_date,
            # Feature 21: due date + AP control snapshots for aged AP. The due
            # date stamps even on zero-total invoices (no journal); the
            # control account stamps in ``_post_journal`` at resolution.
            due_date=self._due_date(supplier, effective_document_date),
            accounting_date=resolved_date.accounting_date,
            is_late=resolved_date.is_late,
            match_result=overall_match,
            line_net_total=line_net_total,
            line_vat_total=line_vat_total,
            charge_net_total=charge_net_total,
            charge_vat_total=charge_vat_total,
            grand_total=grand_total,
            source_document_type="PURCHASE_ORDER",
            source_document_id=str(order.id),
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
        )
        self._session.add(invoice)
        self._session.flush()
        # 32B section 5: the one write path for the four rate fields — the
        # invoice resolves at the invoice date (the tax point, ADR-0044) —
        # then the base twins frozen from the components the journal posts.
        currency_service.apply(
            actor=actor,
            document=invoice,
            currency_code=requested_currency,
            document_date=effective_document_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            request_id=request_id,
            audit=self._audit,
        )
        rate = currency_service.header_rate(invoice)
        invoice.line_net_total_base = currency_service.base_total(
            (item.net_amount for item in prepared), rate
        )
        invoice.line_vat_total_base = currency_service.base_total(
            (item.vat_amount for item in prepared), rate
        )
        invoice.charge_net_total_base = currency_service.base_total(
            (charge.effective_amount for charge in charges), rate
        )
        invoice.charge_vat_total_base = currency_service.base_total(
            (charge.vat_amount for charge in charges), rate
        )
        currency_service.apply_base_twins(
            invoice,
            rate,
            (),
            grand_field="grand_total",
            grand_from=(
                "line_net_total",
                "line_vat_total",
                "charge_net_total",
                "charge_vat_total",
            ),
        )
        for index, item in enumerate(prepared, start=1):
            self._session.add(
                PurchaseInvoiceLine(
                    purchase_invoice_id=invoice.id,
                    line_number=index,
                    purchase_order_line_id=item.po_line.id,
                    goods_receipt_line_id=item.goods_receipt_line_id,
                    product_id=item.po_line.product_id,
                    product_sku=item.po_line.product_sku,
                    product_description=item.po_line.product_description,
                    product_type_code=item.po_line.product_type_code,
                    is_stock_line=item.is_stock_line,
                    uom_id=item.po_line.uom_id,
                    uom_code=item.po_line.uom_code,
                    quantity=item.quantity,
                    unit_cost=item.unit_cost,
                    expected_unit_cost=item.expected_unit_cost,
                    price_variance_amount=item.price_variance_amount,
                    vat_code_id=item.vat_code_id,
                    vat_rate_pct=item.vat_rate_pct,
                    net_amount=item.net_amount,
                    vat_amount=item.vat_amount,
                    gross_amount=item.gross_amount,
                    match_result=item.match_result,
                    purchase_expense_account_id=(
                        item.expense_account.account_id if item.expense_account else None
                    ),
                )
            )
        for index, charge in enumerate(charges, start=1):
            self._session.add(
                PurchaseInvoiceCharge(
                    purchase_invoice_id=invoice.id,
                    line_number=index,
                    amount=charge.amount,
                    source_charge_id=charge.source_charge_id,
                    source_receipt_charge_id=charge.source_receipt_charge_id,
                    override_amount=charge.override_amount,
                    override_reason=charge.override_reason,
                    override_by=charge.override_by,
                    override_at=charge.override_at,
                    resolved_account_id=(
                        charge.resolved_account.account_id if charge.resolved_account else None
                    ),
                    determination_rule_id=(
                        charge.resolved_account.rule.id
                        if charge.resolved_account is not None and charge.resolved_account.rule
                        else None
                    ),
                    **charge.fields,
                )
            )
        self._session.flush()

        journal = self._post_journal(
            actor,
            invoice=invoice,
            order=order,
            prepared=prepared,
            charges=charges,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            request_id=request_id,
        )
        if journal is not None:
            invoice.journal_entry_id = journal.id

        deltas: dict[uuid.UUID, Decimal] = {}
        for item in prepared:
            deltas[item.po_line.id] = deltas.get(item.po_line.id, ZERO) + item.quantity
        orders.record_invoice_progress(
            actor,
            order.id,
            deltas=deltas,
            request_id=request_id,
            purchase_invoice_number=number,
        )
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_invoice.recorded",
            entity_type="purchase_invoice",
            entity_id=str(invoice.id),
            after={
                "document_number": number,
                "purchase_order_id": str(order.id),
                "purchase_order_number": order.document_number,
                "supplier_id": str(order.supplier_id),
                "invoice_reference": clean_reference,
                "document_date": effective_document_date.isoformat(),
                "accounting_date": resolved_date.accounting_date.isoformat(),
                "is_late": resolved_date.is_late,
                "match_result": overall_match,
                "journal_entry_id": str(journal.id) if journal is not None else None,
                "grand_total": str(grand_total),
                "lines": len(prepared),
                "charges": len(charges),
            },
            source_document_type="PURCHASE_ORDER",
            source_document_id=str(order.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PurchaseInvoiceRecorded",
            aggregate_type="purchase_invoice",
            aggregate_id=str(invoice.id),
            payload={
                "document_number": number,
                "purchase_order_id": str(order.id),
                "purchase_order_number": order.document_number,
                "invoice_reference": clean_reference,
                "match_result": overall_match,
                "grand_total": str(grand_total),
                "is_late": resolved_date.is_late,
            },
            deduplication_key=f"purchase-invoice:{invoice.id}",
        )
        self._session.flush()
        return self.get(invoice.id)

    # -- void (R2R-23) ------------------------------------------------------------

    def void(
        self,
        actor: str | ActorContext,
        purchase_invoice_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PurchaseInvoice:
        """Void a recorded/partially-paid invoice with a reversal journal.

        The original stays visible; reports exclude the voided invoice and
        include the posted reversal (ADR-0007). PO invoiced quantities roll
        back through the PO write path, freeing the supplier reference and
        any copied charges for reissue. A PAID invoice cannot be voided,
        and neither can a PARTIALLY_PAID invoice with live payment
        allocations (feature 12): reverse its payments first so the
        derived status returns to RECORDED with no live allocations.
        """

        login, _user_id = _actor_parts(self._session, actor)
        reversal_date = today or date.today()
        clean_reason = _clean_ref(reason)
        if clean_reason is not None and len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        invoice = self._session.execute(
            select(PurchaseInvoice)
            .where(PurchaseInvoice.id == purchase_invoice_id)
            .with_for_update()
        ).scalar_one_or_none()
        if invoice is None:
            raise NotFoundError("Purchase invoice not found.")
        if invoice.status == "VOID":
            raise ConflictError(
                "This purchase invoice has already been voided.",
                details={"field": "status", "reason": "already_void"},
            )
        if invoice.status == "PAID":
            raise ConflictError(
                "A paid purchase invoice cannot be voided.",
                details={"field": "status", "reason": "invoice_paid"},
            )
        # Feature 12 guard: live payment allocations settle this invoice, so
        # voiding under them would orphan the allocations (their derived
        # paid amount would vanish with the state). Reverse the payments
        # first; their reversal reopens the invoice to RECORDED.
        if live_allocation_exists(self._session, invoice.id):
            raise ConflictError(
                "This purchase invoice has live payment allocations and cannot "
                "be voided; reverse the payments first.",
                details={"field": "status", "reason": "invoice_has_live_allocations"},
            )
        previous_status = invoice.status
        line_rows = builtins.list(
            self._session.execute(
                select(PurchaseInvoiceLine)
                .where(PurchaseInvoiceLine.purchase_invoice_id == invoice.id)
                .order_by(PurchaseInvoiceLine.line_number)
            )
            .scalars()
            .all()
        )
        journals = builtins.list(
            self._session.execute(
                select(JournalEntry)
                .where(
                    JournalEntry.source_type == "PURCHASE_INVOICE",
                    or_(
                        JournalEntry.source_id == str(invoice.id),
                        JournalEntry.source_id.like(f"{invoice.id}:%"),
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
                        description=f"Reversal of purchase invoice {invoice.document_number}",
                        today=reversal_date,
                        request_id=request_id,
                    )
                )
        if reversal_journals:
            invoice.reversal_journal_entry_id = reversal_journals[0].id
        deltas: dict[uuid.UUID, Decimal] = {}
        for row in line_rows:
            deltas[row.purchase_order_line_id] = (
                deltas.get(row.purchase_order_line_id, ZERO) - row.quantity
            )
        if deltas:
            PurchaseOrderService(self._session).record_invoice_progress(
                actor,
                invoice.purchase_order_id,
                deltas=deltas,
                request_id=request_id,
                purchase_invoice_number=invoice.document_number,
            )
        invoice.status = "VOID"
        invoice.voided_by = login
        invoice.voided_at = datetime.now(UTC)
        invoice.void_reason = clean_reason
        invoice.version += 1
        invoice.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_invoice.voided",
            entity_type="purchase_invoice",
            entity_id=str(invoice.id),
            before={"status": previous_status},
            after={
                "document_number": invoice.document_number,
                "status": "VOID",
                "void_reason": clean_reason,
                "reversal_journal_entry_ids": [str(journal.id) for journal in reversal_journals],
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PurchaseInvoiceVoided",
            aggregate_type="purchase_invoice",
            aggregate_id=str(invoice.id),
            payload={
                "document_number": invoice.document_number,
                "purchase_order_id": str(invoice.purchase_order_id),
                "invoice_reference": invoice.invoice_reference,
            },
            deduplication_key=f"purchase-invoice-void:{invoice.id}",
        )
        self._session.flush()
        return self.get(invoice.id)

    # -- preparation ----------------------------------------------------------------

    def _require_unique_reference(self, supplier_id: uuid.UUID, reference: str) -> None:
        existing = self._session.execute(
            select(PurchaseInvoice.id).where(
                PurchaseInvoice.supplier_id == supplier_id,
                PurchaseInvoice.invoice_reference == reference,
                PurchaseInvoice.status != "VOID",
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                f"Invoice reference {reference!r} has already been recorded for this supplier.",
                details={
                    "field": "invoice_reference",
                    "reason": "duplicate_supplier_reference",
                    "existing_purchase_invoice_id": str(existing),
                },
            )

    def _prepare_lines(
        self,
        lines: builtins.list[InvoiceLineInput],
        *,
        order: PurchaseOrder,
        po_lines: builtins.list[PurchaseOrderLine],
        document_date: date,
        tolerance_percent: Decimal,
        minor_units: int = 2,
    ) -> builtins.list[_PreparedLine]:
        if not lines:
            raise UnprocessableError(
                "A purchase invoice needs at least one line.", details={"field": "lines"}
            )
        by_id = {line.id: line for line in po_lines}
        pending_invoiced: dict[uuid.UUID, Decimal] = {
            line.id: line.quantity_invoiced for line in po_lines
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
            is_stock_line = po_line.is_stock_line
            self._require_eligible(order, is_stock_line=is_stock_line, index=index)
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
            try:
                unit_cost = to_money(raw.unit_cost)
            except MoneyError as exc:
                raise UnprocessableError(
                    f"Line {index}: unit_cost: {exc}",
                    details={"field": "unit_cost", "line": index},
                ) from exc
            if unit_cost < 0:
                raise UnprocessableError(
                    f"Line {index}: unit_cost must not be negative.",
                    details={"field": "unit_cost", "line": index},
                )
            # Linkage and the match comparator (P2P-17, X-27).
            expected_unit_cost: Decimal
            grni_amount = ZERO
            if is_stock_line:
                grn_line = self._require_grn_line(
                    raw.goods_receipt_line_id,
                    order=order,
                    po_line=po_line,
                    index=index,
                )
                expected_unit_cost = grn_line.unit_cost
                grni_amount = round_line_money(quantity * grn_line.unit_cost, minor_units)
            else:
                if raw.goods_receipt_line_id is not None:
                    raise UnprocessableError(
                        f"Line {index}: a service/charge line takes no GRN line; it "
                        "invoices from the confirmed order quantity (ADR-0010).",
                        details={
                            "field": "goods_receipt_line_id",
                            "line": index,
                            "reason": "non_stock_grn_line",
                        },
                    )
                expected_unit_cost = to_money(
                    po_line.unit_cost * (Decimal("1") - po_line.discount_percent / HUNDRED)
                )
            # Cumulative caps (P2P-17, R2R-24): above the cap is rejected,
            # never merely flagged.
            cap = (
                po_line.quantity_received
                if is_stock_line
                else max(po_line.quantity - po_line.quantity_closed, ZERO)
            )
            invoiced_before = pending_invoiced[po_line.id]
            invoiced_after = invoiced_before + quantity
            if invoiced_after > cap:
                raise UnprocessableError(
                    f"Line {index}: invoiced quantity {invoiced_after} exceeds the "
                    f"{'received' if is_stock_line else 'ordered'} quantity {cap} "
                    "for this purchase order line.",
                    details={
                        "field": "quantity",
                        "line": index,
                        "reason": "quantity_above_received"
                        if is_stock_line
                        else "quantity_above_ordered",
                        "invoiced_quantity_before": str(invoiced_before),
                        "cap_quantity": str(cap),
                    },
                )
            pending_invoiced[po_line.id] = invoiced_after
            vat_code_id, vat_rate_pct = self._resolve_line_vat(
                raw.vat_code_id,
                po_line=po_line,
                supplier_id=order.supplier_id,
                document_date=document_date,
                index=index,
            )
            net_amount = round_line_money(quantity * unit_cost, minor_units)
            vat_amount = line_vat(net_amount, vat_rate_pct, minor_units=minor_units)
            expected_amount = round_line_money(quantity * expected_unit_cost, minor_units)
            price_variance_amount = round_line_money(net_amount - expected_amount, minor_units)
            allowed_difference = abs(expected_unit_cost) * tolerance_percent / HUNDRED
            price_variance = abs(unit_cost - expected_unit_cost) > allowed_difference
            prepared.append(
                _PreparedLine(
                    source=raw,
                    po_line=po_line,
                    quantity=quantity,
                    unit_cost=unit_cost,
                    expected_unit_cost=expected_unit_cost,
                    is_stock_line=is_stock_line,
                    goods_receipt_line_id=raw.goods_receipt_line_id if is_stock_line else None,
                    vat_code_id=vat_code_id,
                    vat_rate_pct=vat_rate_pct,
                    net_amount=net_amount,
                    vat_amount=vat_amount,
                    gross_amount=round_line_money(net_amount + vat_amount, minor_units),
                    grni_amount=grni_amount if is_stock_line else ZERO,
                    price_variance_amount=price_variance_amount,
                    match_result="PRICE_VARIANCE" if price_variance else "MATCHED",
                )
            )
        return prepared

    @staticmethod
    def _require_eligible(order: PurchaseOrder, *, is_stock_line: bool, index: int) -> None:
        """PO status per line type (R2R-21 with the ADR-0010 exception)."""
        if order.status in (40, 50):
            return
        if order.status == 30 and not is_stock_line:
            return
        if is_stock_line and order.status == 30:
            raise ConflictError(
                f"Line {index}: stock lines can only be invoiced once receipt has "
                "started (40 Partially Received or 50 Received); this order is "
                f"{order.status} ({order.status_label}).",
                details={"field": "status", "line": index, "reason": "invoice_before_receipt"},
            )
        raise ConflictError(
            f"Line {index}: a purchase invoice cannot be recorded against a purchase "
            f"order at status {order.status} ({order.status_label}).",
            details={"field": "status", "line": index, "reason": "not_invoicable"},
        )

    def _require_grn_line(
        self,
        goods_receipt_line_id: uuid.UUID | None,
        *,
        order: PurchaseOrder,
        po_line: PurchaseOrderLine,
        index: int,
    ) -> GoodsReceiptLine:
        if goods_receipt_line_id is None:
            raise UnprocessableError(
                f"Line {index}: a stock line must reference its goods receipt line (X-27).",
                details={
                    "field": "goods_receipt_line_id",
                    "line": index,
                    "reason": "grn_line_required",
                },
            )
        grn_line = self._session.get(GoodsReceiptLine, goods_receipt_line_id)
        if grn_line is None:
            raise UnprocessableError(
                f"Line {index}: goods_receipt_line_id does not exist.",
                details={"field": "goods_receipt_line_id", "line": index},
            )
        if grn_line.purchase_order_line_id != po_line.id:
            raise UnprocessableError(
                f"Line {index}: the goods receipt line does not belong to this "
                "purchase order line.",
                details={
                    "field": "goods_receipt_line_id",
                    "line": index,
                    "reason": "grn_line_mismatch",
                },
            )
        receipt = self._session.get(GoodsReceipt, grn_line.goods_receipt_id)
        if (
            receipt is None
            or receipt.purchase_order_id != order.id
            or receipt.status != RECEIPT_STATUS_POSTED
        ):
            raise UnprocessableError(
                f"Line {index}: the goods receipt line is not on a posted receipt "
                "for this purchase order.",
                details={
                    "field": "goods_receipt_line_id",
                    "line": index,
                    "reason": "grn_not_posted",
                },
            )
        return grn_line

    def _resolve_line_vat(
        self,
        explicit_id: uuid.UUID | None,
        *,
        po_line: PurchaseOrderLine,
        supplier_id: uuid.UUID | None,
        document_date: date,
        index: int,
    ) -> tuple[uuid.UUID | None, Decimal]:
        """Explicit → PO snapshot → product → supplier VAT (R2R-85/87).

        The rate is derived effective-dated at the document date (X-21,
        DEC-28) through ``VatRateService.rate_on``; the PO snapshot rate is
        the fallback only for the snapshotted code. Direction (PURCHASE)
        is checked for every resolved code.
        """
        vat_service = VatRateService(self._session)
        if explicit_id is not None:
            vat_code = require_vat_code(self._session, explicit_id, "PURCHASE")
            assert vat_code is not None
            rate = vat_service.rate_on(vat_code, document_date)
            if rate is None:
                raise UnprocessableError(
                    f"Line {index}: VAT code {vat_code.code!r} has no rate effective on "
                    f"{document_date.isoformat()}.",
                    details={"field": "vat_code_id", "line": index, "reason": "no_vat_rate"},
                )
            return vat_code.id, rate
        if po_line.vat_code_id is not None:
            vat_code = self._session.get(VatCode, po_line.vat_code_id)
            if vat_code is not None:
                if vat_code.applies_to not in {"PURCHASE", "BOTH"}:
                    raise UnprocessableError(
                        f"Line {index}: VAT code {vat_code.code!r} applies to "
                        f"{vat_code.applies_to} and cannot be used on a purchase invoice.",
                        details={
                            "field": "vat_code_id",
                            "line": index,
                            "reason": "wrong_side_vat_code",
                        },
                    )
                rate = vat_service.rate_on(vat_code, document_date)
                return vat_code.id, rate if rate is not None else (po_line.vat_rate_pct or ZERO)
            return po_line.vat_code_id, po_line.vat_rate_pct or ZERO
        product = self._session.get(Product, po_line.product_id)
        candidates: builtins.list[uuid.UUID] = []
        if product is not None and product.vat_code_id is not None:
            candidates.append(product.vat_code_id)
        if supplier_id is not None:
            supplier = self._session.get(Supplier, supplier_id)
            if supplier is not None and supplier.vat_code_id is not None:
                candidates.append(supplier.vat_code_id)
        for candidate_id in candidates:
            vat_code = require_vat_code(self._session, candidate_id, "PURCHASE")
            assert vat_code is not None
            rate = vat_service.rate_on(vat_code, document_date)
            if rate is None:
                raise UnprocessableError(
                    f"Line {index}: VAT code {vat_code.code!r} has no rate effective on "
                    f"{document_date.isoformat()}.",
                    details={"field": "vat_code_id", "line": index, "reason": "no_vat_rate"},
                )
            return vat_code.id, rate
        raise UnprocessableError(
            f"Line {index}: no VAT code is set on the line, the product or the supplier.",
            details={"field": "vat_code_id", "line": index, "reason": "no_vat_code"},
        )

    # -- charges (X-28, P2P-25) ------------------------------------------------------

    def _prepare_charges(
        self,
        *,
        order: PurchaseOrder,
        po_charges: builtins.list[PurchaseOrderCharge],
        overrides: builtins.list[ChargeOverrideInput],
        login: str,
        document_date: date,
    ) -> builtins.list[_PreparedCharge]:
        """Copy open order/receipt charges not yet billed on a live invoice.

        Order-level charges bill once (on the first invoice); receipt-level
        charges bill from their ``GoodsReceiptCharge`` rows. Voided invoices
        are excluded, so voiding frees every charge it copied. The PO header
        row lock held by ``record`` serialises concurrent copies.
        """

        _ = document_date
        copied = self._session.execute(
            select(
                PurchaseInvoiceCharge.source_charge_id,
                PurchaseInvoiceCharge.source_receipt_charge_id,
            )
            .join(PurchaseInvoice, PurchaseInvoiceCharge.purchase_invoice_id == PurchaseInvoice.id)
            .where(
                PurchaseInvoice.purchase_order_id == order.id,
                PurchaseInvoice.status != "VOID",
            )
        ).all()
        copied_po_ids = {row[0] for row in copied if row[0] is not None}
        copied_receipt_ids = {row[1] for row in copied if row[1] is not None}

        prepared: builtins.list[_PreparedCharge] = []
        for po_charge in po_charges:
            if po_charge.applies_per != "ORDER" or po_charge.id in copied_po_ids:
                continue
            prepared.append(self._snapshot_charge(po_charge, source_receipt_charge_id=None))
        receipt_charges = builtins.list(
            self._session.execute(
                select(GoodsReceiptCharge)
                .join(GoodsReceipt, GoodsReceiptCharge.goods_receipt_id == GoodsReceipt.id)
                .where(
                    GoodsReceipt.purchase_order_id == order.id,
                    GoodsReceipt.status == RECEIPT_STATUS_POSTED,
                )
                .order_by(
                    GoodsReceipt.receipt_date,
                    GoodsReceipt.id,
                    GoodsReceiptCharge.line_number,
                )
            )
            .scalars()
            .all()
        )
        for receipt_charge in receipt_charges:
            if receipt_charge.id in copied_receipt_ids:
                continue
            prepared.append(
                self._snapshot_charge(
                    receipt_charge,
                    source_receipt_charge_id=receipt_charge.id,
                )
            )
        self._apply_overrides(prepared, overrides, login=login)
        return prepared

    @staticmethod
    def _snapshot_charge(
        source: PurchaseOrderCharge | GoodsReceiptCharge,
        *,
        source_receipt_charge_id: uuid.UUID | None,
    ) -> _PreparedCharge:
        fields = {name: getattr(source, name) for name in _CHARGE_SNAPSHOT_FIELDS}
        return _PreparedCharge(
            fields=fields,
            source_charge_id=source.source_charge_id
            if isinstance(source, GoodsReceiptCharge)
            else source.id,
            source_receipt_charge_id=source_receipt_charge_id,
            amount=round_line_money(source.effective_amount),
            override_amount=None,
            override_reason=None,
            override_by=None,
            override_at=None,
            vat_code_id=source.vat_code_id,
            vat_rate_pct=source.vat_rate_pct,
        )

    def _apply_overrides(
        self,
        prepared: builtins.list[_PreparedCharge],
        overrides: builtins.list[ChargeOverrideInput],
        *,
        login: str,
    ) -> None:
        if not overrides:
            return
        by_receipt = {
            charge.source_receipt_charge_id: charge
            for charge in prepared
            if charge.source_receipt_charge_id is not None
        }
        by_po = {
            charge.source_charge_id: charge
            for charge in prepared
            if charge.source_charge_id is not None
        }
        used: set[int] = set()
        for index, override in enumerate(overrides, start=1):
            target: _PreparedCharge | None = None
            if override.source_receipt_charge_id is not None:
                target = by_receipt.get(override.source_receipt_charge_id)
            elif override.source_charge_id is not None:
                target = by_po.get(override.source_charge_id)
            if target is None:
                raise UnprocessableError(
                    f"Charge override {index}: no open charge matches the given source.",
                    details={
                        "field": "source_charge_id",
                        "line": index,
                        "reason": "charge_source_not_open",
                    },
                )
            clean_reason = _clean_ref(override.override_reason)
            if clean_reason is None or len(clean_reason) > 255:
                raise UnprocessableError(
                    f"Charge override {index}: an override requires a reason (X-28).",
                    details={
                        "field": "override_reason",
                        "line": index,
                        "reason": "override_reason_required",
                    },
                )
            try:
                amount = round_line_money(to_money(override.override_amount))
            except MoneyError as exc:
                raise UnprocessableError(
                    f"Charge override {index}: override_amount: {exc}",
                    details={"field": "override_amount", "line": index},
                ) from exc
            if amount < 0:
                raise UnprocessableError(
                    f"Charge override {index}: override_amount must not be negative.",
                    details={"field": "override_amount", "line": index},
                )
            target.override_amount = amount
            target.override_reason = clean_reason
            target.override_by = login
            target.override_at = datetime.now(UTC)
            used.add(id(target))
        _ = used

    # -- account resolution (06A) --------------------------------------------------

    def _resolve_line_accounts(
        self,
        order: PurchaseOrder,
        prepared: builtins.list[_PreparedLine],
        *,
        document_date: date,
    ) -> None:
        determination = AccountDeterminationService(self._session)
        vat_cache: dict[uuid.UUID | None, ResolvedAccount] = {}
        ppv_cache: dict[uuid.UUID, ResolvedAccount] = {}
        expense_cache: dict[uuid.UUID, ResolvedAccount] = {}
        for item in prepared:
            if item.vat_code_id not in vat_cache:
                vat_cache[item.vat_code_id] = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="VAT_INPUT",
                        vat_code_id=item.vat_code_id,
                        on_date=document_date,
                    )
                )
            item.vat_account = vat_cache[item.vat_code_id]
            if item.is_stock_line:
                if item.po_line.product_id not in ppv_cache:
                    ppv_cache[item.po_line.product_id] = determination.resolve(
                        ResolutionContext(
                            transaction_type=_TRANSACTION_TYPE,
                            role="PURCHASE_PRICE_VARIANCE",
                            warehouse_id=order.warehouse_id,
                            product_id=item.po_line.product_id,
                            supplier_id=order.supplier_id,
                            on_date=document_date,
                        )
                    )
                item.ppv_account = ppv_cache[item.po_line.product_id]
            else:
                if item.po_line.product_id not in expense_cache:
                    expense_cache[item.po_line.product_id] = determination.resolve(
                        ResolutionContext(
                            transaction_type=_TRANSACTION_TYPE,
                            role="PURCHASE_EXPENSE",
                            warehouse_id=order.warehouse_id,
                            product_id=item.po_line.product_id,
                            supplier_id=order.supplier_id,
                            on_date=document_date,
                        )
                    )
                item.expense_account = expense_cache[item.po_line.product_id]

    def _resolve_charge_accounts(self, charge: _PreparedCharge, *, document_date: date) -> None:
        fields = charge.fields
        definition_id = fields["charge_definition_id"]
        definition = (
            self._session.get(ChargeDefinition, definition_id)
            if definition_id is not None
            else None
        )
        if definition is not None:
            charge.resolved_account = DocumentChargeService(self._session).resolve_charge_account(
                definition, on_date=document_date
            )
        else:
            charge.resolved_account = AccountDeterminationService(self._session).resolve(
                ResolutionContext(
                    transaction_type=_TRANSACTION_TYPE,
                    role=str(fields["account_role"]),
                    on_date=document_date,
                )
            )
        if charge.vat_code_id is not None:
            charge.vat_account = AccountDeterminationService(self._session).resolve(
                ResolutionContext(
                    transaction_type=_TRANSACTION_TYPE,
                    role="VAT_INPUT",
                    vat_code_id=charge.vat_code_id,
                    on_date=document_date,
                )
            )

    # -- journal (R2R-25, P2P-25) --------------------------------------------------

    def _post_journal(
        self,
        actor: str | ActorContext,
        *,
        invoice: PurchaseInvoice,
        order: PurchaseOrder,
        prepared: builtins.list[_PreparedLine],
        charges: builtins.list[_PreparedCharge],
        document_date: date,
        accounting_date: date,
        request_id: str | None,
    ) -> JournalEntry | None:
        """Post the single balanced invoice journal, grouped by account/side/map.

        Stock lines clear GRNI at the RECEIPT's base value and split the
        receipt-vs-invoice difference into a price element (PPV) and a rate
        element (``FX_REALISED``, account 5180) — FX-05 / ADR-0043 / 32B
        section 6.2; non-stock lines debit purchase expense; charges debit
        their resolved expense account. AP credits the grand total. Every
        amount is base currency (FX-01): journal lines carry no currency.
        """

        determination = AccountDeterminationService(self._session)
        # DIM-05: every journal line carries its source PO line's dimension
        # map, grouped by (account, side, map) — lines with different maps
        # never merge. Charges have no source line of their own, so they
        # borrow the map only when every invoice line shares one (else the
        # dimension-default fill decides at posting).
        aggregated: dict[tuple[uuid.UUID, str, tuple[tuple[str, str], ...]], list[Any]] = {}

        dimension_validation = DimensionValidationService(self._session)

        def add(
            account: Account | None,
            *,
            debit: Decimal = ZERO,
            credit: Decimal = ZERO,
            dimensions: dict[str, str] | None = None,
        ) -> None:
            if account is None:
                return
            amount = debit if debit else credit
            if amount == 0:
                return
            side = "D" if debit else "C"
            # DIM-03: copied maps keep only dimensions applicable to this
            # account type (e.g. a PL_ONLY entry drops off GRNI/VAT lines).
            line_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=account.account_type
            )
            key = (account.id, side, dimension_map_key(line_dimensions))
            bucket = aggregated.setdefault(key, [account, ZERO, line_dimensions])
            bucket[1] = bucket[1] + amount

        charge_dimensions = common_dimension_map(
            [item.po_line.dimension_map() for item in prepared]
        )
        # FX-01: journal lines are base-currency only. Every amount converts
        # from its document-currency component, so the grouped sums are
        # exactly the header's `_base` twins and the entry balances penny
        # for penny. Rates are FC per GBP, so conversion DIVIDES (FX-02).
        currency_service = DocumentCurrencyService(self._session)
        rate = currency_service.header_rate(invoice)
        base_minor = currency_service.base_minor_units()

        def base(value: Decimal) -> Decimal:
            return currency_service.base_amount(value, rate)

        # FX-05 / 32B rule B: GRNI was accrued at the RECEIPT's rate, so the
        # debit that clears it converts at that rate, not the invoice's.
        receipt_rates: dict[uuid.UUID, Decimal | None] = {}

        def receipt_rate_for(item: _PreparedLine) -> Decimal | None:
            line_id = item.goods_receipt_line_id
            if line_id is None:
                return None
            if line_id not in receipt_rates:
                grn_line = self._session.get(GoodsReceiptLine, line_id)
                receipt = (
                    self._session.get(GoodsReceipt, grn_line.goods_receipt_id)
                    if grn_line is not None
                    else None
                )
                receipt_rates[line_id] = None if receipt is None else receipt.exchange_rate
            return receipt_rates[line_id]

        if any(item.is_stock_line for item in prepared):
            grni = determination.resolve(
                ResolutionContext(
                    transaction_type=_TRANSACTION_TYPE,
                    role="GRNI",
                    on_date=document_date,
                )
            )
            assert grni.account is not None
            # The §6.2 split: price element to PPV, rate element to the new
            # FX_REALISED account (5180). Resolved only when a rate element
            # exists, so GBP-only posting never touches the FX account.
            fx_account: Account | None = None
            ppv_by_account: dict[
                tuple[uuid.UUID, tuple[tuple[str, str], ...]],
                tuple[Account, Decimal, dict[str, str]],
            ] = {}
            fx_by_account: dict[
                tuple[uuid.UUID, tuple[tuple[str, str], ...]],
                tuple[Account, Decimal, dict[str, str]],
            ] = {}
            for item in prepared:
                if not item.is_stock_line:
                    continue
                item_dimensions = item.po_line.dimension_map()
                receipt_rate = receipt_rate_for(item)
                add(
                    grni.account,
                    # Rule B: the receipt accrued at ITS rate (NULL means the
                    # receipt was already base currency), so the clearing
                    # debit converts at the receipt rate, not the invoice's.
                    debit=currency_service.base_amount(item.grni_amount, receipt_rate),
                    dimensions=item_dimensions,
                )
                ppv_amount, fx_amount = grni_split(
                    receipt_fc=item.grni_amount,
                    document_fc=item.net_amount,
                    receipt_rate=receipt_rate,
                    document_rate=rate,
                    minor_units=base_minor,
                )
                assert item.ppv_account is not None and item.ppv_account.account is not None
                ppv_key = (item.ppv_account.account.id, dimension_map_key(item_dimensions))
                current = ppv_by_account.get(ppv_key)
                total = (current[1] if current else ZERO) + ppv_amount
                ppv_by_account[ppv_key] = (item.ppv_account.account, total, item_dimensions)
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
                    add(account, debit=signed_total, dimensions=ppv_dimensions)
                elif signed_total < 0:
                    add(account, credit=-signed_total, dimensions=ppv_dimensions)
            for account, signed_total, fx_dimensions in fx_by_account.values():
                if signed_total > 0:
                    add(account, debit=signed_total, dimensions=fx_dimensions)
                elif signed_total < 0:
                    add(account, credit=-signed_total, dimensions=fx_dimensions)
        for item in prepared:
            item_dimensions = item.po_line.dimension_map()
            if not item.is_stock_line:
                assert item.expense_account is not None
                add(
                    item.expense_account.account,
                    debit=base(item.net_amount),
                    dimensions=item_dimensions,
                )
            assert item.vat_account is not None
            add(item.vat_account.account, debit=base(item.vat_amount), dimensions=item_dimensions)
        for charge in charges:
            assert charge.resolved_account is not None
            add(
                charge.resolved_account.account,
                debit=base(charge.effective_amount),
                dimensions=charge_dimensions,
            )
            if charge.vat_account is not None:
                add(
                    charge.vat_account.account,
                    debit=base(charge.vat_amount),
                    dimensions=charge_dimensions,
                )
        ap = determination.resolve(
            ResolutionContext(
                transaction_type=_TRANSACTION_TYPE,
                role="AP_CONTROL",
                supplier_id=order.supplier_id,
                on_date=document_date,
            )
        )
        assert ap.account is not None
        # Feature 21: snapshot the resolved AP control on the invoice row
        # whenever resolution succeeds (mirrors the sales AR snapshot), even
        # when the aggregated journal below turns out empty (zero total).
        invoice.ap_control_account_id = ap.account.id
        # AP credits mirror the debit contributions map-for-map (line gross
        # per PO-line map, charge gross per charge map) so no map group is
        # left unbalanced; together they total the invoice grand total.
        for item in prepared:
            add(
                ap.account,
                credit=base(item.net_amount) + base(item.vat_amount),
                dimensions=item.po_line.dimension_map(),
            )
        for charge in charges:
            add(
                ap.account,
                credit=base(charge.effective_amount) + base(charge.vat_amount),
                dimensions=charge_dimensions,
            )

        description = f"Purchase invoice {invoice.document_number}"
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
        assert total_debit == total_credit, "purchase invoice journal must balance"
        return JournalPostingService(self._session).post(
            actor,
            journal_lines,
            document_date,
            description,
            accounting_date=accounting_date,
            source={
                "source_type": "PURCHASE_INVOICE",
                "source_id": str(invoice.id),
            },
            today=accounting_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )

    # -- helpers -------------------------------------------------------------------

    def _due_date(self, supplier: Supplier | None, document_date: date) -> date:
        """Document date + supplier payment terms (R2R-12 mirror; feature 21).

        Falls back to 0 days when the supplier carries no payment term,
        matching the sales-invoice precedent.
        """
        term = None
        if supplier is not None and supplier.payment_term_id is not None:
            term = self._session.get(PaymentTerm, supplier.payment_term_id)
        days = term.days if term is not None else 0
        return document_date + timedelta(days=days)

    @staticmethod
    def _validate_status(status: str) -> str:
        normalised = status.strip().upper()
        if normalised not in PURCHASE_INVOICE_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(PURCHASE_INVOICE_STATUSES)}.",
                details={"field": "status"},
            )
        return normalised

    @staticmethod
    def _validate_match(match_result: str) -> str:
        normalised = match_result.strip().upper()
        if normalised not in MATCH_RESULTS:
            raise UnprocessableError(
                f"match_result must be one of {', '.join(MATCH_RESULTS)}.",
                details={"field": "match_result"},
            )
        return normalised


__all__ = [
    "ChargeOverrideInput",
    "InvoiceLineInput",
    "PurchaseInvoiceService",
]
