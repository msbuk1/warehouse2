"""Pricing use cases (feature 14, O2C-07..15, ADR-0026).

Routes call these services; nothing else writes the pricing tables.
``PricingService`` is the single resolution entry point (O2C-15): the
preview endpoint and order entry (feature 15) both resolve through
``resolve``/``resolve_discount`` here, so no caller re-implements the
strict chain O2C-07 — (1) line override, (2) customer price, (3) header
price list, (4) group default list, (5) retail price. Quantity breaks
use the highest ``min_qty`` <= the supplied quantity, ties by latest
validity start (O2C-09); the supplied quantity is the sales-UoM quantity
(O2C-38) — conversion from stock quantity happens in order entry, this
service treats the quantity abstractly. Validity is read against the
document date, null bounds unbounded (O2C-10). ``mark_override`` applies
a manual line override and audits it when given an audit service
(O2C-12); ``reprice_lines`` is pure and audits nothing (the order-entry
caller owns that audit).
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any, Protocol

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, ProductCategory, ProductType
from app.domains.finance.ledger.determination import UNSET, _Unset
from app.domains.partners.models import Customer, CustomerGroup
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import MoneyError, as_decimal, line_net, to_money
from app.domains.platform.quantity import QUANTITY_QUANTUM
from app.domains.sales.pricing.models import (
    DISCOUNT_SCOPE_TYPES,
    CustomerPrice,
    Discount,
    PriceList,
    PriceListLine,
)
from app.domains.sales.pricing.schemas import PricingSource

ZERO = Decimal("0")


@dataclass(frozen=True)
class PriceListLineSpec:
    """One quantity-break line supplied to the price-list write path."""

    product_id: uuid.UUID
    min_qty: Decimal | int | str
    unit_price: Decimal | int | str
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool = True


@dataclass(frozen=True)
class PricingResolution:
    """One resolved line price: price, discount, total, source and break."""

    unit_price: Decimal
    discount_pct: Decimal
    line_total: Decimal
    source: PricingSource
    matched_min_qty: Decimal | None
    price_list_id: uuid.UUID | None
    customer_price_id: uuid.UUID | None


@dataclass
class RepriceableLine:
    """Lightweight order line for ``PricingService.reprice_lines``.

    ``quantity`` is the sales-UoM quantity (O2C-38). When ``is_override``
    is set the line is sticky (O2C-11/12): ``override_price`` /
    ``current_unit_price`` is the manual price kept, and
    ``override_discount_pct`` / ``current_discount_pct`` the manual
    discount kept; repricing never replaces them.
    """

    product: Product
    quantity: Decimal
    is_override: bool = False
    override_price: Decimal | None = None
    override_discount_pct: Decimal | None = None
    current_unit_price: Decimal | None = None
    current_discount_pct: Decimal | None = None


class OverrideLine(Protocol):
    """The line shape ``mark_override`` writes (feature 15 adapts its lines)."""

    unit_price: Decimal | None
    discount_pct: Decimal | None
    is_override: bool


@dataclass
class ManualOverrideLine:
    """Concrete ``OverrideLine`` for callers without an order-line model yet."""

    unit_price: Decimal | None = None
    discount_pct: Decimal | None = None
    is_override: bool = False


def _decimal(value: Decimal | int | str, *, field: str) -> Decimal:
    try:
        return as_decimal(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc


def _quantity(value: Decimal | int | str, *, field: str) -> Decimal:
    """A stored quantity-break quantity: exact, > 0, at most 4 dp (X-04)."""

    quantity = _decimal(value, field=field)
    if quantity != quantity.quantize(QUANTITY_QUANTUM):
        raise UnprocessableError(
            f"{field} has more than 4 decimal places.", details={"field": field}
        )
    if quantity <= 0:
        raise UnprocessableError(f"{field} must be greater than zero.", details={"field": field})
    return quantity


def _price(value: Decimal | int | str, *, field: str = "unit_price") -> Decimal:
    try:
        amount = to_money(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc
    if amount < 0:
        raise UnprocessableError(f"{field} must not be negative.", details={"field": field})
    return amount


def _discount_pct(value: Decimal | int | str, *, field: str = "discount_pct") -> Decimal:
    try:
        pct = to_money(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc
    if pct < ZERO or pct > Decimal("100"):
        raise UnprocessableError(f"{field} must be between 0 and 100.", details={"field": field})
    return pct


def _text(value: str, *, field: str, max_length: int) -> str:
    text = value.strip()
    if not text:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return text


def _validate_validity(valid_from: date | None, valid_to: date | None) -> None:
    if valid_from is not None and valid_to is not None and valid_to < valid_from:
        raise UnprocessableError(
            "valid_to must not be before valid_from.", details={"field": "valid_to"}
        )


def _flush(session: Session, message: str, *, field: str) -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": field}) from exc


def _require_product(session: Session, product_id: uuid.UUID) -> Product:
    product = session.get(Product, product_id)
    if product is None:
        raise UnprocessableError("Product does not exist.", details={"field": "product_id"})
    return product


def _require_customer(session: Session, customer_id: uuid.UUID) -> Customer:
    customer = session.get(Customer, customer_id)
    if customer is None:
        raise UnprocessableError("Customer does not exist.", details={"field": "customer_id"})
    return customer


def _in_date(model: Any, on: date) -> list[Any]:
    return [
        or_(model.valid_from.is_(None), model.valid_from <= on),
        or_(model.valid_to.is_(None), model.valid_to >= on),
    ]


def _is_in_date(valid_from: date | None, valid_to: date | None, on: date) -> bool:
    return (valid_from is None or valid_from <= on) and (valid_to is None or on <= valid_to)


def _resolve_date(value: date | _Unset | None, current: date | None) -> date | None:
    return current if isinstance(value, _Unset) else value


@dataclass(frozen=True)
class _CleanLine:
    product_id: uuid.UUID
    min_qty: Decimal
    unit_price: Decimal
    valid_from: date | None
    valid_to: date | None
    is_active: bool


def _validate_line_specs(session: Session, specs: Sequence[PriceListLineSpec]) -> list[_CleanLine]:
    clean: list[_CleanLine] = []
    seen: set[tuple[uuid.UUID, Decimal]] = set()
    for spec in specs:
        _require_product(session, spec.product_id)
        min_qty = _quantity(spec.min_qty, field="min_qty")
        _validate_validity(spec.valid_from, spec.valid_to)
        key = (spec.product_id, min_qty)
        if key in seen:
            raise ConflictError(
                "Duplicate price-list line for the same product and min_qty.",
                details={"field": "lines"},
            )
        seen.add(key)
        clean.append(
            _CleanLine(
                product_id=spec.product_id,
                min_qty=min_qty,
                unit_price=_price(spec.unit_price),
                valid_from=spec.valid_from,
                valid_to=spec.valid_to,
                is_active=spec.is_active,
            )
        )
    return clean


def _build_line(clean: _CleanLine, *, line_number: int, actor: str) -> PriceListLine:
    return PriceListLine(
        product_id=clean.product_id,
        line_number=line_number,
        min_qty=clean.min_qty,
        unit_price=clean.unit_price,
        valid_from=clean.valid_from,
        valid_to=clean.valid_to,
        is_active=clean.is_active,
        created_by=actor,
        updated_by=actor,
    )


def _line_snapshot(line: PriceListLine) -> dict[str, object]:
    return {
        "product_id": line.product_id,
        "line_number": line.line_number,
        "min_qty": line.min_qty,
        "unit_price": line.unit_price,
        "valid_from": line.valid_from,
        "valid_to": line.valid_to,
        "is_active": line.is_active,
    }


_PRICE_LIST_SORT_COLUMNS: dict[str, Any] = {
    "name": PriceList.name,
    "valid_from": PriceList.valid_from,
    "created_at": PriceList.created_at,
}
_CUSTOMER_PRICE_SORT_COLUMNS: dict[str, Any] = {
    "min_qty": CustomerPrice.min_qty,
    "unit_price": CustomerPrice.unit_price,
    "valid_from": CustomerPrice.valid_from,
    "created_at": CustomerPrice.created_at,
}
_DISCOUNT_SORT_COLUMNS: dict[str, Any] = {
    "scope_type": Discount.scope_type,
    "discount_pct": Discount.discount_pct,
    "valid_from": Discount.valid_from,
    "created_at": Discount.created_at,
}


class PriceListService:
    """Price lists and their quantity-break lines (O2C-07, O2C-09)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, price_list_id: uuid.UUID) -> PriceList:
        price_list = self._session.get(PriceList, price_list_id)
        if price_list is None:
            raise NotFoundError("Price list not found.")
        return price_list

    def get_by_name(self, name: str) -> PriceList | None:
        return self._session.execute(
            select(PriceList).where(PriceList.name == name.strip())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[PriceList], int]:
        filters: list[Any] = []
        if search:
            filters.append(PriceList.name.ilike(f"%{search.strip()}%"))
        if is_active is not None:
            filters.append(PriceList.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, frozenset({"name", "is_active"})):
            if field == "name":
                filters.append(PriceList.name == value.strip())
            elif field == "is_active":
                filters.append(PriceList.is_active.is_(parse_bool(value, field="is_active")))
        total = self._session.execute(
            select(func.count()).select_from(PriceList).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _PRICE_LIST_SORT_COLUMNS, default=[PriceList.name.asc()])
        rows = (
            self._session.execute(
                select(PriceList)
                .where(*filters)
                .order_by(*ordering, PriceList.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def create(
        self,
        *,
        actor: str,
        name: str,
        valid_from: date | None = None,
        valid_to: date | None = None,
        is_active: bool = True,
        lines: Sequence[PriceListLineSpec] = (),
        request_id: str | None = None,
    ) -> PriceList:
        clean_name = _text(name, field="name", max_length=200)
        _validate_validity(valid_from, valid_to)
        clean_lines = _validate_line_specs(self._session, lines)
        if self.get_by_name(clean_name) is not None:
            raise ConflictError(
                f"Price list name {clean_name!r} already exists.", details={"field": "name"}
            )
        price_list = PriceList(
            name=clean_name,
            valid_from=valid_from,
            valid_to=valid_to,
            is_active=is_active,
            lines=[
                _build_line(clean, line_number=index + 1, actor=actor)
                for index, clean in enumerate(clean_lines)
            ],
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(price_list)
        _flush(self._session, "Price list name already exists.", field="name")
        self._audit.record(
            actor=actor,
            action="sales.price_list_created",
            entity_type="price_list",
            entity_id=str(price_list.id),
            after=self._snapshot(price_list),
            request_id=request_id,
        )
        self._session.flush()
        return price_list

    def update(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        name: str | None = None,
        valid_from: date | _Unset | None = UNSET,
        valid_to: date | _Unset | None = UNSET,
        is_active: bool | None = None,
        lines: Sequence[PriceListLineSpec] | None = None,
        request_id: str | None = None,
    ) -> PriceList:
        price_list = self.get(price_list_id)
        before = self._snapshot(price_list)
        if name is not None:
            clean_name = _text(name, field="name", max_length=200)
            clash = self.get_by_name(clean_name)
            if clash is not None and clash.id != price_list.id:
                raise ConflictError(
                    f"Price list name {clean_name!r} already exists.",
                    details={"field": "name"},
                )
            price_list.name = clean_name
        result_from = _resolve_date(valid_from, price_list.valid_from)
        result_to = _resolve_date(valid_to, price_list.valid_to)
        _validate_validity(result_from, result_to)
        price_list.valid_from = result_from
        price_list.valid_to = result_to
        if is_active is not None:
            price_list.is_active = is_active
        if lines is not None:
            clean_lines = _validate_line_specs(self._session, lines)
            for old in list(price_list.lines):
                self._session.delete(old)
            self._session.flush()
            # Deleted children linger in the in-memory collection until expiry.
            self._session.expire(price_list, ["lines"])
            for index, clean in enumerate(clean_lines):
                price_list.lines.append(_build_line(clean, line_number=index + 1, actor=actor))
        price_list.version += 1
        price_list.updated_by = actor
        _flush(self._session, "Price list update conflicts with existing data.", field="lines")
        self._audit.record(
            actor=actor,
            action="sales.price_list_updated",
            entity_type="price_list",
            entity_id=str(price_list.id),
            before=before,
            after=self._snapshot(price_list),
            request_id=request_id,
        )
        self._session.flush()
        return price_list

    def deactivate(
        self, *, actor: str, price_list_id: uuid.UUID, request_id: str | None = None
    ) -> PriceList:
        price_list = self.get(price_list_id)
        before = self._snapshot(price_list)
        price_list.is_active = False
        price_list.version += 1
        price_list.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.price_list_deactivated",
            entity_type="price_list",
            entity_id=str(price_list.id),
            before=before,
            after=self._snapshot(price_list),
            request_id=request_id,
        )
        self._session.flush()
        return price_list

    @staticmethod
    def _snapshot(price_list: PriceList) -> dict[str, object]:
        return {
            "name": price_list.name,
            "valid_from": price_list.valid_from,
            "valid_to": price_list.valid_to,
            "is_active": price_list.is_active,
            "version": price_list.version,
            "lines": [_line_snapshot(line) for line in price_list.lines],
        }


class CustomerPriceService:
    """Negotiated customer prices (O2C-08)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, customer_price_id: uuid.UUID) -> CustomerPrice:
        row = self._session.get(CustomerPrice, customer_price_id)
        if row is None:
            raise NotFoundError("Customer price not found.")
        return row

    def _find_break(
        self, customer_id: uuid.UUID, product_id: uuid.UUID, min_qty: Decimal
    ) -> CustomerPrice | None:
        return self._session.execute(
            select(CustomerPrice).where(
                CustomerPrice.customer_id == customer_id,
                CustomerPrice.product_id == product_id,
                CustomerPrice.min_qty == min_qty,
            )
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[CustomerPrice], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    Customer.code.ilike(pattern),
                    Customer.name.ilike(pattern),
                    Product.sku.ilike(pattern),
                    Product.description.ilike(pattern),
                )
            )
        if is_active is not None:
            filters.append(CustomerPrice.is_active.is_(is_active))
        for field, value in parse_filter_terms(
            filter,
            frozenset({"customer_id", "product_id", "is_active"}),
        ):
            if field == "customer_id":
                filters.append(CustomerPrice.customer_id == parse_uuid(value, field="customer_id"))
            elif field == "product_id":
                filters.append(CustomerPrice.product_id == parse_uuid(value, field="product_id"))
            elif field == "is_active":
                filters.append(CustomerPrice.is_active.is_(parse_bool(value, field="is_active")))
        joined = (
            select(CustomerPrice)
            .join(Customer, Customer.id == CustomerPrice.customer_id)
            .join(Product, Product.id == CustomerPrice.product_id)
            .where(*filters)
        )
        total = self._session.execute(
            select(func.count()).select_from(joined.subquery())
        ).scalar_one()
        ordering = parse_sort(
            sort, _CUSTOMER_PRICE_SORT_COLUMNS, default=[CustomerPrice.created_at.asc()]
        )
        rows = (
            self._session.execute(
                joined.order_by(*ordering, CustomerPrice.id).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def create(
        self,
        *,
        actor: str,
        customer_id: uuid.UUID,
        product_id: uuid.UUID,
        min_qty: Decimal | int | str,
        unit_price: Decimal | int | str,
        valid_from: date | None = None,
        valid_to: date | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> CustomerPrice:
        _require_customer(self._session, customer_id)
        _require_product(self._session, product_id)
        clean_qty = _quantity(min_qty, field="min_qty")
        clean_price = _price(unit_price)
        _validate_validity(valid_from, valid_to)
        if self._find_break(customer_id, product_id, clean_qty) is not None:
            raise ConflictError(
                "A customer price already exists for this customer, product and min_qty.",
                details={"field": "min_qty"},
            )
        row = CustomerPrice(
            customer_id=customer_id,
            product_id=product_id,
            min_qty=clean_qty,
            unit_price=clean_price,
            valid_from=valid_from,
            valid_to=valid_to,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(row)
        _flush(self._session, "Customer price already exists for this break.", field="min_qty")
        self._audit.record(
            actor=actor,
            action="sales.customer_price_created",
            entity_type="customer_price",
            entity_id=str(row.id),
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def update(
        self,
        *,
        actor: str,
        customer_price_id: uuid.UUID,
        customer_id: uuid.UUID | None = None,
        product_id: uuid.UUID | None = None,
        min_qty: Decimal | int | str | None = None,
        unit_price: Decimal | int | str | None = None,
        valid_from: date | _Unset | None = UNSET,
        valid_to: date | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> CustomerPrice:
        row = self.get(customer_price_id)
        before = self._snapshot(row)
        result_customer = row.customer_id if customer_id is None else customer_id
        result_product = row.product_id if product_id is None else product_id
        if customer_id is not None:
            _require_customer(self._session, customer_id)
        if product_id is not None:
            _require_product(self._session, product_id)
        result_qty = row.min_qty if min_qty is None else _quantity(min_qty, field="min_qty")
        clash = self._find_break(result_customer, result_product, result_qty)
        if clash is not None and clash.id != row.id:
            raise ConflictError(
                "A customer price already exists for this customer, product and min_qty.",
                details={"field": "min_qty"},
            )
        result_from = _resolve_date(valid_from, row.valid_from)
        result_to = _resolve_date(valid_to, row.valid_to)
        _validate_validity(result_from, result_to)
        row.customer_id = result_customer
        row.product_id = result_product
        row.min_qty = result_qty
        if unit_price is not None:
            row.unit_price = _price(unit_price)
        row.valid_from = result_from
        row.valid_to = result_to
        if is_active is not None:
            row.is_active = is_active
        row.version += 1
        row.updated_by = actor
        # FK changes leave joined name relationships stale in-session.
        self._session.expire(row, ["customer", "product"])
        _flush(self._session, "Customer price already exists for this break.", field="min_qty")
        self._audit.record(
            actor=actor,
            action="sales.customer_price_updated",
            entity_type="customer_price",
            entity_id=str(row.id),
            before=before,
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def deactivate(
        self, *, actor: str, customer_price_id: uuid.UUID, request_id: str | None = None
    ) -> CustomerPrice:
        row = self.get(customer_price_id)
        before = self._snapshot(row)
        row.is_active = False
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.customer_price_deactivated",
            entity_type="customer_price",
            entity_id=str(row.id),
            before=before,
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    @staticmethod
    def _snapshot(row: CustomerPrice) -> dict[str, object]:
        return {
            "customer_id": row.customer_id,
            "product_id": row.product_id,
            "min_qty": row.min_qty,
            "unit_price": row.unit_price,
            "valid_from": row.valid_from,
            "valid_to": row.valid_to,
            "is_active": row.is_active,
            "version": row.version,
        }


def _validate_scope(
    session: Session,
    scope_type: str,
    product_id: uuid.UUID | None,
    product_type_id: uuid.UUID | None,
    category_id: uuid.UUID | None,
) -> tuple[str, uuid.UUID | None, uuid.UUID | None, uuid.UUID | None]:
    scope = scope_type.strip().upper()
    if scope not in DISCOUNT_SCOPE_TYPES:
        raise UnprocessableError(
            "scope_type must be PRODUCT, TYPE or CATEGORY.", details={"field": "scope_type"}
        )
    targets = {
        "product_id": product_id,
        "product_type_id": product_type_id,
        "category_id": category_id,
    }
    required = {"PRODUCT": "product_id", "TYPE": "product_type_id", "CATEGORY": "category_id"}[
        scope
    ]
    for field_name, value in targets.items():
        if field_name == required:
            if value is None:
                raise UnprocessableError(
                    f"{field_name} is required for a {scope} discount.",
                    details={"field": field_name},
                )
        elif value is not None:
            raise UnprocessableError(
                f"{field_name} must be null for a {scope} discount.",
                details={"field": field_name},
            )
    if scope == "PRODUCT":
        assert product_id is not None
        _require_product(session, product_id)
    elif scope == "TYPE":
        assert product_type_id is not None
        if session.get(ProductType, product_type_id) is None:
            raise UnprocessableError(
                "Product type does not exist.", details={"field": "product_type_id"}
            )
    else:
        assert category_id is not None
        if session.get(ProductCategory, category_id) is None:
            raise UnprocessableError("Category does not exist.", details={"field": "category_id"})
    return scope, product_id, product_type_id, category_id


class DiscountService:
    """Product/type/category percentage discounts (O2C-13, O2C-14)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, discount_id: uuid.UUID) -> Discount:
        row = self._session.get(Discount, discount_id)
        if row is None:
            raise NotFoundError("Discount not found.")
        return row

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Discount], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    Product.sku.ilike(pattern),
                    Product.description.ilike(pattern),
                    ProductType.name.ilike(pattern),
                    ProductCategory.name.ilike(pattern),
                )
            )
        if is_active is not None:
            filters.append(Discount.is_active.is_(is_active))
        for field, value in parse_filter_terms(
            filter,
            frozenset({"scope_type", "product_id", "product_type_id", "category_id", "is_active"}),
        ):
            if field == "scope_type":
                scope = value.strip().upper()
                if scope not in DISCOUNT_SCOPE_TYPES:
                    raise UnprocessableError(
                        "scope_type must be PRODUCT, TYPE or CATEGORY.",
                        details={"field": "scope_type"},
                    )
                filters.append(Discount.scope_type == scope)
            elif field == "product_id":
                filters.append(Discount.product_id == parse_uuid(value, field="product_id"))
            elif field == "product_type_id":
                filters.append(
                    Discount.product_type_id == parse_uuid(value, field="product_type_id")
                )
            elif field == "category_id":
                filters.append(Discount.category_id == parse_uuid(value, field="category_id"))
            elif field == "is_active":
                filters.append(Discount.is_active.is_(parse_bool(value, field="is_active")))
        joined = (
            select(Discount)
            .outerjoin(Product, Product.id == Discount.product_id)
            .outerjoin(ProductType, ProductType.id == Discount.product_type_id)
            .outerjoin(ProductCategory, ProductCategory.id == Discount.category_id)
            .where(*filters)
        )
        total = self._session.execute(
            select(func.count()).select_from(joined.subquery())
        ).scalar_one()
        ordering = parse_sort(sort, _DISCOUNT_SORT_COLUMNS, default=[Discount.discount_pct.desc()])
        rows = (
            self._session.execute(
                joined.order_by(*ordering, Discount.id).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def create(
        self,
        *,
        actor: str,
        scope_type: str,
        discount_pct: Decimal | int | str,
        product_id: uuid.UUID | None = None,
        product_type_id: uuid.UUID | None = None,
        category_id: uuid.UUID | None = None,
        valid_from: date | None = None,
        valid_to: date | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Discount:
        scope, prod, ptype, cat = _validate_scope(
            self._session, scope_type, product_id, product_type_id, category_id
        )
        _validate_validity(valid_from, valid_to)
        row = Discount(
            scope_type=scope,
            product_id=prod,
            product_type_id=ptype,
            category_id=cat,
            discount_pct=_discount_pct(discount_pct),
            valid_from=valid_from,
            valid_to=valid_to,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(row)
        _flush(self._session, "Discount conflicts with existing data.", field="scope_type")
        self._audit.record(
            actor=actor,
            action="sales.discount_created",
            entity_type="discount",
            entity_id=str(row.id),
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def update(
        self,
        *,
        actor: str,
        discount_id: uuid.UUID,
        scope_type: str | None = None,
        product_id: uuid.UUID | _Unset | None = UNSET,
        product_type_id: uuid.UUID | _Unset | None = UNSET,
        category_id: uuid.UUID | _Unset | None = UNSET,
        discount_pct: Decimal | int | str | None = None,
        valid_from: date | _Unset | None = UNSET,
        valid_to: date | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Discount:
        row = self.get(discount_id)
        before = self._snapshot(row)
        result_scope = row.scope_type if scope_type is None else scope_type
        result_product: uuid.UUID | None = (
            row.product_id if isinstance(product_id, _Unset) else product_id
        )
        result_type: uuid.UUID | None = (
            row.product_type_id if isinstance(product_type_id, _Unset) else product_type_id
        )
        result_category: uuid.UUID | None = (
            row.category_id if isinstance(category_id, _Unset) else category_id
        )
        scope, prod, ptype, cat = _validate_scope(
            self._session, result_scope, result_product, result_type, result_category
        )
        result_from = _resolve_date(valid_from, row.valid_from)
        result_to = _resolve_date(valid_to, row.valid_to)
        _validate_validity(result_from, result_to)
        row.scope_type = scope
        row.product_id = prod
        row.product_type_id = ptype
        row.category_id = cat
        if discount_pct is not None:
            row.discount_pct = _discount_pct(discount_pct)
        row.valid_from = result_from
        row.valid_to = result_to
        if is_active is not None:
            row.is_active = is_active
        row.version += 1
        row.updated_by = actor
        # Scope/target changes leave joined name relationships stale in-session.
        self._session.expire(row, ["product", "product_type", "category"])
        _flush(self._session, "Discount conflicts with existing data.", field="scope_type")
        self._audit.record(
            actor=actor,
            action="sales.discount_updated",
            entity_type="discount",
            entity_id=str(row.id),
            before=before,
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def deactivate(
        self, *, actor: str, discount_id: uuid.UUID, request_id: str | None = None
    ) -> Discount:
        row = self.get(discount_id)
        before = self._snapshot(row)
        row.is_active = False
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.discount_deactivated",
            entity_type="discount",
            entity_id=str(row.id),
            before=before,
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    @staticmethod
    def _snapshot(row: Discount) -> dict[str, object]:
        return {
            "scope_type": row.scope_type,
            "product_id": row.product_id,
            "product_type_id": row.product_type_id,
            "category_id": row.category_id,
            "discount_pct": row.discount_pct,
            "valid_from": row.valid_from,
            "valid_to": row.valid_to,
            "is_active": row.is_active,
            "version": row.version,
        }


def mark_override(
    line: OverrideLine,
    price: Decimal | int | str | None,
    discount_pct: Decimal | int | str | None,
    actor: str,
    audit_service: AuditService | None = None,
    *,
    reason: str | None = None,
    entity_type: str = "sales_order_line",
    entity_id: str = "",
    request_id: str | None = None,
) -> OverrideLine:
    """Apply a manual line price/discount override (O2C-12).

    Sets the supplied values on ``line`` (``None`` leaves that side as-is),
    flags it overridden so auto-reprice never touches it, and — when an
    audit service is passed — writes one ``sales.pricing_override`` event
    with before/after values. Feature 15 wires its order lines through
    this helper so the audit shape stays in exactly one place.
    """

    before = {
        "unit_price": line.unit_price,
        "discount_pct": line.discount_pct,
        "is_override": line.is_override,
    }
    if price is not None:
        line.unit_price = _price(price)
    if discount_pct is not None:
        line.discount_pct = _discount_pct(discount_pct)
    line.is_override = True
    after = {
        "unit_price": line.unit_price,
        "discount_pct": line.discount_pct,
        "is_override": line.is_override,
    }
    if audit_service is not None:
        audit_service.record(
            actor=actor,
            action="sales.pricing_override",
            entity_type=entity_type,
            entity_id=entity_id,
            before=before,
            after=after,
            reason=reason,
            request_id=request_id,
        )
    return line


# Alias named in the feature brief; same single implementation.
apply_line_override = mark_override


class PricingService:
    """The one pricing resolution entry point (O2C-15)."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def resolve_discount(
        self,
        product: Product,
        document_date: date,
        override_pct: Decimal | int | str | None = None,
    ) -> Decimal:
        """Highest matching active discount percentage; never stacked (O2C-13).

        Ties on percentage break by latest ``valid_from`` (then latest
        creation) so the outcome is deterministic. An explicit override
        short-circuits the collection.
        """

        if override_pct is not None:
            return _discount_pct(override_pct)
        matches = (
            select(Discount)
            .where(
                Discount.is_active.is_(True),
                *_in_date(Discount, document_date),
                or_(
                    (Discount.scope_type == "PRODUCT") & (Discount.product_id == product.id),
                    (Discount.scope_type == "TYPE") & (Discount.product_type_id == product.type_id),
                    (Discount.scope_type == "CATEGORY")
                    & (Discount.category_id == product.category_id),
                ),
            )
            .order_by(
                Discount.discount_pct.desc(),
                Discount.valid_from.desc().nulls_last(),
                Discount.created_at.desc(),
            )
            .limit(1)
        )
        best = self._session.execute(matches).scalar_one_or_none()
        return to_money(best.discount_pct) if best is not None else ZERO

    def resolve(
        self,
        product: Product,
        customer: Customer | None,
        quantity: Decimal | int | str,
        header_price_list: PriceList | None,
        document_date: date,
        line_override_price: Decimal | int | str | None = None,
        line_override_discount_pct: Decimal | int | str | None = None,
    ) -> PricingResolution:
        """Resolve price, discount and line total in strict O2C-07 order.

        ``quantity`` is the sales-UoM quantity the breaks compare against
        (O2C-38); conversion is the caller's job. A discount-only manual
        override (price ``None``) keeps the resolved price source but
        replaces the discount. ``line_total`` is
        ``round(qty * unit_price * (1 - discount_pct/100), 2dp)`` (O2C-14).
        """

        qty = _decimal(quantity, field="quantity")
        if qty < ZERO:
            raise UnprocessableError(
                "quantity must not be negative.", details={"field": "quantity"}
            )
        override_discount = (
            None
            if line_override_discount_pct is None
            else _discount_pct(line_override_discount_pct, field="line_override_discount_pct")
        )
        unit_price: Decimal
        source: PricingSource
        matched_min_qty: Decimal | None = None
        price_list_id: uuid.UUID | None = None
        customer_price_id: uuid.UUID | None = None
        if line_override_price is not None:
            unit_price = _price(line_override_price, field="line_override_price")
            source = "LINE_OVERRIDE"
        else:
            found_customer_price = (
                self._customer_price(product, customer, qty, document_date)
                if customer is not None
                else None
            )
            found_line = (
                self._list_line(header_price_list, product, qty, document_date)
                if found_customer_price is None and header_price_list is not None
                else None
            )
            found_source: PricingSource | None = None
            if found_customer_price is not None:
                unit_price = found_customer_price.unit_price
                customer_price_id = found_customer_price.id
                matched_min_qty = found_customer_price.min_qty
                found_source = "CUSTOMER_PRICE"
            elif found_line is not None:
                assert header_price_list is not None
                unit_price = found_line.unit_price
                price_list_id = header_price_list.id
                matched_min_qty = found_line.min_qty
                found_source = "HEADER_PRICE_LIST"
            else:
                group_line, group_list = self._group_default_line(
                    product, customer, qty, document_date
                )
                if group_line is not None:
                    assert group_list is not None
                    unit_price = group_line.unit_price
                    price_list_id = group_list.id
                    matched_min_qty = group_line.min_qty
                    found_source = "GROUP_DEFAULT_PRICE_LIST"
                else:
                    unit_price = to_money(product.retail_price)
                    found_source = "RETAIL_PRICE"
            source = found_source
        discount = (
            override_discount
            if override_discount is not None
            else self.resolve_discount(product, document_date)
        )
        try:
            total = line_net(qty, unit_price, discount)
        except MoneyError as exc:
            raise UnprocessableError(str(exc), details={"field": "discount_pct"}) from exc
        return PricingResolution(
            unit_price=to_money(unit_price),
            discount_pct=to_money(discount),
            line_total=total,
            source=source,
            matched_min_qty=matched_min_qty,
            price_list_id=price_list_id,
            customer_price_id=customer_price_id,
        )

    def reprice_lines(
        self,
        lines: Sequence[RepriceableLine],
        new_header_price_list: PriceList | None,
        document_date: date,
        customer: Customer | None = None,
    ) -> list[PricingResolution]:
        """Reprice lines against a new header list (O2C-11); pure, no audit.

        Non-override lines resolve against ``new_header_price_list``;
        sticky override lines keep their manual price/discount (resolved
        back through the override path so the values cannot drift). The
        caller (order entry) owns auditing the reprice itself.
        """

        resolutions: list[PricingResolution] = []
        for line in lines:
            if line.is_override:
                sticky_price = (
                    line.override_price
                    if line.override_price is not None
                    else line.current_unit_price
                )
                sticky_discount = (
                    line.override_discount_pct
                    if line.override_discount_pct is not None
                    else line.current_discount_pct
                )
                if sticky_price is not None:
                    resolutions.append(
                        self.resolve(
                            line.product,
                            customer,
                            line.quantity,
                            new_header_price_list,
                            document_date,
                            line_override_price=sticky_price,
                            line_override_discount_pct=sticky_discount,
                        )
                    )
                elif sticky_discount is not None:
                    resolutions.append(
                        self.resolve(
                            line.product,
                            customer,
                            line.quantity,
                            new_header_price_list,
                            document_date,
                            line_override_discount_pct=sticky_discount,
                        )
                    )
                else:
                    resolutions.append(
                        self.resolve(
                            line.product,
                            customer,
                            line.quantity,
                            new_header_price_list,
                            document_date,
                        )
                    )
            else:
                resolutions.append(
                    self.resolve(
                        line.product, customer, line.quantity, new_header_price_list, document_date
                    )
                )
        return resolutions

    @staticmethod
    def mark_override(
        line: OverrideLine,
        price: Decimal | int | str | None,
        discount_pct: Decimal | int | str | None,
        actor: str,
        audit_service: AuditService | None = None,
        *,
        reason: str | None = None,
        entity_type: str = "sales_order_line",
        entity_id: str = "",
        request_id: str | None = None,
    ) -> OverrideLine:
        """Service-shaped alias of :func:`mark_override` (O2C-12)."""

        return mark_override(
            line,
            price,
            discount_pct,
            actor,
            audit_service,
            reason=reason,
            entity_type=entity_type,
            entity_id=entity_id,
            request_id=request_id,
        )

    def _customer_price(
        self, product: Product, customer: Customer, qty: Decimal, document_date: date
    ) -> CustomerPrice | None:
        statement = (
            select(CustomerPrice)
            .where(
                CustomerPrice.customer_id == customer.id,
                CustomerPrice.product_id == product.id,
                CustomerPrice.is_active.is_(True),
                CustomerPrice.min_qty <= qty,
                *_in_date(CustomerPrice, document_date),
            )
            .order_by(
                CustomerPrice.min_qty.desc(),
                CustomerPrice.valid_from.desc().nulls_last(),
                CustomerPrice.created_at.desc(),
            )
            .limit(1)
        )
        return self._session.execute(statement).scalar_one_or_none()

    def _list_line(
        self, price_list: PriceList | None, product: Product, qty: Decimal, document_date: date
    ) -> PriceListLine | None:
        if price_list is None:
            return None
        if not price_list.is_active or not _is_in_date(
            price_list.valid_from, price_list.valid_to, document_date
        ):
            return None
        statement = (
            select(PriceListLine)
            .where(
                PriceListLine.price_list_id == price_list.id,
                PriceListLine.product_id == product.id,
                PriceListLine.is_active.is_(True),
                PriceListLine.min_qty <= qty,
                *_in_date(PriceListLine, document_date),
            )
            .order_by(
                PriceListLine.min_qty.desc(),
                PriceListLine.valid_from.desc().nulls_last(),
                PriceListLine.created_at.desc(),
            )
            .limit(1)
        )
        return self._session.execute(statement).scalar_one_or_none()

    def _group_default_line(
        self, product: Product, customer: Customer | None, qty: Decimal, document_date: date
    ) -> tuple[PriceListLine | None, PriceList | None]:
        if customer is None or customer.customer_group_id is None:
            return None, None
        group = self._session.get(CustomerGroup, customer.customer_group_id)
        if group is None or group.default_price_list_id is None:
            return None, None
        price_list = self._session.get(PriceList, group.default_price_list_id)
        line = self._list_line(price_list, product, qty, document_date)
        if line is None:
            return None, None
        return line, price_list


__all__ = [
    "CustomerPriceService",
    "DiscountService",
    "ManualOverrideLine",
    "OverrideLine",
    "PriceListLineSpec",
    "PriceListService",
    "PricingResolution",
    "PricingService",
    "RepriceableLine",
    "apply_line_override",
    "mark_override",
]
