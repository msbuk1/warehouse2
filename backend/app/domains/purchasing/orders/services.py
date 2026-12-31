"""Purchase order service: the only write path for purchase orders (09).

One write path per aggregate (X-12): routes call ``PurchaseOrderService`` and
nothing else writes ``purchase_order*`` rows or
``product_warehouse.on_order_qty``. Services flush without committing so
routes complete the idempotency record in the same transaction (X-10).
Every command row-locks the PO header ``FOR UPDATE`` first and locks
``product_warehouse`` rows in product-id order, so concurrent confirms,
edits, cancels and close-shorts cannot deadlock or double-apply (P2I-14).

Rules carried here: 10 Planned is incomplete work-in-progress and ``enter``
re-runs full strict validation (P2P-02/06); 20 and 30 are editable with 30
keeping its status (P2P-03, X-08) and locking from 40 onward; line VAT
resolves explicit → product → supplier with no fall-through past an unusable
default (R2R-85/87, ADR-0031); dimensions resolve product → category →
supplier → warehouse and explicit deviations need the override permission
but no reason (09 decision overriding ADR-0019 for PO lines); charges
snapshot through feature 06C and recalculate on PATCH unless overridden
(X-28); confirm records the actor and adds on-order quantities with **no
approval check and no email** (09 decision, X-26 note).
"""

from __future__ import annotations

import builtins
import uuid
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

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
from app.domains.finance.ledger.models import VatCode
from app.domains.finance.ledger.service import VatRateService
from app.domains.identity.context import ActorContext
from app.domains.identity.models import AppUser
from app.domains.partners.incoterms import (
    NO_INCOTERM,
    IncotermChoice,
    IncotermService,
    incoterm_snapshot,
)
from app.domains.partners.models import PaymentTerm, Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.documents import DocumentNumberService, register_document_prefix
from app.domains.platform.listing import parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import (
    HUNDRED,
    ZERO,
    MoneyError,
    line_gross,
    line_net,
    line_vat,
    round_line_money,
    sum_line_totals,
    to_money,
)
from app.domains.platform.outbox import OutboxService
from app.domains.platform.quantity import QuantityError, validate_quantity_precision
from app.domains.purchasing.orders.models import (
    NON_STOCK_PRODUCT_TYPE_CODES,
    PURCHASE_ORDER_STATUSES,
    PurchaseOrder,
    PurchaseOrderCharge,
    PurchaseOrderLine,
)
from app.domains.purchasing.pricing import (
    PurchasePrice,
    PurchasePricingService,
    settle_price,
)
from app.domains.purchasing.supplier_lines import SupplierLine, SupplierLineService
from app.domains.warehouse.models import ProductWarehouse, Warehouse

register_document_prefix("PURCHASE_ORDER", "PO")

DIMENSION_OVERRIDE_PERMISSION = "accounting:dimension:override"
CHARGE_OVERRIDE_PERMISSION = "charges:override"

_PLANNED_HINT = (
    " Demote this purchase order to Planned (status 10) via POST /plan to save incomplete work."
)
_EDITABLE_STATUSES = (10, 20, 30)
_OPEN_STATUSES = (30, 40, 50)

_SORT_COLUMNS: dict[str, Any] = {
    "document_number": PurchaseOrder.document_number,
    "order_date": PurchaseOrder.order_date,
    "status": PurchaseOrder.status,
    "grand_total": PurchaseOrder.grand_total,
    "supplier_name": PurchaseOrder.supplier_name,
    "created_at": PurchaseOrder.created_at,
    "updated_at": PurchaseOrder.updated_at,
}
_FILTER_FIELDS = frozenset({"status", "supplier_id", "warehouse_id"})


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
    """One requested order line (any supplied line is structurally validated).

    The ``source_*`` stamps are optional lineage (X-27, stamped at planned-PO
    release): all three together or none, with a non-empty document type.
    On PATCH, a line echoing an existing ``line_id`` must carry that line's
    stamps unchanged (omitted stamps preserve them; different ones reject).

    Without a ``unit_cost`` an existing line keeps its price, and a new one gets
    the price found for it (SIT-03). ``find_price`` looks it up again.
    ``price_source`` is for prices found earlier, on a planned purchase order.
    """

    product_id: uuid.UUID
    quantity: Decimal
    unit_cost: Decimal | None = None
    discount_percent: Decimal = ZERO
    expected_date: date | None = None
    vat_code_id: uuid.UUID | None = None
    dimensions: Any = None
    line_id: uuid.UUID | None = None
    source_document_type: str | None = None
    source_document_id: str | None = None
    source_line_id: str | None = None
    find_price: bool = False
    price_source: str | None = None


def _source_stamp(line: LineInput, index: int) -> tuple[str, str, str] | None:
    """Validate one line's source stamps; return the cleaned triple or None."""

    raw = (line.source_document_type, line.source_document_id, line.source_line_id)
    if all(value is None for value in raw):
        return None
    if any(value is None for value in raw):
        raise UnprocessableError(
            f"Line {index}: source_document_type, source_document_id and "
            "source_line_id must be supplied together or not at all.",
            details={"field": "source_document_type", "line": index, "reason": "partial_source"},
        )
    cleaned: builtins.list[str] = []
    for field_name, value in zip(
        ("source_document_type", "source_document_id", "source_line_id"), raw, strict=True
    ):
        if not isinstance(value, str) or not value.strip():
            raise UnprocessableError(
                f"Line {index}: {field_name} must be a non-empty string.",
                details={"field": field_name, "line": index, "reason": "empty_source"},
            )
        cleaned.append(value.strip())
    return cleaned[0], cleaned[1], cleaned[2]


@dataclass(frozen=True)
class ChargeInput:
    """One requested header charge, mirroring the charges-panel contract."""

    charge_definition_id: uuid.UUID
    override_amount: Decimal | None = None
    override_reason: str | None = None
    is_overridden: bool | None = None


@dataclass(frozen=True)
class OrderSummary:
    """Open-order figures over ALL purchase orders (see list endpoint)."""

    open_po_count: int
    open_warehouse_count: int
    value_on_order: Decimal
    late_count: int
    # Receipt dates do not exist in this slice (feature 10 maintains them).
    received_this_month_total: Decimal = ZERO
    received_this_month_count: int = 0


def _is_frozen(line: PurchaseOrderLine) -> bool:
    """A closed or part-received line keeps everything it was saved with."""

    return line.quantity_closed > 0 or line.quantity_received > 0


@dataclass
class _PreparedLine:
    source: LineInput
    product: Product
    product_type_code: str
    uom: Uom | None
    quantity: Decimal
    unit_cost: Decimal
    price_source: str | None
    supplier_part_number: str | None
    incoterm: IncotermChoice
    expected_date: date | None
    discount_percent: Decimal
    vat_code: VatCode
    vat_rate_pct: Decimal
    net_amount: Decimal
    vat_amount: Decimal
    gross_amount: Decimal
    dimension_map: dict[str, str] = field(default_factory=dict)

    @property
    def is_stock_line(self) -> bool:
        return self.product_type_code.upper() not in NON_STOCK_PRODUCT_TYPE_CODES

    def basis_line(self) -> dict[str, Any]:
        """Charge-calculation input carrying the entry-time weight/volume snapshot."""
        return {
            "product": {
                "id": self.product.id,
                "sku": self.product.sku,
                "gross_weight_kg": self.product.gross_weight_kg,
                "unit_volume_m3": self.product.unit_volume_m3,
                "product_type_code": self.product_type_code,
            },
            "product_type_code": self.product_type_code,
            "quantity": self.quantity,
        }


def received_pct(lines: builtins.list[PurchaseOrderLine]) -> Decimal:
    """Received value as a percentage of ordered line net (0 with no lines)."""
    ordered = sum((line.net_amount for line in lines), ZERO)
    if ordered == 0:
        return ZERO
    received = ZERO
    for line in lines:
        received += round_line_money(
            line.quantity_received
            * line.unit_cost
            * (Decimal("1") - line.discount_percent / HUNDRED)
        )
    return (received / ordered * HUNDRED).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def earliest_expected_date(lines: builtins.list[PurchaseOrderLine]) -> date | None:
    """Earliest non-null expected date across the order's lines."""
    dates = [line.expected_date for line in lines if line.expected_date is not None]
    return min(dates) if dates else None


class PurchaseOrderService:
    """Creates, edits and commands purchase orders; owns on-order quantities."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)
        self._outbox = OutboxService(session)
        self._supplier_lines = SupplierLineService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, purchase_order_id: uuid.UUID) -> PurchaseOrder:
        """Load one order with lines and charges, or 404."""
        return self._load(purchase_order_id)

    def list_orders(
        self,
        *,
        offset: int,
        limit: int,
        status: int | None = None,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        sort: str | None = None,
        filter: str | None = None,
        today: date | None = None,
    ) -> tuple[builtins.list[PurchaseOrder], int, OrderSummary]:
        """Page of orders (lines eager-loaded for received %) plus the summary."""

        filters: builtins.list[Any] = []
        if status is not None:
            filters.append(PurchaseOrder.status == self._validate_status(status))
        if supplier_id is not None:
            filters.append(PurchaseOrder.supplier_id == supplier_id)
        if warehouse_id is not None:
            filters.append(PurchaseOrder.warehouse_id == warehouse_id)
        if search and search.strip():
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    PurchaseOrder.document_number.ilike(pattern),
                    PurchaseOrder.reference.ilike(pattern),
                    PurchaseOrder.supplier_name.ilike(pattern),
                )
            )
        if date_from is not None:
            filters.append(PurchaseOrder.order_date >= date_from)
        if date_to is not None:
            filters.append(PurchaseOrder.order_date <= date_to)
        for field_name, value in parse_filter_terms(filter, _FILTER_FIELDS):
            if field_name == "status":
                try:
                    status_value = int(value)
                except ValueError:
                    raise UnprocessableError(
                        "filter status must be an integer status code.",
                        details={"field": "status"},
                    ) from None
                filters.append(PurchaseOrder.status == self._validate_status(status_value))
            elif field_name == "supplier_id":
                filters.append(PurchaseOrder.supplier_id == parse_uuid(value, field="supplier_id"))
            elif field_name == "warehouse_id":
                filters.append(
                    PurchaseOrder.warehouse_id == parse_uuid(value, field="warehouse_id")
                )
        total = self._session.execute(
            select(func.count()).select_from(PurchaseOrder).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _SORT_COLUMNS, default=[PurchaseOrder.order_date.desc(), PurchaseOrder.id]
        )
        rows = (
            self._session.execute(
                select(PurchaseOrder)
                .where(*filters)
                .options(selectinload(PurchaseOrder.lines), selectinload(PurchaseOrder.charges))
                .order_by(*ordering, PurchaseOrder.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .unique()
            .all()
        )
        return builtins.list(rows), int(total), self.summary(today=today)

    def summary(self, *, today: date | None = None) -> OrderSummary:
        """Open-order figures over ALL purchase orders, ignoring list filters."""

        reference_date = today or date.today()
        open_filter = PurchaseOrder.status.in_(_OPEN_STATUSES)
        open_po_count = int(
            self._session.execute(
                select(func.count()).select_from(PurchaseOrder).where(open_filter)
            ).scalar_one()
        )
        open_warehouse_count = int(
            self._session.execute(
                select(func.count(func.distinct(PurchaseOrder.warehouse_id))).where(
                    open_filter, PurchaseOrder.warehouse_id.is_not(None)
                )
            ).scalar_one()
        )
        value_on_order = self._session.execute(
            select(func.coalesce(func.sum(PurchaseOrder.grand_total), ZERO)).where(open_filter)
        ).scalar_one()
        late_exists = (
            select(PurchaseOrderLine.id)
            .where(
                PurchaseOrderLine.purchase_order_id == PurchaseOrder.id,
                PurchaseOrderLine.expected_date.is_not(None),
                PurchaseOrderLine.expected_date < reference_date,
            )
            .exists()
        )
        late_count = int(
            self._session.execute(
                select(func.count()).select_from(PurchaseOrder).where(open_filter, late_exists)
            ).scalar_one()
        )
        return OrderSummary(
            open_po_count=open_po_count,
            open_warehouse_count=open_warehouse_count,
            value_on_order=round_line_money(Decimal(str(value_on_order or ZERO))),
            late_count=late_count,
        )

    def export_orders(
        self,
        *,
        ids: builtins.list[uuid.UUID] | None = None,
        status: int | None = None,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        search: str | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
    ) -> builtins.list[PurchaseOrder]:
        """Orders for CSV export: explicit ids win (unknown ids ignored)."""

        filters: builtins.list[Any] = []
        if ids is not None:
            if not ids:
                return []
            filters.append(PurchaseOrder.id.in_(ids))
        else:
            if status is not None:
                filters.append(PurchaseOrder.status == self._validate_status(status))
            if supplier_id is not None:
                filters.append(PurchaseOrder.supplier_id == supplier_id)
            if warehouse_id is not None:
                filters.append(PurchaseOrder.warehouse_id == warehouse_id)
            if search and search.strip():
                pattern = f"%{search.strip()}%"
                filters.append(
                    or_(
                        PurchaseOrder.document_number.ilike(pattern),
                        PurchaseOrder.reference.ilike(pattern),
                        PurchaseOrder.supplier_name.ilike(pattern),
                    )
                )
            if date_from is not None:
                filters.append(PurchaseOrder.order_date >= date_from)
            if date_to is not None:
                filters.append(PurchaseOrder.order_date <= date_to)
        return builtins.list(
            self._session.execute(
                select(PurchaseOrder)
                .where(*filters)
                .options(selectinload(PurchaseOrder.lines), selectinload(PurchaseOrder.charges))
                .order_by(PurchaseOrder.document_number)
            )
            .scalars()
            .unique()
            .all()
        )

    # -- create -----------------------------------------------------------------

    def create(
        self,
        actor: str | ActorContext,
        *,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
        order_date: date | None = None,
        payment_term_id: uuid.UUID | _Unset | None = UNSET,
        incoterm: IncotermChoice | _Unset = UNSET,
        reference: str | None = None,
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
    ) -> PurchaseOrder:
        """Create a Planned (10, incomplete OK) or Entered (20, strict) order.

        ``validation`` separates strictness from ``initial_status``:
        ``None`` (default) preserves the historical coupling (strict iff
        ``initial_status == 20``), ``"STRICT"`` forces the full strict
        validation at any initial status and ``"LAX"`` forces the lax
        incomplete-order validation. ``create`` never runs the
        enter/confirm side effects in any mode: it adds no on-order
        quantities and crosses no approval gate (there is no approval
        assessment in this service; on-order moves belong to
        ``confirm``), so an imported order can be persisted fully
        validated at Planned via ``initial_status=10,
        validation="STRICT"``.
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
        effective_date = order_date or today or date.today()
        supplier = self._load_supplier(supplier_id, strict=strict, hint=False)
        warehouse = self._load_warehouse(warehouse_id, strict=strict, hint=False)
        self._require_strict_header(
            supplier=supplier,
            warehouse=warehouse,
            line_count=len(lines or []),
            strict=strict,
            hint=False,
        )
        term_id = self._resolve_payment_term_on_create(payment_term_id, supplier, strict=strict)
        terms = self._order_incoterm(incoterm, supplier)
        clean_reference = self._clean_reference(reference)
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
        prices = self._line_prices(
            lines or [],
            supplier_id=supplier.id if supplier is not None else None,
            currency_code=requested_currency,
        )
        found = self._supplier_lines.find(
            supplier_id=supplier.id if supplier is not None else None,
            warehouse_id=warehouse.id if warehouse is not None else None,
            product_ids=[line.product_id for line in lines or []],
        )
        prepared = [
            self._prepare_line(
                line,
                index=index,
                supplier=supplier,
                supplier_id=supplier.id if supplier is not None else None,
                warehouse_id=warehouse.id if warehouse is not None else None,
                order_date=effective_date,
                strict=strict,
                hint=False,
                permissions=permissions,
                minor_units=minor_units,
                price=prices[index - 1],
                supplier_line=found[line.product_id],
                order_incoterm=terms,
            )
            for index, line in enumerate(lines or [], start=1)
        ]
        number = DocumentNumberService(self._session).next_number("PURCHASE_ORDER", effective_date)
        order = PurchaseOrder(
            document_type="PURCHASE_ORDER",
            document_number=number,
            status=initial_status,
            version=1,
            currency_code=requested_currency,
            supplier_id=supplier.id if supplier is not None else None,
            warehouse_id=warehouse.id if warehouse is not None else None,
            order_date=effective_date,
            payment_term_id=term_id,
            reference=clean_reference,
            line_net_total_base=ZERO,
            line_vat_total_base=ZERO,
            charge_net_total_base=ZERO,
            charge_vat_total_base=ZERO,
            grand_total_base=ZERO,
            created_by=login,
            updated_by=login,
            created_by_user_id=user_id,
        )
        self._snapshot_supplier(order, supplier)
        self._snapshot_warehouse(order, warehouse)
        terms.store_on(order)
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
            self._add_line(order, index, item) for index, item in enumerate(prepared, start=1)
        ]
        charge_rows = self._build_charge_rows(
            charges or [],
            purchase_order_id=order.id,
            basis_lines=[item.basis_line() for item in prepared],
            order_date=effective_date,
            login=login,
            permissions=permissions,
        )
        self._recompute_totals(order, line_rows, charge_rows, minor_units=minor_units)
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_order.created",
            entity_type="purchase_order",
            entity_id=str(order.id),
            after=self._snapshot(order, line_rows),
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    def copy(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        currency_code: str | None = None,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PurchaseOrder:
        """Clone any source order into a new Planned (10) order.

        The source may be in any status. Header snapshots, lines (full
        ordered quantities, costs, discounts, expected dates, VAT,
        dimensions) and header charges copy as stored; received/invoiced/
        closed counters and stamps reset. A copy is a new order, so it takes the
        warehouse's goods-in instructions and each line's part number and
        delivery terms as they are now. The planned-PO link is dropped
        (a copy is not a planned release), and no on-order quantity moves
        until the copy is confirmed. The new order gets a fresh document
        number and today's order date. The audit mirrors the create path
        (``purchase_order.created``) and notes the source order.
        """

        login, user_id, _permissions = _actor_parts(self._session, actor)
        source, source_lines, source_charges = self._lock(purchase_order_id)
        reference_date = today or date.today()
        number = DocumentNumberService(self._session).next_number("PURCHASE_ORDER", reference_date)
        warehouse = (
            self._session.get(Warehouse, source.warehouse_id)
            if source.warehouse_id is not None
            else None
        )
        terms = IncotermChoice.of(source)
        found = self._supplier_lines.find(
            supplier_id=source.supplier_id,
            warehouse_id=source.warehouse_id,
            product_ids=[line.product_id for line in source_lines],
        )
        order = PurchaseOrder(
            document_type=source.document_type,
            document_number=number,
            status=10,
            version=1,
            currency_code=source.currency_code,
            supplier_id=source.supplier_id,
            warehouse_id=source.warehouse_id,
            order_date=reference_date,
            payment_term_id=source.payment_term_id,
            reference=source.reference,
            supplier_code=source.supplier_code,
            supplier_name=source.supplier_name,
            supplier_address_line1=source.supplier_address_line1,
            supplier_address_line2=source.supplier_address_line2,
            supplier_city=source.supplier_city,
            supplier_county=source.supplier_county,
            supplier_postcode=source.supplier_postcode,
            supplier_country_code=source.supplier_country_code,
            warehouse_code=source.warehouse_code,
            warehouse_name=source.warehouse_name,
            goods_in_instructions=(
                warehouse.goods_in_instructions if warehouse is not None else None
            ),
            line_net_total_base=ZERO,
            line_vat_total_base=ZERO,
            charge_net_total_base=ZERO,
            charge_vat_total_base=ZERO,
            grand_total_base=ZERO,
            created_by=login,
            updated_by=login,
            created_by_user_id=user_id,
        )
        terms.store_on(order)
        self._session.add(order)
        self._session.flush()
        # FX-04: a copy is a NEW document — its rate resolves for its own
        # order date rather than inheriting the source's snapshotted rate.
        currency_service = DocumentCurrencyService(self._session)
        currency_service.apply(
            actor=actor,
            document=order,
            currency_code=currency_code or source.currency_code,
            document_date=reference_date,
            exchange_rate=exchange_rate,
            rate_source=rate_source,
            forward_contract_ref=forward_contract_ref,
            # 32B section 5.2: only a copy into a *different* currency is an
            # override; restating the source's own currency is not.
            explicit_currency=(
                currency_code is not None
                and currency_code.strip().upper() != (source.currency_code or "").strip().upper()
            ),
            request_id=request_id,
            audit=self._audit,
        )
        minor_units = currency_service.minor_units_for(order.currency_code)
        line_rows = [
            self._clone_line(order, index, source_line, found[source_line.product_id])
            for index, source_line in enumerate(source_lines, start=1)
        ]
        charge_rows = [
            self._clone_charge(order, index, source_charge)
            for index, source_charge in enumerate(source_charges, start=1)
        ]
        self._recompute_totals(order, line_rows, charge_rows, minor_units=minor_units)
        self._session.flush()
        after = self._snapshot(order, line_rows)
        after["copied_from_order_id"] = str(source.id)
        after["copied_from_document_number"] = source.document_number
        self._audit.record(
            actor=login,
            action="purchase_order.created",
            entity_type="purchase_order",
            entity_id=str(order.id),
            after=after,
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    def _clone_line(
        self,
        order: PurchaseOrder,
        line_number: int,
        source_line: PurchaseOrderLine,
        supplier_line: SupplierLine,
    ) -> PurchaseOrderLine:
        """Copy one stored line snapshot onto the new order with zeroed counters."""

        row = PurchaseOrderLine(
            purchase_order_id=order.id,
            line_number=line_number,
            product_id=source_line.product_id,
            product_sku=source_line.product_sku,
            product_description=source_line.product_description,
            product_type_code=source_line.product_type_code,
            uom_id=source_line.uom_id,
            uom_code=source_line.uom_code,
            gross_weight_kg=source_line.gross_weight_kg,
            unit_volume_m3=source_line.unit_volume_m3,
            quantity=source_line.quantity,
            unit_cost=source_line.unit_cost,
            price_source=source_line.price_source,
            supplier_part_number=supplier_line.part_number,
            discount_percent=source_line.discount_percent,
            expected_date=source_line.expected_date,
            vat_code_id=source_line.vat_code_id,
            vat_rate_pct=source_line.vat_rate_pct,
            net_amount=source_line.net_amount,
            vat_amount=source_line.vat_amount,
            gross_amount=source_line.gross_amount,
            quantity_received=ZERO,
            quantity_closed=ZERO,
            quantity_invoiced=ZERO,
        )
        supplier_line.own_incoterm(IncotermChoice.of(order)).store_on(row)
        row.copy_map_from(source_line)
        self._session.add(row)
        self._session.flush()
        return row

    def _clone_charge(
        self, order: PurchaseOrder, line_number: int, source_charge: PurchaseOrderCharge
    ) -> PurchaseOrderCharge:
        """Copy one stored charge snapshot, resetting its source linkage."""

        row = PurchaseOrderCharge(
            purchase_order_id=order.id,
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
        purchase_order_id: uuid.UUID,
        *,
        expected_version: int | None = None,
        supplier_id: uuid.UUID | _Unset | None = UNSET,
        warehouse_id: uuid.UUID | _Unset | None = UNSET,
        order_date: date | _Unset | None = UNSET,
        payment_term_id: uuid.UUID | _Unset | None = UNSET,
        incoterm: IncotermChoice | _Unset = UNSET,
        reference: str | _Unset | None = UNSET,
        lines: builtins.list[LineInput] | _Unset | None = UNSET,
        charges: builtins.list[ChargeInput] | _Unset | None = UNSET,
        currency_code: str | _Unset | None = UNSET,
        exchange_rate: Decimal | int | str | _Unset | None = UNSET,
        rate_source: str | _Unset | None = UNSET,
        forward_contract_ref: str | _Unset | None = UNSET,
        request_id: str | None = None,
        today: date | None = None,
    ) -> PurchaseOrder:
        """Replace an order's header/lines/charges in 10/20/30 (status never changes)."""

        login, _user_id, permissions = _actor_parts(self._session, actor)
        order, old_lines, old_charges = self._lock(purchase_order_id)
        if order.status not in _EDITABLE_STATUSES:
            raise ConflictError(
                f"A purchase order at status {order.status} ({order.status_label}) is locked "
                "and cannot be edited.",
                details={"field": "status", "reason": "order_locked"},
            )
        if expected_version is not None and expected_version != order.version:
            raise ConflictError(
                f"If-Match does not match the current version ({order.version}).",
                details={"field": "If-Match", "reason": "stale_version"},
            )
        strict = order.status in (20, 30)
        hint = strict
        before = self._snapshot(order, old_lines)

        old_supplier_id = order.supplier_id
        old_currency = order.currency_code
        old_warehouse_id = order.warehouse_id
        effective_supplier_id = old_supplier_id if isinstance(supplier_id, _Unset) else supplier_id
        effective_warehouse_id = (
            old_warehouse_id if isinstance(warehouse_id, _Unset) else warehouse_id
        )
        if isinstance(order_date, _Unset):
            effective_date = order.order_date
        else:
            effective_date = order_date or today or date.today()
        effective_reference = (
            order.reference if isinstance(reference, _Unset) else self._clean_reference(reference)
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
            # 32B D-B5: the four fields lock once the order is confirmed.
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

        supplier = self._load_supplier(effective_supplier_id, strict=strict, hint=hint)
        warehouse = self._load_warehouse(effective_warehouse_id, strict=strict, hint=hint)
        effective_term_id = self._resolve_payment_term_on_update(
            payment_term_id, order, strict=strict, hint=hint
        )

        supplier_changed = effective_supplier_id != old_supplier_id
        if isinstance(incoterm, _Unset) and not supplier_changed:
            terms = IncotermChoice.of(order)
        else:
            terms = self._order_incoterm(incoterm, supplier, held=IncotermChoice.of(order))

        replacing_lines = not isinstance(lines, _Unset)
        input_lines: builtins.list[LineInput] = (
            [] if isinstance(lines, _Unset) or lines is None else lines
        )
        prepared: builtins.list[_PreparedLine] = []
        preserved_ids: builtins.list[uuid.UUID] = []
        same_terms = not supplier_changed and order.currency_code == old_currency
        found = self._supplier_lines.find(
            supplier_id=effective_supplier_id,
            warehouse_id=effective_warehouse_id,
            product_ids=[
                line.product_id for line in (input_lines if replacing_lines else old_lines)
            ],
        )
        if replacing_lines:
            # Source stamps (X-27) survive wholesale replacement: a line
            # matched by line_id must keep its existing stamps. Omitting
            # them preserves them (the PO screens never send them);
            # supplying different ones rejects. New lines may stamp fresh.
            old_by_id = {old_line.id: old_line for old_line in old_lines}
            stamped_lines: builtins.list[LineInput] = []
            for position, raw_line in enumerate(input_lines, start=1):
                supplied = _source_stamp(raw_line, position)
                existing_line = (
                    old_by_id.get(raw_line.line_id) if raw_line.line_id is not None else None
                )
                if existing_line is None:
                    stamped_lines.append(raw_line)
                    continue
                existing_stamp = (
                    (
                        existing_line.source_document_type,
                        existing_line.source_document_id,
                        existing_line.source_line_id,
                    )
                    if existing_line.source_document_type is not None
                    else None
                )
                if supplied is not None and supplied != existing_stamp:
                    raise UnprocessableError(
                        f"Line {position}: source stamps do not match the existing line "
                        "and cannot be changed.",
                        details={
                            "field": "source_document_type",
                            "line": position,
                            "reason": "source_stamp_mismatch",
                        },
                    )
                if supplied is None and existing_stamp is not None:
                    raw_line = replace(
                        raw_line,
                        source_document_type=existing_stamp[0],
                        source_document_id=existing_stamp[1],
                        source_line_id=existing_stamp[2],
                    )
                stamped_lines.append(raw_line)
            input_lines = stamped_lines
            prices = self._line_prices(
                input_lines,
                supplier_id=effective_supplier_id,
                currency_code=order.currency_code,
                order_id=order.id,
                held=old_by_id,
                same_terms=same_terms,
            )
            prepared = [
                self._prepare_line(
                    line,
                    index=index,
                    supplier=supplier,
                    supplier_id=effective_supplier_id,
                    warehouse_id=effective_warehouse_id,
                    order_date=effective_date,
                    strict=strict,
                    hint=hint,
                    permissions=permissions,
                    minor_units=minor_units,
                    price=prices[index - 1],
                    supplier_line=found[line.product_id],
                    order_incoterm=terms,
                    held=old_by_id.get(line.line_id) if line.line_id is not None else None,
                    same_supplier=not supplier_changed,
                )
                for index, line in enumerate(input_lines, start=1)
            ]
            preserved_ids = self._check_closed_lines_frozen(order, old_lines, input_lines, prepared)

        elif not same_terms:
            self._reprice_stored_lines(
                order, old_lines, supplier_id=effective_supplier_id, minor_units=minor_units
            )
        if supplier_changed and not replacing_lines:
            for old_line in old_lines:
                if not _is_frozen(old_line):
                    old_line.supplier_part_number = found[old_line.product_id].part_number
                    found[old_line.product_id].own_incoterm(terms).store_on(old_line)

        if strict:
            self._require_strict_header(
                supplier=supplier,
                warehouse=warehouse,
                line_count=len(prepared) if replacing_lines else len(old_lines),
                strict=True,
                hint=hint,
            )

        # On-order deltas for a confirmed order, captured before any mutation.
        deltas: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        if order.status == 30 and old_warehouse_id is not None:
            old_agg = self._stock_quantities(old_lines, old_warehouse_id)
            if replacing_lines:
                new_agg = self._prepared_stock_quantities(prepared, effective_warehouse_id)
            elif effective_warehouse_id is not None and effective_warehouse_id != old_warehouse_id:
                new_agg = self._stock_quantities(old_lines, effective_warehouse_id)
            else:
                new_agg = old_agg
            for key in set(old_agg) | set(new_agg):
                delta = new_agg.get(key, ZERO) - old_agg.get(key, ZERO)
                if delta != 0:
                    deltas[key] = delta

        # Header + snapshots (supplier/warehouse snapshots refresh on change).
        order.supplier_id = effective_supplier_id
        order.warehouse_id = effective_warehouse_id
        order.order_date = effective_date
        order.payment_term_id = effective_term_id
        order.reference = effective_reference
        terms.store_on(order)
        if supplier_changed:
            self._snapshot_supplier(order, supplier)
        if effective_warehouse_id != old_warehouse_id:
            self._snapshot_warehouse(order, warehouse)

        # Lines: preserved closed rows stay untouched; the rest replace wholesale.
        line_rows: builtins.list[PurchaseOrderLine] = []
        if replacing_lines:
            preserved = {line.id: line for line in old_lines if line.id in set(preserved_ids)}
            # Match preserved rows to their input positions before renumbering.
            preserved_by_input: dict[int, PurchaseOrderLine] = {}
            for position, raw in enumerate(input_lines):
                if raw.line_id is not None and raw.line_id in preserved:
                    preserved_by_input[position] = preserved[raw.line_id]
            if not preserved_by_input and preserved:
                for position, old_line in enumerate(old_lines):
                    if old_line.id in preserved and position < len(prepared):
                        preserved_by_input[position] = old_line
            for old_line in old_lines:
                if old_line.id not in preserved:
                    self._session.delete(old_line)
            self._session.flush()
            # Two-phase renumber so preserved rows never collide mid-flush.
            for position, kept in preserved_by_input.items():
                kept.line_number = 100000 + position
            self._session.flush()
            for position, item in enumerate(prepared):
                kept_row: PurchaseOrderLine | None = preserved_by_input.get(position)
                if kept_row is not None:
                    kept_row.line_number = position + 1
                    line_rows.append(kept_row)
                else:
                    line_rows.append(self._add_line(order, position + 1, item))
            self._session.flush()
        else:
            line_rows = old_lines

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
                purchase_order_id=order.id,
                basis_lines=basis,
                order_date=effective_date,
                login=login,
                permissions=permissions,
            )

        if deltas:
            self._apply_on_order_deltas(deltas, login=login)
        self._recompute_totals(order, line_rows, charge_rows, minor_units=minor_units)
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_order.updated",
            entity_type="purchase_order",
            entity_id=str(order.id),
            before=before,
            after=self._snapshot(order, line_rows),
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    # -- enter / plan / confirm -------------------------------------------------------

    def plan(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> PurchaseOrder:
        """Move 20 Entered → 10 Planned so incomplete work can be saved (P2P-06).

        Demotion runs no completeness validation: the stored order is valid at
        20 by definition, and incomplete edits afterwards go through PATCH in
        10. Strict-save errors in 20/30 point users here.
        """

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, _lines, _charges = self._lock(purchase_order_id)
        if order.status != 20:
            raise ConflictError(
                f"Only an Entered (20) purchase order can be returned to Planned; this "
                f"order is {order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_entered"},
            )
        order.status = 10
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record_state_change(
            actor=login,
            entity_type="purchase_order",
            entity_id=str(order.id),
            from_status=20,
            to_status=10,
            action="purchase_order.planned",
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PurchaseOrderPlanned",
            aggregate_type="purchase_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "status": 10,
                "planned_by": login,
            },
            deduplication_key=f"purchase-order-planned:{order.id}:{order.version}",
        )
        self._session.flush()
        return self._load(order.id)

    def enter(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> PurchaseOrder:
        """Move 10 Planned → 20 Entered after full strict validation (P2P-06)."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(purchase_order_id)
        if order.status != 10:
            raise ConflictError(
                f"Only a Planned (10) purchase order can be entered; this order is "
                f"{order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_planned"},
            )
        supplier = self._load_supplier(order.supplier_id, strict=True, hint=False)
        warehouse = self._load_warehouse(order.warehouse_id, strict=True, hint=False)
        self._require_strict_header(
            supplier=supplier, warehouse=warehouse, line_count=len(lines), strict=True, hint=False
        )
        self._validate_stored_lines_strict(order, lines)
        self._require_valid_payment_term(order.payment_term_id, strict=True, hint=False)
        order.status = 20
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record_state_change(
            actor=login,
            entity_type="purchase_order",
            entity_id=str(order.id),
            from_status=10,
            to_status=20,
            action="purchase_order.entered",
            request_id=request_id,
        )
        self._session.flush()
        return self._load(order.id)

    def confirm(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        request_id: str | None = None,
    ) -> PurchaseOrder:
        """Move 20 Entered → 30 Confirmed and add on-order quantities (P2I-14).

        No approval check and no email: confirmation is recorded with the
        actor, and sending/printing stays the user's action (09 decision).
        """

        login, user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(purchase_order_id)
        if order.status != 20:
            raise ConflictError(
                f"Only an Entered (20) purchase order can be confirmed; this order is "
                f"{order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_entered"},
            )
        supplier = self._load_supplier(order.supplier_id, strict=True, hint=False)
        warehouse = self._load_warehouse(order.warehouse_id, strict=True, hint=False)
        self._require_strict_header(
            supplier=supplier, warehouse=warehouse, line_count=len(lines), strict=True, hint=False
        )
        self._validate_stored_lines_strict(order, lines)
        self._require_valid_payment_term(order.payment_term_id, strict=True, hint=False)
        assert warehouse is not None
        deltas = self._stock_quantities(lines, warehouse.id)
        self._apply_on_order_deltas(deltas, login=login)
        now = datetime.now(UTC)
        order.status = 30
        order.confirmed_by = login
        order.confirmed_by_user_id = user_id
        order.confirmed_at = now
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record_state_change(
            actor=login,
            entity_type="purchase_order",
            entity_id=str(order.id),
            from_status=20,
            to_status=30,
            action="purchase_order.confirmed",
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PurchaseOrderConfirmed",
            aggregate_type="purchase_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "supplier_id": str(order.supplier_id),
                "warehouse_id": str(order.warehouse_id),
                "grand_total": str(order.grand_total),
                "confirmed_by": login,
            },
            deduplication_key=f"purchase-order-confirmed:{order.id}",
        )
        self._session.flush()
        return self._load(order.id)

    # -- cancel ---------------------------------------------------------------------

    def cancel(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> PurchaseOrder:
        """Cancel from 10/20/30 with no receipts; from 30 release on-order."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        clean_reason = self._clean_reason(reason, field="reason")
        order, lines, _charges = self._lock(purchase_order_id)
        if order.status not in _EDITABLE_STATUSES:
            raise ConflictError(
                f"A purchase order at status {order.status} ({order.status_label}) cannot "
                "be cancelled.",
                details={"field": "status", "reason": "not_cancellable"},
            )
        total_received = sum((line.quantity_received for line in lines), ZERO)
        if total_received > 0:
            raise UnprocessableError(
                "A purchase order with received quantity cannot be cancelled.",
                details={"field": "status", "reason": "already_received"},
            )
        if order.status == 30 and order.warehouse_id is not None:
            deltas = {
                key: -qty for key, qty in self._open_remainders(lines, order.warehouse_id).items()
            }
            if deltas:
                self._apply_on_order_deltas(deltas, login=login)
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
            action="purchase_order.cancelled",
            entity_type="purchase_order",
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
            event_type="PurchaseOrderCancelled",
            aggregate_type="purchase_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "reason": clean_reason,
                "cancelled_by": login,
            },
            deduplication_key=f"purchase-order-cancelled:{order.id}",
        )
        self._session.flush()
        return self._load(order.id)

    # -- close short ------------------------------------------------------------------

    def close_short_line(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        line_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> PurchaseOrder:
        """Close one line's whole open remainder short (30/40 only)."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        clean_reason = self._clean_reason(reason, field="reason")
        order, lines, _charges = self._lock(purchase_order_id)
        self._require_closable(order)
        line = next((row for row in lines if row.id == line_id), None)
        if line is None:
            raise NotFoundError("Purchase order line not found.")
        if line.open_quantity <= 0:
            raise UnprocessableError(
                f"Purchase order line {line.line_number} has no open quantity left to close short.",
                details={"field": "line_id", "reason": "nothing_open"},
            )
        self._close_lines(order, [line], reason=clean_reason, login=login, request_id=request_id)
        self._maybe_mark_closed(
            order, lines, login=login, previous_status=order.status, request_id=request_id
        )
        order.version += 1
        order.updated_by = login
        self._session.flush()
        return self._load(order.id)

    def close_short_order(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> PurchaseOrder:
        """Close every open line short and move the order to 90 Closed (30/40)."""

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        clean_reason = self._clean_reason(reason, field="reason")
        order, lines, _charges = self._lock(purchase_order_id)
        self._require_closable(order)
        open_lines = [line for line in lines if line.open_quantity > 0]
        if not open_lines:
            raise UnprocessableError(
                "This purchase order has no open quantity left to close short.",
                details={"field": "status", "reason": "nothing_open"},
            )
        self._close_lines(
            order, open_lines, reason=clean_reason, login=login, request_id=request_id
        )
        now = datetime.now(UTC)
        order.status = 90
        order.closed_by = login
        order.closed_at = now
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_order.closed_short",
            entity_type="purchase_order",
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
            event_type="PurchaseOrderClosedShort",
            aggregate_type="purchase_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "reason": clean_reason,
                "closed_by": login,
                "lines_closed": len(open_lines),
            },
            deduplication_key=f"purchase-order-closed-short:{order.id}",
        )
        self._session.flush()
        return self._load(order.id)

    # -- goods receipt progress (feature 10, P2P-09..12) ------------------------------
    #
    # Feature 10 posting must never write ``purchase_order*`` rows or
    # ``product_warehouse.on_order_qty`` directly (one aggregate, one write
    # path, X-12). It locks the order through ``lock_for_receipt`` for
    # validation, posts stock and the GRNI journal, then calls
    # ``record_receipt_progress`` inside the same transaction: this method is
    # the only place receipt quantities move the PO counters, on-order
    # quantities and the 30/40/50 status.

    def lock_for_receipt(
        self, purchase_order_id: uuid.UUID
    ) -> tuple[PurchaseOrder, builtins.list[PurchaseOrderLine], builtins.list[PurchaseOrderCharge]]:
        """Row-lock an order's header/lines/charges for a goods receipt."""

        return self._lock(purchase_order_id)

    def record_receipt_progress(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        deltas: dict[uuid.UUID, Decimal],
        request_id: str | None = None,
        goods_receipt_number: str | None = None,
    ) -> PurchaseOrder:
        """Apply signed received-quantity deltas and roll the order status.

        Positive deltas record a receipt (feature 10 posting); negative
        deltas record its reversal. On-order quantities for stock lines move
        by the change in open quantity (``quantity`` minus received minus
        closed-short), capped at zero open, so an over-receipt never drives
        on-order negative and a reversal never restores more than the open
        quantity it reopens. The status becomes 50 when every line's
        received plus closed-short meets the ordered quantity, 40 while any
        received quantity remains, and otherwise returns to 30.
        """

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(purchase_order_id)
        if order.status not in (30, 40, 50):
            raise ConflictError(
                f"A purchase order at status {order.status} ({order.status_label}) cannot "
                "record receipt progress.",
                details={"field": "status", "reason": "not_receivable"},
            )
        assert order.warehouse_id is not None
        previous_status = order.status
        by_id = {line.id: line for line in lines}
        on_order_deltas: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        applied: builtins.list[dict[str, Any]] = []
        for line_id in sorted(
            deltas, key=lambda value: by_id[value].line_number if value in by_id else 0
        ):
            delta = deltas[line_id]
            if delta == 0:
                continue
            line = by_id.get(line_id)
            if line is None:
                raise NotFoundError("Purchase order line not found.")
            before_received = line.quantity_received
            after_received = before_received + delta
            if after_received < 0:
                raise UnprocessableError(
                    f"Purchase order line {line.line_number}: received quantity would go "
                    f"negative ({before_received} + {delta}).",
                    details={"field": "quantity_received", "reason": "received_negative"},
                )
            if line.is_stock_line:
                if delta > 0:
                    moved = min(delta, max(line.open_quantity, ZERO))
                    if moved:
                        key = (line.product_id, order.warehouse_id)
                        on_order_deltas[key] = on_order_deltas.get(key, ZERO) - moved
                else:
                    open_after = line.quantity - after_received - line.quantity_closed
                    moved = min(-delta, max(open_after, ZERO))
                    if moved:
                        key = (line.product_id, order.warehouse_id)
                        on_order_deltas[key] = on_order_deltas.get(key, ZERO) + moved
            line.quantity_received = after_received
            applied.append(
                {
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_received_before": str(before_received),
                    "quantity_received_after": str(after_received),
                    "delta": str(delta),
                }
            )
        if lines and all(
            line.quantity_received + line.quantity_closed >= line.quantity for line in lines
        ):
            order.status = 50
        elif any(line.quantity_received > 0 for line in lines):
            order.status = 40
        else:
            order.status = 30
        if on_order_deltas:
            self._apply_on_order_deltas(on_order_deltas, login=login)
        order.version += 1
        order.updated_by = login
        self._session.flush()
        self._audit.record(
            actor=login,
            action="purchase_order.receipt_recorded"
            if any(item["delta"].startswith("-") is False for item in applied)
            else "purchase_order.receipt_reversed",
            entity_type="purchase_order",
            entity_id=str(order.id),
            before={"status": previous_status},
            after={
                "status": order.status,
                "goods_receipt_number": goods_receipt_number,
                "lines": applied,
            },
            source_document_type="GOODS_RECEIPT" if goods_receipt_number else None,
            source_document_id=goods_receipt_number,
            request_id=request_id,
        )
        if order.status != previous_status:
            self._audit.record_state_change(
                actor=login,
                entity_type="purchase_order",
                entity_id=str(order.id),
                from_status=previous_status,
                to_status=order.status,
                action="purchase_order.receipt_status_changed",
                source_document_type="GOODS_RECEIPT" if goods_receipt_number else None,
                source_document_id=goods_receipt_number,
                request_id=request_id,
            )
        self._outbox.add(
            event_type="PurchaseOrderReceiptProgress",
            aggregate_type="purchase_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "status": order.status,
                "goods_receipt_number": goods_receipt_number,
                "lines": applied,
            },
            deduplication_key=(
                f"purchase-order-receipt-progress:{goods_receipt_number}:{order.id}:{order.version}"
                if goods_receipt_number
                else f"purchase-order-receipt-progress:{order.id}:{order.version}"
            ),
        )
        self._session.flush()
        return self._load(order.id)

    # -- purchase invoice progress (feature 11, P2P-17..20) ---------------------------
    #
    # Recording a purchase invoice must never write ``purchase_order*`` rows
    # directly (one aggregate, one write path, X-12). It locks the order
    # through ``lock_for_invoice`` for validation, posts its journal, then
    # calls ``record_invoice_progress`` inside the same transaction: this
    # method is the only place invoiced quantities move the PO line counters
    # (``quantity_invoiced``). Invoicing never changes the order status —
    # fulfilment status is driven by receipts (40/50) and the manual close.

    def lock_for_invoice(
        self, purchase_order_id: uuid.UUID
    ) -> tuple[PurchaseOrder, builtins.list[PurchaseOrderLine], builtins.list[PurchaseOrderCharge]]:
        """Row-lock an order's header/lines/charges for a purchase invoice."""

        return self._lock(purchase_order_id)

    def record_invoice_progress(
        self,
        actor: str | ActorContext,
        purchase_order_id: uuid.UUID,
        *,
        deltas: dict[uuid.UUID, Decimal],
        request_id: str | None = None,
        purchase_invoice_number: str | None = None,
    ) -> PurchaseOrder:
        """Apply signed invoiced-quantity deltas to the PO line counters.

        Positive deltas record a purchase invoice (feature 11); negative
        deltas roll it back on void. The cumulative counter may never go
        negative. The order status is left untouched.
        """

        login, _user_id, _permissions = _actor_parts(self._session, actor)
        order, lines, _charges = self._lock(purchase_order_id)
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
                raise NotFoundError("Purchase order line not found.")
            before_invoiced = line.quantity_invoiced
            after_invoiced = before_invoiced + delta
            if after_invoiced < 0:
                raise UnprocessableError(
                    f"Purchase order line {line.line_number}: invoiced quantity would go "
                    f"negative ({before_invoiced} + {delta}).",
                    details={"field": "quantity_invoiced", "reason": "invoiced_negative"},
                )
            line.quantity_invoiced = after_invoiced
            applied.append(
                {
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_invoiced_before": str(before_invoiced),
                    "quantity_invoiced_after": str(after_invoiced),
                    "delta": str(delta),
                }
            )
        order.version += 1
        order.updated_by = login
        self._session.flush()
        is_reversal = any(Decimal(item["delta"]) < 0 for item in applied)
        self._audit.record(
            actor=login,
            action="purchase_order.invoice_progress_reversed"
            if is_reversal
            else "purchase_order.invoice_progress_recorded",
            entity_type="purchase_order",
            entity_id=str(order.id),
            after={
                "status": order.status,
                "purchase_invoice_number": purchase_invoice_number,
                "lines": applied,
            },
            source_document_type="PURCHASE_INVOICE" if purchase_invoice_number else None,
            source_document_id=purchase_invoice_number,
            request_id=request_id,
        )
        self._outbox.add(
            event_type="PurchaseOrderInvoiceProgress",
            aggregate_type="purchase_order",
            aggregate_id=str(order.id),
            payload={
                "document_number": order.document_number,
                "status": order.status,
                "purchase_invoice_number": purchase_invoice_number,
                "lines": applied,
            },
            deduplication_key=(
                f"purchase-order-invoice-progress:{purchase_invoice_number}:{order.id}:{order.version}"
                if purchase_invoice_number
                else f"purchase-order-invoice-progress:{order.id}:{order.version}"
            ),
        )
        self._session.flush()
        return self._load(order.id)

    # -- internal: loading / locking ---------------------------------------------------

    def _load(self, purchase_order_id: uuid.UUID) -> PurchaseOrder:
        # A prior load in this session (e.g. the PATCH route's version check)
        # can leave a stale lines/charges collection whose rows were deleted
        # and replaced during the write; expire before reloading so the
        # presenter sees exactly what was flushed.
        existing = self._session.get(PurchaseOrder, purchase_order_id)
        if existing is not None:
            self._session.expire(existing, ["lines", "charges"])
        order = self._session.execute(
            select(PurchaseOrder)
            .where(PurchaseOrder.id == purchase_order_id)
            .options(selectinload(PurchaseOrder.lines), selectinload(PurchaseOrder.charges))
        ).scalar_one_or_none()
        if order is None:
            raise NotFoundError("Purchase order not found.")
        return order

    def _lock(
        self, purchase_order_id: uuid.UUID
    ) -> tuple[PurchaseOrder, builtins.list[PurchaseOrderLine], builtins.list[PurchaseOrderCharge]]:
        order = self._session.execute(
            select(PurchaseOrder).where(PurchaseOrder.id == purchase_order_id).with_for_update()
        ).scalar_one_or_none()
        if order is None:
            raise NotFoundError("Purchase order not found.")
        lines = builtins.list(
            self._session.execute(
                select(PurchaseOrderLine)
                .where(PurchaseOrderLine.purchase_order_id == order.id)
                .order_by(PurchaseOrderLine.line_number)
            )
            .scalars()
            .all()
        )
        charges = builtins.list(
            self._session.execute(
                select(PurchaseOrderCharge)
                .where(PurchaseOrderCharge.purchase_order_id == order.id)
                .order_by(PurchaseOrderCharge.line_number)
            )
            .scalars()
            .all()
        )
        return order, lines, charges

    # -- internal: header validation ------------------------------------------------------

    @staticmethod
    def _validate_status(status: int) -> int:
        if status not in PURCHASE_ORDER_STATUSES:
            raise UnprocessableError(
                f"status must be one of {', '.join(str(s) for s in PURCHASE_ORDER_STATUSES)}.",
                details={"field": "status"},
            )
        return status

    def _load_supplier(
        self, supplier_id: uuid.UUID | None, *, strict: bool, hint: bool
    ) -> Supplier | None:
        if supplier_id is None:
            return None
        supplier = self._session.get(Supplier, supplier_id)
        if supplier is None:
            raise UnprocessableError(
                self._with_hint("Supplier does not exist.", hint),
                details={"field": "supplier_id"},
            )
        if strict and not supplier.is_active:
            raise UnprocessableError(
                self._with_hint(
                    f"Supplier {supplier.code!r} is inactive and cannot be used on a "
                    "purchase order.",
                    hint,
                ),
                details={"field": "supplier_id", "reason": "inactive_supplier"},
            )
        return supplier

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
                    "purchase order.",
                    hint,
                ),
                details={"field": "warehouse_id", "reason": "inactive_warehouse"},
            )
        return warehouse

    def _require_strict_header(
        self,
        *,
        supplier: Supplier | None,
        warehouse: Warehouse | None,
        line_count: int,
        strict: bool,
        hint: bool,
    ) -> None:
        if not strict:
            return
        if supplier is None:
            raise UnprocessableError(
                self._with_hint("A purchase order needs a supplier.", hint),
                details={"field": "supplier_id"},
            )
        if warehouse is None:
            raise UnprocessableError(
                self._with_hint("A purchase order needs a warehouse.", hint),
                details={"field": "warehouse_id"},
            )
        if line_count < 1:
            raise UnprocessableError(
                self._with_hint("A purchase order needs at least one line.", hint),
                details={"field": "lines"},
            )

    def _resolve_payment_term_on_create(
        self,
        payment_term_id: uuid.UUID | _Unset | None,
        supplier: Supplier | None,
        *,
        strict: bool,
    ) -> uuid.UUID | None:
        if isinstance(payment_term_id, _Unset):
            return supplier.payment_term_id if supplier is not None else None
        self._require_valid_payment_term(payment_term_id, strict=strict, hint=False)
        return payment_term_id

    def _resolve_payment_term_on_update(
        self,
        payment_term_id: uuid.UUID | _Unset | None,
        order: PurchaseOrder,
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
    def _snapshot_supplier(order: PurchaseOrder, supplier: Supplier | None) -> None:
        order.supplier_code = supplier.code if supplier is not None else None
        order.supplier_name = supplier.name if supplier is not None else None
        order.supplier_address_line1 = supplier.address_line1 if supplier is not None else None
        order.supplier_address_line2 = supplier.address_line2 if supplier is not None else None
        order.supplier_city = supplier.city if supplier is not None else None
        order.supplier_county = supplier.county if supplier is not None else None
        order.supplier_postcode = supplier.postcode if supplier is not None else None
        order.supplier_country_code = supplier.country_code if supplier is not None else None

    @staticmethod
    def _snapshot_warehouse(order: PurchaseOrder, warehouse: Warehouse | None) -> None:
        order.warehouse_code = warehouse.code if warehouse is not None else None
        order.warehouse_name = warehouse.name if warehouse is not None else None
        order.goods_in_instructions = (
            warehouse.goods_in_instructions if warehouse is not None else None
        )

    def _order_incoterm(
        self,
        incoterm: IncotermChoice | _Unset,
        supplier: Supplier | None,
        *,
        held: IncotermChoice = NO_INCOTERM,
    ) -> IncotermChoice:
        """The order's delivery terms: the ones sent, or the supplier's own.

        The supplier's own are copied as they are, even when their rule has since
        been deactivated, because they are what was agreed.
        """

        if isinstance(incoterm, _Unset):
            return IncotermChoice.of(supplier) if supplier is not None else NO_INCOTERM
        return IncotermService(self._session).checked(incoterm, held=held)

    def _validate_stored_lines_strict(
        self, order: PurchaseOrder, lines: builtins.list[PurchaseOrderLine]
    ) -> None:
        """Re-validate stored snapshots for enter/confirm (masters may have moved)."""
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
            if line.expected_date is None:
                raise UnprocessableError(
                    f"Line {index}: an expected date is required.",
                    details={"field": "expected_date", "line": index},
                )
            if line.vat_code_id is None or line.vat_rate_pct is None:
                raise UnprocessableError(
                    f"Line {index}: VAT code and rate must be resolved.",
                    details={"field": "vat_code_id", "line": index},
                )
        _ = order

    # -- internal: line prices (SIT-03, SIT-04) ------------------------------------------------

    def _line_prices(
        self,
        lines: builtins.list[LineInput],
        *,
        supplier_id: uuid.UUID | None,
        currency_code: str,
        order_id: uuid.UUID | None = None,
        held: dict[uuid.UUID, PurchaseOrderLine] | None = None,
        same_terms: bool = True,
    ) -> builtins.list[PurchasePrice | None]:
        """Return each line's price in order; None where nothing has one."""

        settled: builtins.list[PurchasePrice | None] = []
        for line in lines:
            old = (held or {}).get(line.line_id) if line.line_id is not None else None
            if line.unit_cost is not None and line.price_source is not None:
                settled.append(PurchasePrice(line.unit_cost, line.price_source))
                continue
            frozen = old is not None and _is_frozen(old)
            settled.append(
                settle_price(
                    sent=line.unit_cost,
                    find_again=line.find_price and not frozen,
                    held=PurchasePrice(old.unit_cost, old.price_source) if old else None,
                    same_basis=frozen
                    or (same_terms and old is not None and old.product_id == line.product_id),
                )
            )
        found = PurchasePricingService(self._session).resolve(
            supplier_id=supplier_id,
            product_ids=[
                line.product_id for line, price in zip(lines, settled, strict=True) if price is None
            ],
            currency_code=currency_code,
            exclude_order_id=order_id,
        )
        return [
            price or found.get(line.product_id) for line, price in zip(lines, settled, strict=True)
        ]

    def _reprice_stored_lines(
        self,
        order: PurchaseOrder,
        lines: builtins.list[PurchaseOrderLine],
        *,
        supplier_id: uuid.UUID | None,
        minor_units: int,
    ) -> None:
        """Find prices again when only the supplier or currency of an order changes."""

        prices = self._line_prices(
            [
                LineInput(product_id=line.product_id, quantity=line.quantity, line_id=line.id)
                for line in lines
            ],
            supplier_id=supplier_id,
            currency_code=order.currency_code,
            order_id=order.id,
            held={line.id: line for line in lines},
            same_terms=False,
        )
        for line, price in zip(lines, prices, strict=True):
            if price is None:
                raise UnprocessableError(
                    f"Line {line.line_number}: no price was found for {line.product_sku!r}. "
                    "Enter a unit cost.",
                    details={
                        "field": "unit_cost",
                        "line": line.line_number,
                        "reason": "no_price",
                    },
                )
            if price.unit_cost == line.unit_cost:
                line.price_source = price.source
                continue
            net = line_net(
                line.quantity, price.unit_cost, line.discount_percent, minor_units=minor_units
            )
            vat = line_vat(net, line.vat_rate_pct or ZERO, minor_units=minor_units)
            line.unit_cost = price.unit_cost
            line.price_source = price.source
            line.net_amount = net
            line.vat_amount = vat
            line.gross_amount = line_gross(net, vat, minor_units=minor_units)

    # -- internal: line preparation ---------------------------------------------------------

    def _prepare_line(
        self,
        line: LineInput,
        *,
        index: int,
        supplier: Supplier | None,
        supplier_id: uuid.UUID | None,
        warehouse_id: uuid.UUID | None,
        order_date: date,
        strict: bool,
        hint: bool,
        permissions: frozenset[str],
        price: PurchasePrice | None,
        supplier_line: SupplierLine,
        order_incoterm: IncotermChoice,
        held: PurchaseOrderLine | None = None,
        same_supplier: bool = True,
        minor_units: int = 2,
    ) -> _PreparedLine:
        label = f"Line {index}"
        _source_stamp(line, index)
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
        uom = self._session.get(Uom, product.uom_id)
        precision = uom.precision if uom is not None else 4
        try:
            quantity = validate_quantity_precision(
                line.quantity, precision, allow_zero=False, allow_negative=False
            )
        except QuantityError as exc:
            raise UnprocessableError(
                self._with_hint(f"{label}: {exc}", hint),
                details={"field": "quantity", "line": index},
            ) from exc
        if price is None:
            raise UnprocessableError(
                self._with_hint(
                    f"{label}: no price was found for {product.sku!r}. Enter a unit cost.", hint
                ),
                details={"field": "unit_cost", "line": index, "reason": "no_price"},
            )
        try:
            unit_cost = to_money(price.unit_cost)
            discount = to_money(line.discount_percent)
        except MoneyError as exc:
            raise UnprocessableError(
                self._with_hint(f"{label}: {exc}", hint),
                details={"field": "unit_cost", "line": index},
            ) from exc
        if unit_cost < 0:
            raise UnprocessableError(
                self._with_hint(f"{label}: unit_cost must not be negative.", hint),
                details={"field": "unit_cost", "line": index},
            )
        if discount < ZERO or discount > HUNDRED:
            raise UnprocessableError(
                self._with_hint(f"{label}: discount_percent must be between 0 and 100.", hint),
                details={"field": "discount_percent", "line": index},
            )
        expected_date = line.expected_date
        if expected_date is None and not (held is not None and _is_frozen(held)):
            expected_date = supplier_line.expected_date(order_date)
        if strict and expected_date is None:
            raise UnprocessableError(
                self._with_hint(f"{label}: an expected date is required.", hint),
                details={"field": "expected_date", "line": index},
            )
        vat_code, vat_rate = self._resolve_vat(
            explicit_id=line.vat_code_id,
            product=product,
            supplier=supplier,
            order_date=order_date,
            index=index,
            hint=hint,
        )
        dimension_map = self._resolve_dimensions(
            product=product,
            supplier_id=supplier_id,
            warehouse_id=warehouse_id,
            raw=line.dimensions,
            permissions=permissions,
            index=index,
            hint=hint,
        )
        # An unchanged line keeps what it took from the supplier item (SIT-05).
        if held is not None and same_supplier and held.product_id == product.id:
            part_number = held.supplier_part_number
            line_incoterm = IncotermChoice.of(held)
        else:
            part_number = supplier_line.part_number
            line_incoterm = supplier_line.own_incoterm(order_incoterm)
        product_type = self._session.get(ProductType, product.type_code)
        type_code = product_type.code if product_type is not None else ""
        net = line_net(quantity, unit_cost, discount, minor_units=minor_units)
        vat = line_vat(net, vat_rate, minor_units=minor_units)
        return _PreparedLine(
            source=line,
            product=product,
            product_type_code=type_code,
            uom=uom,
            quantity=quantity,
            unit_cost=unit_cost,
            price_source=price.source,
            supplier_part_number=part_number,
            incoterm=line_incoterm,
            expected_date=expected_date,
            discount_percent=discount,
            vat_code=vat_code,
            vat_rate_pct=vat_rate,
            net_amount=net,
            vat_amount=vat,
            gross_amount=line_gross(net, vat, minor_units=minor_units),
            dimension_map=dimension_map,
        )

    def _resolve_vat(
        self,
        *,
        explicit_id: uuid.UUID | None,
        product: Product,
        supplier: Supplier | None,
        order_date: date,
        index: int,
        hint: bool,
    ) -> tuple[VatCode, Decimal]:
        """Explicit → product → supplier VAT (R2R-85); unusable defaults reject (R2R-87)."""

        chosen_id: uuid.UUID | None = None
        source = ""
        if explicit_id is not None:
            chosen_id, source = explicit_id, "line"
        elif product.vat_code_id is not None:
            chosen_id, source = product.vat_code_id, "product"
        elif supplier is not None and supplier.vat_code_id is not None:
            chosen_id, source = supplier.vat_code_id, "supplier"
        if chosen_id is None:
            raise UnprocessableError(
                self._with_hint(
                    f"Line {index}: no VAT code is set on the line, the product or the supplier.",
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
        if vat_code.applies_to not in {"PURCHASE", "BOTH"}:
            raise UnprocessableError(
                self._with_hint(
                    f"Line {index}: VAT code {vat_code.code!r} applies to "
                    f"{vat_code.applies_to} and cannot be used on a purchase order.",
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
        supplier_id: uuid.UUID | None,
        warehouse_id: uuid.UUID | None,
        raw: Any,
        permissions: frozenset[str],
        index: int,
        hint: bool,
    ) -> dict[str, str]:
        """Resolve master defaults, then overlay an explicit client map."""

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
                    supplier_id=supplier_id,
                    warehouse_id=warehouse_id,
                )
            )
            if outcome.value_id is not None:
                resolved_map[str(dimension.id)] = str(outcome.value_id)
        needs_override = any(
            explicit_map[dim_id] != resolved_map.get(dim_id) for dim_id in explicit_map
        )
        if needs_override and DIMENSION_OVERRIDE_PERMISSION not in permissions:
            raise PermissionDeniedError(
                "You do not have permission to override a dimension value on this line.",
                details={
                    "required_scope": DIMENSION_OVERRIDE_PERMISSION,
                    "field": "dimensions",
                    "line": index,
                },
            )
        return {**resolved_map, **explicit_map}

    def _add_line(
        self, order: PurchaseOrder, line_number: int, item: _PreparedLine
    ) -> PurchaseOrderLine:
        row = PurchaseOrderLine(
            purchase_order_id=order.id,
            line_number=line_number,
            product_id=item.product.id,
            product_sku=item.product.sku,
            product_description=item.product.description,
            product_type_code=item.product_type_code,
            uom_id=item.product.uom_id,
            uom_code=item.uom.code if item.uom is not None else "",
            gross_weight_kg=item.product.gross_weight_kg,
            unit_volume_m3=item.product.unit_volume_m3,
            quantity=item.quantity,
            unit_cost=item.unit_cost,
            price_source=item.price_source,
            supplier_part_number=item.supplier_part_number,
            discount_percent=item.discount_percent,
            expected_date=item.expected_date,
            vat_code_id=item.vat_code.id,
            vat_rate_pct=item.vat_rate_pct,
            net_amount=item.net_amount,
            vat_amount=item.vat_amount,
            gross_amount=item.gross_amount,
            quantity_received=ZERO,
            quantity_closed=ZERO,
            source_document_type=item.source.source_document_type,
            source_document_id=item.source.source_document_id,
            source_line_id=item.source.source_line_id,
        )
        item.incoterm.store_on(row)
        if item.dimension_map:
            write_dimension_map(row, item.dimension_map)
        self._session.add(row)
        self._session.flush()
        return row

    # -- internal: closed-line freeze ---------------------------------------------------------

    def _check_closed_lines_frozen(
        self,
        order: PurchaseOrder,
        old_lines: builtins.list[PurchaseOrderLine],
        inputs: builtins.list[LineInput],
        prepared: builtins.list[_PreparedLine],
    ) -> builtins.list[uuid.UUID]:
        """Closed-short (or received) lines must reappear unchanged; returns preserved ids."""

        by_id = {line.id: line for line in old_lines}
        any_ids = any(item.line_id is not None for item in inputs)
        matched: dict[uuid.UUID, int] = {}
        for position, item in enumerate(inputs):
            if item.line_id is not None:
                if item.line_id not in by_id:
                    raise UnprocessableError(
                        f"Line {position + 1}: line {item.line_id} does not belong to this "
                        "purchase order.",
                        details={"field": "id", "line": position + 1},
                    )
                matched[item.line_id] = position
        preserved: builtins.list[uuid.UUID] = []
        for old in old_lines:
            if not _is_frozen(old):
                continue
            matched_position: int | None = matched.get(old.id)
            if matched_position is None and not any_ids:
                # Positional fallback when the client echoes no ids at all.
                candidate = old_lines.index(old)
                matched_position = candidate if candidate < len(inputs) else None
            if matched_position is None or matched_position >= len(prepared):
                raise ConflictError(
                    f"Purchase order line {old.line_number} is closed and cannot be removed "
                    "by an edit.",
                    details={"field": "lines", "line": old.line_number, "reason": "closed_line"},
                )
            prepared_item = prepared[matched_position]
            changed = (
                prepared_item.product.id != old.product_id
                or prepared_item.quantity != old.quantity
                or prepared_item.unit_cost != old.unit_cost
                or prepared_item.discount_percent != old.discount_percent
                or prepared_item.expected_date != old.expected_date
                or prepared_item.vat_code.id != old.vat_code_id
                or prepared_item.dimension_map != old.dimension_map()
            )
            if changed:
                raise ConflictError(
                    f"Purchase order line {old.line_number} is closed and cannot be changed "
                    "by an edit.",
                    details={"field": "lines", "line": old.line_number, "reason": "closed_line"},
                )
            preserved.append(old.id)
        _ = order
        return preserved

    # -- internal: charges ------------------------------------------------------------------------

    def _basis_lines_for(
        self,
        line_rows: builtins.list[PurchaseOrderLine],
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
                    "quantity": row.quantity,
                }
            )
        return basis

    def _build_charge_rows(
        self,
        inputs: builtins.list[ChargeInput],
        *,
        purchase_order_id: uuid.UUID,
        basis_lines: builtins.list[dict[str, Any]],
        order_date: date,
        login: str,
        permissions: frozenset[str],
    ) -> builtins.list[PurchaseOrderCharge]:
        seen: builtins.set[uuid.UUID] = set()
        rows: builtins.list[PurchaseOrderCharge] = []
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
            if definition.side != "PURCHASE":
                raise UnprocessableError(
                    f"Charge {index}: charge definition {definition.code!r} is a "
                    f"{definition.side} charge and cannot be used on a purchase order.",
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
            row = PurchaseOrderCharge(
                purchase_order_id=purchase_order_id, **_snapshot_fields(snapshot)
            )
            self._session.add(row)
            self._session.flush()
            rows.append(row)
        return rows

    def _recalculate_charges(
        self, rows: builtins.list[PurchaseOrderCharge], basis_lines: builtins.list[dict[str, Any]]
    ) -> None:
        """Recompute non-overridden charge amounts at their snapshotted rates."""
        calculation = ChargeCalculationService(self._session)
        for row in rows:
            if row.is_overridden:
                continue
            outcome = calculation.calculate({"basis": row.basis, "rate": row.rate}, basis_lines)
            row.basis_quantity = outcome.basis_quantity
            row.amount = outcome.amount

    # -- internal: on-order ---------------------------------------------------------------------

    @staticmethod
    def _stock_quantities(
        lines: builtins.list[PurchaseOrderLine], warehouse_id: uuid.UUID
    ) -> dict[tuple[uuid.UUID, uuid.UUID], Decimal]:
        totals: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        for line in lines:
            if line.is_stock_line:
                key = (line.product_id, warehouse_id)
                totals[key] = totals.get(key, ZERO) + line.quantity
        return totals

    @staticmethod
    def _prepared_stock_quantities(
        prepared: builtins.list[_PreparedLine], warehouse_id: uuid.UUID | None
    ) -> dict[tuple[uuid.UUID, uuid.UUID], Decimal]:
        totals: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        if warehouse_id is None:
            return totals
        for item in prepared:
            if item.is_stock_line:
                key = (item.product.id, warehouse_id)
                totals[key] = totals.get(key, ZERO) + item.quantity
        return totals

    @staticmethod
    def _open_remainders(
        lines: builtins.list[PurchaseOrderLine], warehouse_id: uuid.UUID
    ) -> dict[tuple[uuid.UUID, uuid.UUID], Decimal]:
        totals: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        for line in lines:
            if line.is_stock_line and line.open_quantity > 0:
                key = (line.product_id, warehouse_id)
                totals[key] = totals.get(key, ZERO) + line.open_quantity
        return totals

    def _apply_on_order_deltas(
        self, deltas: dict[tuple[uuid.UUID, uuid.UUID], Decimal], *, login: str
    ) -> None:
        """Apply signed on-order deltas under sorted product_warehouse locks."""
        for (product_id, warehouse_id), delta in sorted(deltas.items()):
            if delta == 0:
                continue
            link = self._session.execute(
                select(ProductWarehouse)
                .where(
                    ProductWarehouse.product_id == product_id,
                    ProductWarehouse.warehouse_id == warehouse_id,
                )
                .with_for_update()
            ).scalar_one_or_none()
            if link is None:
                product = self._session.get(Product, product_id)
                warehouse = self._session.get(Warehouse, warehouse_id)
                product_label = product.sku if product is not None else str(product_id)
                warehouse_label = warehouse.code if warehouse is not None else str(warehouse_id)
                raise UnprocessableError(
                    f"Product {product_label!r} has no product/warehouse link for warehouse "
                    f"{warehouse_label!r}; link the product to the warehouse before ordering "
                    "(on-order is never auto-created).",
                    details={
                        "field": "warehouse_id",
                        "product_id": str(product_id),
                        "warehouse_id": str(warehouse_id),
                        "reason": "missing_product_warehouse_link",
                    },
                )
            new_qty = link.on_order_qty + delta
            if new_qty < 0:
                raise ConflictError(
                    f"On-order quantity for product {product_id} would go negative "
                    f"({link.on_order_qty} + {delta}).",
                    details={"field": "on_order_qty", "reason": "on_order_negative"},
                )
            link.on_order_qty = new_qty
            link.version += 1
            link.updated_by = login
        self._session.flush()

    # -- internal: close-short --------------------------------------------------------------------

    def _require_closable(self, order: PurchaseOrder) -> None:
        if order.status not in (30, 40):
            raise ConflictError(
                f"Only a Confirmed (30) or Partially Received (40) purchase order can be "
                f"closed short; this order is {order.status} ({order.status_label}).",
                details={"field": "status", "reason": "not_closable"},
            )

    def _close_lines(
        self,
        order: PurchaseOrder,
        lines: builtins.list[PurchaseOrderLine],
        *,
        reason: str,
        login: str,
        request_id: str | None,
    ) -> None:
        assert order.warehouse_id is not None
        deltas: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
        now = datetime.now(UTC)
        for line in lines:
            if line.open_quantity <= 0:
                continue
            remainder = line.open_quantity
            line.quantity_closed = line.quantity_closed + remainder
            line.closed_by = login
            line.closed_at = now
            line.close_reason = reason
            if line.is_stock_line:
                key = (line.product_id, order.warehouse_id)
                deltas[key] = deltas.get(key, ZERO) - remainder
            self._audit.record(
                actor=login,
                action="purchase_order.line_closed_short",
                entity_type="purchase_order",
                entity_id=str(order.id),
                after={
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_closed": str(remainder),
                    "close_reason": reason,
                },
                reason=reason,
                request_id=request_id,
            )
            self._outbox.add(
                event_type="PurchaseOrderLineClosedShort",
                aggregate_type="purchase_order",
                aggregate_id=str(order.id),
                payload={
                    "document_number": order.document_number,
                    "line_id": str(line.id),
                    "line_number": line.line_number,
                    "quantity_closed": str(remainder),
                    "reason": reason,
                    "closed_by": login,
                },
                deduplication_key=f"purchase-order-line-closed-short:{line.id}",
            )
        if deltas:
            self._apply_on_order_deltas(deltas, login=login)
        self._session.flush()

    def _maybe_mark_closed(
        self,
        order: PurchaseOrder,
        lines: builtins.list[PurchaseOrderLine],
        *,
        login: str,
        previous_status: int,
        request_id: str | None,
    ) -> None:
        if lines and all(
            line.quantity_received + line.quantity_closed >= line.quantity for line in lines
        ):
            order.status = 90
            order.closed_by = login
            order.closed_at = datetime.now(UTC)
            self._audit.record_state_change(
                actor=login,
                entity_type="purchase_order",
                entity_id=str(order.id),
                from_status=previous_status,
                to_status=90,
                action="purchase_order.closed_short",
                request_id=request_id,
            )

    # -- internal: totals / snapshots --------------------------------------------------------------

    def _recompute_totals(
        self,
        order: PurchaseOrder,
        line_rows: builtins.list[PurchaseOrderLine],
        charge_rows: builtins.list[PurchaseOrderCharge],
        *,
        minor_units: int = 2,
    ) -> None:
        # FX-11: document-currency totals round to the document currency's
        # minor units (2 for GBP, so nothing changes behind the flag).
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
        # components and credits the grand total balances exactly. (Purchase
        # orders post no journal, so converting each total directly is
        # correct here — that is what the sales order does too.)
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
        order: PurchaseOrder, lines: builtins.list[PurchaseOrderLine] | None = None
    ) -> dict[str, Any]:
        data: dict[str, Any] = {
            "document_number": order.document_number,
            "status": order.status,
            "supplier_id": str(order.supplier_id) if order.supplier_id else None,
            "warehouse_id": str(order.warehouse_id) if order.warehouse_id else None,
            "order_date": order.order_date.isoformat(),
            "payment_term_id": str(order.payment_term_id) if order.payment_term_id else None,
            "reference": order.reference,
            **incoterm_snapshot(order),
            "goods_in_instructions": order.goods_in_instructions,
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
                    "unit_cost": str(line.unit_cost),
                    "price_source": line.price_source,
                    "supplier_part_number": line.supplier_part_number,
                    **incoterm_snapshot(line),
                    "discount_percent": str(line.discount_percent),
                    "expected_date": line.expected_date.isoformat() if line.expected_date else None,
                    "vat_code_id": str(line.vat_code_id) if line.vat_code_id else None,
                    "net_amount": str(line.net_amount),
                }
                for line in lines
            ]
        return data


def _snapshot_fields(snapshot: Any) -> dict[str, Any]:
    """Copy a DocumentChargeSnapshot dataclass onto PurchaseOrderCharge kwargs."""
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
    "DIMENSION_OVERRIDE_PERMISSION",
    "UNSET",
    "ChargeInput",
    "LineInput",
    "OrderSummary",
    "PurchaseOrderService",
    "earliest_expected_date",
    "received_pct",
]
