"""Sales order service: the only write path for sales orders (feature 15).

One write path per aggregate (X-12): routes call ``SalesOrderService`` and
nothing else writes ``sales_order*`` rows (features 16/17 will move the
fulfilment/invoiced counters through this service the way feature 10 moves
purchase-order receipt counters). Services flush without committing so
routes complete the idempotency record in the same transaction (X-10).
Every command row-locks the order header ``FOR UPDATE`` first (X-11).

Rules carried here: 10 Planned is incomplete work-in-progress and ``enter``
re-runs full strict validation (mirroring feature 09); 20 Entered is the
strict editable state and 30 Acknowledged stays editable only while no line
drops below its fulfilled/allocated quantity (O2C-23, enforced against the
line counters in this slice; feature 16's allocator maintains them for real
through the port below). Prices resolve through the one pricing service
(O2C-15) against customer/warehouse/order date; line VAT resolves explicit →
product → customer with no fall-through past an unusable default (R2R-85/87,
ADR-0031). Dimensions default customer/product/warehouse (06D) and an
explicit deviation needs the override permission *and* a reason (DIM-06).
Acknowledgment is one transaction: status/credit/hold gates, the allocation
port for stock lines only (shortfalls never block, O2C-16), audit and outbox.
There is no approval gate and no email in v1 (feature 09 decision, X-26 note;
feature 25 owns sending): the acknowledged outbox event is the confirmation
record.
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, cast

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError
from app.domains.catalog.models import Product, ProductType, Uom
from app.domains.charges.calculation import ChargeCalculationService
from app.domains.charges.document import DocumentChargeService
from app.domains.charges.models import ChargeDefinition
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.finance.dimensions.models import Dimension, write_dimension_map
from app.domains.finance.dimensions.services import (
    DimensionResolutionContext,
    DimensionResolutionService,
    DimensionValidationService,
)
from app.domains.finance.ledger.models import CompanyAccountingSetting, VatCode
from app.domains.finance.ledger.service import VatRateService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.models import Customer, CustomerDeliveryAddress, PaymentTerm
from app.domains.partners.service import ADDRESS_FIELDS, CustomerDeliveryAddressService
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import (
    ZERO,
    line_gross,
    line_vat,
    net_from_gross,
    round_line_money,
    sum_line_totals,
)
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import (
    QUANTITY_QUANTUM,
    QuantityError,
    validate_quantity_precision,
)
from app.domains.sales.fulfilment_methods.models import FulfilmentMethod
from app.domains.sales.fulfilment_methods.service import FulfilmentMethodService
from app.domains.sales.orders.credit import (
    CreditExposurePort,
    CreditService,
)
from app.domains.sales.orders.models import (
    NON_STOCK_PRODUCT_TYPE_CODES,
    SALES_ORDER_STATUSES,
    SalesOrder,
    SalesOrderCharge,
    SalesOrderLine,
)
from app.domains.sales.orders.ports import (
    AllocationOutcome,
    AllocationRequestLine,
    SalesAllocationPort,
)
from app.domains.sales.pricing.models import PriceList
from app.domains.sales.pricing.service import PricingService
from app.domains.warehouse.models import Warehouse

register_document_prefix("SALES_ORDER", "SO")

DIMENSION_OVERRIDE_PERMISSION = "accounting:dimension:override"
CHARGE_OVERRIDE_PERMISSION = "charges:override"
CREDIT_OVERRIDE_PERMISSION = "sales:credit:override"

_PLANNED_HINT = (
    " Demote this sales order to Planned (status 10) via POST /plan to save incomplete work."
)
_EDITABLE_STATUSES = (10, 20, 30, 40)
_OPEN_STATUSES = (20, 30, 40, 50, 60)
_CLOSABLE_STATUSES = (30, 40)
# Billing address may follow the customer until the order is invoiced (CDA-06).
_BILLING_ADDRESS_STATUSES = (10, 20, 30, 40, 50, 60)
_DEFAULT_SALES_LEADTIME_DAYS = 5

_SORT_COLUMNS: dict[str, Any] = {
    "document_number": SalesOrder.document_number,
    "order_date": SalesOrder.order_date,
    "required_date": SalesOrder.required_date,
    "status": SalesOrder.status,
    "grand_total": SalesOrder.grand_total,
    "customer_name": SalesOrder.customer_name,
    "created_at": SalesOrder.created_at,
    "updated_at": SalesOrder.updated_at,
}
_FILTER_FIELDS = frozenset({"status", "customer_id", "warehouse_id"})

_DELIVERY_FIELDS = (
    "delivery_address_line1",
    "delivery_address_line2",
    "delivery_city",
    "delivery_county",
    "delivery_postcode",
    "delivery_country_code",
)
_CUSTOMER_ADDRESS_FIELDS = (
    "customer_address_line1",
    "customer_address_line2",
    "customer_city",
    "customer_county",
    "customer_postcode",
    "customer_country_code",
)


class _Unset:
    """Sentinel distinguishing an omitted PATCH field from an explicit null."""

    def __repr__(self) -> str:
        return "UNSET"


UNSET = _Unset()


def _actor_parts(
    session: Session, actor: str | ActorContext
) -> tuple[str, uuid.UUID | None, frozenset[str]]:
    if isinstance(actor, ActorContext):
        return actor.login, actor.user_id, actor.permissions
    login = actor.strip()
    user = session.execute(select(AppUser).where(AppUser.login == login)).scalar_one_or_none()
    user_id: uuid.UUID | None = user.id if user is not None else None
    return login, user_id, frozenset()


@dataclass(frozen=True)
class LineInput:
    """One requested order line; ``None`` price/discount means resolve (14)."""

    product_id: uuid.UUID
    quantity: Decimal
    unit_price: Decimal | None = None
    discount_percent: Decimal | None = None
    vat_code_id: uuid.UUID | None = None
    dimensions: Any = None
    dimension_override_reason: str | None = None
    line_id: uuid.UUID | None = None


@dataclass(frozen=True)
class ChargeInput:
    """One requested header charge, mirroring the charges-panel contract."""

    charge_definition_id: uuid.UUID
    override_amount: Decimal | None = None
    override_reason: str | None = None
    is_overridden: bool | None = None


@dataclass(frozen=True)
class OrderSummary:
    """Open-order figures over ALL sales orders (see list endpoint)."""

    open_so_count: int
    open_customer_count: int
    value_on_order: Decimal
    overdue_count: int


@dataclass(frozen=True)
class AcknowledgeResult:
    """The acknowledged order plus the credit/allocation decision detail."""

    order: SalesOrder
    credit_exposure: Decimal
    credit_limit: Decimal
    credit_warning: str | None
    credit_override_used: bool
    allocation: AllocationOutcome


@dataclass
class _PreparedLine:
    source: LineInput
    product: Product
    product_type_code: str
    entered_uom: Uom | None
    stock_uom: Uom | None
    sales_uom_conversion: Decimal
    quantity: Decimal
    stock_quantity: Decimal
    unit_price: Decimal
    discount_percent: Decimal
    price_source: str
    is_price_override: bool
    vat_code: VatCode
    vat_rate_pct: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    dimension_map: dict[str, str] = field(default_factory=dict)
    dimension_overridden: bool = False

    @property
    def is_stock_line(self) -> bool:
        return self.product_type_code.upper() not in NON_STOCK_PRODUCT_TYPE_CODES

    def basis_line(self) -> dict[str, Any]:
        """Charge input in stock quantity (X-28 basis uses converted qty)."""
        return {
            "product": {
                "id": self.product.id,
                "sku": self.product.sku,
                "gross_weight_kg": self.product.gross_weight_kg,
                "unit_volume_m3": self.product.unit_volume_m3,
                "product_type_code": self.product_type_code,
            },
            "product_type_code": self.product_type_code,
            "quantity": self.stock_quantity,
        }


class SalesOrderService:
    """Creates, edits and commands sales orders; owns their line counters."""

    def __init__(
        self,
        session: Session,
        *,
        allocation_port: SalesAllocationPort | None = None,
        credit_port: CreditExposurePort | None = None,
    ) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)
        # Feature 16 supplies the real allocation adapter over the stock
        # engine (lazy import: fulfilment services call back into this
        # service's counter seam). Shortfalls never block acknowledgment.
        if allocation_port is not None:
            self._allocation_port: SalesAllocationPort = allocation_port
        else:
            from app.domains.sales.fulfilment.services import StockSalesAllocationAdapter

            self._allocation_port = StockSalesAllocationAdapter(session)
        # Feature 17 supplies the real adapter over live AR balances;
        # the stub stays for injected tests. Lazy import keeps the
        # orders -> invoices direction one-way at module load.
        if credit_port is not None:
            self._credit_port: CreditExposurePort = credit_port
        else:
            from app.domains.sales.invoices.credit_port import (
                SalesInvoiceCreditExposurePort,
            )

            self._credit_port = SalesInvoiceCreditExposurePort(session)

    # -- reads ----------------------------------------------------------------

    def get(self, sales_order_id: uuid.UUID) -> SalesOrder:
        """Load one order with lines and charges, or 404."""
        return self._load(sales_order_id)

    def list_orders(
        self,
        *,
        offset: int,
        limit: int,
        status: int | None = None,
        customer_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
        today: date | None = None,
    ) -> tuple[builtins.list[SalesOrder], int, OrderSummary]:
        """Page of orders (lines eager-loaded) plus the summary."""

        filters: builtins.list[Any] = []
        if status is not None:
            filters.append(SalesOrder.status == self._validate_status(status))
        if customer_id is not None:
            filters.append(SalesOrder.customer_id == customer_id)
        if warehouse_id is not None:
            filters.append(SalesOrder.warehouse_id == warehouse_id)
        if search and search.strip():
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    SalesOrder.document_number.ilike(pattern),
                    SalesOrder.reference.ilike(pattern),
                    SalesOrder.customer_name.ilike(pattern),
                )
            )
        if date_from is not None:
            filters.append(SalesOrder.order_date >= date_from)
        if date_to is not None:
            filters.append(SalesOrder.order_date <= date_to)
        for field_name, value in parse_filter_terms(filter, _FILTER_FIELDS):
            if field_name == "status":
                try:
                    status_value = int(value)
                except ValueError:
                    raise UnprocessableError(
                        "filter status must be an integer status code.",
                        details={"field": "status"},
                    ) from None
                filters.append(SalesOrder.status == self._validate_status(status_value))
            elif field_name == "customer_id":
                filters.append(SalesOrder.customer_id == parse_uuid(value, field="customer_id"))
            elif field_name == "warehouse_id":
                filters.append(SalesOrder.warehouse_id == parse_uuid(value, field="warehouse_id"))
        total = self._session.execute(
            select(func.count()).select_from(SalesOrder).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _SORT_COLUMNS, default=[SalesOrder.order_date.desc(), SalesOrder.id]
        )
        rows = (
            self._session.execute(
                select(SalesOrder)
                .where(*filters)
                .options(selectinload(SalesOrder.lines), selectinload(SalesOrder.charges))
                .order_by(*ordering, SalesOrder.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .unique()
            .all()
        )
        return builtins.list(rows), int(total), self.summary(today=today)

    def summary(self, *, today: date | None = None) -> OrderSummary:
        """Open-order figures over ALL sales orders, ignoring list filters."""

        reference_date = today or date.today()
        open_filter = SalesOrder.status.in_(_OPEN_STATUSES)
        open_so_count = int(
            self._session.execute(
                select(func.count()).select_from(SalesOrder).where(open_filter)
            ).scalar_one()
        )
        open_customer_count = int(
            self._session.execute(
                select(func.count(func.distinct(SalesOrder.customer_id))).where(
                    open_filter, SalesOrder.customer_id.is_not(None)
                )
            ).scalar_one()
        )
        value_on_order = self._session.execute(
            select(func.coalesce(func.sum(SalesOrder.grand_total), ZERO)).where(open_filter)
        ).scalar_one()
        overdue_count = int(
            self._session.execute(
                select(func.count())
                .select_from(SalesOrder)
                .where(
                    open_filter,
                    SalesOrder.required_date.is_not(None),
                    SalesOrder.required_date < reference_date,
                )
            ).scalar_one()
        )
        return OrderSummary(
            open_so_count=open_so_count,
            open_customer_count=open_customer_count,
            value_on_order=round_line_money(Decimal(str(value_on_order or ZERO))),
            overdue_count=overdue_count,
        )

    # -- create -----------------------------------------------------------------

    def create(
        self,
        actor: str | ActorContext,
        *,
        customer_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        order_date: date | None = None,
        required_date: date | None = None,
        payment_term_id: uuid.UUID | _Unset | None = UNSET,
        price_list_id: uuid.UUID | _Unset | None = UNSET,
        fulfilment_method_id: uuid.UUID | _Unset | None = UNSET,
        reference: str | None = None,
        delivery_address_id: uuid.UUID | _Unset | None = UNSET,
        delivery_address: dict[str, Any] | None = None,
        initial_status: int = 20,
        validation: str | None = None,
        lines: builtins.list[LineInput] | None = None,
        charges: builtins.list[ChargeInput] | None = None,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesOrder:
        """Create a Planned (10, incomplete OK) or Entered (20, strict) order.

        ``validation`` separates strictness from ``initial_status``:
        ``None`` (default) preserves the historical coupling (strict iff
        ``initial_status == 20``), ``"STRICT"`` forces the full strict
        validation at any initial status and ``"LAX"`` forces the lax
        incomplete-order validation. ``create`` never runs the
        enter/acknowledge side effects in any mode: no allocation, no
        credit-exposure check and no outbox confirmation event (those
        belong to ``enter``/``acknowledge``), so an imported order can be
        persisted fully validated at Planned via
        ``initial_status=10, validation="STRICT"``.
        """

        login, user_id, permissions = _actor_parts(self._session, actor)
        if initial_status not in (10, 20):
            raise UnprocessableError(
                "initial_status must be 10 (Planned) or 20 (Entered).",
                details={"field": "initial_status"},
            )
        if validation is None:
            strict = initial_status == 20
        elif validation == "STRICT":
            strict = True
        elif validation == "LAX":
            strict = False
        else:
            raise UnprocessableError(
                'validation must be "STRICT" or "LAX".',
                details={"field": "validation"},
            )
        reference_date = today or date.today()
        effective_date = order_date or reference_date
        customer = self._load_customer(customer_id, strict=strict, hint=False)
        warehouse = self._load_warehouse(warehouse_id, strict=strict, hint=False)
        self._require_strict_header(
            customer=customer,
            warehouse=warehouse,
            line_count=len(lines or []),
            strict=strict,
            hint=False,
        )
        term_id = self._resolve_payment_term_on_create(payment_term_id, customer, strict=strict)
        fulfilment_method = self._resolve_new_order_fulfilment_method(
            fulfilment_method_id, customer
        )
        price_list = self._load_price_list(
            None if isinstance(price_list_id, _Unset) else price_list_id,
            strict=strict,
            hint=False,
        )
        clean_reference = self._clean_reference(reference)
        effective_required = required_date
        if effective_required is None and strict:
            effective_required = reference_date + timedelta(days=self._sales_leadtime_days())
        currency_service = DocumentCurrencyService(self._session)
        requested_currency = (currency_code or "GBP").strip().upper()
        # Section 15 gate first — refused before any rate row is read — then
        # the document's minor units, so every line rounds the FX-11 way.
        currency_service.require_enabled(
            currency_code=requested_currency,
            explicit_rate=exchange_rate is not None or rate_source is not None,
        )
        # 32B section 5.2: naming a currency other than the default is an
        # override with or without a rate, so it needs the currency-edit
        # elevation rather than walking around it.
        explicit_currency = currency_code is not None and requested_currency != "GBP"
        minor_units = currency_service.minor_units_for(requested_currency)
        prepared = [
            self._prepare_line(
                line,
                index=index,
                customer=customer,
                warehouse=warehouse,
                price_list=price_list,
                order_date=effective_date,
                strict=strict,
                hint=False,
                permissions=permissions,
                minor_units=minor_units,
            )
            for index, line in enumerate(lines or [], start=1)
        ]
        number = DocumentNumberService(self._session).next_number("SALES_ORDER", effective_date)
        order = SalesOrder(
            document_type="SALES_ORDER",
            document_number=number,
            status=initial_status,
            version=1,
            currency_code="GBP",
            customer_id=customer.id if customer is not None else None,
            warehouse_id=warehouse.id if warehouse is not None else None,
            order_date=effective_date,
            required_date=effective_required,
            due_date=self._due_date(effective_date, term_id),
            payment_term_id=term_id,
            price_list_id=price_list.id if price_list is not None else None,
            reference=clean_reference,
            created_by=login,
            updated_by=login,
            created_by_user_id=user_id,
        )
        self._apply_fulfilment_method(order, fulfilment_method)
        self._snapshot_customer(order, customer)
        self._set_delivery(
            order,
            customer,
            address_id=delivery_address_id,
            supplied=delivery_address or {},
            customer_changed=True,
        )
        self._snapshot_warehouse(order, warehouse)
        self._session.add(order)
        self._session.flush()
        # 32B section 5: the one write path for the four currency fields.
        currency_service.apply(
            actor=actor,
            document=order,
            currency_code=requested_currency,
            document_date=effective_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            explicit_currency=explicit_currency,
            request_id=request_id,
            audit=self._audit,
        )
        minor_units = currency_service.minor_units_for(order.currency_code)
        line_rows = [
            self._add_line(order, index, item, warehouse, login=login, request_id=request_id)
            for index, item in enumerate(prepared, start=1)
        ]
        charge_rows = self._build_charge_rows(
            charges or [],
            sales_order_id=order.id,
            basis_lines=[item.basis_line() for item in prepared],
            order_date=effective_date,
            login=login,
            permissions=permissions,
        )
        self._recompute_totals(order, line_rows, charge_rows)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_order.created",
            entity_type="sales_order",
            entity_id=str(order.id),
            after=self._snapshot(order, line_rows),
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    def copy(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesOrder:
        """Clone any source order into a new Planned (10) order.

        The source may be in any status. Header snapshots, promised dates
        (``required_date``/``due_date``), lines (full ordered quantities,
        prices, discounts, VAT, dimensions) and header charges copy as
        stored; fulfilment counters and stamps reset, so the draft starts
        unallocated/unfulfilled/uninvoiced at zero. The new order gets a
        fresh document number and today's order date. The audit mirrors the
        create path (``sales_order.created``) and notes the source order.
        No status restriction applies to the source.
        """

        login, user_id, _permissions = _actor_parts(self._session, actor)
        source, source_lines, source_charges = self._lock(sales_order_id)
        fulfilment_method = self._copied_fulfilment_method(source)
        reference_date = today or date.today()
        number = DocumentNumberService(self._session).next_number("SALES_ORDER", reference_date)
        order = SalesOrder(
            document_type=source.document_type,
            document_number=number,
            status=10,
            version=1,
            currency_code=source.currency_code,
            customer_id=source.customer_id,
            warehouse_id=source.warehouse_id,
            order_date=reference_date,
            required_date=source.required_date,
            due_date=source.due_date,
            payment_term_id=source.payment_term_id,
            price_list_id=source.price_list_id,
            reference=source.reference,
            customer_code=source.customer_code,
            customer_name=source.customer_name,
            customer_address_line1=source.customer_address_line1,
            customer_address_line2=source.customer_address_line2,
            customer_city=source.customer_city,
            customer_county=source.customer_county,
            customer_postcode=source.customer_postcode,
            customer_country_code=source.customer_country_code,
            delivery_address_id=self._active_delivery_address_id(source),
            delivery_address_line1=source.delivery_address_line1,
            delivery_address_line2=source.delivery_address_line2,
            delivery_city=source.delivery_city,
            delivery_county=source.delivery_county,
            delivery_postcode=source.delivery_postcode,
            delivery_country_code=source.delivery_country_code,
            warehouse_code=source.warehouse_code,
            warehouse_name=source.warehouse_name,
            created_by=login,
            updated_by=login,
            created_by_user_id=user_id,
        )
        self._apply_fulfilment_method(order, fulfilment_method)
        self._session.add(order)
        self._session.flush()
        # FX-04: a copy is a NEW document — its rate resolves for its own
        # order date rather than inheriting the source's snapshotted rate.
        # 32B section 5.2: only a copy into a *different* currency is an
        # override; restating the source's own currency is not.
        DocumentCurrencyService(self._session).apply(
            actor=actor,
            document=order,
            currency_code=currency_code or source.currency_code,
            document_date=reference_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            explicit_currency=(
                currency_code is not None
                and currency_code.strip().upper() != (source.currency_code or "").strip().upper()
            ),
            request_id=request_id,
            audit=self._audit,
        )
        line_rows = [
            self._clone_line(order, index, source_line)
            for index, source_line in enumerate(source_lines, start=1)
        ]
        charge_rows = [
            self._clone_charge(order, index, source_charge)
            for index, source_charge in enumerate(source_charges, start=1)
        ]
        self._recompute_totals(order, line_rows, charge_rows)
        self._session.flush()
        after = self._snapshot(order, line_rows)
        after["copied_from_order_id"] = str(source.id)
        after["copied_from_document_number"] = source.document_number
        self._audit.record(
            actor=login,
            action="sales_order.created",
            entity_type="sales_order",
            entity_id=str(order.id),
            after=after,
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    def _clone_line(
        self, order: SalesOrder, line_number: int, source_line: SalesOrderLine
    ) -> SalesOrderLine:
        """Copy one stored line snapshot onto the new order with zeroed counters."""

        row = SalesOrderLine(
            sales_order_id=order.id,
            line_number=line_number,
            product_id=source_line.product_id,
            product_sku=source_line.product_sku,
            product_description=source_line.product_description,
            product_type_code=source_line.product_type_code,
            uom_id=source_line.uom_id,
            uom_code=source_line.uom_code,
            stock_uom_id=source_line.stock_uom_id,
            stock_uom_code=source_line.stock_uom_code,
            sales_uom_conversion=source_line.sales_uom_conversion,
            gross_weight_kg=source_line.gross_weight_kg,
            unit_volume_m3=source_line.unit_volume_m3,
            warehouse_id=source_line.warehouse_id,
            warehouse_code=source_line.warehouse_code,
            quantity=source_line.quantity,
            unit_price=source_line.unit_price,
            discount_percent=source_line.discount_percent,
            price_source=source_line.price_source,
            is_price_override=source_line.is_price_override,
            vat_code_id=source_line.vat_code_id,
            vat_rate_pct=source_line.vat_rate_pct,
            net_amount=source_line.net_amount,
            vat_amount=source_line.vat_amount,
            gross_amount=source_line.gross_amount,
            fulfilment_status="unfulfilled",
            quantity_allocated=ZERO,
            quantity_fulfilled=ZERO,
            quantity_invoiced=ZERO,
            quantity_invoiced_stock_uom=ZERO,
            quantity_closed=ZERO,
        )
        row.copy_map_from(source_line)
        self._session.add(row)
        self._session.flush()
        return row

    def _clone_charge(
        self, order: SalesOrder, line_number: int, source_charge: SalesOrderCharge
    ) -> SalesOrderCharge:
        """Copy one stored charge snapshot, resetting its source linkage."""

        row = SalesOrderCharge(
            sales_order_id=order.id,
            line_number=line_number,
            charge_definition_id=source_charge.charge_definition_id,
            definition_code=source_charge.definition_code,
            definition_name=source_charge.definition_name,
            side=source_charge.side,
            basis=source_charge.basis,
            applies_per=source_charge.applies_per,
            rate=source_charge.rate,
            basis_quantity=source_charge.basis_quantity,
            amount=source_charge.amount,
            vat_code_id=source_charge.vat_code_id,
            vat_rate_pct=source_charge.vat_rate_pct,
            account_role=source_charge.account_role,
            resolved_account_id=source_charge.resolved_account_id,
            determination_rule_id=source_charge.determination_rule_id,
            override_amount=source_charge.override_amount,
            override_reason=source_charge.override_reason,
            override_by=source_charge.override_by,
            override_at=source_charge.override_at,
        )
        self._session.add(row)
        self._session.flush()
        return row

    # -- update (PATCH in 10/20/30) ----------------------------------------------

    def update(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        expected_version: int | None = None,
        customer_id: uuid.UUID | _Unset | None = UNSET,
        warehouse_id: uuid.UUID | _Unset | None = UNSET,
        order_date: date | _Unset | None = UNSET,
        required_date: date | _Unset | None = UNSET,
        payment_term_id: uuid.UUID | _Unset | None = UNSET,
        price_list_id: uuid.UUID | _Unset | None = UNSET,
        fulfilment_method_id: uuid.UUID | _Unset | None = UNSET,
        reference: str | _Unset | None = UNSET,
        delivery_address_id: uuid.UUID | _Unset | None = UNSET,
        delivery_address: dict[str, Any] | _Unset | None = UNSET,
        lines: builtins.list[LineInput] | _Unset | None = UNSET,
        charges: builtins.list[ChargeInput] | _Unset | None = UNSET,
        currency_code: str | _Unset | None = UNSET,
        exchange_rate: Decimal | int | str | _Unset | None = UNSET,
        rate_source: str | _Unset | None = UNSET,
        forward_contract_ref: str | _Unset | None = UNSET,
        request_id: str | None = None,
        today: date | None = None,
    ) -> SalesOrder:
        """Replace an order's header/lines/charges in 10/20/30/40 (status never changes).

        Feature 16 (O2C-23): 40 Allocated is editable under the same guard as
        30 Acknowledged, matched lines are mutated in place so allocation and
        shipment rows keep pointing at the same line (and its fulfilled
        counters), and any increase re-runs allocation through the port.
        """

        login, _user_id, permissions = _actor_parts(self._session, actor)
        order, old_lines, old_charges = self._lock(sales_order_id)
        if order.status not in _EDITABLE_STATUSES:
            raise ConflictError(
                f"A sales order at status {order.status} ({order.status_label}) is locked "
                "and cannot be edited.",
                details={"field": "status", "reason": "order_locked"},
            )
        if expected_version is not None and expected_version != order.version:
            raise ConflictError(
                f"If-Match does not match the current version ({order.version}).",
                details={"field": "If-Match", "reason": "stale_version"},
            )
        strict = order.status in (20, 30, 40)
        hint = strict
        before = self._snapshot(order, old_lines)
        method_before = self._method_snapshot(order)
        new_fulfilment_method: FulfilmentMethod | None = None
        if not isinstance(fulfilment_method_id, _Unset):
            if fulfilment_method_id is None:
                raise UnprocessableError(
                    self._with_hint(
                        "A sales order needs a fulfilment method and it cannot be cleared.",
                        hint,
                    ),
                    details={
                        "field": "fulfilment_method_id",
                        "reason": "fulfilment_method_required",
                    },
                )
            if fulfilment_method_id != order.fulfilment_method_id:
                if order.status not in (10, 20, 30):
                    raise ConflictError(
                        "The fulfilment method can only be changed while the order is "
                        "Entered or Acknowledged.",
                        details={
                            "field": "fulfilment_method_id",
                            "reason": "fulfilment_method_locked",
                        },
                    )
                new_fulfilment_method = FulfilmentMethodService(self._session).require_assignable(
                    fulfilment_method_id
                )

        old_customer_id = order.customer_id
        old_warehouse_id = order.warehouse_id
        old_price_list_id = order.price_list_id
        effective_customer_id = old_customer_id if isinstance(customer_id, _Unset) else customer_id
        effective_warehouse_id = (
            old_warehouse_id if isinstance(warehouse_id, _Unset) else warehouse_id
        )
        if isinstance(order_date, _Unset):
            effective_date = order.order_date
        else:
            effective_date = order_date or today or date.today()
        if isinstance(required_date, _Unset):
            effective_required = order.required_date
        elif required_date is None:
            if strict:
                raise UnprocessableError(
                    self._with_hint("An entered sales order must keep a required date.", hint),
                    details={"field": "required_date", "reason": "required_date_required"},
                )
            effective_required = None
        else:
            effective_required = required_date
        effective_reference = (
            order.reference if isinstance(reference, _Unset) else self._clean_reference(reference)
        )
        effective_price_list_id = (
            old_price_list_id if isinstance(price_list_id, _Unset) else price_list_id
        )

        currency_service = DocumentCurrencyService(self._session)
        rate_supplied = (
            not isinstance(currency_code, _Unset)
            or not isinstance(exchange_rate, _Unset)
            or not isinstance(rate_source, _Unset)
            or not isinstance(forward_contract_ref, _Unset)
        )
        effective_currency = (
            order.currency_code if isinstance(currency_code, _Unset) else (currency_code or "GBP")
        )
        if rate_supplied:
            # 32B D-B5: the four fields lock once the order is acknowledged.
            currency_service.ensure_mutable(order)
            currency_service.apply(
                actor=actor,
                document=order,
                currency_code=effective_currency,
                document_date=effective_date,
                exchange_rate=(None if isinstance(exchange_rate, _Unset) else exchange_rate),
                rate_source=None if isinstance(rate_source, _Unset) else rate_source,
                forward_contract_ref=(
                    None if isinstance(forward_contract_ref, _Unset) else forward_contract_ref
                ),
                # 32B section 5.2: moving the header onto another currency is
                # an override with or without a rate travelling with it.
                explicit_currency=(
                    not isinstance(currency_code, _Unset)
                    and effective_currency != order.currency_code
                ),
                request_id=request_id,
                audit=self._audit,
            )
        minor_units = currency_service.minor_units_for(order.currency_code)

        customer = self._load_customer(effective_customer_id, strict=strict, hint=hint)
        warehouse = self._load_warehouse(effective_warehouse_id, strict=strict, hint=hint)
        price_list = self._load_price_list(effective_price_list_id, strict=strict, hint=hint)
        effective_term_id = self._resolve_payment_term_on_update(
            payment_term_id, order, strict=strict, hint=hint
        )

        replacing_lines = not isinstance(lines, _Unset)
        input_lines: builtins.list[LineInput] = (
            [] if isinstance(lines, _Unset) or lines is None else lines
        )
        prepared: builtins.list[_PreparedLine] = []
        matched_lines: dict[int, SalesOrderLine] = {}
        if replacing_lines:
            prepared = [
                self._prepare_line(
                    line,
                    index=index,
                    customer=customer,
                    warehouse=warehouse,
                    price_list=price_list,
                    order_date=effective_date,
                    strict=strict,
                    hint=hint,
                    permissions=permissions,
                    minor_units=minor_units,
                )
                for index, line in enumerate(input_lines, start=1)
            ]
            if order.status in (30, 40):
                matched_lines = self._check_acknowledged_lines(
                    order, old_lines, input_lines, prepared
                )
            else:
                matched_lines = self._match_old_lines(old_lines, input_lines)

        if strict:
            self._require_strict_header(
                customer=customer,
                warehouse=warehouse,
                line_count=len(prepared) if replacing_lines else len(old_lines),
                strict=True,
                hint=hint,
            )
            if effective_required is None:
                raise UnprocessableError(
                    self._with_hint("An entered sales order needs a required date.", hint),
                    details={"field": "required_date", "reason": "required_date_required"},
                )

        # Header + snapshots (customer/warehouse/delivery refresh on change).
        if new_fulfilment_method is not None:
            self._apply_fulfilment_method(order, new_fulfilment_method)
        order.customer_id = effective_customer_id
        order.warehouse_id = effective_warehouse_id
        order.order_date = effective_date
        order.required_date = effective_required
        order.due_date = self._due_date(effective_date, effective_term_id)
        order.payment_term_id = effective_term_id
        order.price_list_id = effective_price_list_id
        order.reference = effective_reference
        if effective_customer_id != old_customer_id:
            self._snapshot_customer(order, customer)
        self._set_delivery(
            order,
            customer,
            address_id=delivery_address_id,
            supplied=(
                {}
                if isinstance(delivery_address, _Unset) or delivery_address is None
                else delivery_address
            ),
            customer_changed=effective_customer_id != old_customer_id,
        )
        if effective_warehouse_id != old_warehouse_id:
            self._snapshot_warehouse(order, warehouse)
            if not replacing_lines:
                for row in old_lines:
                    row.warehouse_id = warehouse.id if warehouse is not None else None
                    row.warehouse_code = warehouse.code if warehouse is not None else None

        # Lines: matched rows are mutated in place (feature 16: wholesale
        # delete/recreate would orphan allocation/shipment rows and lose the
        # fulfilled counters they reference); unmatched inputs are new rows
        # and unmatched old rows are deleted (the 30/40 guard has already
        # refused to drop a floored line). Renumbering goes through a
        # 1000-offset phase so the (order, line_number) unique constraint
        # never clashes mid-flush. Else header-list reprice.
        line_rows: builtins.list[SalesOrderLine]
        if replacing_lines:
            matched_ids = {row.id for row in matched_lines.values()}
            for position, row in matched_lines.items():
                row.line_number = 1000 + position
            self._session.flush()
            for old_line in old_lines:
                if old_line.id not in matched_ids:
                    self._session.delete(old_line)
            self._session.flush()
            line_rows = []
            for position, item in enumerate(prepared):
                matched = matched_lines.get(position)
                if matched is not None:
                    matched.line_number = position + 1
                    self._update_line_in_place(
                        matched, item, warehouse, login=login, request_id=request_id
                    )
                    line_rows.append(matched)
                else:
                    line_rows.append(
                        self._add_line(
                            order,
                            position + 1,
                            item,
                            warehouse,
                            login=login,
                            request_id=request_id,
                        )
                    )
            self._session.flush()
            if order.status in (30, 40):
                self._reallocate_after_edit(order, line_rows, login=login)
        else:
            line_rows = old_lines
            if effective_price_list_id != old_price_list_id:
                self._reprice_stored_lines(
                    line_rows,
                    customer=customer,
                    price_list=price_list,
                    order_date=effective_date,
                )
                self._session.flush()

        # Charges: wholesale replacement, or recalculate non-overridden rows.
        if isinstance(charges, _Unset):
            basis = self._basis_lines_for(line_rows, prepared if replacing_lines else None)
            self._recalculate_charges(old_charges, basis)
            charge_rows = old_charges
        else:
            for old_charge in old_charges:
                self._session.delete(old_charge)
            self._session.flush()
            basis = (
                [item.basis_line() for item in prepared]
                if replacing_lines
                else self._basis_lines_for(line_rows, None)
            )
            charge_rows = self._build_charge_rows(
                charges or [],
                sales_order_id=order.id,
                basis_lines=basis,
                order_date=effective_date,
                login=login,
                permissions=permissions,
            )

        self._recompute_totals(order, line_rows, charge_rows)
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_order.updated",
            entity_type="sales_order",
            entity_id=str(order.id),
            before=before,
            after=self._snapshot(order, line_rows),
            request_id=request_id,
        )
        if new_fulfilment_method is not None:
            self._audit.record(
                actor=login,
                action="sales_order.fulfilment_method_changed",
                entity_type="sales_order",
                entity_id=str(order.id),
                before=method_before,
                after=self._method_snapshot(order),
                request_id=request_id,
            )
        self._session.flush()
        return self._load(order.id)

    # -- enter / plan --------------------------------------------------------------

    def plan(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> SalesOrder:
        """Move 20 Entered → 10 Planned so incomplete work can be saved (mirror 09)."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, _lines, _charges = self._lock(sales_order_id)
        if order.status != 20:
            raise ConflictError(
                f"Only an Entered (20) sales order can be returned to Planned; this "
                f"order is {order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_entered"},
            )
        order.status = 10
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record_state_change(
            actor=login,
            entity_type="sales_order",
            entity_id=str(order.id),
            from_status=20,
            to_status=10,
            action="sales_order.planned",
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesOrderPlanned",
            aggregate_type="sales_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "status": 10,
                "planned_by": login,
            },
            deduplication_key=f"sales-order-planned:{order.id}:{order.version}",
        )
        self._session.flush()
        return self._load(order.id)

    def enter(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> SalesOrder:
        """Move 10 Planned → 20 Entered after full strict validation (mirror 09)."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(sales_order_id)
        if order.status != 10:
            raise ConflictError(
                f"Only a Planned (10) sales order can be entered; this order is "
                f"{order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_planned"},
            )
        customer = self._load_customer(order.customer_id, strict=True, hint=False)
        warehouse = self._load_warehouse(order.warehouse_id, strict=True, hint=False)
        self._require_strict_header(
            customer=customer, warehouse=warehouse, line_count=len(lines), strict=True, hint=False
        )
        if order.required_date is None:
            raise UnprocessableError(
                "A sales order needs a required date before it can be entered.",
                details={"field": "required_date", "reason": "required_date_required"},
            )
        self._validate_stored_lines_strict(order, lines)
        self._require_valid_payment_term(order.payment_term_id, strict=True, hint=False)
        if order.price_list_id is not None:
            self._load_price_list(order.price_list_id, strict=True, hint=False)
        order.status = 20
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record_state_change(
            actor=login,
            entity_type="sales_order",
            entity_id=str(order.id),
            from_status=10,
            to_status=20,
            action="sales_order.entered",
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    # -- acknowledge (O2C-16, O2C-17, O2C-24) -----------------------------------------

    def acknowledge(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        credit_override_reason: str | None = None,
        request_id: str | None = None,
    ) -> AcknowledgeResult:
        """Move 20 Entered → 30 Acknowledged in one transaction.

        Gates, in order: status 20, at least one line, a required date, an
        orderable customer (active, not on credit hold), then the one credit
        calculation (block by default; ``sales:credit:override`` + reason
        proceeds audited; warn-only customers warn and proceed). Allocation
        is then triggered for STOCK lines only through the feature-16 port;
        shortfalls never block. No approval gate and no email in v1 (feature
        09 decision): the ``SalesOrderAcknowledged`` outbox event is the
        confirmation record (feature 25 owns sending).
        """

        login, user_id, permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(sales_order_id)
        if order.status != 20:
            raise ConflictError(
                f"Only an Entered (20) sales order can be acknowledged; this order is "
                f"{order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_entered"},
            )
        if not lines:
            raise UnprocessableError(
                "A sales order needs at least one line before it can be acknowledged.",
                details={"field": "lines", "reason": "no_lines"},
            )
        if order.required_date is None:
            raise UnprocessableError(
                "An acknowledged sales order must have a required date.",
                details={"field": "required_date", "reason": "required_date_required"},
            )
        customer = self._session.get(Customer, order.customer_id) if order.customer_id else None
        if customer is None:  # pragma: no cover - strict entry guarantees a customer
            raise UnprocessableError(
                "Sales order customer is missing.",
                details={"field": "customer_id"},
            )
        if not customer.is_active:
            raise ConflictError(
                f"Customer {customer.code!r} is inactive and cannot be acknowledged against.",
                details={"field": "customer_id", "reason": "inactive_customer"},
            )
        if customer.credit_hold:
            raise ConflictError(
                f"Customer {customer.code!r} is on credit hold; acknowledgment is blocked.",
                details={"field": "customer_id", "reason": "customer_on_hold"},
            )

        credit_service = CreditService(self._session, self._credit_port)
        check = credit_service.check(
            customer,
            candidate_order=order,
            permissions=permissions,
            override_reason=credit_override_reason,
        )
        if not check.allowed:
            raise ConflictError(
                "Credit exposure would exceed the customer's credit limit; "
                "acknowledgment is blocked.",
                details={
                    "field": "credit_limit",
                    "reason": "credit_limit_exceeded",
                    "credit_exposure": str(check.exposure.exposure),
                    "credit_limit": str(check.exposure.credit_limit),
                },
            )

        assert order.warehouse_id is not None
        self._set_allocation_actor(login)
        allocation = self._allocation_port.allocate_for_order(
            sales_order_id=order.id,
            lines=self._stock_request_lines(lines, order.warehouse_id),
        )
        self._apply_allocation_outcome(lines, allocation)

        now = datetime.now(UTC)
        order.status = 30
        order.acknowledged_by = login
        order.acknowledged_by_user_id = user_id
        order.acknowledged_at = now
        order.credit_exposure_at_acknowledgement = check.exposure.exposure
        cleaned_reason: str | None = None
        if check.override_used:
            cleaned_reason = credit_service.require_override_reason(credit_override_reason)
            order.credit_override_reason = cleaned_reason
            order.credit_override_by = login
            order.credit_override_at = now
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record_state_change(
            actor=login,
            entity_type="sales_order",
            entity_id=str(order.id),
            from_status=20,
            to_status=30,
            action="sales_order.acknowledged",
            request_id=request_id,
        )
        if check.override_used:
            self._audit.record(
                actor=login,
                action="sales_order.credit_override",
                entity_type="sales_order",
                entity_id=str(order.id),
                after={
                    "credit_exposure": str(check.exposure.exposure),
                    "credit_limit": str(check.exposure.credit_limit),
                    "credit_override_reason": cleaned_reason,
                },
                reason=cleaned_reason,
                request_id=request_id,
            )
        if check.warning is not None:
            self._audit.record(
                actor=login,
                action="sales_order.credit_warning",
                entity_type="sales_order",
                entity_id=str(order.id),
                after={
                    "credit_exposure": str(check.exposure.exposure),
                    "credit_limit": str(check.exposure.credit_limit),
                    "warning": check.warning,
                },
                request_id=request_id,
            )
        self._outbox.add(
            event_type="SalesOrderAcknowledged",
            aggregate_type="sales_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "customer_id": str(order.customer_id),
                "warehouse_id": str(order.warehouse_id),
                "grand_total": str(order.grand_total),
                "acknowledged_by": login,
                "credit_exposure": str(check.exposure.exposure),
                "credit_limit": str(check.exposure.credit_limit),
                "credit_warning": check.warning,
                "credit_override": check.override_used,
                "allocation_requested_lines": len(allocation.results),
                "allocation_allocated_lines": allocation.allocated_line_count,
                "allocation_shortfall_lines": allocation.shortfall_line_count,
            },
            deduplication_key=f"sales-order-acknowledged:{order.id}",
        )
        self._session.flush()
        loaded = self._load(order.id)
        return AcknowledgeResult(
            order=loaded,
            credit_exposure=check.exposure.exposure,
            credit_limit=check.exposure.credit_limit,
            credit_warning=check.warning,
            credit_override_used=check.override_used,
            allocation=allocation,
        )

    # -- billing address (CDA-06) -------------------------------------------------------

    def update_billing_address(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> SalesOrder:
        """Copy the customer's current billing address onto the order (CDA-06).

        The one edit allowed at 60 Shipped (O2C-23), because an invoice uses
        the address saved on the order. It changes nothing else, and invoices
        already issued keep their own copy.
        """

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(sales_order_id)
        fully_invoiced = bool(lines) and all(
            line.quantity_invoiced + line.quantity_closed >= line.quantity for line in lines
        )
        if order.status not in _BILLING_ADDRESS_STATUSES or fully_invoiced:
            raise ConflictError(
                "The billing address can only be updated until the order is fully invoiced.",
                details={"field": "status", "reason": "billing_address_locked"},
            )
        customer = (
            self._session.get(Customer, order.customer_id)
            if order.customer_id is not None
            else None
        )
        if customer is None:
            raise UnprocessableError(
                "The sales order has no customer.", details={"field": "customer_id"}
            )
        before = {field: getattr(order, field) for field in _CUSTOMER_ADDRESS_FIELDS}
        after = {
            order_field: getattr(customer, field)
            for order_field, field in zip(_CUSTOMER_ADDRESS_FIELDS, ADDRESS_FIELDS, strict=True)
        }
        if before == after:
            raise ConflictError(
                "The order already has the customer's current billing address.",
                details={"field": "customer_id", "reason": "billing_address_unchanged"},
            )
        for name, value in after.items():
            setattr(order, name, value)
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_order.billing_address_updated",
            entity_type="sales_order",
            entity_id=str(order.id),
            before=before,
            after=after,
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    # -- cancel ---------------------------------------------------------------------

    def cancel(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> SalesOrder:
        """Cancel from 10/20/30; from 30, release active allocations via the port."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        clean_reason = self._clean_reason(reason, field="reason")
        order, lines, _charges = self._lock(sales_order_id)
        # O2C-28: cancellation is before any shipment (10/20/30, plus 40 while
        # nothing has been fulfilled yet - the fulfilled guard below is the
        # operative "before any shipment" check).
        if order.status not in (10, 20, 30, 40):
            raise ConflictError(
                f"A sales order at status {order.status} ({order.status_label}) cannot "
                "be cancelled.",
                details={"field": "status", "reason": "not_cancellable"},
            )
        if any(line.quantity_fulfilled > 0 for line in lines):
            raise UnprocessableError(
                "A sales order with fulfilled quantity cannot be cancelled; use a return.",
                details={"field": "status", "reason": "already_fulfilled"},
            )
        if order.status in (30, 40):
            self._release_allocations(order, lines, actor_login=login)
        previous_status = order.status
        now = datetime.now(UTC)
        order.status = 99
        order.cancelled_by = login
        order.cancelled_at = now
        order.cancel_reason = clean_reason
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_order.cancelled",
            entity_type="sales_order",
            entity_id=str(order.id),
            before={"status": previous_status},
            after={
                "status": 99,
                "cancel_reason": clean_reason,
                "cancelled_by": login,
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesOrderCancelled",
            aggregate_type="sales_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "reason": clean_reason,
                "cancelled_by": login,
            },
            deduplication_key=f"sales-order-cancelled:{order.id}",
        )
        self._session.flush()
        return self._load(order.id)

    # -- close short ------------------------------------------------------------------

    def close_short_order(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> SalesOrder:
        """Close every open line remainder short and move the order to 90 (30/40)."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        clean_reason = self._clean_reason(reason, field="reason")
        order, lines, _charges = self._lock(sales_order_id)
        if order.status not in _CLOSABLE_STATUSES:
            raise ConflictError(
                f"Only an Acknowledged (30) or Allocated (40) sales order can be "
                f"closed short; this order is {order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_closable"},
            )
        open_lines = [line for line in lines if line.open_quantity > 0]
        if not open_lines:
            raise UnprocessableError(
                "This sales order has no open quantity left to close short.",
                details={"field": "status", "reason": "nothing_open"},
            )
        # Release the closed remainder's allocations before counters move.
        self._release_allocations_for_lines(order, open_lines, actor_login=login)
        now = datetime.now(UTC)
        for line in open_lines:
            remainder = line.open_quantity
            line.quantity_closed = line.quantity_closed + remainder
            line.closed_by = login
            line.closed_at = now
            line.close_reason = clean_reason
            if line.quantity_allocated > ZERO:
                released = min(line.quantity_allocated, remainder)
                line.quantity_allocated = line.quantity_allocated - released
            self._audit.record(
                actor=login,
                action="sales_order.line_closed_short",
                entity_type="sales_order",
                entity_id=str(order.id),
                after={
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_closed": str(remainder),
                    "close_reason": clean_reason,
                },
                reason=clean_reason,
                request_id=request_id,
            )
            self._outbox.add(
                event_type="SalesOrderLineClosedShort",
                aggregate_type="sales_order",
                aggregate_id=str(order.id),
                payload={
                    "document_number": order.document_number,
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_closed": str(remainder),
                    "reason": clean_reason,
                    "closed_by": login,
                },
                deduplication_key=f"sales-order-line-closed-short:{line.id}",
            )
        order.status = 90
        order.closed_by = login
        order.closed_at = now
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_order.closed_short",
            entity_type="sales_order",
            entity_id=str(order.id),
            after={
                "status": 90,
                "close_reason": clean_reason,
                "closed_by": login,
                "lines_closed": len(open_lines),
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="SalesOrderClosedShort",
            aggregate_type="sales_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "reason": clean_reason,
                "closed_by": login,
                "lines_closed": len(open_lines),
            },
            deduplication_key=f"sales-order-closed-short:{order.id}",
        )
        self._session.flush()
        return self._load(order.id)

    # -- fulfilment progress (feature 16, O2C-19..28) --------------------------------
    #
    # Fulfilment services must never write ``sales_order*`` rows directly
    # (one aggregate, one write path, X-12). They lock the order through
    # ``lock_for_fulfilment`` for validation, post stock/GL through their own
    # services, then call ``record_allocation_progress`` /
    # ``record_fulfilment_progress`` inside the same transaction: these are
    # the only places (besides acknowledge/close-short above) where the
    # allocated/fulfilled counters and the 30/40/60 status move. Deltas are
    # in ENTERED (sales-UoM) units; fulfilment converts stock quantities via
    # each line's snapshotted conversion before calling.

    def lock_for_fulfilment(
        self, sales_order_id: uuid.UUID
    ) -> tuple[SalesOrder, builtins.list[SalesOrderLine], builtins.list[SalesOrderCharge]]:
        """Row-lock an order's header/lines/charges for allocation/shipment work."""

        return self._lock(sales_order_id)

    @staticmethod
    def derived_line_fulfilment_status(line: SalesOrderLine) -> str:
        """Derive a line's fulfilment status from its counters (O2C-21 spirit)."""

        if line.quantity_fulfilled > 0:
            return "shipped"
        if line.quantity_allocated > 0:
            return "allocated"
        if line.quantity_closed >= line.quantity and line.quantity > 0:
            return line.fulfilment_status
        return "unfulfilled"

    def record_allocation_progress(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        deltas: dict[uuid.UUID, Decimal],
        request_id: str | None = None,
        source_number: str | None = None,
    ) -> SalesOrder:
        """Apply signed allocated-quantity deltas (entered units) to SO lines.

        Positive deltas record manual/auto allocation outside acknowledgment
        (acknowledgment itself applies its outcome in ``acknowledge``);
        negative deltas record releases and short-pick releases. The counter
        may never go negative or exceed the open quantity. An Acknowledged
        (30) order with allocated stock moves to Allocated (40); the status
        derivation to 60 lives in ``record_fulfilment_progress``.
        """

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(sales_order_id)
        if order.status not in (30, 40):
            raise ConflictError(
                f"A sales order at status {order.status} ({order.status_label}) cannot "
                "record allocation progress.",
                details={"field": "status", "reason": "not_allocatable"},
            )
        by_id = {line.id: line for line in lines}
        applied: builtins.list[dict[str, Any]] = []
        for line_id in sorted(
            deltas, key=lambda value: by_id[value].line_number if value in by_id else 0
        ):
            delta = deltas[line_id]
            if delta == 0:
                continue
            line = by_id.get(line_id)
            if line is None:
                raise NotFoundError("Sales order line not found.")
            before = line.quantity_allocated
            after = before + delta
            if after < 0:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: allocated quantity would go "
                    f"negative ({before} + {delta}).",
                    details={"field": "quantity_allocated", "reason": "allocated_negative"},
                )
            if after > line.open_quantity:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: allocated quantity ({after}) "
                    f"would exceed the open quantity ({line.open_quantity}).",
                    details={"field": "quantity_allocated", "reason": "allocated_exceeds_open"},
                )
            line.quantity_allocated = after
            line.fulfilment_status = self.derived_line_fulfilment_status(line)
            applied.append(
                {
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_allocated_before": str(before),
                    "quantity_allocated_after": str(after),
                    "delta": str(delta),
                }
            )
        previous_status = order.status
        if order.status == 30 and any(line.quantity_allocated > 0 for line in lines):
            order.status = 40
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_order.allocation_recorded",
            entity_type="sales_order",
            entity_id=str(order.id),
            before={"status": previous_status},
            after={
                "status": order.status,
                "source_number": source_number,
                "lines": applied,
            },
            source_document_type="SHIPMENT" if source_number else None,
            source_document_id=source_number,
            request_id=request_id,
        )
        if order.status != previous_status:
            self._audit.record_state_change(
                actor=login,
                entity_type="sales_order",
                entity_id=str(order.id),
                from_status=previous_status,
                to_status=order.status,
                action="sales_order.allocation_status_changed",
                source_document_type="SHIPMENT" if source_number else None,
                source_document_id=source_number,
                request_id=request_id,
            )
        self._outbox.add(
            event_type="SalesOrderAllocationProgress",
            aggregate_type="sales_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "status": order.status,
                "source_number": source_number,
                "lines": applied,
            },
            deduplication_key=(f"sales-order-allocation-progress:{order.id}:{order.version}"),
        )
        self._session.flush()
        return self._load(order.id)

    def record_fulfilment_progress(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        fulfilled_deltas: dict[uuid.UUID, Decimal],
        allocated_deltas: dict[uuid.UUID, Decimal] | None = None,
        request_id: str | None = None,
        shipment_number: str | None = None,
    ) -> SalesOrder:
        """Apply shipped quantities (entered units) and derive 40/60 (O2C-28).

        Called by shipment dispatch after the Stock OUT and COGS journal:
        allocated deltas (negative for the shipped quantity) are applied
        first, then fulfilled deltas. The header reaches ``60 Shipped`` only
        when every STOCK line is dispatched (fulfilled plus closed-short
        meets ordered); a partial shipment keeps/returns the order to ``40
        Allocated``. Non-stock lines never drive the header status, and
        ``50`` stays reserved (unused).
        """

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(sales_order_id)
        if order.status not in (30, 40, 50, 60):
            raise ConflictError(
                f"A sales order at status {order.status} ({order.status_label}) cannot "
                "record fulfilment progress.",
                details={"field": "status", "reason": "not_fulfillable"},
            )
        by_id = {line.id: line for line in lines}
        applied: builtins.list[dict[str, Any]] = []
        for line_id, delta in (allocated_deltas or {}).items():
            if delta == 0:
                continue
            line = by_id.get(line_id)
            if line is None:
                raise NotFoundError("Sales order line not found.")
            after_allocated = line.quantity_allocated + delta
            if after_allocated < 0:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: allocated quantity would go "
                    f"negative ({line.quantity_allocated} + {delta}).",
                    details={"field": "quantity_allocated", "reason": "allocated_negative"},
                )
            line.quantity_allocated = after_allocated
        for line_id in sorted(
            fulfilled_deltas, key=lambda value: by_id[value].line_number if value in by_id else 0
        ):
            delta = fulfilled_deltas[line_id]
            if delta == 0:
                continue
            line = by_id.get(line_id)
            if line is None:
                raise NotFoundError("Sales order line not found.")
            before_fulfilled = line.quantity_fulfilled
            after_fulfilled = before_fulfilled + delta
            if after_fulfilled < 0:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: fulfilled quantity would go "
                    f"negative ({before_fulfilled} + {delta}).",
                    details={"field": "quantity_fulfilled", "reason": "fulfilled_negative"},
                )
            if after_fulfilled + line.quantity_closed > line.quantity:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: fulfilled quantity would exceed "
                    f"the ordered quantity ({after_fulfilled} + closed "
                    f"{line.quantity_closed} > {line.quantity}).",
                    details={"field": "quantity_fulfilled", "reason": "fulfilled_exceeds_ordered"},
                )
            line.quantity_fulfilled = after_fulfilled
            applied.append(
                {
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_fulfilled_before": str(before_fulfilled),
                    "quantity_fulfilled_after": str(after_fulfilled),
                    "delta": str(delta),
                    "quantity_allocated_after": str(line.quantity_allocated),
                }
            )
        touched = {*fulfilled_deltas, *(allocated_deltas or {})}
        for line in lines:
            if line.id in touched:
                line.fulfilment_status = self.derived_line_fulfilment_status(line)
        previous_status = order.status
        stock_lines = [line for line in lines if line.is_stock_line]
        if stock_lines and all(
            line.quantity_fulfilled + line.quantity_closed >= line.quantity for line in stock_lines
        ):
            order.status = 60
        elif (
            stock_lines
            and order.status in (30, 40, 50)
            and (
                any(line.quantity_fulfilled > 0 for line in stock_lines)
                or any(line.quantity_allocated > 0 for line in stock_lines)
            )
        ):
            order.status = 40
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="sales_order.fulfilment_recorded",
            entity_type="sales_order",
            entity_id=str(order.id),
            before={"status": previous_status},
            after={
                "status": order.status,
                "shipment_number": shipment_number,
                "lines": applied,
            },
            source_document_type="SHIPMENT" if shipment_number else None,
            source_document_id=shipment_number,
            request_id=request_id,
        )
        if order.status != previous_status:
            self._audit.record_state_change(
                actor=login,
                entity_type="sales_order",
                entity_id=str(order.id),
                from_status=previous_status,
                to_status=order.status,
                action="sales_order.fulfilment_status_changed",
                source_document_type="SHIPMENT" if shipment_number else None,
                source_document_id=shipment_number,
                request_id=request_id,
            )
        self._outbox.add(
            event_type="SalesOrderFulfilmentProgress",
            aggregate_type="sales_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "status": order.status,
                "shipment_number": shipment_number,
                "lines": applied,
            },
            deduplication_key=f"sales-order-fulfilment-progress:{order.id}:{order.version}",
        )
        self._session.flush()
        return self._load(order.id)

    # -- invoice progress (feature 17, O2C-29/30, DEC-15) -------------------------
    #
    # Sales-invoice services must never write ``sales_order*`` rows directly
    # (one aggregate, one write path, X-12). They lock the order through
    # ``lock_for_invoice`` for validation, post the AR journal through their
    # own service, then call ``record_invoice_progress`` inside the same
    # transaction (the ``record_invoice_progress`` PO pattern of feature 11):
    # this is the only place ``quantity_invoiced`` (both units, O2C-38)
    # moves and the 70/90 derivation lands.

    def lock_for_invoice(
        self, sales_order_id: uuid.UUID
    ) -> tuple[SalesOrder, builtins.list[SalesOrderLine], builtins.list[SalesOrderCharge]]:
        """Row-lock an order's header/lines/charges for a sales invoice."""

        return self._lock(sales_order_id)

    @staticmethod
    def _invoice_complete(lines: builtins.list[SalesOrderLine]) -> bool:
        """Fully shipped (or service-completed) and fully invoiced (O2C-30).

        Stock lines must be fulfilled (shipped) or closed short up to the
        ordered quantity; every line must be invoiced or closed short up
        to it. Non-stock lines have no shipment, so invoicing them in full
        is their completion (feature 17: acknowledged-state invoicing with
        the ordered-minus-closed cap — there is no service-completion
        command in v1).
        """
        if not lines:
            return False
        for line in lines:
            if (
                line.is_stock_line
                and line.quantity_fulfilled + line.quantity_closed < line.quantity
            ):
                return False
            if line.quantity_invoiced + line.quantity_closed < line.quantity:
                return False
        return True

    def record_invoice_progress(
        self,
        actor: str | ActorContext,
        sales_order_id: uuid.UUID,
        *,
        deltas: dict[uuid.UUID, Decimal],
        stock_deltas: dict[uuid.UUID, Decimal] | None = None,
        request_id: str | None = None,
        sales_invoice_number: str | None = None,
    ) -> SalesOrder:
        """Apply signed invoiced-quantity deltas and derive 70/90 (O2C-30).

        Deltas are in ENTERED (sales-UoM) units; ``stock_deltas`` carries
        the same movement in stock-UoM units (O2C-38) and defaults to the
        entered delta converted through the line snapshot. Positive deltas
        record a sales invoice; negative deltas roll it back on void. The
        header derives ``90 Closed`` operationally (DEC-15) once every line
        is shipped/service-completed and invoiced; a rollback from 90
        re-derives 60/40. A corrective invoice against a closed (90) order
        moves counters without reopening satisfied lines.
        """

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(sales_order_id)
        if order.status not in (30, 40, 50, 60, 70, 90):
            raise ConflictError(
                f"A sales order at status {order.status} ({order.status_label}) cannot "
                "record invoice progress.",
                details={"field": "status", "reason": "not_invoiceable"},
            )
        by_id = {line.id: line for line in lines}
        applied: builtins.list[dict[str, Any]] = []
        for line_id in sorted(
            deltas, key=lambda value: by_id[value].line_number if value in by_id else 0
        ):
            delta = deltas[line_id]
            if delta == 0:
                continue
            line = by_id.get(line_id)
            if line is None:
                raise NotFoundError("Sales order line not found.")
            stock_delta = (
                stock_deltas.get(line_id, ZERO)
                if stock_deltas is not None
                else delta * line.sales_uom_conversion
            )
            before_invoiced = line.quantity_invoiced
            after_invoiced = before_invoiced + delta
            if after_invoiced < 0:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: invoiced quantity would go "
                    f"negative ({before_invoiced} + {delta}).",
                    details={"field": "quantity_invoiced", "reason": "invoiced_negative"},
                )
            if after_invoiced > line.quantity:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: invoiced quantity ({after_invoiced}) "
                    f"would exceed the ordered quantity ({line.quantity}).",
                    details={"field": "quantity_invoiced", "reason": "invoiced_exceeds_ordered"},
                )
            after_stock = line.quantity_invoiced_stock_uom + stock_delta
            if after_stock < 0:
                raise UnprocessableError(
                    f"Sales order line {line.line_number}: invoiced stock quantity would "
                    f"go negative ({line.quantity_invoiced_stock_uom} + {stock_delta}).",
                    details={
                        "field": "quantity_invoiced_stock_uom",
                        "reason": "invoiced_stock_negative",
                    },
                )
            line.quantity_invoiced = after_invoiced
            line.quantity_invoiced_stock_uom = after_stock
            if after_invoiced + line.quantity_closed >= line.quantity:
                line.fulfilment_status = "invoiced"
            elif line.fulfilment_status == "invoiced":
                line.fulfilment_status = self.derived_line_fulfilment_status(line)
            applied.append(
                {
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_invoiced_before": str(before_invoiced),
                    "quantity_invoiced_after": str(after_invoiced),
                    "delta": str(delta),
                    "quantity_invoiced_stock_after": str(after_stock),
                }
            )
        previous_status = order.status
        now = datetime.now(UTC)
        if self._invoice_complete(lines):
            # DEC-15 operational close (O2C-30): shipped + invoiced closes
            # the order; payment is a separate fact on the invoice.
            if order.status != 90:
                order.status = 90
                order.closed_by = login
                order.closed_at = now
        elif previous_status == 90:
            # Rollback (void) of the completing invoice reopens derivation.
            order.closed_by = None
            order.closed_at = None
            stock_lines = [line for line in lines if line.is_stock_line]
            if stock_lines and all(
                line.quantity_fulfilled + line.quantity_closed >= line.quantity
                for line in stock_lines
            ):
                order.status = 60
            elif any(line.quantity_invoiced > 0 for line in lines) or any(
                line.quantity_fulfilled > 0 for line in stock_lines
            ):
                order.status = 40 if stock_lines else 30
            else:
                order.status = 30
        order.version += 1
        order.updated_by = login
        self._session.flush()
        is_reversal = any(Decimal(str(item["delta"])) < 0 for item in applied)
        self._audit.record(
            actor=login,
            action="sales_order.invoice_progress_reversed"
            if is_reversal
            else "sales_order.invoice_progress_recorded",
            entity_type="sales_order",
            entity_id=str(order.id),
            before={"status": previous_status},
            after={
                "status": order.status,
                "sales_invoice_number": sales_invoice_number,
                "lines": applied,
            },
            source_document_type="SALES_INVOICE" if sales_invoice_number else None,
            source_document_id=sales_invoice_number,
            request_id=request_id,
        )
        if order.status != previous_status:
            self._audit.record_state_change(
                actor=login,
                entity_type="sales_order",
                entity_id=str(order.id),
                from_status=previous_status,
                to_status=order.status,
                action="sales_order.invoice_status_changed",
                source_document_type="SALES_INVOICE" if sales_invoice_number else None,
                source_document_id=sales_invoice_number,
                request_id=request_id,
            )
        self._outbox.add(
            event_type="SalesOrderInvoiceProgress",
            aggregate_type="sales_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "status": order.status,
                "sales_invoice_number": sales_invoice_number,
                "lines": applied,
            },
            deduplication_key=(
                f"sales-order-invoice-progress:{sales_invoice_number}:{order.id}:{order.version}"
                if sales_invoice_number
                else f"sales-order-invoice-progress:{order.id}:{order.version}"
            ),
        )
        self._session.flush()
        return self._load(order.id)

    # -- internal: loading / locking ---------------------------------------------------

    def _load(self, sales_order_id: uuid.UUID) -> SalesOrder:
        existing = self._session.get(SalesOrder, sales_order_id)
        if existing is not None:
            self._session.expire(existing, ["lines", "charges"])
        order = self._session.execute(
            select(SalesOrder)
            .where(SalesOrder.id == sales_order_id)
            .options(selectinload(SalesOrder.lines), selectinload(SalesOrder.charges))
        ).scalar_one_or_none()
        if order is None:
            raise NotFoundError("Sales order not found.")
        return order

    def _lock(
        self, sales_order_id: uuid.UUID
    ) -> tuple[SalesOrder, builtins.list[SalesOrderLine], builtins.list[SalesOrderCharge]]:
        order = self._session.execute(
            select(SalesOrder).where(SalesOrder.id == sales_order_id).with_for_update()
        ).scalar_one_or_none()
        if order is None:
            raise NotFoundError("Sales order not found.")
        lines = builtins.list(
            self._session.execute(
                select(SalesOrderLine)
                .where(SalesOrderLine.sales_order_id == order.id)
                .order_by(SalesOrderLine.line_number)
            )
            .scalars()
            .all()
        )
        charges = builtins.list(
            self._session.execute(
                select(SalesOrderCharge)
                .where(SalesOrderCharge.sales_order_id == order.id)
                .order_by(SalesOrderCharge.line_number)
            )
            .scalars()
            .all()
        )
        return order, lines, charges

    # -- internal: header validation ------------------------------------------------------

    @staticmethod
    def _validate_status(status: int) -> int:
        if status not in SALES_ORDER_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(str(s) for s in SALES_ORDER_STATUSES)}.",
                details={"field": "status"},
            )
        return status

    def _sales_leadtime_days(self) -> int:
        row = self._session.get(CompanyAccountingSetting, 1)
        if row is None or row.sales_leadtime_days is None:
            return _DEFAULT_SALES_LEADTIME_DAYS
        return int(row.sales_leadtime_days)

    def _load_customer(
        self, customer_id: uuid.UUID | None, *, strict: bool, hint: bool
    ) -> Customer | None:
        if customer_id is None:
            return None
        customer = self._session.get(Customer, customer_id)
        if customer is None:
            raise UnprocessableError(
                self._with_hint("Customer does not exist.", hint),
                details={"field": "customer_id"},
            )
        if strict and not customer.is_active:
            raise UnprocessableError(
                self._with_hint(
                    f"Customer {customer.code!r} is inactive and cannot receive new orders.",
                    hint,
                ),
                details={"field": "customer_id", "reason": "inactive_customer"},
            )
        if strict and customer.credit_hold:
            raise UnprocessableError(
                self._with_hint(
                    f"Customer {customer.code!r} is on credit hold and cannot receive new orders.",
                    hint,
                ),
                details={"field": "customer_id", "reason": "blocked_customer"},
            )
        return customer

    def _load_warehouse(
        self, warehouse_id: uuid.UUID | None, *, strict: bool, hint: bool
    ) -> Warehouse | None:
        if warehouse_id is None:
            return None
        warehouse = self._session.get(Warehouse, warehouse_id)
        if warehouse is None:
            raise UnprocessableError(
                self._with_hint("Warehouse does not exist.", hint),
                details={"field": "warehouse_id"},
            )
        if strict and not warehouse.is_active:
            raise UnprocessableError(
                self._with_hint(
                    f"Warehouse {warehouse.code!r} is inactive and cannot be used on a "
                    "sales order.",
                    hint,
                ),
                details={"field": "warehouse_id", "reason": "inactive_warehouse"},
            )
        return warehouse

    def _load_price_list(
        self, price_list_id: uuid.UUID | None, *, strict: bool, hint: bool
    ) -> PriceList | None:
        if price_list_id is None:
            return None
        price_list = self._session.get(PriceList, price_list_id)
        if price_list is None:
            raise UnprocessableError(
                self._with_hint("Price list does not exist.", hint),
                details={"field": "price_list_id"},
            )
        if price_list.customer_id is not None:
            raise UnprocessableError(
                self._with_hint(
                    "A customer-specific price structure cannot be selected as a "
                    "header price list.",
                    hint,
                ),
                details={"field": "price_list_id", "reason": "customer_price_list_not_selectable"},
            )
        if strict and not price_list.is_active:
            raise UnprocessableError(
                self._with_hint(
                    f"Price list {price_list.name!r} is inactive and cannot be used.", hint
                ),
                details={"field": "price_list_id", "reason": "inactive_price_list"},
            )
        return price_list

    def _require_strict_header(
        self,
        *,
        customer: Customer | None,
        warehouse: Warehouse | None,
        line_count: int,
        strict: bool,
        hint: bool,
    ) -> None:
        if not strict:
            return
        if customer is None:
            raise UnprocessableError(
                self._with_hint("A sales order needs a customer.", hint),
                details={"field": "customer_id"},
            )
        if warehouse is None:
            raise UnprocessableError(
                self._with_hint("A sales order needs a warehouse.", hint),
                details={"field": "warehouse_id"},
            )
        if line_count < 1:
            raise UnprocessableError(
                self._with_hint("A sales order needs at least one line.", hint),
                details={"field": "lines"},
            )

    def _resolve_new_order_fulfilment_method(
        self,
        requested: uuid.UUID | _Unset | None,
        customer: Customer | None,
    ) -> FulfilmentMethod:
        """Inherit the customer/company method or validate an explicit pick (FFM-01, FFM-13)."""

        service = FulfilmentMethodService(self._session)
        if isinstance(requested, _Unset):
            customer_method_id = customer.fulfilment_method_id if customer is not None else None
            return service.resolve_for_order(None, customer_method_id=customer_method_id)
        if requested is None:
            raise UnprocessableError(
                "A sales order needs a fulfilment method.",
                details={
                    "field": "fulfilment_method_id",
                    "reason": "fulfilment_method_required",
                },
            )
        return service.require_assignable(requested)

    def _copied_fulfilment_method(self, source: SalesOrder) -> FulfilmentMethod:
        """Keep the source method when active; else inherit a fresh default."""

        service = FulfilmentMethodService(self._session)
        source_method = self._session.get(FulfilmentMethod, source.fulfilment_method_id)
        if source_method is not None and source_method.is_active:
            return source_method
        customer = (
            self._session.get(Customer, source.customer_id)
            if source.customer_id is not None
            else None
        )
        return service.resolve_for_order(
            None,
            customer_method_id=customer.fulfilment_method_id if customer is not None else None,
        )

    @staticmethod
    def _apply_fulfilment_method(order: SalesOrder, method: FulfilmentMethod) -> None:
        """Freeze the method reference and its settings on the order header (FFM-01)."""

        order.fulfilment_method_id = method.id
        order.fulfilment_method_code = method.code
        order.fulfilment_method_name = method.name
        for field_name, value in method.settings_snapshot().items():
            setattr(order, field_name, value)

    @staticmethod
    def _method_snapshot(order: SalesOrder) -> dict[str, Any]:
        """The order's method reference and settings snapshot for audit payloads."""

        return {
            "fulfilment_method_id": str(order.fulfilment_method_id),
            "fulfilment_method_code": order.fulfilment_method_code,
            "fulfilment_method_name": order.fulfilment_method_name,
            "fulfilment_allocation_mode": order.fulfilment_allocation_mode,
            "fulfilment_ship_complete": order.fulfilment_ship_complete,
            "fulfilment_non_stock_invoicing": order.fulfilment_non_stock_invoicing,
            "fulfilment_invoice_timing": order.fulfilment_invoice_timing,
            "fulfilment_despatch_method_id": (
                str(order.fulfilment_despatch_method_id)
                if order.fulfilment_despatch_method_id is not None
                else None
            ),
            "fulfilment_default_warehouse_id": (
                str(order.fulfilment_default_warehouse_id)
                if order.fulfilment_default_warehouse_id is not None
                else None
            ),
        }

    def _resolve_payment_term_on_create(
        self,
        payment_term_id: uuid.UUID | _Unset | None,
        customer: Customer | None,
        *,
        strict: bool,
    ) -> uuid.UUID | None:
        if isinstance(payment_term_id, _Unset):
            return customer.payment_term_id if customer is not None else None
        self._require_valid_payment_term(payment_term_id, strict=strict, hint=False)
        return payment_term_id

    def _resolve_payment_term_on_update(
        self,
        payment_term_id: uuid.UUID | _Unset | None,
        order: SalesOrder,
        *,
        strict: bool,
        hint: bool,
    ) -> uuid.UUID | None:
        if isinstance(payment_term_id, _Unset):
            return order.payment_term_id
        self._require_valid_payment_term(payment_term_id, strict=strict, hint=hint)
        return payment_term_id

    def _require_valid_payment_term(
        self, payment_term_id: uuid.UUID | None, *, strict: bool, hint: bool
    ) -> None:
        """A blank term never blocks; a supplied one must exist (and be active when strict)."""
        if payment_term_id is None:
            return
        term = self._session.get(PaymentTerm, payment_term_id)
        if term is None:
            raise UnprocessableError(
                self._with_hint("Payment term does not exist.", hint),
                details={"field": "payment_term_id"},
            )
        if strict and not term.is_active:
            raise UnprocessableError(
                self._with_hint(
                    f"Payment term {term.code!r} is inactive and cannot be used.", hint
                ),
                details={"field": "payment_term_id", "reason": "inactive_payment_term"},
            )

    def _due_date(self, order_date: date, payment_term_id: uuid.UUID | None) -> date | None:
        """Due date from the customer's payment terms (O2C-02, R2R-12)."""
        if payment_term_id is None:
            return None
        term = self._session.get(PaymentTerm, payment_term_id)
        if term is None:
            return None
        return order_date + timedelta(days=term.days)

    @staticmethod
    def _with_hint(message: str, hint: bool) -> str:
        return message + _PLANNED_HINT if hint else message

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

    @staticmethod
    def _clean_reason(reason: str, *, field: str) -> str:
        cleaned = reason.strip() if isinstance(reason, str) else ""
        if not cleaned:
            raise UnprocessableError("A reason is required.", details={"field": field})
        if len(cleaned) > 500:
            raise UnprocessableError(
                f"{field} must be at most 500 characters.", details={"field": field}
            )
        return cleaned

    @staticmethod
    def _snapshot_customer(order: SalesOrder, customer: Customer | None) -> None:
        order.customer_code = customer.code if customer is not None else None
        order.customer_name = customer.name if customer is not None else None
        order.customer_address_line1 = customer.address_line1 if customer is not None else None
        order.customer_address_line2 = customer.address_line2 if customer is not None else None
        order.customer_city = customer.city if customer is not None else None
        order.customer_county = customer.county if customer is not None else None
        order.customer_postcode = customer.postcode if customer is not None else None
        order.customer_country_code = customer.country_code if customer is not None else None

    def _set_delivery(
        self,
        order: SalesOrder,
        customer: Customer | None,
        *,
        address_id: uuid.UUID | _Unset | None,
        supplied: dict[str, Any],
        customer_changed: bool,
    ) -> None:
        """Snapshot the chosen, default or one-off delivery address (CDA-04, CDA-05).

        Sending back the address an order already uses changes nothing, so an
        unrelated edit never refreshes the frozen values.
        """

        if not isinstance(address_id, _Unset) and address_id is not None:
            if supplied:
                raise UnprocessableError(
                    "Choose a saved delivery address or type a one-off address, not both.",
                    details={"field": "delivery_address_id", "reason": "address_chosen_and_typed"},
                )
            if customer_changed or address_id != order.delivery_address_id:
                self._use_saved_address(
                    order, customer, self._load_delivery_address(address_id, customer)
                )
            return
        if customer_changed:
            default = (
                CustomerDeliveryAddressService(self._session).get_default(customer.id)
                if customer is not None
                else None
            )
            self._use_saved_address(order, customer, default)
        if address_id is None:
            order.delivery_address_id = None
        typed = {
            field: None if supplied[field] is None else str(supplied[field])
            for field in _DELIVERY_FIELDS
            if field in supplied
        }
        if any(getattr(order, field) != value for field, value in typed.items()):
            order.delivery_address_id = None
            for name, value in typed.items():
                setattr(order, name, value)

    @staticmethod
    def _use_saved_address(
        order: SalesOrder, customer: Customer | None, address: CustomerDeliveryAddress | None
    ) -> None:
        values: dict[str, Any] = (
            CustomerDeliveryAddressService.address_values(address, customer)
            if address is not None and customer is not None
            else {}
        )
        order.delivery_address_id = address.id if address is not None else None
        for delivery_field, address_field in zip(_DELIVERY_FIELDS, ADDRESS_FIELDS, strict=True):
            setattr(order, delivery_field, values.get(address_field))

    def _load_delivery_address(
        self, address_id: uuid.UUID, customer: Customer | None
    ) -> CustomerDeliveryAddress:
        address = self._session.get(CustomerDeliveryAddress, address_id)
        if address is None or customer is None or address.customer_id != customer.id:
            raise UnprocessableError(
                "The delivery address does not belong to this customer.",
                details={"field": "delivery_address_id", "reason": "address_not_found"},
            )
        if not address.is_active:
            raise UnprocessableError(
                "The delivery address is inactive.",
                details={"field": "delivery_address_id", "reason": "address_inactive"},
            )
        return address

    def _active_delivery_address_id(self, order: SalesOrder) -> uuid.UUID | None:
        """The order's saved address if still active; a copy treats others as one-off."""

        if order.delivery_address_id is None:
            return None
        address = self._session.get(CustomerDeliveryAddress, order.delivery_address_id)
        return address.id if address is not None and address.is_active else None

    @staticmethod
    def _snapshot_warehouse(order: SalesOrder, warehouse: Warehouse | None) -> None:
        order.warehouse_code = warehouse.code if warehouse is not None else None
        order.warehouse_name = warehouse.name if warehouse is not None else None

    def _validate_stored_lines_strict(
        self, order: SalesOrder, lines: builtins.list[SalesOrderLine]
    ) -> None:
        """Re-validate stored snapshots for enter/acknowledge (masters may have moved)."""
        for index, line in enumerate(lines, start=1):
            product = self._session.get(Product, line.product_id)
            if product is None or not product.is_active:
                raise UnprocessableError(
                    f"Line {index}: product {line.product_sku!r} is missing or inactive.",
                    details={"field": "product_id", "line": index},
                )
            if line.quantity <= 0:
                raise UnprocessableError(
                    f"Line {index}: quantity must be greater than zero.",
                    details={"field": "quantity", "line": index},
                )
            if line.vat_code_id is None or line.vat_rate_pct is None:
                raise UnprocessableError(
                    f"Line {index}: VAT code and rate must be resolved.",
                    details={"field": "vat_code_id", "line": index},
                )
        _ = order

    # -- internal: line preparation ---------------------------------------------------------

    def _prepare_line(
        self,
        line: LineInput,
        *,
        index: int,
        customer: Customer | None,
        warehouse: Warehouse | None,
        price_list: PriceList | None,
        order_date: date,
        strict: bool,
        hint: bool,
        permissions: frozenset[str],
        minor_units: int = 2,
    ) -> _PreparedLine:
        label = f"Line {index}"
        product = self._session.get(Product, line.product_id)
        if product is None:
            raise UnprocessableError(
                self._with_hint(f"{label}: product does not exist.", hint),
                details={"field": "product_id", "line": index},
            )
        if not product.is_active:
            raise UnprocessableError(
                self._with_hint(
                    f"{label}: product {product.sku!r} is inactive and cannot be ordered.", hint
                ),
                details={"field": "product_id", "line": index, "reason": "inactive_product"},
            )
        stock_uom = self._session.get(Uom, product.uom_id)
        entered_uom = stock_uom
        conversion = Decimal("1")
        if product.sales_uom_id is not None and product.sales_uom_conversion is not None:
            sales_uom = self._session.get(Uom, product.sales_uom_id)
            if sales_uom is not None:
                entered_uom = sales_uom
                conversion = Decimal(str(product.sales_uom_conversion))
        if conversion <= 0:
            raise UnprocessableError(
                self._with_hint(f"{label}: sales UoM conversion must be greater than zero.", hint),
                details={"field": "quantity", "line": index},
            )
        entered_precision = entered_uom.precision if entered_uom is not None else 4
        stock_precision = stock_uom.precision if stock_uom is not None else 4
        try:
            quantity = validate_quantity_precision(
                line.quantity, entered_precision, allow_zero=False, allow_negative=False
            )
        except QuantityError as exc:
            raise UnprocessableError(
                self._with_hint(f"{label}: {exc}", hint),
                details={"field": "quantity", "line": index},
            ) from exc
        stock_quantity = quantity * conversion
        try:
            stock_quantity = validate_quantity_precision(
                stock_quantity, stock_precision, allow_zero=False, allow_negative=False
            )
        except QuantityError as exc:
            raise UnprocessableError(
                self._with_hint(
                    f"{label}: converted stock quantity does not satisfy the stock UoM "
                    f"precision ({exc}).",
                    hint,
                ),
                details={"field": "quantity", "line": index, "reason": "stock_precision"},
            ) from exc
        try:
            resolution = PricingService(self._session).resolve(
                product,
                customer,
                quantity,
                price_list,
                order_date,
                line_override_price=line.unit_price,
                line_override_discount_pct=line.discount_percent,
            )
        except UnprocessableError as exc:
            if hint:
                exc.message = exc.message + _PLANNED_HINT
            raise
        is_price_override = line.unit_price is not None or line.discount_percent is not None
        vat_code, vat_rate = self._resolve_vat(
            explicit_id=line.vat_code_id,
            product=product,
            customer=customer,
            order_date=order_date,
            index=index,
            hint=hint,
        )
        dimension_map, dimension_overridden = self._resolve_dimensions(
            product=product,
            customer_id=customer.id if customer is not None else None,
            warehouse_id=warehouse.id if warehouse is not None else None,
            raw=line.dimensions,
            override_reason=line.dimension_override_reason,
            permissions=permissions,
            index=index,
            hint=hint,
        )
        product_type = self._session.get(ProductType, product.type_code)
        type_code = product_type.code if product_type is not None else ""
        if resolution.prices_include_tax:
            # D-P3 / ADR-0048 D8: the gross is the promise, the net is
            # derived at the tax point and the rounding penny lands in VAT.
            gross_amount = round_line_money(resolution.line_total, minor_units)
            net = net_from_gross(gross_amount, vat_rate, minor_units=minor_units)
            vat = round_line_money(gross_amount - net, minor_units)
        else:
            net = round_line_money(resolution.line_total, minor_units)
            vat = line_vat(net, vat_rate, minor_units=minor_units)
            gross_amount = line_gross(net, vat, minor_units=minor_units)
        return _PreparedLine(
            source=line,
            product=product,
            product_type_code=type_code,
            entered_uom=entered_uom,
            stock_uom=stock_uom,
            sales_uom_conversion=conversion,
            quantity=quantity,
            stock_quantity=stock_quantity,
            unit_price=resolution.unit_price,
            discount_percent=resolution.discount_pct,
            price_source=str(resolution.source),
            is_price_override=is_price_override,
            vat_code=vat_code,
            vat_rate_pct=vat_rate,
            net_amount=net,
            vat_amount=vat,
            gross_amount=gross_amount,
            dimension_map=dimension_map,
            dimension_overridden=dimension_overridden,
        )

    def _resolve_vat(
        self,
        *,
        explicit_id: uuid.UUID | None,
        product: Product,
        customer: Customer | None,
        order_date: date,
        index: int,
        hint: bool,
    ) -> tuple[VatCode, Decimal]:
        """Explicit → product → customer VAT (R2R-85); unusable defaults reject (R2R-87)."""

        chosen_id: uuid.UUID | None = None
        source = ""
        if explicit_id is not None:
            chosen_id, source = explicit_id, "line"
        elif product.vat_code_id is not None:
            chosen_id, source = product.vat_code_id, "product"
        elif customer is not None and customer.vat_code_id is not None:
            chosen_id, source = customer.vat_code_id, "customer"
        if chosen_id is None:
            raise UnprocessableError(
                self._with_hint(
                    f"Line {index}: no VAT code is set on the line, the product or the customer.",
                    hint,
                ),
                details={"field": "vat_code_id", "line": index, "reason": "no_vat_code"},
            )
        vat_code = self._session.get(VatCode, chosen_id)
        if vat_code is None:
            raise UnprocessableError(
                self._with_hint(f"Line {index}: the {source} VAT code does not exist.", hint),
                details={"field": "vat_code_id", "line": index, "reason": "unknown_vat_code"},
            )
        if not vat_code.is_active:
            raise UnprocessableError(
                self._with_hint(
                    f"Line {index}: the {source} VAT code {vat_code.code!r} is inactive.", hint
                ),
                details={
                    "field": "vat_code_id",
                    "line": index,
                    "reason": "inactive_vat_code",
                    "source": source,
                },
            )
        if vat_code.applies_to not in {"SALES", "BOTH"}:
            raise UnprocessableError(
                self._with_hint(
                    f"Line {index}: VAT code {vat_code.code!r} applies to "
                    f"{vat_code.applies_to} and cannot be used on a sales order.",
                    hint,
                ),
                details={
                    "field": "vat_code_id",
                    "line": index,
                    "reason": "wrong_side_vat_code",
                    "source": source,
                },
            )
        rate = VatRateService(self._session).rate_on(vat_code, order_date)
        if rate is None:
            raise UnprocessableError(
                self._with_hint(
                    f"Line {index}: VAT code {vat_code.code!r} has no rate effective on "
                    f"{order_date.isoformat()}.",
                    hint,
                ),
                details={"field": "vat_code_id", "line": index, "reason": "no_vat_rate"},
            )
        return vat_code, rate

    def _resolve_dimensions(
        self,
        *,
        product: Product,
        customer_id: uuid.UUID | None,
        warehouse_id: uuid.UUID | None,
        raw: Any,
        override_reason: str | None,
        permissions: frozenset[str],
        index: int,
        hint: bool,
    ) -> tuple[dict[str, str], bool]:
        """Resolve master defaults, then overlay an explicit client map.

        An explicit value that deviates from the resolved default is an
        override (DIM-06): it needs the override permission *and* a reason.
        """

        label = f"Line {index}"
        explicit_map: dict[str, str] = {}
        if raw is not None:
            try:
                pairs = DimensionValidationService(self._session).validate_map(
                    raw, line_label=label
                )
            except UnprocessableError as exc:
                if hint:
                    exc.message = exc.message + _PLANNED_HINT
                raise
            explicit_map = {str(dim.id): str(value.id) for dim, value in pairs}
        resolved_map: dict[str, str] = {}
        active_dimensions = builtins.list(
            self._session.execute(
                select(Dimension).where(Dimension.is_active.is_(True)).order_by(Dimension.code)
            )
            .scalars()
            .all()
        )
        resolution = DimensionResolutionService(self._session)
        for dimension in active_dimensions:
            outcome = resolution.resolve(
                DimensionResolutionContext(
                    dimension_id=dimension.id,
                    product_id=product.id,
                    customer_id=customer_id,
                    warehouse_id=warehouse_id,
                )
            )
            if outcome.value_id is not None:
                resolved_map[str(dimension.id)] = str(outcome.value_id)
        needs_override = any(
            explicit_map[dim_id] != resolved_map.get(dim_id) for dim_id in explicit_map
        )
        if needs_override:
            cleaned_reason = override_reason.strip() if isinstance(override_reason, str) else ""
            if DIMENSION_OVERRIDE_PERMISSION not in permissions:
                raise PermissionDeniedError(
                    "You do not have permission to override a dimension value on this line.",
                    details={
                        "required_scope": DIMENSION_OVERRIDE_PERMISSION,
                        "field": "dimensions",
                        "line": index,
                    },
                )
            if not cleaned_reason:
                raise UnprocessableError(
                    self._with_hint(
                        f"{label}: overriding a dimension value requires a reason.",
                        hint,
                    ),
                    details={
                        "field": "dimension_override_reason",
                        "line": index,
                        "reason": "missing_reason",
                    },
                )
            if len(cleaned_reason) > 500:
                raise UnprocessableError(
                    f"{label}: dimension_override_reason must be at most 500 characters.",
                    details={"field": "dimension_override_reason", "line": index},
                )
        return {**resolved_map, **explicit_map}, needs_override

    def _update_line_in_place(
        self,
        row: SalesOrderLine,
        item: _PreparedLine,
        warehouse: Warehouse | None,
        *,
        login: str,
        request_id: str | None,
    ) -> None:
        """Refresh a matched line's snapshots in place (feature 16, O2C-23).

        The row identity - and therefore its fulfilment counters and any
        allocation/shipment rows referencing it - is preserved; only the
        entered snapshots are overwritten from the prepared line.
        """

        row.product_id = item.product.id
        row.product_sku = item.product.sku
        row.product_description = item.product.description
        row.product_type_code = item.product_type_code
        row.uom_id = item.entered_uom.id if item.entered_uom is not None else item.product.uom_id
        row.uom_code = item.entered_uom.code if item.entered_uom is not None else ""
        row.stock_uom_id = item.stock_uom.id if item.stock_uom is not None else item.product.uom_id
        row.stock_uom_code = item.stock_uom.code if item.stock_uom is not None else ""
        row.sales_uom_conversion = item.sales_uom_conversion
        row.gross_weight_kg = item.product.gross_weight_kg
        row.unit_volume_m3 = item.product.unit_volume_m3
        row.warehouse_id = warehouse.id if warehouse is not None else None
        row.warehouse_code = warehouse.code if warehouse is not None else None
        row.quantity = item.quantity
        row.unit_price = item.unit_price
        row.discount_percent = item.discount_percent
        row.price_source = item.price_source
        row.is_price_override = item.is_price_override
        row.vat_code_id = item.vat_code.id
        row.vat_rate_pct = item.vat_rate_pct
        row.net_amount = item.net_amount
        row.vat_amount = item.vat_amount
        row.gross_amount = item.gross_amount
        if item.dimension_map:
            write_dimension_map(row, item.dimension_map)
        else:
            row.dimensions = None
        self._session.flush()
        if item.dimension_overridden:
            self._audit.record(
                actor=login,
                action="sales_order.line_dimension_overridden",
                entity_type="sales_order_line",
                entity_id=str(row.id),
                after={
                    "line_number": row.line_number,
                    "dimensions": item.dimension_map,
                    "override_reason": (item.source.dimension_override_reason or "").strip(),
                },
                reason=(item.source.dimension_override_reason or "").strip(),
                request_id=request_id,
            )
            self._session.flush()

    def _reallocate_after_edit(
        self,
        order: SalesOrder,
        lines: builtins.list[SalesOrderLine],
        *,
        login: str,
    ) -> None:
        """Re-run allocation for any increase after a 30/40 edit (O2C-23).

        Requests only the still-unallocated open quantity per stock line
        (open minus already allocated); the outcome is added to the line
        counters by ``_apply_allocation_outcome``. Shortfalls never block.
        """

        assert order.warehouse_id is not None
        requests: builtins.list[AllocationRequestLine] = []
        for line in lines:
            if not line.is_stock_line:
                continue
            outstanding_entered = line.open_quantity - line.quantity_allocated
            if outstanding_entered <= 0:
                continue
            requests.append(
                AllocationRequestLine(
                    line_id=line.id,
                    line_number=line.line_number,
                    product_id=line.product_id,
                    warehouse_id=order.warehouse_id,
                    quantity=outstanding_entered * line.sales_uom_conversion,
                )
            )
        if not requests:
            return
        self._set_allocation_actor(login)
        outcome = self._allocation_port.allocate_for_order(sales_order_id=order.id, lines=requests)
        self._apply_allocation_outcome(lines, outcome)

    def _add_line(
        self,
        order: SalesOrder,
        line_number: int,
        item: _PreparedLine,
        warehouse: Warehouse | None,
        *,
        login: str,
        request_id: str | None,
    ) -> SalesOrderLine:
        row = SalesOrderLine(
            sales_order_id=order.id,
            line_number=line_number,
            product_id=item.product.id,
            product_sku=item.product.sku,
            product_description=item.product.description,
            product_type_code=item.product_type_code,
            uom_id=item.entered_uom.id if item.entered_uom is not None else item.product.uom_id,
            uom_code=item.entered_uom.code if item.entered_uom is not None else "",
            stock_uom_id=item.stock_uom.id if item.stock_uom is not None else item.product.uom_id,
            stock_uom_code=item.stock_uom.code if item.stock_uom is not None else "",
            sales_uom_conversion=item.sales_uom_conversion,
            gross_weight_kg=item.product.gross_weight_kg,
            unit_volume_m3=item.product.unit_volume_m3,
            warehouse_id=warehouse.id if warehouse is not None else None,
            warehouse_code=warehouse.code if warehouse is not None else None,
            quantity=item.quantity,
            unit_price=item.unit_price,
            discount_percent=item.discount_percent,
            price_source=item.price_source,
            is_price_override=item.is_price_override,
            vat_code_id=item.vat_code.id,
            vat_rate_pct=item.vat_rate_pct,
            net_amount=item.net_amount,
            vat_amount=item.vat_amount,
            gross_amount=item.gross_amount,
            fulfilment_status="unfulfilled",
            quantity_allocated=ZERO,
            quantity_fulfilled=ZERO,
            quantity_invoiced=ZERO,
            quantity_closed=ZERO,
        )
        if item.dimension_map:
            write_dimension_map(row, item.dimension_map)
        self._session.add(row)
        self._session.flush()
        if item.dimension_overridden:
            self._audit.record(
                actor=login,
                action="sales_order.line_dimension_overridden",
                entity_type="sales_order_line",
                entity_id=str(row.id),
                after={
                    "line_number": row.line_number,
                    "dimensions": item.dimension_map,
                    "override_reason": (item.source.dimension_override_reason or "").strip(),
                },
                reason=(item.source.dimension_override_reason or "").strip(),
                request_id=request_id,
            )
            self._session.flush()
        return row

    # -- internal: acknowledged-edit guard (O2C-23) -------------------------------------------

    @staticmethod
    def _match_old_lines(
        old_lines: builtins.list[SalesOrderLine],
        inputs: builtins.list[LineInput],
    ) -> dict[int, SalesOrderLine]:
        """Map input position → old line by id echo, else positional fallback."""

        by_id = {line.id: line for line in old_lines}
        any_ids = any(item.line_id is not None for item in inputs)
        matched: dict[int, SalesOrderLine] = {}
        for position, item in enumerate(inputs):
            if item.line_id is not None:
                if item.line_id not in by_id:
                    raise UnprocessableError(
                        f"Line {position + 1}: line {item.line_id} does not belong to this "
                        "sales order.",
                        details={"field": "id", "line": position + 1},
                    )
                matched[position] = by_id[item.line_id]
            elif not any_ids and position < len(old_lines):
                matched[position] = old_lines[position]
        return matched

    def _check_acknowledged_lines(
        self,
        order: SalesOrder,
        old_lines: builtins.list[SalesOrderLine],
        inputs: builtins.list[LineInput],
        prepared: builtins.list[_PreparedLine],
    ) -> dict[int, SalesOrderLine]:
        """Guard O2C-23 edits at 30; returns position → old line for counter carry-over.

        Pre-feature-16 enforcement: the fulfilled/allocated counters on the
        stored lines are the floor. A matched line may not drop below
        ``max(fulfilled, allocated-in-use, invoiced)``, may not change
        product, and a floored line may not be removed by the edit.
        """

        matched = self._match_old_lines(old_lines, inputs)
        for old in old_lines:
            floor = max(old.quantity_fulfilled, old.quantity_allocated, old.quantity_invoiced)
            if floor <= 0:
                continue
            position = next((pos for pos, row in matched.items() if row.id == old.id), None)
            if position is None:
                raise ConflictError(
                    f"Sales order line {old.line_number} has fulfilled or allocated "
                    "quantity and cannot be removed by an edit.",
                    details={"field": "lines", "line": old.line_number, "reason": "fulfilled_line"},
                )
            item = prepared[position]
            if item.product.id != old.product_id:
                raise ConflictError(
                    f"Sales order line {old.line_number} has fulfilled or allocated "
                    "quantity and its product cannot be changed by an edit.",
                    details={"field": "lines", "line": old.line_number, "reason": "fulfilled_line"},
                )
            if item.quantity < floor:
                raise ConflictError(
                    f"Sales order line {old.line_number} cannot be reduced below its "
                    f"fulfilled/allocated quantity ({floor}).",
                    details={
                        "field": "quantity",
                        "line": old.line_number,
                        "reason": "below_fulfilled",
                    },
                )
        _ = order
        return matched

    def _reprice_stored_lines(
        self,
        lines: builtins.list[SalesOrderLine],
        *,
        customer: Customer | None,
        price_list: PriceList | None,
        order_date: date,
    ) -> None:
        """Reprice stored lines after a header price-list change (O2C-11/12).

        Override lines keep their manual price/discount (sticky); other lines
        resolve fresh against the new header list. VAT snapshots stay as
        entered (repricing changes price, not tax).
        """
        pricing = PricingService(self._session)
        for row in lines:
            product = self._session.get(Product, row.product_id)
            if product is None:  # pragma: no cover - FK guarantees existence
                continue
            if row.is_price_override:
                resolution = pricing.resolve(
                    product,
                    customer,
                    row.quantity,
                    price_list,
                    order_date,
                    line_override_price=row.unit_price,
                    line_override_discount_pct=row.discount_percent,
                )
            else:
                resolution = pricing.resolve(
                    product, customer, row.quantity, price_list, order_date
                )
            row.unit_price = resolution.unit_price
            row.discount_percent = resolution.discount_pct
            row.price_source = str(resolution.source)
            row.net_amount = resolution.line_total
            if row.vat_rate_pct is not None:
                row.vat_amount = line_vat(row.net_amount, row.vat_rate_pct)
            row.gross_amount = line_gross(row.net_amount, row.vat_amount)

    # -- internal: allocation port ------------------------------------------------------------

    @staticmethod
    def _stock_request_lines(
        lines: builtins.list[SalesOrderLine], warehouse_id: uuid.UUID
    ) -> builtins.list[AllocationRequestLine]:
        """Stock lines only, at their open stock quantity (GLD-08, O2C-38)."""
        requests: builtins.list[AllocationRequestLine] = []
        for line in lines:
            if not line.is_stock_line:
                continue
            open_entered = line.open_quantity
            if open_entered <= 0:
                continue
            requests.append(
                AllocationRequestLine(
                    line_id=line.id,
                    line_number=line.line_number,
                    product_id=line.product_id,
                    warehouse_id=warehouse_id,
                    quantity=open_entered * line.sales_uom_conversion,
                )
            )
        return requests

    def _set_allocation_actor(self, login: str) -> None:
        """Tell the real adapter who is acting (the port protocol has no actor)."""

        cast(Any, self._allocation_port).actor = login

    def _apply_allocation_outcome(
        self, lines: builtins.list[SalesOrderLine], outcome: AllocationOutcome
    ) -> None:
        """Add allocated quantities (entered units) to the line counters.

        Additive since feature 16: at acknowledgment the counter starts at
        zero (same result as the old assignment), and an edit at 30/40 that
        reallocates an increase adds to the quantity already allocated.
        """

        by_id = {line.id: line for line in lines}
        for result in outcome.results:
            line = by_id.get(result.line_id)
            if line is None:
                continue
            allocated_entered = (result.allocated_quantity / line.sales_uom_conversion).quantize(
                QUANTITY_QUANTUM, rounding=ROUND_HALF_UP
            )
            new_allocated = line.quantity_allocated + allocated_entered
            if new_allocated > line.open_quantity:
                new_allocated = line.open_quantity
            line.quantity_allocated = new_allocated
            if (
                new_allocated >= line.open_quantity
                and line.open_quantity > 0
                and line.quantity_fulfilled == 0
            ):
                line.fulfilment_status = "allocated"
        self._session.flush()

    def _release_allocations_for_lines(
        self,
        order: SalesOrder,
        lines: builtins.list[SalesOrderLine],
        actor_login: str | None = None,
    ) -> None:
        """Ask the port to release the lines' allocated stock quantities."""

        assert order.warehouse_id is not None
        if actor_login is not None:
            self._set_allocation_actor(actor_login)
        requests = [
            AllocationRequestLine(
                line_id=line.id,
                line_number=line.line_number,
                product_id=line.product_id,
                warehouse_id=order.warehouse_id,
                quantity=line.quantity_allocated * line.sales_uom_conversion,
            )
            for line in lines
            if line.is_stock_line and line.quantity_allocated > 0
        ]
        if requests:
            self._allocation_port.release_for_order(sales_order_id=order.id, lines=requests)

    def _release_allocations(
        self,
        order: SalesOrder,
        lines: builtins.list[SalesOrderLine],
        actor_login: str | None = None,
    ) -> None:
        """Release allocated stock lines through the port; zero their counters."""

        self._release_allocations_for_lines(order, lines, actor_login=actor_login)
        for line in lines:
            if line.quantity_allocated > 0:
                line.quantity_allocated = ZERO
                if line.fulfilment_status == "allocated":
                    line.fulfilment_status = "unfulfilled"

    # -- internal: charges ------------------------------------------------------------------------

    def _basis_lines_for(
        self,
        line_rows: builtins.list[SalesOrderLine],
        prepared: builtins.list[_PreparedLine] | None,
    ) -> builtins.list[dict[str, Any]]:
        if prepared is not None:
            return [item.basis_line() for item in prepared]
        basis: builtins.list[dict[str, Any]] = []
        for row in line_rows:
            basis.append(
                {
                    "product": {
                        "id": row.product_id,
                        "sku": row.product_sku,
                        "gross_weight_kg": row.gross_weight_kg,
                        "unit_volume_m3": row.unit_volume_m3,
                        "product_type_code": row.product_type_code,
                    },
                    "product_type_code": row.product_type_code,
                    "quantity": row.stock_quantity,
                }
            )
        return basis

    def _build_charge_rows(
        self,
        inputs: builtins.list[ChargeInput],
        *,
        sales_order_id: uuid.UUID,
        basis_lines: builtins.list[dict[str, Any]],
        order_date: date,
        login: str,
        permissions: frozenset[str],
    ) -> builtins.list[SalesOrderCharge]:
        seen: builtins.set[uuid.UUID] = set()
        rows: builtins.list[SalesOrderCharge] = []
        documents = DocumentChargeService(self._session)
        for index, item in enumerate(inputs, start=1):
            if item.charge_definition_id in seen:
                raise UnprocessableError(
                    f"Charge {index}: each charge definition may appear only once per order.",
                    details={"field": "charge_definition_id", "line": index},
                )
            seen.add(item.charge_definition_id)
            definition = self._session.get(ChargeDefinition, item.charge_definition_id)
            if definition is None:
                raise UnprocessableError(
                    f"Charge {index}: charge definition does not exist.",
                    details={"field": "charge_definition_id", "line": index},
                )
            if definition.side != "SALES":
                raise UnprocessableError(
                    f"Charge {index}: charge definition {definition.code!r} is a "
                    f"{definition.side} charge and cannot be used on a sales order.",
                    details={"field": "charge_definition_id", "line": index},
                )
            snapshot = documents.snapshot(
                definition,
                basis_lines,
                document_date=order_date,
                line_number=index,
            )
            overridden = bool(item.is_overridden) or item.override_amount is not None
            if overridden:
                if CHARGE_OVERRIDE_PERMISSION not in permissions:
                    raise PermissionDeniedError(
                        "You do not have permission to override a document charge.",
                        details={
                            "required_scope": CHARGE_OVERRIDE_PERMISSION,
                            "field": "charges",
                            "line": index,
                        },
                    )
                if item.override_amount is None:
                    raise UnprocessableError(
                        f"Charge {index}: an override amount is required when "
                        "is_overridden is set.",
                        details={"field": "override_amount", "line": index},
                    )
                documents.override(
                    snapshot,
                    amount=item.override_amount,
                    reason=item.override_reason or "",
                    actor=login,
                )
            row = SalesOrderCharge(sales_order_id=sales_order_id, **_snapshot_fields(snapshot))
            self._session.add(row)
            self._session.flush()
            rows.append(row)
        return rows

    def _recalculate_charges(
        self, rows: builtins.list[SalesOrderCharge], basis_lines: builtins.list[dict[str, Any]]
    ) -> None:
        """Recompute non-overridden charge amounts at their snapshotted rates."""
        calculation = ChargeCalculationService(self._session)
        for row in rows:
            if row.is_overridden:
                continue
            outcome = calculation.calculate({"basis": row.basis, "rate": row.rate}, basis_lines)
            row.basis_quantity = outcome.basis_quantity
            row.amount = outcome.amount

    # -- internal: totals / snapshots --------------------------------------------------------------

    def _recompute_totals(
        self,
        order: SalesOrder,
        line_rows: builtins.list[SalesOrderLine],
        charge_rows: builtins.list[SalesOrderCharge],
    ) -> None:
        # FX-11: document-currency totals round to the document currency's
        # minor units (2 for GBP, so nothing changes behind the flag).
        minor_units = DocumentCurrencyService(self._session).minor_units_for(order.currency_code)
        order.line_net_total = sum_line_totals(
            (row.net_amount for row in line_rows), minor_units=minor_units
        )
        order.line_vat_total = sum_line_totals(
            (row.vat_amount for row in line_rows), minor_units=minor_units
        )
        order.charge_net_total = sum_line_totals(
            (row.effective_amount for row in charge_rows), minor_units=minor_units
        )
        order.charge_vat_total = sum_line_totals(
            (
                line_vat(row.effective_amount, row.vat_rate_pct, minor_units=minor_units)
                if row.vat_rate_pct is not None
                else ZERO
                for row in charge_rows
            ),
            minor_units=minor_units,
        )
        order.grand_total = sum_line_totals(
            [
                order.line_net_total,
                order.line_vat_total,
                order.charge_net_total,
                order.charge_vat_total,
            ],
            minor_units=minor_units,
        )
        # 32B D-B6: base twins frozen on the header. The grand total is the
        # SUM of its converted siblings so the journal that posts the
        # components and credits the grand total balances exactly.
        currency_service = DocumentCurrencyService(self._session)
        currency_service.apply_base_twins(
            order,
            currency_service.header_rate(order),
            (
                "line_net_total",
                "line_vat_total",
                "charge_net_total",
                "charge_vat_total",
            ),
            grand_field="grand_total",
            grand_from=(
                "line_net_total",
                "line_vat_total",
                "charge_net_total",
                "charge_vat_total",
            ),
        )

    @staticmethod
    def _snapshot(
        order: SalesOrder, lines: builtins.list[SalesOrderLine] | None = None
    ) -> dict[str, Any]:
        data: dict[str, Any] = {
            "document_number": order.document_number,
            "status": order.status,
            "customer_id": str(order.customer_id) if order.customer_id else None,
            "warehouse_id": str(order.warehouse_id) if order.warehouse_id else None,
            "order_date": order.order_date.isoformat(),
            "required_date": order.required_date.isoformat() if order.required_date else None,
            "due_date": order.due_date.isoformat() if order.due_date else None,
            "payment_term_id": str(order.payment_term_id) if order.payment_term_id else None,
            "price_list_id": str(order.price_list_id) if order.price_list_id else None,
            "reference": order.reference,
            "delivery_address_id": (
                str(order.delivery_address_id) if order.delivery_address_id else None
            ),
            **SalesOrderService._method_snapshot(order),
            **{field: getattr(order, field) for field in _DELIVERY_FIELDS},
            "line_net_total": str(order.line_net_total),
            "line_vat_total": str(order.line_vat_total),
            "charge_net_total": str(order.charge_net_total),
            "charge_vat_total": str(order.charge_vat_total),
            "grand_total": str(order.grand_total),
        }
        if lines is not None:
            data["lines"] = [
                {
                    "line_number": line.line_number,
                    "product_id": str(line.product_id),
                    "quantity": str(line.quantity),
                    "unit_price": str(line.unit_price),
                    "discount_percent": str(line.discount_percent),
                    "vat_code_id": str(line.vat_code_id) if line.vat_code_id else None,
                    "net_amount": str(line.net_amount),
                }
                for line in lines
            ]
        return data


def _snapshot_fields(snapshot: Any) -> dict[str, Any]:
    """Copy a DocumentChargeSnapshot dataclass onto SalesOrderCharge kwargs."""
    return {
        "line_number": snapshot.line_number,
        "charge_definition_id": snapshot.charge_definition_id,
        "definition_code": snapshot.definition_code,
        "definition_name": snapshot.definition_name,
        "side": snapshot.side,
        "basis": snapshot.basis,
        "applies_per": snapshot.applies_per,
        "rate": snapshot.rate,
        "basis_quantity": snapshot.basis_quantity,
        "amount": snapshot.amount,
        "vat_code_id": snapshot.vat_code_id,
        "vat_rate_pct": snapshot.vat_rate_pct,
        "account_role": snapshot.account_role,
        "resolved_account_id": snapshot.resolved_account_id,
        "determination_rule_id": snapshot.determination_rule_id,
        "override_amount": snapshot.override_amount,
        "override_reason": snapshot.override_reason,
        "override_by": snapshot.override_by,
        "override_at": snapshot.override_at,
        "source_charge_id": snapshot.source_charge_id,
        "source_fulfilment_type": snapshot.source_fulfilment_type,
        "source_fulfilment_id": snapshot.source_fulfilment_id,
    }


__all__ = [
    "CHARGE_OVERRIDE_PERMISSION",
    "CREDIT_OVERRIDE_PERMISSION",
    "DIMENSION_OVERRIDE_PERMISSION",
    "UNSET",
    "AcknowledgeResult",
    "ChargeInput",
    "LineInput",
    "OrderSummary",
    "SalesOrderService",
]
