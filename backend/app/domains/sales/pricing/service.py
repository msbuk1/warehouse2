"""Pricing use cases (feature 14/31, O2C-07..15, ADR-0026).

Routes call these services; nothing else writes the pricing tables.
``PricingService`` is the single resolution entry point (O2C-15): the preview
endpoint and order entry (feature 15) both resolve through ``resolve``/
``resolve_discount`` here, so no caller re-implements the strict chain O2C-07 —
(1) line override, (2) customer-specific price structure, (3) header price
list, (4) group default list, (5) retail price. Price lists and customer prices
share one hierarchy: ``PriceList -> PriceListRange -> PriceListProduct ->
PriceListBreak``. Effective dates live only on the range and are read against
the document date, null bounds unbounded (O2C-10). Quantity breaks use the
highest ``min_qty`` <= the supplied quantity (O2C-09); the base product price
acts as min_qty 1 and a quantity below 1 matches nothing. The supplied quantity
is the sales-UoM quantity (O2C-38) — conversion from stock quantity happens in
order entry, this service treats the quantity abstractly. ``mark_override``
applies a manual line override and audits it when given an audit service
(O2C-12); ``reprice_lines`` is pure and audits nothing (the order-entry caller
owns that audit).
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
    Discount,
    PriceList,
    PriceListBreak,
    PriceListProduct,
    PriceListRange,
)
from app.domains.sales.pricing.schemas import PricingSource

ZERO = Decimal("0")
ONE = Decimal("1")
PRICE_LIST_KINDS = frozenset({"GENERAL", "CUSTOMER", "ALL"})


@dataclass(frozen=True)
class PriceListBreakSpec:
    """One optional quantity break supplied to the price-list write path."""

    min_qty: Decimal | int | str
    unit_price: Decimal | int | str


@dataclass(frozen=True)
class PriceListProductSpec:
    """One product row supplied in a price-list range."""

    product_id: uuid.UUID
    unit_price: Decimal | int | str
    breaks: Sequence[PriceListBreakSpec] = ()


@dataclass(frozen=True)
class PriceListRangeSpec:
    """One effective date range supplied to the price-list write path."""

    valid_from: date | None = None
    valid_to: date | None = None
    products: Sequence[PriceListProductSpec] = ()


@dataclass(frozen=True)
class PricingResolution:
    """One resolved line price: price, discount, total, source and break."""

    unit_price: Decimal
    discount_pct: Decimal
    line_total: Decimal
    source: PricingSource
    matched_min_qty: Decimal | None
    price_list_id: uuid.UUID | None
    price_list_name: str | None


@dataclass(frozen=True)
class _ProductPrice:
    unit_price: Decimal
    matched_min_qty: Decimal
    price_list_id: uuid.UUID
    price_list_name: str


@dataclass
class RepriceableLine:
    """Lightweight order line for ``PricingService.reprice_lines``.

    ``quantity`` is the sales-UoM quantity (O2C-38). When ``is_override`` is
    set the line is sticky (O2C-11/12): ``override_price`` /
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
    """A stored quantity: exact, > 0, at most 4 dp (X-04)."""

    quantity = _decimal(value, field=field)
    if quantity != quantity.quantize(QUANTITY_QUANTUM):
        raise UnprocessableError(
            f"{field} has more than 4 decimal places.", details={"field": field}
        )
    if quantity <= 0:
        raise UnprocessableError(f"{field} must be greater than zero.", details={"field": field})
    return quantity


def _break_quantity(value: Decimal | int | str) -> Decimal:
    quantity = _quantity(value, field="min_qty")
    if quantity <= ONE:
        raise UnprocessableError(
            "min_qty must be greater than 1; the base price covers quantity 1.",
            details={"field": "min_qty"},
        )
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


def _resolve_date(value: date | _Unset | None, current: date | None) -> date | None:
    return current if isinstance(value, _Unset) else value


def _ranges_overlap(
    first: tuple[date | None, date | None], second: tuple[date | None, date | None]
) -> bool:
    a_from, a_to = first
    b_from, b_to = second
    starts_before_other_ends = a_from is None or b_to is None or a_from <= b_to
    other_starts_before_ends = b_from is None or a_to is None or b_from <= a_to
    return starts_before_other_ends and other_starts_before_ends


@dataclass(frozen=True)
class _CleanBreak:
    min_qty: Decimal
    unit_price: Decimal


@dataclass(frozen=True)
class _CleanProduct:
    product_id: uuid.UUID
    unit_price: Decimal
    breaks: tuple[_CleanBreak, ...]


@dataclass(frozen=True)
class _CleanRange:
    valid_from: date | None
    valid_to: date | None
    products: tuple[_CleanProduct, ...]


def _validate_ranges(session: Session, specs: Sequence[PriceListRangeSpec]) -> list[_CleanRange]:
    clean_ranges: list[_CleanRange] = []
    for spec in specs:
        _validate_validity(spec.valid_from, spec.valid_to)
        clean_products: list[_CleanProduct] = []
        seen_products: set[uuid.UUID] = set()
        for product_spec in spec.products:
            _require_product(session, product_spec.product_id)
            if product_spec.product_id in seen_products:
                raise ConflictError(
                    "Duplicate product in a price-list range.",
                    details={"field": "ranges", "reason": "duplicate_product"},
                )
            seen_products.add(product_spec.product_id)
            clean_breaks: list[_CleanBreak] = []
            seen_breaks: set[Decimal] = set()
            for break_spec in product_spec.breaks:
                min_qty = _break_quantity(break_spec.min_qty)
                if min_qty in seen_breaks:
                    raise ConflictError(
                        "Duplicate quantity break for the same product.",
                        details={"field": "ranges", "reason": "duplicate_break"},
                    )
                seen_breaks.add(min_qty)
                clean_breaks.append(
                    _CleanBreak(
                        min_qty=min_qty,
                        unit_price=_price(break_spec.unit_price),
                    )
                )
            clean_products.append(
                _CleanProduct(
                    product_id=product_spec.product_id,
                    unit_price=_price(product_spec.unit_price),
                    breaks=tuple(clean_breaks),
                )
            )
        clean_ranges.append(
            _CleanRange(
                valid_from=spec.valid_from,
                valid_to=spec.valid_to,
                products=tuple(clean_products),
            )
        )
    for index, first in enumerate(clean_ranges):
        for second in clean_ranges[index + 1 :]:
            if _ranges_overlap(
                (first.valid_from, first.valid_to), (second.valid_from, second.valid_to)
            ):
                raise ConflictError(
                    "Price-list ranges must not overlap.",
                    details={"field": "ranges", "reason": "overlapping_ranges"},
                )
    return clean_ranges


def _build_range(clean: _CleanRange) -> PriceListRange:
    return PriceListRange(
        valid_from=clean.valid_from,
        valid_to=clean.valid_to,
        products=[
            PriceListProduct(
                product_id=product.product_id,
                unit_price=product.unit_price,
                breaks=[
                    PriceListBreak(min_qty=break_row.min_qty, unit_price=break_row.unit_price)
                    for break_row in product.breaks
                ],
            )
            for product in clean.products
        ],
    )


def _product_snapshot(product: PriceListProduct) -> dict[str, object]:
    return {
        "product_id": product.product_id,
        "unit_price": product.unit_price,
        "breaks": [
            {"min_qty": break_row.min_qty, "unit_price": break_row.unit_price}
            for break_row in product.breaks
        ],
    }


def _range_snapshot(price_range: PriceListRange) -> dict[str, object]:
    return {
        "valid_from": price_range.valid_from,
        "valid_to": price_range.valid_to,
        "products": [_product_snapshot(product) for product in price_range.products],
    }


_PRICE_LIST_SORT_COLUMNS: dict[str, Any] = {
    "name": PriceList.name,
    "customer": Customer.code,
    "customer_name": Customer.name,
    "created_at": PriceList.created_at,
}
_DISCOUNT_SORT_COLUMNS: dict[str, Any] = {
    "scope_type": Discount.scope_type,
    "discount_pct": Discount.discount_pct,
    "valid_from": Discount.valid_from,
    "created_at": Discount.created_at,
}


class PriceListService:
    """General price lists and customer price structures (O2C-07..10)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, price_list_id: uuid.UUID) -> PriceList:
        price_list = self._session.get(PriceList, price_list_id)
        if price_list is None:
            raise NotFoundError("Price list not found.")
        return price_list

    def get_general_by_name(self, name: str) -> PriceList | None:
        return self._session.execute(
            select(PriceList).where(PriceList.name == name.strip(), PriceList.customer_id.is_(None))
        ).scalar_one_or_none()

    def get_by_customer(self, customer_id: uuid.UUID) -> PriceList | None:
        return self._session.execute(
            select(PriceList).where(PriceList.customer_id == customer_id)
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        kind: str = "GENERAL",
        customer_id: uuid.UUID | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[PriceList], int]:
        clean_kind = kind.strip().upper() if kind else "GENERAL"
        if clean_kind not in PRICE_LIST_KINDS:
            raise UnprocessableError(
                "kind must be GENERAL, CUSTOMER or ALL.", details={"field": "kind"}
            )
        filters: list[Any] = []
        if clean_kind == "GENERAL":
            filters.append(PriceList.customer_id.is_(None))
        elif clean_kind == "CUSTOMER":
            filters.append(PriceList.customer_id.is_not(None))
        if customer_id is not None:
            filters.append(PriceList.customer_id == customer_id)
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    PriceList.name.ilike(pattern),
                    Customer.code.ilike(pattern),
                    Customer.name.ilike(pattern),
                )
            )
        if is_active is not None:
            filters.append(PriceList.is_active.is_(is_active))
        for field, value in parse_filter_terms(
            filter, frozenset({"name", "is_active", "customer_id"})
        ):
            if field == "name":
                filters.append(PriceList.name == value.strip())
            elif field == "is_active":
                filters.append(PriceList.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "customer_id":
                filters.append(PriceList.customer_id == parse_uuid(value, field="customer_id"))
        joined = (
            select(PriceList)
            .outerjoin(Customer, Customer.id == PriceList.customer_id)
            .where(*filters)
        )
        total = self._session.execute(
            select(func.count()).select_from(joined.subquery())
        ).scalar_one()
        ordering = parse_sort(sort, _PRICE_LIST_SORT_COLUMNS, default=[PriceList.name.asc()])
        rows = (
            self._session.execute(
                joined.order_by(*ordering, PriceList.id).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def create(
        self,
        *,
        actor: str,
        name: str | None = None,
        customer_id: uuid.UUID | None = None,
        is_active: bool = True,
        ranges: Sequence[PriceListRangeSpec] = (),
        request_id: str | None = None,
    ) -> PriceList:
        clean_ranges = _validate_ranges(self._session, ranges)
        if customer_id is not None:
            customer = _require_customer(self._session, customer_id)
            if self.get_by_customer(customer_id) is not None:
                raise ConflictError(
                    f"A price structure already exists for customer {customer.code!r}.",
                    details={"field": "customer_id", "reason": "customer_price_list_exists"},
                )
            clean_name = (
                f"{customer.code} customer prices"
                if name is None or not name.strip()
                else _text(name, field="name", max_length=200)
            )
            conflict_field = "customer_id"
        else:
            clean_name = _text(name or "", field="name", max_length=200)
            if self.get_general_by_name(clean_name) is not None:
                raise ConflictError(
                    f"Price list name {clean_name!r} already exists.",
                    details={"field": "name"},
                )
            conflict_field = "name"
        price_list = PriceList(
            name=clean_name,
            customer_id=customer_id,
            is_active=is_active,
            ranges=[_build_range(clean) for clean in clean_ranges],
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(price_list)
        _flush(
            self._session,
            "Price list conflicts with existing data.",
            field=conflict_field,
        )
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
        is_active: bool | None = None,
        ranges: Sequence[PriceListRangeSpec] | None = None,
        request_id: str | None = None,
    ) -> PriceList:
        price_list = self.get(price_list_id)
        before = self._snapshot(price_list)
        if name is not None:
            if price_list.customer_id is not None:
                customer = price_list.customer or _require_customer(
                    self._session, price_list.customer_id
                )
                clean_name = (
                    f"{customer.code} customer prices"
                    if not name.strip()
                    else _text(name, field="name", max_length=200)
                )
            else:
                clean_name = _text(name, field="name", max_length=200)
                clash = self.get_general_by_name(clean_name)
                if clash is not None and clash.id != price_list.id:
                    raise ConflictError(
                        f"Price list name {clean_name!r} already exists.",
                        details={"field": "name"},
                    )
            price_list.name = clean_name
        if is_active is not None:
            price_list.is_active = is_active
        if ranges is not None:
            clean_ranges = _validate_ranges(self._session, ranges)
            for old in list(price_list.ranges):
                self._session.delete(old)
            self._session.flush()
            # Deleted children linger in the in-memory collection until expiry.
            self._session.expire(price_list, ["ranges"])
            for clean in clean_ranges:
                price_list.ranges.append(_build_range(clean))
        price_list.version += 1
        price_list.updated_by = actor
        _flush(
            self._session,
            "Price list update conflicts with existing data.",
            field="ranges" if ranges is not None else "name",
        )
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
            "customer_id": price_list.customer_id,
            "is_active": price_list.is_active,
            "version": price_list.version,
            "ranges": [_range_snapshot(price_range) for price_range in price_list.ranges],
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
        price_list_name: str | None = None
        if line_override_price is not None:
            unit_price = _price(line_override_price, field="line_override_price")
            source = "LINE_OVERRIDE"
        else:
            found_customer = (
                self._customer_list_price(product, customer, qty, document_date)
                if customer is not None
                else None
            )
            found_header = (
                self._list_price(header_price_list, product, qty, document_date)
                if found_customer is None and header_price_list is not None
                else None
            )
            found_group = (
                self._group_default_price(product, customer, qty, document_date)
                if found_customer is None and found_header is None
                else None
            )
            found: _ProductPrice | None
            if found_customer is not None:
                found = found_customer
                source = "CUSTOMER_PRICE"
            elif found_header is not None:
                found = found_header
                source = "HEADER_PRICE_LIST"
            elif found_group is not None:
                found = found_group
                source = "GROUP_DEFAULT_PRICE_LIST"
            else:
                found = None
                unit_price = to_money(product.retail_price)
                source = "RETAIL_PRICE"
            if found is not None:
                unit_price = found.unit_price
                matched_min_qty = found.matched_min_qty
                price_list_id = found.price_list_id
                price_list_name = found.price_list_name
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
            price_list_name=price_list_name,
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

    def _range_product_price(
        self,
        price_list: PriceList,
        product: Product,
        qty: Decimal,
        document_date: date,
    ) -> tuple[Decimal, Decimal] | None:
        """Highest fitting break (or base min_qty 1) for a list/date/product."""

        if qty < ONE:
            return None
        statement = (
            select(PriceListProduct)
            .join(PriceListRange, PriceListRange.id == PriceListProduct.range_id)
            .where(
                PriceListRange.price_list_id == price_list.id,
                PriceListProduct.product_id == product.id,
                *_in_date(PriceListRange, document_date),
            )
            .order_by(
                PriceListRange.valid_from.desc().nulls_last(),
                PriceListProduct.id,
            )
            .limit(1)
        )
        product_price = self._session.execute(statement).scalar_one_or_none()
        if product_price is None:
            return None
        break_row = self._session.execute(
            select(PriceListBreak)
            .where(
                PriceListBreak.price_list_product_id == product_price.id,
                PriceListBreak.min_qty <= qty,
            )
            .order_by(PriceListBreak.min_qty.desc())
            .limit(1)
        ).scalar_one_or_none()
        if break_row is not None:
            return break_row.unit_price, break_row.min_qty
        return product_price.unit_price, ONE

    def _customer_list_price(
        self, product: Product, customer: Customer, qty: Decimal, document_date: date
    ) -> _ProductPrice | None:
        price_list = self._session.execute(
            select(PriceList).where(PriceList.customer_id == customer.id)
        ).scalar_one_or_none()
        if price_list is None or not price_list.is_active:
            return None
        found = self._range_product_price(price_list, product, qty, document_date)
        if found is None:
            return None
        unit_price, matched_min_qty = found
        return _ProductPrice(
            unit_price=unit_price,
            matched_min_qty=matched_min_qty,
            price_list_id=price_list.id,
            price_list_name=price_list.name,
        )

    def _list_price(
        self,
        price_list: PriceList | None,
        product: Product,
        qty: Decimal,
        document_date: date,
    ) -> _ProductPrice | None:
        if price_list is None or not price_list.is_active or price_list.customer_id is not None:
            return None
        found = self._range_product_price(price_list, product, qty, document_date)
        if found is None:
            return None
        unit_price, matched_min_qty = found
        return _ProductPrice(
            unit_price=unit_price,
            matched_min_qty=matched_min_qty,
            price_list_id=price_list.id,
            price_list_name=price_list.name,
        )

    def _group_default_price(
        self, product: Product, customer: Customer | None, qty: Decimal, document_date: date
    ) -> _ProductPrice | None:
        if customer is None or customer.customer_group_id is None:
            return None
        group = self._session.get(CustomerGroup, customer.customer_group_id)
        if group is None or group.default_price_list_id is None:
            return None
        price_list = self._session.get(PriceList, group.default_price_list_id)
        return self._list_price(price_list, product, qty, document_date)


__all__ = [
    "DiscountService",
    "ManualOverrideLine",
    "OverrideLine",
    "PriceListBreakSpec",
    "PriceListProductSpec",
    "PriceListRangeSpec",
    "PriceListService",
    "PricingResolution",
    "PricingService",
    "RepriceableLine",
    "apply_line_override",
    "mark_override",
]
