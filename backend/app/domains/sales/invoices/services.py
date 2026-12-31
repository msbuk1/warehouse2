"""Sales invoice service: the only write path for invoices/credit notes.

One write path per aggregate (X-12): routes call ``SalesInvoiceService``
(and its ``CreditNoteService`` facade) and nothing else writes
``sales_invoice*`` rows. ``issue`` is one transaction (DEC-14/15,
ADR-0038/0039): lock the sales order through the sales-order write path,
validate dispatched quantities (stock lines only from DISPATCHED shipment
lines, R2R-10; non-stock SERVICE/CHARGE lines from Acknowledged without a
shipment, the ADR-0010 exception — there is no service-completion command
in v1, so acknowledged-state invoicing carries the ordered-minus-closed
cap), resolve the accounting date through ``resolve_accounting_date(
"AR", ...)`` (prior period after month end is rejected, R2R-51; dates
always match, R2R-54), copy order/shipment charges once with source links
(X-28), post Dr AR / Cr Revenue / Cr VAT Output through 06A (COGS never
posts here, R2R-15), roll ``quantity_invoiced`` up through
``SalesOrderService.record_invoice_progress`` and write audit + outbox.

``issue_credit_note`` is the same aggregate with type ``CREDIT_NOTE``
(R2R-17): cumulative lines cannot exceed the original lines, the journal
reverses revenue/VAT/AR in the credit-note period (R2R-19), the gross
applies to the original invoice balance first and any excess becomes an
unapplied customer ``PartyCredit`` (R2R-18, DEC-17). The credit-note
journal already credits AR, so the PartyCredit is the subledger memo of
that credit balance; applying it later posts no journal.

Services flush without committing so routes complete the idempotency
record in the same transaction (X-10); any failure rolls back everything.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_DOWN, Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.charges.document import DocumentChargeService
from app.domains.charges.models import ChargeDefinition
from app.domains.charges.service import require_vat_code
from app.domains.finance.currency.conversion import DocumentCurrencyService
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
from app.domains.finance.payments.models import PartyCredit
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import Customer, PaymentTerm
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import (
    ZERO,
    line_gross,
    line_net,
    line_vat,
    net_from_gross,
    round_line_money,
    sum_line_totals,
)
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QuantityError, validate_quantity_precision
from app.domains.sales.fulfilment.models import (
    STATUS_DISPATCHED,
    Shipment,
    ShipmentCharge,
    ShipmentLine,
)
from app.domains.sales.invoices.balances import (
    credit_applied_amount,
    customer_unapplied_credit_total,
    live_sales_allocation_exists,
    open_balance,
    refresh_sales_invoice_status,
    released_base,
    writeoff_amount,
)
from app.domains.sales.invoices.models import (
    SALES_INVOICE_STATUSES,
    SalesInvoice,
    SalesInvoiceCharge,
    SalesInvoiceLine,
)
from app.domains.sales.orders.models import (
    SalesOrder,
    SalesOrderCharge,
    SalesOrderLine,
)
from app.domains.sales.orders.services import SalesOrderService
from app.domains.sales.pricing.service import (
    PriceListCurrencyMismatchError,
    effective_price_list,
)

register_document_prefix("SALES_INVOICE", "SIN")
register_document_prefix("CREDIT_NOTE", "CN")

_TRANSACTION_TYPE = "SALES_INVOICE"

_INVOICE_SORT_COLUMNS: dict[str, Any] = {
    "document_number": SalesInvoice.document_number,
    "document_date": SalesInvoice.document_date,
    "accounting_date": SalesInvoice.accounting_date,
    "due_date": SalesInvoice.due_date,
    "grand_total": SalesInvoice.grand_total,
    "created_at": SalesInvoice.created_at,
}
_INVOICE_FILTER_FIELDS = frozenset(
    {"status", "sales_order_id", "customer_id", "invoice_type", "shipment_id"}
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


@dataclass(frozen=True)
class SalesInvoiceLineInput:
    """One requested invoice line against a sales order line (X-27)."""

    sales_order_line_id: uuid.UUID
    quantity: Decimal
    shipment_line_id: uuid.UUID | None = None
    vat_code_id: uuid.UUID | None = None


@dataclass(frozen=True)
class CreditNoteLineInput:
    """One requested credit line against an original invoice line (X-27)."""

    sales_invoice_line_id: uuid.UUID
    quantity: Decimal


@dataclass
class _PreparedLine:
    so_line: SalesOrderLine
    quantity: Decimal
    quantity_stock: Decimal
    is_stock_line: bool
    shipment_line: ShipmentLine | None
    shipment_id: uuid.UUID | None
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    revenue_account: ResolvedAccount | None = None
    vat_account: ResolvedAccount | None = None
    original_invoice_line: SalesInvoiceLine | None = None


@dataclass
class _PreparedCharge:
    fields: dict[str, Any]
    source_charge_id: uuid.UUID | None
    source_shipment_charge_id: uuid.UUID | None
    amount: Decimal
    vat_code_id: uuid.UUID | None
    vat_rate_pct: Decimal | None
    resolved_account: ResolvedAccount | None = None
    vat_account: ResolvedAccount | None = None

    @property
    def vat_amount(self) -> Decimal:
        if self.vat_rate_pct is None:
            return ZERO
        return line_vat(self.amount, self.vat_rate_pct)


@dataclass
class AgingInvoiceRow:
    """One open invoice inside an aging customer group."""

    invoice_id: uuid.UUID
    document_number: str
    status: str
    due_date: date
    open_balance: Decimal
    is_overdue: bool


@dataclass
class AgingCustomerGroup:
    """One customer's open invoices inside a control-account group."""

    customer_id: uuid.UUID
    customer_code: str | None
    customer_name: str | None
    total_open: Decimal
    invoices: builtins.list[AgingInvoiceRow] = field(default_factory=list)


@dataclass
class AgingControlGroup:
    """Open balances grouped by snapshotted AR control account (GLD-05)."""

    ar_control_account_id: uuid.UUID
    ar_control_account_code: str | None
    total_open: Decimal
    customers: builtins.list[AgingCustomerGroup] = field(default_factory=list)


class SalesInvoiceService:
    """Issues and voids sales invoices/credit notes; owns AR derivations."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, sales_invoice_id: uuid.UUID) -> SalesInvoice:
        """Load one invoice with lines and charges, or 404."""
        invoice = self._session.execute(
            select(SalesInvoice)
            .where(SalesInvoice.id == sales_invoice_id)
            .options(
                selectinload(SalesInvoice.lines),
                selectinload(SalesInvoice.charges),
            )
        ).scalar_one_or_none()
        if invoice is None:
            raise NotFoundError("Sales invoice not found.")
        return invoice

    def list_invoices(
        self,
        *,
        offset: int,
        limit: int,
        sales_order_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        status: str | None = None,
        invoice_type: str | None = None,
        shipment_id: uuid.UUID | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[SalesInvoice], int]:
        """Page of invoices (header only; detail loads lines/charges)."""

        filters: builtins.list[Any] = []
        if sales_order_id is not None:
            filters.append(SalesInvoice.sales_order_id == sales_order_id)
        if customer_id is not None:
            filters.append(SalesInvoice.customer_id == customer_id)
        if status is not None:
            filters.append(SalesInvoice.status == self._validate_status(status))
        if invoice_type is not None:
            filters.append(SalesInvoice.invoice_type == self._validate_type(invoice_type))
        if shipment_id is not None:
            filters.append(SalesInvoice.shipment_id == shipment_id)
        if search and search.strip():
            filters.append(SalesInvoice.document_number.ilike(f"%{search.strip()}%"))
        if date_from is not None:
            filters.append(SalesInvoice.document_date >= date_from)
        if date_to is not None:
            filters.append(SalesInvoice.document_date <= date_to)
        for field_name, value in parse_filter_terms(filter, _INVOICE_FILTER_FIELDS):
            if field_name == "status":
                filters.append(SalesInvoice.status == self._validate_status(value))
            elif field_name == "invoice_type":
                filters.append(SalesInvoice.invoice_type == self._validate_type(value))
            elif field_name == "sales_order_id":
                filters.append(
                    SalesInvoice.sales_order_id == parse_uuid(value, field="sales_order_id")
                )
            elif field_name == "customer_id":
                filters.append(SalesInvoice.customer_id == parse_uuid(value, field="customer_id"))
            elif field_name == "shipment_id":
                filters.append(SalesInvoice.shipment_id == parse_uuid(value, field="shipment_id"))
        total = self._session.execute(
            select(func.count()).select_from(SalesInvoice).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _INVOICE_SORT_COLUMNS,
            default=[SalesInvoice.document_date.desc(), SalesInvoice.id],
        )
        rows = (
            self._session.execute(
                select(SalesInvoice)
                .where(*filters)
                .order_by(*ordering, SalesInvoice.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return builtins.list(rows), int(total)

    def open_balance_for(self, invoice: SalesInvoice) -> Decimal:
        """Live open balance of one invoice (see balances module)."""
        return open_balance(self._session, invoice)

    def refresh_status(self, invoice: SalesInvoice, *, login: str) -> None:
        """Re-derive an invoice's status (shared with the payment service)."""
        refresh_sales_invoice_status(self._session, invoice, login=login)

    def aging(self, *, as_of: date | None = None) -> builtins.list[AgingControlGroup]:
        """Open balances grouped by snapshotted AR control account (GLD-05).

        VOID, WRITTEN_OFF and fully settled invoices are excluded;
        credit-note documents carry no payable balance and never appear.
        """
        effective_as_of = as_of or date.today()
        invoices = builtins.list(
            self._session.execute(
                select(SalesInvoice)
                .where(
                    SalesInvoice.invoice_type == "INVOICE",
                    SalesInvoice.status.in_(("ISSUED", "PARTIALLY_PAID")),
                )
                .order_by(SalesInvoice.due_date, SalesInvoice.document_number)
            )
            .scalars()
            .all()
        )
        groups: dict[uuid.UUID, AgingControlGroup] = {}
        by_customer: dict[tuple[uuid.UUID, uuid.UUID], AgingCustomerGroup] = {}
        for invoice in invoices:
            balance = open_balance(self._session, invoice)
            if balance <= 0:
                continue
            group = groups.get(invoice.ar_control_account_id)
            if group is None:
                account = self._session.get(Account, invoice.ar_control_account_id)
                group = AgingControlGroup(
                    ar_control_account_id=invoice.ar_control_account_id,
                    ar_control_account_code=account.code if account is not None else None,
                    total_open=ZERO,
                )
                groups[invoice.ar_control_account_id] = group
            key = (invoice.ar_control_account_id, invoice.customer_id)
            customer_group = by_customer.get(key)
            if customer_group is None:
                customer_group = AgingCustomerGroup(
                    customer_id=invoice.customer_id,
                    customer_code=invoice.customer_code,
                    customer_name=invoice.customer_name,
                    total_open=ZERO,
                )
                by_customer[key] = customer_group
                group.customers.append(customer_group)
            customer_group.invoices.append(
                AgingInvoiceRow(
                    invoice_id=invoice.id,
                    document_number=invoice.document_number,
                    status=invoice.status,
                    due_date=invoice.due_date,
                    open_balance=balance,
                    is_overdue=invoice.due_date < effective_as_of,
                )
            )
            customer_group.total_open += balance
            group.total_open += balance
        return builtins.list(groups.values())

    # -- issue (O2C-29, R2R-10/11/12/14, AR cutoff) -----------------------------

    def issue(
        self,
        actor: str | ActorContext,
        *,
        sales_order_id: uuid.UUID,
        lines: builtins.list[SalesInvoiceLineInput],
        document_date: date | None = None,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesInvoice:
        """Issue one sales invoice atomically against a sales order."""

        login, _user_id = _actor_parts(self._session, actor)
        resolved_today = today or date.today()
        effective_document_date = document_date or resolved_today
        orders = SalesOrderService(self._session)
        order, so_lines, so_charges = orders.lock_for_invoice(sales_order_id)
        assert order.customer_id is not None
        customer = self._session.get(Customer, order.customer_id)
        if customer is None:  # pragma: no cover - strict entry guarantees a customer
            raise UnprocessableError(
                "Sales order customer is missing.", details={"field": "customer_id"}
            )
        if order.status == 99:
            raise ConflictError(
                "A cancelled sales order cannot be invoiced.",
                details={"field": "status", "reason": "order_cancelled"},
            )
        # Feature 32 slice 2: the section 15 gate first — refused before any
        # exchange_rate row is read — then the document currency, which the
        # invoice takes from its sales order. Relabelling the order's prices
        # as another currency is exactly the silent conversion ADR-0048
        # rejects, so a differing currency_code is refused outright (D-P4).
        currency_service = DocumentCurrencyService(self._session)
        requested_currency = (currency_code or order.currency_code or "GBP").strip().upper()
        currency_service.require_enabled(
            currency_code=requested_currency,
            explicit_rate=exchange_rate is not None or rate_source is not None,
        )
        if requested_currency != order.currency_code:
            raise UnprocessableError(
                "A sales invoice takes its currency from the sales order and "
                "cannot be issued in another currency.",
                details={
                    "field": "currency_code",
                    "currency_code": requested_currency,
                    "sales_order_currency_code": order.currency_code,
                },
            )
        minor_units = currency_service.minor_units_for(requested_currency)
        price_list = effective_price_list(
            self._session,
            price_list_id=order.price_list_id,
            customer_id=order.customer_id,
        )
        prices_include_tax = price_list is not None and price_list.prices_include_tax
        prepared = self._prepare_lines(
            lines,
            order=order,
            so_lines=so_lines,
            customer=customer,
            document_date=effective_document_date,
            minor_units=minor_units,
            prices_include_tax=prices_include_tax,
        )
        # Matt's answer 5 (32B D-P4): the order only warned; the invoice
        # refuses unless every line carries an explicit override price, the
        # one price known to be denominated in the document's own currency.
        self._require_invoice_price_currency(order, prepared, price_list)
        resolved_date = FiscalCalendarService(self._session).resolve_accounting_date(
            "AR", effective_document_date, today=resolved_today
        )
        charges = self._prepare_charges(order=order, so_charges=so_charges, prepared=prepared)
        self._resolve_line_accounts(
            order, customer, prepared, document_date=effective_document_date
        )
        for charge in charges:
            self._resolve_charge_accounts(charge, document_date=effective_document_date)
        ar_account = self._resolve_ar_account(customer, document_date=effective_document_date)
        assert ar_account.account is not None

        line_net_total = sum_line_totals(
            (item.net_amount for item in prepared), minor_units=minor_units
        )
        line_vat_total = sum_line_totals(
            (item.vat_amount for item in prepared), minor_units=minor_units
        )
        charge_net_total = sum_line_totals(
            (charge.amount for charge in charges), minor_units=minor_units
        )
        charge_vat_total = sum_line_totals(
            (charge.vat_amount for charge in charges), minor_units=minor_units
        )
        grand_total = sum_line_totals(
            [line_net_total, line_vat_total, charge_net_total, charge_vat_total],
            minor_units=minor_units,
        )
        shipment_ids = {item.shipment_id for item in prepared if item.shipment_id is not None}
        primary_shipment_id = (
            next(iter(shipment_ids), None)
            if len(shipment_ids) == 1
            else (prepared_stock_shipment(prepared) if shipment_ids else None)
        )
        due_date = self._due_date(order, customer, effective_document_date)

        number = DocumentNumberService(self._session).next_number(
            "SALES_INVOICE", effective_document_date
        )
        invoice = SalesInvoice(
            document_type="SALES_INVOICE",
            document_number=number,
            status="ISSUED",
            version=1,
            currency_code=requested_currency,
            invoice_type="INVOICE",
            sales_order_id=order.id,
            customer_id=order.customer_id,
            warehouse_id=order.warehouse_id,
            customer_code=order.customer_code,
            customer_name=order.customer_name,
            customer_address_line1=order.customer_address_line1,
            customer_address_line2=order.customer_address_line2,
            customer_city=order.customer_city,
            customer_county=order.customer_county,
            customer_postcode=order.customer_postcode,
            customer_country_code=order.customer_country_code,
            payment_term_id=order.payment_term_id or customer.payment_term_id,
            shipment_id=primary_shipment_id,
            original_invoice_id=None,
            ar_control_account_id=ar_account.account.id,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            due_date=due_date,
            line_net_total=line_net_total,
            line_vat_total=line_vat_total,
            charge_net_total=charge_net_total,
            charge_vat_total=charge_vat_total,
            grand_total=grand_total,
            applied_amount=ZERO,
            unapplied_amount=ZERO,
            source_document_type="SALES_ORDER",
            source_document_id=str(order.id),
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
        )
        self._session.add(invoice)
        self._session.flush()
        # 32B section 5: the one write path for the four rate fields, then
        # the header's base twins frozen from the same converted components
        # the journal below posts, so they cannot drift apart.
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
        self._apply_base_twins(invoice, prepared, charges, currency_service)
        self._insert_lines(invoice, prepared)
        self._insert_charges(invoice, charges)
        self._session.flush()

        journal = self._post_journal(
            actor,
            invoice=invoice,
            document_number=number,
            ar_account=ar_account.account,
            prepared=prepared,
            charges=charges,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            request_id=request_id,
        )
        if journal is not None:
            invoice.journal_entry_id = journal.id

        sales_deltas: dict[uuid.UUID, Decimal] = {}
        stock_deltas: dict[uuid.UUID, Decimal] = {}
        for item in prepared:
            sales_deltas[item.so_line.id] = sales_deltas.get(item.so_line.id, ZERO) + item.quantity
            stock_deltas[item.so_line.id] = (
                stock_deltas.get(item.so_line.id, ZERO) + item.quantity_stock
            )
        orders.record_invoice_progress(
            actor,
            order.id,
            deltas=sales_deltas,
            stock_deltas=stock_deltas,
            request_id=request_id,
            sales_invoice_number=number,
        )
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_invoice.issued",
            entity_type="sales_invoice",
            entity_id=str(invoice.id),
            after={
                "document_number": number,
                "sales_order_id": str(order.id),
                "sales_order_number": order.document_number,
                "customer_id": str(order.customer_id),
                "document_date": effective_document_date.isoformat(),
                "accounting_date": resolved_date.accounting_date.isoformat(),
                "due_date": due_date.isoformat(),
                "ar_control_account_id": str(ar_account.account.id),
                "shipment_ids": [str(value) for value in sorted(shipment_ids, key=str)],
                "journal_entry_id": str(journal.id) if journal is not None else None,
                "grand_total": str(grand_total),
                "lines": len(prepared),
                "charges": len(charges),
            },
            source_document_type="SALES_ORDER",
            source_document_id=str(order.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesInvoiceIssued",
            aggregate_type="sales_invoice",
            aggregate_id=str(invoice.id),
            payload={
                "document_number": number,
                "sales_order_id": str(order.id),
                "customer_id": str(order.customer_id),
                "grand_total": str(grand_total),
                "due_date": due_date.isoformat(),
            },
            deduplication_key=f"sales-invoice:{invoice.id}",
        )
        self._session.flush()
        return self.get(invoice.id)

    def remaining_invoiceable_lines_for_shipment(
        self, shipment: Shipment
    ) -> builtins.list[SalesInvoiceLineInput]:
        """Build the manual from-shipment invoice line set for remaining quantities.

        Mirrors the invoice-entry page: stock lines bill the remaining stock
        quantity of each dispatched shipment line converted back to sales UoM
        (floored to the UoM precision so the invoice can never exceed what
        shipped), and the order's non-stock lines bill their remaining
        ordered-minus-closed-minus-invoiced quantity with no shipment line.
        """

        if shipment.status != STATUS_DISPATCHED:
            raise ConflictError(
                f"Shipment {shipment.document_number!r} is not dispatched; only a "
                "dispatched shipment can be invoiced (R2R-10).",
                details={"field": "status", "reason": "invoice_before_dispatch"},
            )
        order = SalesOrderService(self._session).get(shipment.sales_order_id)
        so_lines = sorted(order.lines, key=lambda row: row.line_number)
        so_by_id = {line.id: line for line in so_lines}
        live_invoiced = self._live_invoiced_by_shipment_line()
        lines: builtins.list[SalesInvoiceLineInput] = []
        for shipment_line in sorted(shipment.lines, key=lambda row: row.line_number):
            so_line = so_by_id.get(shipment_line.sales_order_line_id)
            if so_line is None:  # pragma: no cover - FK guarantees existence
                continue
            shipped_stock = Decimal(str(shipment_line.quantity_shipped or ZERO))
            if shipped_stock <= ZERO:
                continue
            remaining_stock = shipped_stock - live_invoiced.get(shipment_line.id, ZERO)
            if remaining_stock <= ZERO:
                continue
            quantity = self._sales_quantity_from_stock(remaining_stock, so_line)
            if quantity <= ZERO:
                continue
            lines.append(
                SalesInvoiceLineInput(
                    sales_order_line_id=so_line.id,
                    quantity=quantity,
                    shipment_line_id=shipment_line.id,
                    vat_code_id=so_line.vat_code_id,
                )
            )
        for so_line in so_lines:
            if so_line.is_stock_line:
                continue
            remaining = so_line.quantity - so_line.quantity_closed - so_line.quantity_invoiced
            if remaining <= ZERO:
                continue
            lines.append(
                SalesInvoiceLineInput(
                    sales_order_line_id=so_line.id,
                    quantity=remaining,
                    shipment_line_id=None,
                    vat_code_id=so_line.vat_code_id,
                )
            )
        return lines

    def _sales_quantity_from_stock(
        self, remaining_stock: Decimal, so_line: SalesOrderLine
    ) -> Decimal:
        """Floor a remaining stock quantity to the SO line's sales-UoM precision."""

        conversion = so_line.sales_uom_conversion
        if conversion <= ZERO:
            return ZERO
        uom = self._session.get(Uom, so_line.uom_id)
        precision = uom.precision if uom is not None else 4
        quantum = Decimal(1).scaleb(-precision)
        quantity = (remaining_stock / conversion).quantize(quantum, rounding=ROUND_DOWN)
        while quantity > ZERO and quantity * conversion > remaining_stock:
            quantity -= quantum
        return quantity if quantity > ZERO else ZERO

    # -- credit notes (R2R-17/18/19) ------------------------------------------------

    def issue_credit_note(
        self,
        actor: str | ActorContext,
        *,
        original_invoice_id: uuid.UUID,
        lines: builtins.list[CreditNoteLineInput],
        document_date: date | None = None,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesInvoice:
        """Issue one credit note against an original sales invoice."""

        login, _user_id = _actor_parts(self._session, actor)
        resolved_today = today or date.today()
        effective_document_date = document_date or resolved_today
        original = self._session.execute(
            select(SalesInvoice)
            .where(SalesInvoice.id == original_invoice_id)
            .with_for_update()
            .options(selectinload(SalesInvoice.lines))
        ).scalar_one_or_none()
        if original is None:
            raise NotFoundError("Sales invoice not found.")
        if original.invoice_type != "INVOICE":
            raise ConflictError(
                "A credit note cannot be issued against another credit note.",
                details={"field": "original_invoice_id", "reason": "original_is_credit_note"},
            )
        if original.status == "VOID":
            raise ConflictError(
                "A void sales invoice cannot be credited.",
                details={"field": "original_invoice_id", "reason": "original_void"},
            )
        credit_order = self._session.get(SalesOrder, original.sales_order_id)
        credit_customer = self._session.get(Customer, original.customer_id)
        assert credit_order is not None and credit_customer is not None
        # A credit note keeps the original invoice's currency (it reverses
        # that invoice's amounts); the rate resolves for its own document
        # date, like every other document (D-B4).
        currency_service = DocumentCurrencyService(self._session)
        requested_currency = (currency_code or original.currency_code or "GBP").strip().upper()
        currency_service.require_enabled(
            currency_code=requested_currency,
            explicit_rate=exchange_rate is not None or rate_source is not None,
        )
        if requested_currency != original.currency_code:
            raise UnprocessableError(
                "A credit note takes its currency from the original invoice "
                "and cannot be issued in another currency.",
                details={
                    "field": "currency_code",
                    "currency_code": requested_currency,
                    "original_currency_code": original.currency_code,
                },
            )
        minor_units = currency_service.minor_units_for(requested_currency)
        price_list = effective_price_list(
            self._session,
            price_list_id=credit_order.price_list_id,
            customer_id=credit_order.customer_id,
        )
        prepared = self._prepare_credit_lines(
            lines,
            original=original,
            minor_units=minor_units,
            prices_include_tax=price_list is not None and price_list.prices_include_tax,
        )
        self._resolve_line_accounts(
            credit_order,
            credit_customer,
            prepared,
            document_date=effective_document_date,
        )
        resolved_date = FiscalCalendarService(self._session).resolve_accounting_date(
            "AR", effective_document_date, today=resolved_today
        )
        line_net_total = sum_line_totals(
            (item.net_amount for item in prepared), minor_units=minor_units
        )
        line_vat_total = sum_line_totals(
            (item.vat_amount for item in prepared), minor_units=minor_units
        )
        grand_total = sum_line_totals([line_net_total, line_vat_total], minor_units=minor_units)

        number = DocumentNumberService(self._session).next_number(
            "CREDIT_NOTE", effective_document_date
        )
        # Application (R2R-18): the original's open balance first — computed
        # before this note exists so derivation cannot count it twice.
        open_before = open_balance(self._session, original)
        applied = min(grand_total, max(open_before, ZERO))
        applied = round_line_money(applied, minor_units)
        unapplied = round_line_money(grand_total - applied, minor_units)

        invoice = SalesInvoice(
            document_type="CREDIT_NOTE",
            document_number=number,
            status="ISSUED",
            version=1,
            currency_code=requested_currency,
            invoice_type="CREDIT_NOTE",
            sales_order_id=original.sales_order_id,
            customer_id=original.customer_id,
            warehouse_id=original.warehouse_id,
            customer_code=original.customer_code,
            customer_name=original.customer_name,
            customer_address_line1=original.customer_address_line1,
            customer_address_line2=original.customer_address_line2,
            customer_city=original.customer_city,
            customer_county=original.customer_county,
            customer_postcode=original.customer_postcode,
            customer_country_code=original.customer_country_code,
            payment_term_id=original.payment_term_id,
            shipment_id=original.shipment_id,
            original_invoice_id=original.id,
            ar_control_account_id=original.ar_control_account_id,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            due_date=effective_document_date,
            line_net_total=line_net_total,
            line_vat_total=line_vat_total,
            charge_net_total=ZERO,
            charge_vat_total=ZERO,
            grand_total=grand_total,
            applied_amount=applied,
            unapplied_amount=unapplied,
            source_document_type="SALES_INVOICE",
            source_document_id=str(original.id),
            created_by=login,
            updated_by=login,
            posted_at=datetime.now(UTC),
        )
        self._session.add(invoice)
        self._session.flush()
        # 32B section 5: rate resolution for the credit note's own document
        # date, then the base twins from the components the journal posts.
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
        self._apply_base_twins(invoice, prepared, [], currency_service)
        # 32C D-C8: the applied portion releases the original invoice's
        # booked base under the remainder rule (D-C3); the unapplied
        # remainder keeps the base value it was born with at the note's own
        # rate, and the difference goes to FX_REALISED with the note journal.
        if applied > ZERO:
            if round_line_money(open_before - applied) <= ZERO:
                released_applied = round_line_money(
                    original.grand_total_base - released_base(self._session, original)
                )
            else:
                released_applied = currency_service.base_amount(applied, original.exchange_rate)
        else:
            released_applied = ZERO
        unapplied_base = (
            invoice.grand_total_base
            if applied == ZERO
            else currency_service.base_amount(unapplied, invoice.exchange_rate)
        )
        invoice.unapplied_amount_base = unapplied_base
        invoice.applied_amount_base = released_applied
        self._insert_lines(invoice, prepared)

        party_credit: PartyCredit | None = None
        if unapplied > 0:
            # DEC-17: the excess is held as unapplied customer credit, not
            # income; the journal below already credited AR, and this row
            # is the subledger record of that credit balance.
            party_credit = PartyCredit(
                party_type="CUSTOMER",
                customer_id=original.customer_id,
                status="OPEN",
                version=1,
                amount=unapplied,
                # 32C D-C8: born base-valued at the note's frozen rate, so
                # the note's twins split exactly (applied + unapplied).
                currency_code=invoice.currency_code,
                exchange_rate=invoice.exchange_rate,
                amount_base=unapplied_base,
                applied_amount=ZERO,
                source_payment_id=None,
                reference=number,
                created_by=login,
                updated_by=login,
            )
            self._session.add(party_credit)
            self._session.flush()
            invoice.party_credit_id = party_credit.id

        journal = self._post_credit_journal(
            actor,
            invoice=invoice,
            original=original,
            document_number=number,
            prepared=prepared,
            document_date=effective_document_date,
            accounting_date=resolved_date.accounting_date,
            released_applied_base=released_applied,
            unapplied_base=unapplied_base,
            request_id=request_id,
        )
        if journal is not None:
            invoice.journal_entry_id = journal.id

        refresh_sales_invoice_status(self._session, original, login=login)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_credit_note.issued",
            entity_type="sales_invoice",
            entity_id=str(invoice.id),
            after={
                "document_number": number,
                "original_invoice_id": str(original.id),
                "original_document_number": original.document_number,
                "customer_id": str(original.customer_id),
                "document_date": effective_document_date.isoformat(),
                "accounting_date": resolved_date.accounting_date.isoformat(),
                "applied_amount": str(applied),
                "unapplied_amount": str(unapplied),
                "party_credit_id": str(party_credit.id) if party_credit is not None else None,
                "journal_entry_id": str(journal.id) if journal is not None else None,
                "grand_total": str(grand_total),
                "lines": len(prepared),
            },
            source_document_type="SALES_INVOICE",
            source_document_id=str(original.id),
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesCreditNoteIssued",
            aggregate_type="sales_invoice",
            aggregate_id=str(invoice.id),
            payload={
                "document_number": number,
                "original_invoice_id": str(original.id),
                "grand_total": str(grand_total),
                "applied_amount": str(applied),
                "unapplied_amount": str(unapplied),
            },
            deduplication_key=f"sales-credit-note:{invoice.id}",
        )
        self._session.flush()
        return self.get(invoice.id)

    # -- void (R2R-16) ------------------------------------------------------------------

    def void(
        self,
        actor: str | ActorContext,
        sales_invoice_id: uuid.UUID,
        *,
        reason: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesInvoice:
        """Void an ISSUED/PARTIALLY_PAID invoice (or ISSUED credit note).

        Mirrors the feature-11/12 guard logic: live receipt allocations,
        live write-offs and (for invoices) live credit applications block
        the void — reverse/void those first so no derived balance changes
        underneath a reversal. A credit note whose unapplied credit has
        been drawn on likewise blocks. The original stays visible; the
        reversal journal excludes it from VAT and aging.
        """

        login, _user_id = _actor_parts(self._session, actor)
        reversal_date = today or date.today()
        clean_reason = reason.strip() if reason else None
        if clean_reason is not None and len(clean_reason) > 500:
            raise UnprocessableError(
                "reason must be at most 500 characters.", details={"field": "reason"}
            )
        invoice = self._session.execute(
            select(SalesInvoice)
            .where(SalesInvoice.id == sales_invoice_id)
            .with_for_update()
            .options(selectinload(SalesInvoice.lines))
        ).scalar_one_or_none()
        if invoice is None:
            raise NotFoundError("Sales invoice not found.")
        if invoice.status == "VOID":
            raise ConflictError(
                "This sales invoice has already been voided.",
                details={"field": "status", "reason": "already_void"},
            )
        if invoice.invoice_type == "INVOICE" and invoice.status not in (
            "ISSUED",
            "PARTIALLY_PAID",
        ):
            raise ConflictError(
                f"A {invoice.status_label.lower()} sales invoice cannot be voided.",
                details={"field": "status", "reason": "invoice_not_voidable"},
            )
        if invoice.invoice_type == "CREDIT_NOTE" and invoice.status != "ISSUED":
            raise ConflictError(
                "Only an issued credit note can be voided.",
                details={"field": "status", "reason": "invoice_not_voidable"},
            )
        if live_sales_allocation_exists(self._session, invoice.id):
            raise ConflictError(
                "This sales invoice has live receipt allocations and cannot be "
                "voided; reverse the receipts first.",
                details={"field": "status", "reason": "invoice_has_live_allocations"},
            )
        if writeoff_amount(self._session, invoice.id) > 0:
            raise ConflictError(
                "This sales invoice has live write-offs and cannot be voided; "
                "reverse the write-offs first.",
                details={"field": "status", "reason": "invoice_has_live_writeoffs"},
            )
        original: SalesInvoice | None = None
        if invoice.invoice_type == "INVOICE":
            if credit_applied_amount(self._session, invoice.id) > 0:
                raise ConflictError(
                    "This sales invoice has live credit-note applications and "
                    "cannot be voided; void the credit notes first.",
                    details={"field": "status", "reason": "invoice_has_credit_applications"},
                )
        else:
            assert invoice.original_invoice_id is not None
            original = self._session.execute(
                select(SalesInvoice)
                .where(SalesInvoice.id == invoice.original_invoice_id)
                .with_for_update()
            ).scalar_one_or_none()
            if invoice.party_credit_id is not None:
                credit = self._session.get(PartyCredit, invoice.party_credit_id)
                if credit is not None and credit.applied_amount > 0 and credit.status != "REVERSED":
                    raise ConflictError(
                        "This credit note's unapplied customer credit has live "
                        "applications and cannot be voided; reverse those "
                        "receipts/credits first.",
                        details={"field": "status", "reason": "credit_has_live_applications"},
                    )

        previous_status = invoice.status
        journals = builtins.list(
            self._session.execute(
                select(JournalEntry)
                .where(
                    JournalEntry.source_type == invoice.document_type,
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
                        description=(
                            f"Reversal of {invoice.document_type} {invoice.document_number}"
                        ),
                        today=reversal_date,
                        request_id=request_id,
                    )
                )
        if reversal_journals:
            invoice.reversal_journal_entry_id = reversal_journals[0].id

        if invoice.invoice_type == "INVOICE":
            sales_deltas: dict[uuid.UUID, Decimal] = {}
            stock_deltas: dict[uuid.UUID, Decimal] = {}
            for row in invoice.lines:
                sales_deltas[row.sales_order_line_id] = (
                    sales_deltas.get(row.sales_order_line_id, ZERO) - row.quantity
                )
                stock_deltas[row.sales_order_line_id] = (
                    stock_deltas.get(row.sales_order_line_id, ZERO) - row.quantity_stock_uom
                )
            if sales_deltas:
                SalesOrderService(self._session).record_invoice_progress(
                    actor,
                    invoice.sales_order_id,
                    deltas=sales_deltas,
                    stock_deltas=stock_deltas,
                    request_id=request_id,
                    sales_invoice_number=invoice.document_number,
                )
        else:
            if invoice.party_credit_id is not None:
                credit = self._session.get(PartyCredit, invoice.party_credit_id)
                if credit is not None and credit.status != "REVERSED":
                    credit.status = "REVERSED"
                    credit.applied_amount = ZERO
                    credit.reversed_by = login
                    credit.reversed_at = datetime.now(UTC)
                    credit.version += 1
                    credit.updated_by = login

        invoice.status = "VOID"
        invoice.voided_by = login
        invoice.voided_at = datetime.now(UTC)
        invoice.void_reason = clean_reason
        invoice.version += 1
        invoice.updated_by = login
        self._session.flush()
        if original is not None:
            refresh_sales_invoice_status(self._session, original, login=login)
            self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_invoice.voided",
            entity_type="sales_invoice",
            entity_id=str(invoice.id),
            before={"status": previous_status},
            after={
                "document_number": invoice.document_number,
                "invoice_type": invoice.invoice_type,
                "status": "VOID",
                "void_reason": clean_reason,
                "reversal_journal_entry_ids": [str(journal.id) for journal in reversal_journals],
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesInvoiceVoided",
            aggregate_type="sales_invoice",
            aggregate_id=str(invoice.id),
            payload={
                "document_number": invoice.document_number,
                "invoice_type": invoice.invoice_type,
                "sales_order_id": str(invoice.sales_order_id),
            },
            deduplication_key=f"sales-invoice-void:{invoice.id}",
        )
        self._session.flush()
        return self.get(invoice.id)

    # -- preparation --------------------------------------------------------------------

    def _require_invoice_price_currency(
        self,
        order: SalesOrder,
        prepared: builtins.list[_PreparedLine],
        price_list: Any,
    ) -> None:
        """Refuse issue on a mismatched list currency (32B D-P4, answer 5)."""
        if price_list is None or price_list.currency_code == order.currency_code:
            return
        for index, item in enumerate(prepared, start=1):
            if item.so_line.is_price_override:
                continue
            raise PriceListCurrencyMismatchError(
                details={
                    "field": "lines",
                    "line": index,
                    "reason": "price_list_currency_mismatch",
                    "price_list_currency_code": price_list.currency_code,
                    "document_currency_code": order.currency_code,
                }
            )

    @staticmethod
    def _apply_base_twins(
        invoice: SalesInvoice,
        prepared: builtins.list[_PreparedLine],
        charges: builtins.list[_PreparedCharge],
        currency_service: DocumentCurrencyService,
    ) -> None:
        """Freeze the header's base twins from the posted components (D-B6).

        Each twin is the sum of its converted components rather than an
        independent conversion of the total, because the journal posts those
        same components: ``round(sum / r)`` and ``sum(round(x / r))`` differ
        by a rounding penny and the AR debit must equal ``grand_total_base``
        exactly. The grand total is the sum of its four siblings.
        """
        rate = currency_service.header_rate(invoice)
        invoice.line_net_total_base = currency_service.base_total(
            (item.net_amount for item in prepared), rate
        )
        invoice.line_vat_total_base = currency_service.base_total(
            (item.vat_amount for item in prepared), rate
        )
        invoice.charge_net_total_base = currency_service.base_total(
            (charge.amount for charge in charges), rate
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

    def _prepare_lines(
        self,
        lines: builtins.list[SalesInvoiceLineInput],
        *,
        order: SalesOrder,
        so_lines: builtins.list[SalesOrderLine],
        customer: Customer,
        document_date: date,
        minor_units: int = 2,
        prices_include_tax: bool = False,
    ) -> builtins.list[_PreparedLine]:
        if not lines:
            raise UnprocessableError(
                "A sales invoice needs at least one line.", details={"field": "lines"}
            )
        by_id = {line.id: line for line in so_lines}
        shipped_stock = self._dispatched_stock_by_so_line(order.id)
        pending_invoiced: dict[uuid.UUID, Decimal] = {
            line.id: line.quantity_invoiced for line in so_lines
        }
        pending_invoiced_stock: dict[uuid.UUID, Decimal] = {
            line.id: line.quantity_invoiced_stock_uom for line in so_lines
        }
        shipment_line_invoiced = self._live_invoiced_by_shipment_line()
        prepared: builtins.list[_PreparedLine] = []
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
            is_stock_line = so_line.is_stock_line
            uom = self._session.get(Uom, so_line.uom_id)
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
            quantity_stock = quantity * so_line.sales_uom_conversion
            shipment_line: ShipmentLine | None = None
            shipment_id: uuid.UUID | None = None
            if is_stock_line:
                shipment_line, shipment_id = self._require_dispatched_shipment_line(
                    raw.shipment_line_id,
                    order=order,
                    so_line=so_line,
                    index=index,
                )
                shipped_qty = shipment_line.quantity_shipped or ZERO
                invoiced_before = shipment_line_invoiced.get(shipment_line.id, ZERO)
                invoiced_after = invoiced_before + quantity_stock
                if invoiced_after > shipped_qty:
                    raise UnprocessableError(
                        f"Line {index}: invoiced quantity {invoiced_after} exceeds the "
                        f"dispatched quantity {shipped_qty} of this shipment line.",
                        details={
                            "field": "quantity",
                            "line": index,
                            "reason": "quantity_above_shipped",
                            "invoiced_quantity_before": str(invoiced_before),
                            "cap_quantity": str(shipped_qty),
                        },
                    )
                shipment_line_invoiced[shipment_line.id] = invoiced_after
                # Order-level cumulative cap in both units (O2C-29/38).
                total_shipped_stock = shipped_stock.get(so_line.id, ZERO)
                if pending_invoiced_stock[so_line.id] + quantity_stock > total_shipped_stock:
                    raise UnprocessableError(
                        f"Line {index}: cumulative invoiced quantity exceeds the "
                        "dispatched quantity for this sales order line.",
                        details={
                            "field": "quantity",
                            "line": index,
                            "reason": "quantity_above_shipped",
                            "cap_quantity": str(total_shipped_stock),
                        },
                    )
            else:
                if raw.shipment_line_id is not None:
                    raise UnprocessableError(
                        f"Line {index}: a service/charge line takes no shipment line; it "
                        "invoices from the acknowledged order (ADR-0010).",
                        details={
                            "field": "shipment_line_id",
                            "line": index,
                            "reason": "non_stock_shipment_line",
                        },
                    )
                if order.status not in (30, 40, 50, 60, 70, 90):
                    raise ConflictError(
                        f"Line {index}: non-stock lines are invoiceable only once the "
                        f"order is acknowledged (30+); this order is {order.status} "
                        f"({order.status_label}).",
                        details={"field": "status", "line": index, "reason": "not_invoiceable"},
                    )
                cap = max(so_line.quantity - so_line.quantity_closed, ZERO)
                invoiced_before = pending_invoiced[so_line.id]
                if invoiced_before + quantity > cap:
                    raise UnprocessableError(
                        f"Line {index}: invoiced quantity {invoiced_before + quantity} "
                        f"exceeds the ordered-minus-closed quantity {cap} for this "
                        "sales order line.",
                        details={
                            "field": "quantity",
                            "line": index,
                            "reason": "quantity_above_ordered",
                            "invoiced_quantity_before": str(invoiced_before),
                            "cap_quantity": str(cap),
                        },
                    )
            pending_invoiced[so_line.id] = pending_invoiced[so_line.id] + quantity
            pending_invoiced_stock[so_line.id] = pending_invoiced_stock[so_line.id] + quantity_stock
            vat_code_id, vat_rate_pct = self._resolve_line_vat(
                raw.vat_code_id,
                so_line=so_line,
                customer_id=customer.id,
                document_date=document_date,
                index=index,
            )
            # D-P3: a tax-inclusive list stores the gross, so the gross is
            # the promise and the net is derived at this document's tax
            # point; the rounding penny stays in VAT. An override price is
            # always net (the pricing resolver never flags one as gross).
            amount_from_price = line_net(
                quantity,
                so_line.unit_price,
                so_line.discount_percent,
                minor_units=minor_units,
            )
            if prices_include_tax and not so_line.is_price_override:
                gross_amount = amount_from_price
                net_amount = net_from_gross(gross_amount, vat_rate_pct, minor_units=minor_units)
                vat_amount = round_line_money(gross_amount - net_amount, minor_units)
            else:
                net_amount = amount_from_price
                vat_amount = line_vat(net_amount, vat_rate_pct, minor_units=minor_units)
                gross_amount = line_gross(net_amount, vat_amount, minor_units=minor_units)
            prepared.append(
                _PreparedLine(
                    so_line=so_line,
                    quantity=quantity,
                    quantity_stock=quantity_stock,
                    is_stock_line=is_stock_line,
                    shipment_line=shipment_line,
                    shipment_id=shipment_id,
                    vat_code_id=vat_code_id,
                    vat_rate_pct=vat_rate_pct,
                    net_amount=net_amount,
                    vat_amount=vat_amount,
                    gross_amount=gross_amount,
                )
            )
        return prepared

    def _prepare_credit_lines(
        self,
        lines: builtins.list[CreditNoteLineInput],
        *,
        original: SalesInvoice,
        minor_units: int = 2,
        prices_include_tax: bool = False,
    ) -> builtins.list[_PreparedLine]:
        if not lines:
            raise UnprocessableError(
                "A credit note needs at least one line.", details={"field": "lines"}
            )
        original_lines = {row.id: row for row in original.lines}
        already_credited = self._live_credited_by_original_line(original.id)
        pending: dict[uuid.UUID, Decimal] = dict(already_credited)
        prepared: builtins.list[_PreparedLine] = []
        for index, raw in enumerate(lines, start=1):
            original_line = original_lines.get(raw.sales_invoice_line_id)
            if original_line is None:
                raise UnprocessableError(
                    f"Line {index}: sales_invoice_line_id does not belong to the original invoice.",
                    details={
                        "field": "sales_invoice_line_id",
                        "line": index,
                        "reason": "original_line_not_found",
                    },
                )
            so_line = self._session.get(SalesOrderLine, original_line.sales_order_line_id)
            assert so_line is not None  # FK guarantees existence
            uom = self._session.get(Uom, original_line.uom_id)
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
            credited_before = pending.get(original_line.id, ZERO)
            credited_after = credited_before + quantity
            if credited_after > original_line.quantity:
                raise UnprocessableError(
                    f"Line {index}: credited quantity {credited_after} exceeds the "
                    f"invoiced quantity {original_line.quantity} of the original line; "
                    "the remaining creditable amount is exhausted (R2R-17).",
                    details={
                        "field": "quantity",
                        "line": index,
                        "reason": "credit_exceeds_creditable",
                        "credited_quantity_before": str(credited_before),
                        "cap_quantity": str(original_line.quantity),
                    },
                )
            pending[original_line.id] = credited_after
            quantity_stock = quantity * original_line.sales_uom_conversion
            shipment_line = (
                self._session.get(ShipmentLine, original_line.shipment_line_id)
                if original_line.shipment_line_id is not None
                else None
            )
            # Same derivation as the original issue: D-P3 gross-first when the
            # order's list stores gross, minor units throughout (FX-11).
            amount_from_price = line_net(
                quantity,
                original_line.unit_price,
                original_line.discount_percent,
                minor_units=minor_units,
            )
            if prices_include_tax and not so_line.is_price_override:
                gross_amount = amount_from_price
                net_amount = net_from_gross(
                    gross_amount, original_line.vat_rate_pct, minor_units=minor_units
                )
                vat_amount = round_line_money(gross_amount - net_amount, minor_units)
            else:
                net_amount = amount_from_price
                vat_amount = line_vat(
                    net_amount, original_line.vat_rate_pct, minor_units=minor_units
                )
                gross_amount = line_gross(net_amount, vat_amount, minor_units=minor_units)
            prepared.append(
                _PreparedLine(
                    so_line=so_line,
                    quantity=quantity,
                    quantity_stock=quantity_stock,
                    is_stock_line=original_line.is_stock_line,
                    shipment_line=shipment_line,
                    shipment_id=shipment_line.shipment_id if shipment_line else None,
                    vat_code_id=original_line.vat_code_id,
                    vat_rate_pct=original_line.vat_rate_pct,
                    net_amount=net_amount,
                    vat_amount=vat_amount,
                    gross_amount=gross_amount,
                    original_invoice_line=original_line,
                )
            )
        return prepared

    def _require_dispatched_shipment_line(
        self,
        shipment_line_id: uuid.UUID | None,
        *,
        order: SalesOrder,
        so_line: SalesOrderLine,
        index: int,
    ) -> tuple[ShipmentLine, uuid.UUID]:
        """A stock line bills only dispatched quantity (R2R-10, O2C-29)."""
        if shipment_line_id is None:
            raise UnprocessableError(
                f"Line {index}: a stock line must reference its dispatched shipment "
                "line (only dispatched quantity can be invoiced, R2R-10).",
                details={
                    "field": "shipment_line_id",
                    "line": index,
                    "reason": "dispatched_quantity_required",
                },
            )
        shipment_line = self._session.get(ShipmentLine, shipment_line_id)
        if shipment_line is None:
            raise UnprocessableError(
                f"Line {index}: shipment_line_id does not exist.",
                details={"field": "shipment_line_id", "line": index},
            )
        if (
            shipment_line.sales_order_line_id != so_line.id
            or shipment_line.sales_order_id != order.id
        ):
            raise UnprocessableError(
                f"Line {index}: the shipment line does not belong to this sales order line.",
                details={
                    "field": "shipment_line_id",
                    "line": index,
                    "reason": "shipment_line_mismatch",
                },
            )
        shipment = self._session.get(Shipment, shipment_line.shipment_id)
        if shipment is None or shipment.status != STATUS_DISPATCHED:
            raise ConflictError(
                f"Line {index}: a sales invoice cannot be created from an unshipped "
                "order; the shipment line is not on a dispatched shipment (R2R-10).",
                details={
                    "field": "shipment_line_id",
                    "line": index,
                    "reason": "invoice_before_dispatch",
                },
            )
        if (shipment_line.quantity_shipped or ZERO) <= 0:
            raise ConflictError(
                f"Line {index}: this shipment line shipped no quantity and cannot "
                "be invoiced (R2R-10).",
                details={
                    "field": "shipment_line_id",
                    "line": index,
                    "reason": "invoice_before_dispatch",
                },
            )
        return shipment_line, shipment.id

    def _dispatched_stock_by_so_line(self, sales_order_id: uuid.UUID) -> dict[uuid.UUID, Decimal]:
        rows = self._session.execute(
            select(ShipmentLine.sales_order_line_id, ShipmentLine.quantity_shipped)
            .join(Shipment, ShipmentLine.shipment_id == Shipment.id)
            .where(
                Shipment.sales_order_id == sales_order_id,
                Shipment.status == STATUS_DISPATCHED,
            )
        ).all()
        totals: dict[uuid.UUID, Decimal] = {}
        for line_id, shipped in rows:
            totals[line_id] = totals.get(line_id, ZERO) + Decimal(str(shipped or ZERO))
        return totals

    def _live_invoiced_by_shipment_line(self) -> dict[uuid.UUID, Decimal]:
        rows = self._session.execute(
            select(SalesInvoiceLine.shipment_line_id, SalesInvoiceLine.quantity_stock_uom)
            .join(SalesInvoice, SalesInvoiceLine.sales_invoice_id == SalesInvoice.id)
            .where(
                SalesInvoiceLine.shipment_line_id.is_not(None),
                SalesInvoice.invoice_type == "INVOICE",
                SalesInvoice.status != "VOID",
            )
        ).all()
        totals: dict[uuid.UUID, Decimal] = {}
        for line_id, qty in rows:
            assert line_id is not None
            totals[line_id] = totals.get(line_id, ZERO) + Decimal(str(qty))
        return totals

    def _live_credited_by_original_line(
        self, original_invoice_id: uuid.UUID
    ) -> dict[uuid.UUID, Decimal]:
        rows = self._session.execute(
            select(
                SalesInvoiceLine.original_invoice_line_id,
                SalesInvoiceLine.quantity,
            )
            .join(SalesInvoice, SalesInvoiceLine.sales_invoice_id == SalesInvoice.id)
            .where(
                SalesInvoice.original_invoice_id == original_invoice_id,
                SalesInvoice.invoice_type == "CREDIT_NOTE",
                SalesInvoice.status != "VOID",
            )
        ).all()
        totals: dict[uuid.UUID, Decimal] = {}
        for line_id, qty in rows:
            assert line_id is not None
            totals[line_id] = totals.get(line_id, ZERO) + Decimal(str(qty))
        return totals

    def _resolve_line_vat(
        self,
        explicit_id: uuid.UUID | None,
        *,
        so_line: SalesOrderLine,
        customer_id: uuid.UUID,
        document_date: date,
        index: int,
    ) -> tuple[uuid.UUID | None, Decimal]:
        """Explicit → SO snapshot → product → customer VAT (R2R-85/87)."""
        vat_service = VatRateService(self._session)
        if explicit_id is not None:
            vat_code = require_vat_code(self._session, explicit_id, "SALES")
            assert vat_code is not None
            rate = vat_service.rate_on(vat_code, document_date)
            if rate is None:
                raise UnprocessableError(
                    f"Line {index}: VAT code {vat_code.code!r} has no rate effective on "
                    f"{document_date.isoformat()}.",
                    details={"field": "vat_code_id", "line": index, "reason": "no_vat_rate"},
                )
            return vat_code.id, rate
        if so_line.vat_code_id is not None:
            vat_code = self._session.get(VatCode, so_line.vat_code_id)
            if vat_code is not None:
                if vat_code.applies_to not in {"SALES", "BOTH"}:
                    raise UnprocessableError(
                        f"Line {index}: VAT code {vat_code.code!r} applies to "
                        f"{vat_code.applies_to} and cannot be used on a sales invoice.",
                        details={
                            "field": "vat_code_id",
                            "line": index,
                            "reason": "wrong_side_vat_code",
                        },
                    )
                rate = vat_service.rate_on(vat_code, document_date)
                return vat_code.id, rate if rate is not None else (so_line.vat_rate_pct or ZERO)
            return so_line.vat_code_id, so_line.vat_rate_pct or ZERO
        product = self._session.get(Product, so_line.product_id)
        candidates: builtins.list[uuid.UUID] = []
        if product is not None and product.vat_code_id is not None:
            candidates.append(product.vat_code_id)
        customer = self._session.get(Customer, customer_id)
        if customer is not None and customer.vat_code_id is not None:
            candidates.append(customer.vat_code_id)
        for candidate_id in candidates:
            vat_code = require_vat_code(self._session, candidate_id, "SALES")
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
            f"Line {index}: no VAT code is set on the line, the product or the customer.",
            details={"field": "vat_code_id", "line": index, "reason": "no_vat_code"},
        )

    # -- charges (X-28, O2C-37) -------------------------------------------------------

    def _prepare_charges(
        self,
        *,
        order: SalesOrder,
        so_charges: builtins.list[SalesOrderCharge],
        prepared: builtins.list[_PreparedLine],
    ) -> builtins.list[_PreparedCharge]:
        """Copy open order charges once and shipment charges per shipment.

        Order-level charges bill on the first invoice only; a shipment's
        charges bill whole on the first invoice that bills any of its
        lines. Voided invoices are excluded, so voiding frees every charge
        it copied. The SO header row lock serialises concurrent copies.
        """
        copied = self._session.execute(
            select(
                SalesInvoiceCharge.source_charge_id,
                SalesInvoiceCharge.source_shipment_charge_id,
            )
            .join(SalesInvoice, SalesInvoiceCharge.sales_invoice_id == SalesInvoice.id)
            .where(
                SalesInvoice.sales_order_id == order.id,
                SalesInvoice.invoice_type == "INVOICE",
                SalesInvoice.status != "VOID",
            )
        ).all()
        copied_order_ids = {row[0] for row in copied if row[0] is not None}
        copied_shipment_ids = {row[1] for row in copied if row[1] is not None}

        out: builtins.list[_PreparedCharge] = []
        for so_charge in so_charges:
            if so_charge.applies_per != "ORDER" or so_charge.id in copied_order_ids:
                continue
            out.append(
                self._snapshot_charge(
                    so_charge, source_charge_id=so_charge.id, source_shipment_charge_id=None
                )
            )
        shipment_ids = {item.shipment_id for item in prepared if item.shipment_id is not None}
        if shipment_ids:
            shipment_charges = builtins.list(
                self._session.execute(
                    select(ShipmentCharge)
                    .where(ShipmentCharge.shipment_id.in_(sorted(shipment_ids, key=str)))
                    .order_by(ShipmentCharge.shipment_id, ShipmentCharge.line_number)
                )
                .scalars()
                .all()
            )
            for shipment_charge in shipment_charges:
                if shipment_charge.id in copied_shipment_ids:
                    continue
                out.append(
                    self._snapshot_charge(
                        shipment_charge,
                        source_charge_id=shipment_charge.source_charge_id,
                        source_shipment_charge_id=shipment_charge.id,
                    )
                )
        return out

    @staticmethod
    def _snapshot_charge(
        source: SalesOrderCharge | ShipmentCharge,
        *,
        source_charge_id: uuid.UUID | None,
        source_shipment_charge_id: uuid.UUID | None,
    ) -> _PreparedCharge:
        fields = {name: getattr(source, name) for name in _CHARGE_SNAPSHOT_FIELDS}
        return _PreparedCharge(
            fields=fields,
            source_charge_id=source_charge_id,
            source_shipment_charge_id=source_shipment_charge_id,
            amount=round_line_money(source.effective_amount),
            vat_code_id=source.vat_code_id,
            vat_rate_pct=source.vat_rate_pct,
        )

    # -- account resolution (06A, GLD-05) ------------------------------------------------

    def _resolve_ar_account(self, customer: Customer, *, document_date: date) -> ResolvedAccount:
        return AccountDeterminationService(self._session).resolve(
            ResolutionContext(
                transaction_type=_TRANSACTION_TYPE,
                role="AR_CONTROL",
                customer_id=customer.id,
                customer_group_id=customer.customer_group_id,
                country=customer.country_code,
                on_date=document_date,
            )
        )

    def _resolve_line_accounts(
        self,
        order: SalesOrder,
        customer: Customer,
        prepared: builtins.list[_PreparedLine],
        *,
        document_date: date,
    ) -> None:
        determination = AccountDeterminationService(self._session)
        revenue_cache: dict[uuid.UUID, ResolvedAccount] = {}
        vat_cache: dict[uuid.UUID | None, ResolvedAccount] = {}
        for item in prepared:
            if item.original_invoice_line is not None and (
                item.original_invoice_line.revenue_account_id is not None
            ):
                # Credit lines reuse the original line's snapshotted revenue
                # account so the reversal lands on the same account.
                account_id = item.original_invoice_line.revenue_account_id
                account = self._session.get(Account, account_id)
                item.revenue_account = ResolvedAccount(
                    account=account,
                    rule=None,
                    source="ORIGINAL_LINE",
                    role="SALES_REVENUE",
                    transaction_type=_TRANSACTION_TYPE,
                )
            else:
                product_id = item.so_line.product_id
                if product_id not in revenue_cache:
                    product = self._session.get(Product, product_id)
                    revenue_cache[product_id] = determination.resolve(
                        ResolutionContext(
                            transaction_type=_TRANSACTION_TYPE,
                            role="SALES_REVENUE",
                            warehouse_id=item.so_line.warehouse_id or order.warehouse_id,
                            product_category_code=product.category_code if product else None,
                            product_id=product_id,
                            customer_id=customer.id,
                            customer_group_id=customer.customer_group_id,
                            on_date=document_date,
                        )
                    )
                item.revenue_account = revenue_cache[product_id]
            if item.vat_code_id not in vat_cache:
                vat_cache[item.vat_code_id] = determination.resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="VAT_OUTPUT",
                        vat_code_id=item.vat_code_id,
                        on_date=document_date,
                    )
                )
            item.vat_account = vat_cache[item.vat_code_id]

    def _resolve_charge_accounts(self, charge: _PreparedCharge, *, document_date: date) -> None:
        definition_id = charge.fields["charge_definition_id"]
        definition = (
            self._session.get(ChargeDefinition, definition_id)
            if definition_id is not None
            else None
        )
        if definition is not None:
            # Sales charges resolve the revenue role — never COGS (O2C-37).
            charge.resolved_account = DocumentChargeService(self._session).resolve_charge_account(
                definition, on_date=document_date
            )
        else:
            charge.resolved_account = AccountDeterminationService(self._session).resolve(
                ResolutionContext(
                    transaction_type=_TRANSACTION_TYPE,
                    role=str(charge.fields["account_role"]),
                    on_date=document_date,
                )
            )
        if charge.vat_code_id is not None:
            charge.vat_account = AccountDeterminationService(self._session).resolve(
                ResolutionContext(
                    transaction_type=_TRANSACTION_TYPE,
                    role="VAT_OUTPUT",
                    vat_code_id=charge.vat_code_id,
                    on_date=document_date,
                )
            )

    # -- persistence helpers -------------------------------------------------------------

    def _insert_lines(self, invoice: SalesInvoice, prepared: builtins.list[_PreparedLine]) -> None:
        for index, item in enumerate(prepared, start=1):
            self._session.add(
                SalesInvoiceLine(
                    sales_invoice_id=invoice.id,
                    line_number=index,
                    sales_order_line_id=item.so_line.id,
                    original_invoice_line_id=(
                        item.original_invoice_line.id if item.original_invoice_line else None
                    ),
                    shipment_line_id=item.shipment_line.id if item.shipment_line else None,
                    product_id=item.so_line.product_id,
                    product_sku=item.so_line.product_sku,
                    product_description=item.so_line.product_description,
                    product_type_code=item.so_line.product_type_code,
                    is_stock_line=item.is_stock_line,
                    uom_id=item.so_line.uom_id,
                    uom_code=item.so_line.uom_code,
                    stock_uom_id=item.so_line.stock_uom_id,
                    stock_uom_code=item.so_line.stock_uom_code,
                    sales_uom_conversion=item.so_line.sales_uom_conversion,
                    quantity=item.quantity,
                    quantity_stock_uom=item.quantity_stock,
                    unit_price=item.so_line.unit_price,
                    discount_percent=item.so_line.discount_percent,
                    vat_code_id=item.vat_code_id,
                    vat_rate_pct=item.vat_rate_pct,
                    net_amount=item.net_amount,
                    vat_amount=item.vat_amount,
                    gross_amount=item.gross_amount,
                    revenue_account_id=(
                        item.revenue_account.account.id
                        if item.revenue_account is not None and item.revenue_account.account
                        else None
                    ),
                )
            )

    def _insert_charges(
        self, invoice: SalesInvoice, charges: builtins.list[_PreparedCharge]
    ) -> None:
        for index, charge in enumerate(charges, start=1):
            self._session.add(
                SalesInvoiceCharge(
                    sales_invoice_id=invoice.id,
                    line_number=index,
                    amount=charge.amount,
                    source_charge_id=charge.source_charge_id,
                    source_shipment_charge_id=charge.source_shipment_charge_id,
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

    def _post_journal(
        self,
        actor: str | ActorContext,
        *,
        invoice: SalesInvoice,
        document_number: str,
        ar_account: Account,
        prepared: builtins.list[_PreparedLine],
        charges: builtins.list[_PreparedCharge],
        document_date: date,
        accounting_date: date,
        request_id: str | None,
    ) -> JournalEntry | None:
        """Dr AR gross / Cr Revenue net / Cr VAT Output, grouped (R2R-14).

        DIM-05: lines carry their sales-order line's dimension map, grouped
        by (account, side, map); AR debits mirror each line's gross under
        its own map. Charges borrow the map only when every invoice line
        shares one (else the dimension-default fill decides at posting).
        """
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
            line_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=account.account_type
            )
            key = (account.id, side, dimension_map_key(line_dimensions))
            bucket = aggregated.setdefault(key, [account, ZERO, line_dimensions])
            bucket[1] = bucket[1] + amount

        charge_dimensions = common_dimension_map(
            [item.so_line.dimension_map() for item in prepared]
        )
        # FX-01 / ADR-0048 D1: journal lines are base-currency only. Every
        # amount converts from its own document-currency component, so the
        # grouped sums are exactly the header's `_base` twins (D-B6) and the
        # entry balances penny for penny.
        currency_service = DocumentCurrencyService(self._session)
        rate = currency_service.header_rate(invoice)

        def base(value: Decimal) -> Decimal:
            return currency_service.base_amount(value, rate)

        for item in prepared:
            item_dimensions = item.so_line.dimension_map()
            add(
                ar_account,
                debit=base(item.net_amount) + base(item.vat_amount),
                dimensions=item_dimensions,
            )
            assert item.revenue_account is not None and item.vat_account is not None
            add(
                item.revenue_account.account,
                credit=base(item.net_amount),
                dimensions=item_dimensions,
            )
            add(item.vat_account.account, credit=base(item.vat_amount), dimensions=item_dimensions)
        for charge in charges:
            assert charge.resolved_account is not None
            add(
                ar_account,
                debit=base(charge.amount) + base(charge.vat_amount),
                dimensions=charge_dimensions,
            )
            add(
                charge.resolved_account.account,
                credit=base(charge.amount),
                dimensions=charge_dimensions,
            )
            if charge.vat_account is not None:
                add(
                    charge.vat_account.account,
                    credit=base(charge.vat_amount),
                    dimensions=charge_dimensions,
                )
        return self._post_grouped(
            actor,
            aggregated=aggregated,
            document_type=invoice.document_type,
            source_id=str(invoice.id),
            description=f"Sales invoice {document_number}",
            document_date=document_date,
            accounting_date=accounting_date,
            request_id=request_id,
        )

    def _post_credit_journal(
        self,
        actor: str | ActorContext,
        *,
        invoice: SalesInvoice,
        original: SalesInvoice,
        document_number: str,
        prepared: builtins.list[_PreparedLine],
        document_date: date,
        accounting_date: date,
        released_applied_base: Decimal,
        unapplied_base: Decimal,
        request_id: str | None,
    ) -> JournalEntry | None:
        """Dr Revenue / Dr VAT Output / Cr AR (R2R-17, 32C D-C8).

        Credit lines carry the original invoice line's sales-order line map
        (``_prepare_credit_lines`` resolves it), grouped by (account, side,
        map); AR credits mirror each line's gross under its own map. The AR
        credit is re-targeted to the booked base released from the original
        invoice plus the note's own unapplied base (D-C8); any difference
        from the note's own applied base posts to ``FX_REALISED`` so the
        note's journal still balances to the penny.
        """
        ar_account = self._session.get(Account, original.ar_control_account_id)
        assert ar_account is not None
        aggregated: dict[tuple[uuid.UUID, str, tuple[tuple[str, str], ...]], list[Any]] = {}
        dimension_validation = DimensionValidationService(self._session)
        # FX-01: the credit note reverses in base currency too, from the
        # same components its own header twins are built from.
        currency_service = DocumentCurrencyService(self._session)
        rate = currency_service.header_rate(invoice)

        def base(value: Decimal) -> Decimal:
            return currency_service.base_amount(value, rate)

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
            line_dimensions = dimension_validation.filter_applicable_map(
                dimensions, account_type=account.account_type
            )
            key = (account.id, side, dimension_map_key(line_dimensions))
            bucket = aggregated.setdefault(key, [account, ZERO, line_dimensions])
            bucket[1] = bucket[1] + amount

        ar_buckets: dict[tuple[tuple[str, str], ...], list[Any]] = {}
        for item in prepared:
            item_dimensions = item.so_line.dimension_map()
            assert item.revenue_account is not None and item.vat_account is not None
            add(
                item.revenue_account.account,
                debit=base(item.net_amount),
                dimensions=item_dimensions,
            )
            add(item.vat_account.account, debit=base(item.vat_amount), dimensions=item_dimensions)
            ar_amount = base(item.net_amount) + base(item.vat_amount)
            if ar_amount == ZERO:
                continue
            ar_dimensions = dimension_validation.filter_applicable_map(
                item_dimensions, account_type=ar_account.account_type
            )
            ar_key = dimension_map_key(ar_dimensions)
            ar_bucket = ar_buckets.setdefault(ar_key, [ar_dimensions, ZERO])
            ar_bucket[1] = ar_bucket[1] + ar_amount

        target_ar_credit = round_line_money(released_applied_base + unapplied_base)
        current_ar_credit = sum((bucket[1] for bucket in ar_buckets.values()), ZERO)
        adjustment = round_line_money(target_ar_credit - current_ar_credit)
        if adjustment != ZERO:
            positive = [bucket for bucket in ar_buckets.values() if bucket[1] > ZERO]
            if not positive:
                ar_buckets[()] = [{}, adjustment]
            else:
                total_weight = sum((bucket[1] for bucket in positive), ZERO)
                allocated = ZERO
                for index, bucket in enumerate(positive):
                    if index == len(positive) - 1:
                        share = round_line_money(adjustment - allocated)
                    else:
                        share = round_line_money(adjustment * bucket[1] / total_weight)
                        allocated = allocated + share
                    bucket[1] = round_line_money(bucket[1] + share)
        for ar_dimensions, ar_amount in ar_buckets.values():
            if ar_amount > ZERO:
                add(ar_account, credit=ar_amount, dimensions=ar_dimensions)
            elif ar_amount < ZERO:
                add(ar_account, debit=-ar_amount, dimensions=ar_dimensions)
        fx_difference = round_line_money(target_ar_credit - invoice.grand_total_base)
        if fx_difference != ZERO:
            fx_account = (
                AccountDeterminationService(self._session)
                .resolve(
                    ResolutionContext(
                        transaction_type=_TRANSACTION_TYPE,
                        role="FX_REALISED",
                        on_date=document_date,
                    )
                )
                .account
            )
            assert fx_account is not None
            if fx_difference > ZERO:
                add(fx_account, debit=fx_difference)
            else:
                add(fx_account, credit=-fx_difference)
        return self._post_grouped(
            actor,
            aggregated=aggregated,
            document_type=invoice.document_type,
            source_id=str(invoice.id),
            description=f"Sales credit note {document_number}",
            document_date=document_date,
            accounting_date=accounting_date,
            request_id=request_id,
        )

    def _post_grouped(
        self,
        actor: str | ActorContext,
        *,
        aggregated: dict[tuple[uuid.UUID, str, tuple[tuple[str, str], ...]], list[Any]],
        document_type: str,
        source_id: str,
        description: str,
        document_date: date,
        accounting_date: date,
        request_id: str | None,
    ) -> JournalEntry | None:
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
        assert total_debit == total_credit, "sales invoice journal must balance"
        return JournalPostingService(self._session).post(
            actor,
            journal_lines,
            document_date,
            description,
            accounting_date=accounting_date,
            source={"source_type": document_type, "source_id": source_id},
            today=accounting_date,
            request_id=request_id,
            allow_control=True,
            allow_system=True,
        )

    # -- helpers -------------------------------------------------------------------------

    def _due_date(self, order: SalesOrder, customer: Customer, document_date: date) -> date:
        """Document date + customer payment terms (R2R-12)."""
        term_id = order.payment_term_id or customer.payment_term_id
        term = self._session.get(PaymentTerm, term_id) if term_id is not None else None
        days = term.days if term is not None else 0
        return document_date + timedelta(days=days)

    @staticmethod
    def _validate_status(status: str) -> str:
        normalised = status.strip().upper()
        if normalised not in SALES_INVOICE_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(SALES_INVOICE_STATUSES)}.",
                details={"field": "status"},
            )
        return normalised

    @staticmethod
    def _validate_type(invoice_type: str) -> str:
        normalised = invoice_type.strip().upper()
        if normalised not in ("INVOICE", "CREDIT_NOTE"):
            raise UnprocessableError(
                "invoice_type must be one of INVOICE, CREDIT_NOTE.",
                details={"field": "invoice_type"},
            )
        return normalised


def prepared_stock_shipment(prepared: builtins.list[_PreparedLine]) -> uuid.UUID | None:
    """First stock line's shipment (the header link for multi-shipment bills)."""
    for item in prepared:
        if item.shipment_id is not None:
            return item.shipment_id
    return None


class CreditNoteService:
    """Credit-note facade over the sales-invoice aggregate (R2R-17).

    Credit notes are the same aggregate as invoices (type CREDIT_NOTE), so
    this facade only exposes ``issue`` with credit-note semantics; every
    invariant (AR cutoff, journal, application, customer credit) lives in
    ``SalesInvoiceService.issue_credit_note``.
    """

    def __init__(self, session: Session) -> None:
        self._inner = SalesInvoiceService(session)

    def issue(
        self,
        actor: str | ActorContext,
        *,
        original_invoice_id: uuid.UUID,
        lines: builtins.list[CreditNoteLineInput],
        document_date: date | None = None,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesInvoice:
        return self._inner.issue_credit_note(
            actor,
            original_invoice_id=original_invoice_id,
            lines=lines,
            document_date=document_date,
            currency_code=currency_code,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            request_id=request_id,
            today=today,
        )


def live_credit_note_exists(session: Session, sales_invoice_id: uuid.UUID) -> bool:
    """Whether any live credit application sits on an invoice (void guard)."""
    return credit_applied_amount(session, sales_invoice_id) > 0


__all__ = [
    "AgingControlGroup",
    "AgingCustomerGroup",
    "AgingInvoiceRow",
    "CreditNoteLineInput",
    "CreditNoteService",
    "SalesInvoiceLineInput",
    "SalesInvoiceService",
    "customer_unapplied_credit_total",
    "live_credit_note_exists",
]
