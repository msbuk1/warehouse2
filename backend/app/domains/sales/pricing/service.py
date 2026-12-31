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

import builtins
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_DOWN, Decimal
from typing import Any, Protocol

from sqlalchemy import exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import (
    ConflictError,
    MultiCurrencyDisabledError,
    NotFoundError,
    UnprocessableError,
)
from app.domains.catalog.models import Product, ProductCategory, ProductType
from app.domains.finance.currency.conversion import DocumentCurrencyService
from app.domains.finance.ledger.determination import UNSET, _Unset
from app.domains.partners.models import Customer, CustomerGroup
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import (
    RATE_SCALE,
    MoneyError,
    as_decimal,
    line_net,
    minor_unit_quantum,
    round_line_money,
    to_money,
)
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


class PriceListCurrencyMismatchError(UnprocessableError):
    """Invoice issue refused on a currency-mismatched price list (32B D-P4).

    Matt's answer 5: the order **warns** (``currency_mismatch`` on the
    response) and invoice issue **refuses** unless every line carries an
    explicit document-currency override price, which is the only price on the
    order that is known to be in the document's own currency.
    """

    code = "price_list_currency_mismatch"
    default_message = (
        "The order prices from a price list in another currency; issue the "
        "invoice with explicit override prices on every line."
    )


def effective_price_list(
    session: Session, *, price_list_id: uuid.UUID | None, customer_id: uuid.UUID | None
) -> PriceList | None:
    """The list an order actually prices from (O2C-07, 32B section 7).

    Header list first, the customer's own structure as the fallback — the
    same order the sales-order routes report as ``price_list_currency_code``.
    ``None`` means retail price: no list, so no currency and no mismatch.
    """
    if price_list_id is not None:
        price_list = session.get(PriceList, price_list_id)
        if price_list is not None:
            return price_list
    if customer_id is not None:
        return session.execute(
            select(PriceList).where(PriceList.customer_id == customer_id)
        ).scalar_one_or_none()
    return None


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
    # Feature 32 slice 3 (32B section 7): the resolved list's currency and
    # whether its stored prices are gross, so the caller can warn on a
    # mismatch (D-P4) and derive net/VAT (D-P3) without a second lookup.
    price_list_currency_code: str | None = None
    prices_include_tax: bool = False


@dataclass(frozen=True)
class _ProductPrice:
    unit_price: Decimal
    matched_min_qty: Decimal
    price_list_id: uuid.UUID
    price_list_name: str
    currency_code: str | None = None
    prices_include_tax: bool = False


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


def _normalise_code(value: str, *, field: str, max_length: int) -> str:
    """Upper-case a reference code for a scope filter (ADR 0056: codes, not ids)."""

    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(code) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return code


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


def _validate_breaks(specs: Sequence[PriceListBreakSpec]) -> list[_CleanBreak]:
    clean_breaks: list[_CleanBreak] = []
    seen_breaks: set[Decimal] = set()
    for break_spec in specs:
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
    clean_breaks.sort(key=lambda item: item.min_qty)
    return clean_breaks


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
            clean_breaks = _validate_breaks(product_spec.breaks)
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
_PRICE_LIST_PRODUCT_SORT_COLUMNS: dict[str, Any] = {
    "product_code": Product.sku,
    "product_name": Product.description,
    "unit_price": PriceListProduct.unit_price,
    "product_rrp": Product.retail_price,
    "created_at": PriceListProduct.created_at,
}
_DISCOUNT_SORT_COLUMNS: dict[str, Any] = {
    "scope_type": Discount.scope_type,
    "discount_pct": Discount.discount_pct,
    "valid_from": Discount.valid_from,
    "created_at": Discount.created_at,
}


def _currency_code(value: str | None) -> str:
    """Normalise and validate an ISO 4217 code (32B section 4.3)."""
    code = (value or "").strip().upper()
    if len(code) != 3 or not code.isalpha():
        raise UnprocessableError(
            "currency_code must be a three-letter ISO 4217 code.",
            details={"field": "currency_code"},
        )
    return code


def _require_pricing_currency_allowed(
    session: Session, *, currency_code: str, prices_include_tax: bool
) -> None:
    """Flag-off choke point for price-list saves (32B section 15).

    While ``multi_currency_enabled`` is off — the default until slice 6
    revaluation passes — a non-base currency or a tax-inclusive price list
    is refused with 422 ``multi_currency_disabled`` before anything is
    written and before any ``exchange_rate`` row is read. With the flag on,
    32A activation decides which currencies may be used.
    """
    currency_service = DocumentCurrencyService(session)
    if get_settings().multi_currency_enabled:
        if currency_code != currency_service.base_currency_code():
            currency_service.ensure_active(currency_code)
        return
    base = currency_service.base_currency_code()
    if currency_code != base or prices_include_tax:
        raise MultiCurrencyDisabledError(
            details={
                "currency_code": currency_code,
                "base_currency_code": base,
                "prices_include_tax": prices_include_tax,
            }
        )


def _price_point_tail(value: str | None, minor_units: int) -> Decimal | None:
    """Parse the optional retail ladder tail (feature 32, answer 1).

    ``price_point_rounding`` is the price point every repriced shelf price
    snaps to within its major unit — ``0.99``, ``0.49``, ``0`` for whole
    units. It is an RRP-lists-only option: the caller supplies it, and
    :meth:`PriceListService.reprice` refuses it on a list that is not
    tax-inclusive, because a trade list rounds to minor units.
    """
    if value is None or not str(value).strip():
        return None
    raw = str(value).strip()
    try:
        tail = as_decimal(raw)
    except MoneyError as exc:
        raise UnprocessableError(
            "price_point_rounding must be a decimal tail such as 0.99.",
            details={"field": "price_point_rounding"},
        ) from exc
    if tail < ZERO or tail >= ONE:
        raise UnprocessableError(
            "price_point_rounding must be at least 0 and less than 1.",
            details={"field": "price_point_rounding", "value": raw},
        )
    quantum = minor_unit_quantum(minor_units)
    if tail.quantize(quantum) != tail:
        raise UnprocessableError(
            f"price_point_rounding {raw} does not fit a currency with {minor_units} minor units.",
            details={"field": "price_point_rounding", "value": raw},
        )
    return tail


def _apply_price_point(price: Decimal, tail: Decimal, minor_units: int) -> Decimal:
    """Snap ``price`` to its nearest retail price point (32B answer 1).

    The two candidates are the price points immediately below and above the
    computed price (``floor(price) + tail`` and one major unit higher); the
    nearer wins, ties going up, and the result is quantised to the
    currency's minor units. A zero price stays zero.
    """
    if price <= ZERO:
        return round_line_money(ZERO, minor_units)
    whole = price.to_integral_value(rounding=ROUND_DOWN)
    below = whole + tail
    above = below + ONE
    candidate = below if (price - below) <= (above - price) else above
    return round_line_money(candidate, minor_units)


def _reprice_rate(value: Decimal | int | str) -> Decimal:
    """Validate an explicitly supplied reprice rate (FX-02 precision)."""
    try:
        rate = as_decimal(value)
    except MoneyError as exc:
        raise UnprocessableError(
            "rate must be a positive decimal.", details={"field": "rate"}
        ) from exc
    if not rate.is_finite() or rate <= ZERO:
        raise UnprocessableError("rate must be greater than zero.", details={"field": "rate"})
    exponent = rate.as_tuple().exponent
    if not isinstance(exponent, int) or -exponent > RATE_SCALE:
        raise UnprocessableError(
            f"rate may have at most {RATE_SCALE} decimal places.",
            details={"field": "rate"},
        )
    return rate


def _reprice_value(
    base_price: Decimal, rate: Decimal, minor_units: int, tail: Decimal | None
) -> Decimal:
    """Base price -> target-currency price (D-P5, FX-02).

    Rates are units of FC per GBP, so base -> document currency MULTIPLIES.
    Rounding is to the target currency's minor units (D-B9), unless the
    retail ladder was supplied, in which case the price point wins.
    """
    raw = base_price * rate
    if tail is None:
        return round_line_money(raw, minor_units)
    return _apply_price_point(raw, tail, minor_units)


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

    def _require_range(self, price_list_id: uuid.UUID, range_id: uuid.UUID) -> PriceListRange:
        """Return one range owned by the price list, or 404."""
        self.get(price_list_id)
        price_range = self._session.execute(
            select(PriceListRange).where(
                PriceListRange.id == range_id,
                PriceListRange.price_list_id == price_list_id,
            )
        ).scalar_one_or_none()
        if price_range is None:
            raise NotFoundError("Price list range not found.")
        return price_range

    def _require_product_row(
        self, price_list_id: uuid.UUID, range_id: uuid.UUID, product_row_id: uuid.UUID
    ) -> PriceListProduct:
        """Return one product row owned by the range, or 404."""
        self._require_range(price_list_id, range_id)
        row = self._session.execute(
            select(PriceListProduct).where(
                PriceListProduct.id == product_row_id,
                PriceListProduct.range_id == range_id,
            )
        ).scalar_one_or_none()
        if row is None:
            raise NotFoundError("Price list product not found.")
        return row

    def range_counts(self, price_list_id: uuid.UUID) -> dict[uuid.UUID, tuple[int, int]]:
        """Whole-range product and break counts (never just the loaded page)."""
        product_counts: dict[uuid.UUID, int] = {}
        for range_id, count in self._session.execute(
            select(PriceListRange.id, func.count(PriceListProduct.id))
            .outerjoin(PriceListProduct, PriceListProduct.range_id == PriceListRange.id)
            .where(PriceListRange.price_list_id == price_list_id)
            .group_by(PriceListRange.id)
        ).all():
            product_counts[range_id] = int(count)
        break_counts: dict[uuid.UUID, int] = {}
        for range_id, count in self._session.execute(
            select(PriceListRange.id, func.count(PriceListBreak.id))
            .join(PriceListProduct, PriceListProduct.range_id == PriceListRange.id)
            .join(PriceListBreak, PriceListBreak.price_list_product_id == PriceListProduct.id)
            .where(PriceListRange.price_list_id == price_list_id)
            .group_by(PriceListRange.id)
        ).all():
            break_counts[range_id] = int(count)
        return {
            range_id: (product_counts.get(range_id, 0), break_counts.get(range_id, 0))
            for range_id in product_counts
        }

    def list_range_products(
        self,
        price_list_id: uuid.UUID,
        range_id: uuid.UUID,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[builtins.list[PriceListProduct], int]:
        """Server-paged and server-searched product rows for one range."""
        self._require_range(price_list_id, range_id)
        filters: list[Any] = [PriceListProduct.range_id == range_id]
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    Product.sku.ilike(pattern),
                    Product.description.ilike(pattern),
                )
            )
        for field, value in parse_filter_terms(filter, frozenset({"product_id", "has_breaks"})):
            if field == "product_id":
                filters.append(PriceListProduct.product_id == parse_uuid(value, field="product_id"))
            elif field == "has_breaks":
                break_exists = exists().where(
                    PriceListBreak.price_list_product_id == PriceListProduct.id
                )
                filters.append(
                    break_exists if parse_bool(value, field="has_breaks") else ~break_exists
                )
        base = (
            select(PriceListProduct)
            .join(Product, Product.id == PriceListProduct.product_id)
            .where(*filters)
        )
        total = self._session.execute(
            select(func.count()).select_from(base.subquery())
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _PRICE_LIST_PRODUCT_SORT_COLUMNS,
            default=[Product.sku.asc(), PriceListProduct.id.asc()],
        )
        rows = (
            self._session.execute(
                base.order_by(*ordering, PriceListProduct.id).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(rows), int(total)

    def _ensure_no_overlap(
        self,
        price_list_id: uuid.UUID,
        valid_from: date | None,
        valid_to: date | None,
        *,
        exclude_range_id: uuid.UUID | None = None,
    ) -> None:
        existing = self._session.execute(
            select(PriceListRange).where(PriceListRange.price_list_id == price_list_id)
        ).scalars()
        for other in existing:
            if exclude_range_id is not None and other.id == exclude_range_id:
                continue
            if _ranges_overlap((valid_from, valid_to), (other.valid_from, other.valid_to)):
                raise ConflictError(
                    "Price-list ranges must not overlap.",
                    details={"field": "ranges", "reason": "overlapping_ranges"},
                )

    @staticmethod
    def _product_row_snapshot(row: PriceListProduct, *, range_id: uuid.UUID) -> dict[str, object]:
        return {
            "range_id": str(range_id),
            "product_row_id": str(row.id),
            "product_id": str(row.product_id),
            "unit_price": row.unit_price,
            "breaks": [
                {"min_qty": break_row.min_qty, "unit_price": break_row.unit_price}
                for break_row in row.breaks
            ],
        }

    def add_products(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        range_id: uuid.UUID,
        products: Sequence[PriceListProductSpec],
        request_id: str | None = None,
    ) -> tuple[builtins.list[PriceListProduct], builtins.list[uuid.UUID]]:
        """Bulk-add products to a range, skipping ones already present there."""
        price_list = self.get(price_list_id)
        price_range = self._require_range(price_list_id, range_id)
        if not products:
            return [], []
        clean_products = _validate_ranges(
            self._session,
            [PriceListRangeSpec(products=products)],
        )[0].products
        existing_ids = set(
            self._session.execute(
                select(PriceListProduct.product_id).where(
                    PriceListProduct.range_id == price_range.id
                )
            )
            .scalars()
            .all()
        )
        added_rows: list[PriceListProduct] = []
        skipped_ids: list[uuid.UUID] = []
        for clean in clean_products:
            if clean.product_id in existing_ids:
                skipped_ids.append(clean.product_id)
                continue
            row = PriceListProduct(
                range_id=price_range.id,
                product_id=clean.product_id,
                unit_price=clean.unit_price,
                breaks=[
                    PriceListBreak(min_qty=break_row.min_qty, unit_price=break_row.unit_price)
                    for break_row in clean.breaks
                ],
            )
            self._session.add(row)
            added_rows.append(row)
        if not added_rows:
            return [], skipped_ids
        price_list.version += 1
        price_list.updated_by = actor
        _flush(self._session, "Product is already in this range.", field="products")
        self._audit.record(
            actor=actor,
            action="sales.price_list_products_added",
            entity_type="price_list",
            entity_id=str(price_list.id),
            after={
                "range_id": str(price_range.id),
                "added": [
                    {
                        "product_row_id": str(row.id),
                        "product_id": str(row.product_id),
                        "unit_price": row.unit_price,
                    }
                    for row in added_rows
                ],
                "skipped_product_ids": [str(product_id) for product_id in skipped_ids],
                "version": price_list.version,
            },
            request_id=request_id,
        )
        self._session.flush()
        return added_rows, skipped_ids

    def update_product_price(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        range_id: uuid.UUID,
        product_row_id: uuid.UUID,
        unit_price: Decimal | int | str,
        request_id: str | None = None,
    ) -> PriceListProduct:
        """Inline-edit one product row's base price (cell by cell)."""
        price_list = self.get(price_list_id)
        row = self._require_product_row(price_list_id, range_id, product_row_id)
        clean_price = _price(unit_price)
        before = self._product_row_snapshot(row, range_id=range_id)
        row.unit_price = clean_price
        price_list.version += 1
        price_list.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="sales.price_list_product_updated",
            entity_type="price_list",
            entity_id=str(price_list.id),
            before=before,
            after=self._product_row_snapshot(row, range_id=range_id),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def update_product_breaks(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        range_id: uuid.UUID,
        product_row_id: uuid.UUID,
        breaks: Sequence[PriceListBreakSpec],
        request_id: str | None = None,
    ) -> PriceListProduct:
        """Replace all quantity breaks for one product row as one unit."""
        price_list = self.get(price_list_id)
        row = self._require_product_row(price_list_id, range_id, product_row_id)
        clean_breaks = _validate_breaks(breaks)
        before = self._product_row_snapshot(row, range_id=range_id)
        for old in list(row.breaks):
            self._session.delete(old)
        self._session.flush()
        for break_row in clean_breaks:
            self._session.add(
                PriceListBreak(
                    price_list_product_id=row.id,
                    min_qty=break_row.min_qty,
                    unit_price=break_row.unit_price,
                )
            )
        _flush(self._session, "Quantity breaks conflict with existing data.", field="breaks")
        self._session.expire(row, ["breaks"])
        price_list.version += 1
        price_list.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.price_list_breaks_updated",
            entity_type="price_list",
            entity_id=str(price_list.id),
            before=before,
            after={
                "range_id": str(range_id),
                "product_row_id": str(row.id),
                "product_id": str(row.product_id),
                "unit_price": row.unit_price,
                "breaks": [
                    {"min_qty": break_row.min_qty, "unit_price": break_row.unit_price}
                    for break_row in clean_breaks
                ],
                "version": price_list.version,
            },
            request_id=request_id,
        )
        self._session.flush()
        return row

    def remove_product(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        range_id: uuid.UUID,
        product_row_id: uuid.UUID,
        request_id: str | None = None,
    ) -> None:
        """Remove one product row (and its breaks) from a range."""
        price_list = self.get(price_list_id)
        row = self._require_product_row(price_list_id, range_id, product_row_id)
        before = self._product_row_snapshot(row, range_id=range_id)
        self._session.delete(row)
        price_list.version += 1
        price_list.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="sales.price_list_product_removed",
            entity_type="price_list",
            entity_id=str(price_list.id),
            before=before,
            after={
                "range_id": str(range_id),
                "product_row_id": str(product_row_id),
                "version": price_list.version,
            },
            request_id=request_id,
        )
        self._session.flush()

    def add_range(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        valid_from: date | None = None,
        valid_to: date | None = None,
        request_id: str | None = None,
    ) -> PriceListRange:
        """Add one (empty) effective range to an existing price list."""
        price_list = self.get(price_list_id)
        _validate_validity(valid_from, valid_to)
        self._ensure_no_overlap(price_list_id, valid_from, valid_to)
        price_range = PriceListRange(
            price_list_id=price_list_id,
            valid_from=valid_from,
            valid_to=valid_to,
        )
        self._session.add(price_range)
        price_list.version += 1
        price_list.updated_by = actor
        _flush(self._session, "Price-list range conflicts with existing data.", field="ranges")
        self._audit.record(
            actor=actor,
            action="sales.price_list_range_added",
            entity_type="price_list",
            entity_id=str(price_list.id),
            after={
                "range_id": str(price_range.id),
                "valid_from": price_range.valid_from,
                "valid_to": price_range.valid_to,
                "version": price_list.version,
            },
            request_id=request_id,
        )
        self._session.flush()
        return price_range

    def update_range(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        range_id: uuid.UUID,
        valid_from: date | _Unset | None = UNSET,
        valid_to: date | _Unset | None = UNSET,
        request_id: str | None = None,
    ) -> PriceListRange:
        """Change one range's effective dates, keeping ranges non-overlapping."""
        price_list = self.get(price_list_id)
        price_range = self._require_range(price_list_id, range_id)
        result_from = _resolve_date(valid_from, price_range.valid_from)
        result_to = _resolve_date(valid_to, price_range.valid_to)
        _validate_validity(result_from, result_to)
        self._ensure_no_overlap(price_list_id, result_from, result_to, exclude_range_id=range_id)
        before = {
            "range_id": str(price_range.id),
            "valid_from": price_range.valid_from,
            "valid_to": price_range.valid_to,
        }
        price_range.valid_from = result_from
        price_range.valid_to = result_to
        price_list.version += 1
        price_list.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="sales.price_list_range_updated",
            entity_type="price_list",
            entity_id=str(price_list.id),
            before=before,
            after={
                "range_id": str(price_range.id),
                "valid_from": price_range.valid_from,
                "valid_to": price_range.valid_to,
                "version": price_list.version,
            },
            request_id=request_id,
        )
        self._session.flush()
        return price_range

    def delete_range(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        range_id: uuid.UUID,
        request_id: str | None = None,
    ) -> None:
        """Remove a range and every product/break inside it."""
        price_list = self.get(price_list_id)
        price_range = self._require_range(price_list_id, range_id)
        before = {
            "range_id": str(price_range.id),
            "valid_from": price_range.valid_from,
            "valid_to": price_range.valid_to,
        }
        self._session.delete(price_range)
        price_list.version += 1
        price_list.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="sales.price_list_range_removed",
            entity_type="price_list",
            entity_id=str(price_list.id),
            before=before,
            after={"range_id": str(range_id), "version": price_list.version},
            request_id=request_id,
        )
        self._session.flush()

    def create(
        self,
        *,
        actor: str,
        name: str | None = None,
        customer_id: uuid.UUID | None = None,
        is_active: bool = True,
        currency_code: str = "GBP",
        prices_include_tax: bool = False,
        ranges: Sequence[PriceListRangeSpec] = (),
        request_id: str | None = None,
    ) -> PriceList:
        code = _currency_code(currency_code)
        # Section 15 choke point: refused before any row is written.
        _require_pricing_currency_allowed(
            self._session, currency_code=code, prices_include_tax=prices_include_tax
        )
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
            currency_code=code,
            prices_include_tax=prices_include_tax,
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
        currency_code: str | None = None,
        prices_include_tax: bool | None = None,
        ranges: Sequence[PriceListRangeSpec] | None = None,
        request_id: str | None = None,
    ) -> PriceList:
        price_list = self.get(price_list_id)
        before = self._snapshot(price_list)
        new_code = _currency_code(currency_code) if currency_code is not None else None
        new_include_tax = prices_include_tax
        if new_code is not None or new_include_tax is not None:
            # Section 15 choke point, evaluated against the values that would
            # actually be stored (a partial PATCH keeps the omitted field).
            _require_pricing_currency_allowed(
                self._session,
                currency_code=new_code or price_list.currency_code,
                prices_include_tax=(
                    price_list.prices_include_tax if new_include_tax is None else new_include_tax
                ),
            )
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
        currency_changed = False
        if new_code is not None and new_code != price_list.currency_code:
            price_list.currency_code = new_code
            currency_changed = True
        if new_include_tax is not None and new_include_tax != price_list.prices_include_tax:
            price_list.prices_include_tax = new_include_tax
            currency_changed = True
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
        if currency_changed:
            # 32B section 10: a currency or tax-inclusive change gets its own
            # audit action with just those two fields either side.
            after_fields = {
                "currency_code": price_list.currency_code,
                "prices_include_tax": price_list.prices_include_tax,
            }
            self._audit.record(
                actor=actor,
                action="sales.price_list_currency_changed",
                entity_type="price_list",
                entity_id=str(price_list.id),
                before={
                    "currency_code": before["currency_code"],
                    "prices_include_tax": before["prices_include_tax"],
                },
                after=after_fields,
                request_id=request_id,
            )
        self._session.flush()
        return price_list

    def _base_price_index(
        self, source: PriceList
    ) -> tuple[dict[uuid.UUID, Decimal], dict[tuple[uuid.UUID, Decimal], Decimal]]:
        """Index the base list's product and break prices (32B section 8.3).

        A product can sit in several ranges; the range with the latest
        ``valid_from`` wins (the same ordering ``_range_product_price``
        uses), so the index is deterministic.
        """
        product_rows = self._session.execute(
            select(PriceListProduct)
            .join(PriceListRange, PriceListRange.id == PriceListProduct.range_id)
            .where(PriceListRange.price_list_id == source.id)
            .order_by(PriceListRange.valid_from.desc().nulls_last(), PriceListProduct.id)
        ).scalars()
        products: dict[uuid.UUID, Decimal] = {}
        for row in product_rows:
            products.setdefault(row.product_id, row.unit_price)
        break_rows = self._session.execute(
            select(PriceListBreak, PriceListProduct.product_id)
            .join(PriceListProduct, PriceListProduct.id == PriceListBreak.price_list_product_id)
            .join(PriceListRange, PriceListRange.id == PriceListProduct.range_id)
            .where(PriceListRange.price_list_id == source.id)
            .order_by(
                PriceListRange.valid_from.desc().nulls_last(),
                PriceListProduct.id,
                PriceListBreak.min_qty,
            )
        ).all()
        breaks: dict[tuple[uuid.UUID, Decimal], Decimal] = {}
        for break_row, product_id in break_rows:
            breaks.setdefault((product_id, break_row.min_qty), break_row.unit_price)
        return products, breaks

    def reprice(
        self,
        *,
        actor: str,
        price_list_id: uuid.UUID,
        rate: Decimal | int | str | None = None,
        rate_date: date | None = None,
        dry_run: bool = False,
        price_point_rounding: str | None = None,
        request_id: str | None = None,
    ) -> dict[str, Any]:
        """Reprice one list from the base-currency list of the same scope.

        32B section 8 (D-P5, Matt's answers 1/4/6). The source list is the
        one denominated in the base currency with the same scope (same
        ``customer_id``, or general when general); ``new_price = base_price
        x rate`` because rates are units of FC per GBP, rounded to the
        target currency's minor units. A product or break with no base
        counterpart is skipped with a reason, never zeroed. ``dry_run``
        reports the same numbers and writes nothing — it does not even
        mutate the loaded rows.

        The feature flag is checked first (section 15): reprice is refused
        with 422 ``multi_currency_disabled`` before any rate row is read.
        """
        target = self.get(price_list_id)
        if not get_settings().multi_currency_enabled:
            raise MultiCurrencyDisabledError(
                details={
                    "price_list_id": str(target.id),
                    "currency_code": target.currency_code,
                }
            )
        currency_service = DocumentCurrencyService(self._session)
        minor_units = currency_service.minor_units_for(target.currency_code)
        tail = _price_point_tail(price_point_rounding, minor_units)
        if tail is not None and not target.prices_include_tax:
            raise UnprocessableError(
                "price_point_rounding applies only to a tax-inclusive (RRP) price "
                "list; a trade list rounds to the currency's minor units.",
                details={"field": "price_point_rounding"},
            )
        if rate is None:
            resolved = currency_service.resolve(
                currency_code=target.currency_code,
                document_date=rate_date or date.today(),
            )
            effective_rate = resolved.rate
            rate_source = resolved.source or "FEED"
        else:
            effective_rate = _reprice_rate(rate)
            rate_source = "MANUAL"
        base_code = currency_service.base_currency_code()
        scope_clause = (
            PriceList.customer_id == target.customer_id
            if target.customer_id is not None
            else PriceList.customer_id.is_(None)
        )
        source_list = self._session.execute(
            select(PriceList)
            .where(
                PriceList.currency_code == base_code,
                PriceList.id != target.id,
                scope_clause,
            )
            .order_by(PriceList.created_at.asc(), PriceList.id.asc())
            .limit(1)
        ).scalar_one_or_none()
        if source_list is None:
            raise UnprocessableError(
                "No base-currency price list exists for this scope.",
                details={"field": "price_list_id", "reason": "no_base_price_list"},
            )
        products, breaks = self._base_price_index(source_list)
        pending: list[tuple[Any, Decimal]] = []
        skipped: list[dict[str, Any]] = []
        seen: set[tuple[uuid.UUID, str]] = set()

        def skip(product_id: uuid.UUID, reason: str) -> None:
            if (product_id, reason) in seen:
                return
            seen.add((product_id, reason))
            skipped.append({"product_id": product_id, "reason": reason})

        for price_range in target.ranges:
            for row in price_range.products:
                base_price = products.get(row.product_id)
                if base_price is None:
                    skip(row.product_id, "no_base_price")
                else:
                    pending.append(
                        (row, _reprice_value(base_price, effective_rate, minor_units, tail))
                    )
                for break_row in row.breaks:
                    base_break = breaks.get((row.product_id, break_row.min_qty))
                    if base_break is None:
                        skip(row.product_id, "no_base_price_break")
                        continue
                    pending.append(
                        (
                            break_row,
                            _reprice_value(base_break, effective_rate, minor_units, tail),
                        )
                    )
        if dry_run:
            return {
                "updated": len(pending),
                "skipped": skipped,
                "rate": effective_rate,
                "rate_source": rate_source,
                "dry_run": True,
            }
        for target_row, value in pending:
            target_row.unit_price = value
        target.version += 1
        target.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.price_list_repriced",
            entity_type="price_list",
            entity_id=str(target.id),
            after={
                "rate": str(effective_rate),
                "rate_source": rate_source,
                "updated": len(pending),
                "skipped": len(skipped),
                "price_point_rounding": price_point_rounding,
                "source_price_list_id": str(source_list.id),
            },
            request_id=request_id,
        )
        self._session.flush()
        return {
            "updated": len(pending),
            "skipped": skipped,
            "rate": effective_rate,
            "rate_source": rate_source,
            "dry_run": False,
        }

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
            "currency_code": price_list.currency_code,
            "prices_include_tax": price_list.prices_include_tax,
            "version": price_list.version,
            "ranges": [_range_snapshot(price_range) for price_range in price_list.ranges],
        }


def _validate_scope(
    session: Session,
    scope_type: str,
    product_id: uuid.UUID | None,
    product_type_code: str | None,
    category_code: str | None,
) -> tuple[str, uuid.UUID | None, str | None, str | None]:
    scope = scope_type.strip().upper()
    if scope not in DISCOUNT_SCOPE_TYPES:
        raise UnprocessableError(
            "scope_type must be PRODUCT, TYPE or CATEGORY.", details={"field": "scope_type"}
        )
    targets = {
        "product_id": product_id,
        "product_type_code": product_type_code,
        "category_code": category_code,
    }
    required = {"PRODUCT": "product_id", "TYPE": "product_type_code", "CATEGORY": "category_code"}[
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
        assert product_type_code is not None
        if session.get(ProductType, product_type_code) is None:
            raise UnprocessableError(
                "Product type does not exist.", details={"field": "product_type_code"}
            )
    else:
        assert category_code is not None
        if session.get(ProductCategory, category_code) is None:
            raise UnprocessableError("Category does not exist.", details={"field": "category_code"})
    return scope, product_id, product_type_code, category_code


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
            frozenset(
                {"scope_type", "product_id", "product_type_code", "category_code", "is_active"}
            ),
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
            elif field == "product_type_code":
                filters.append(
                    Discount.product_type_code
                    == _normalise_code(value, field="product_type_code", max_length=20)
                )
            elif field == "category_code":
                filters.append(
                    Discount.category_code
                    == _normalise_code(value, field="category_code", max_length=10)
                )
            elif field == "is_active":
                filters.append(Discount.is_active.is_(parse_bool(value, field="is_active")))
        joined = (
            select(Discount)
            .outerjoin(Product, Product.id == Discount.product_id)
            .outerjoin(ProductType, ProductType.code == Discount.product_type_code)
            .outerjoin(ProductCategory, ProductCategory.code == Discount.category_code)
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
        product_type_code: str | None = None,
        category_code: str | None = None,
        valid_from: date | None = None,
        valid_to: date | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Discount:
        scope, prod, ptype, cat = _validate_scope(
            self._session, scope_type, product_id, product_type_code, category_code
        )
        _validate_validity(valid_from, valid_to)
        row = Discount(
            scope_type=scope,
            product_id=prod,
            product_type_code=ptype,
            category_code=cat,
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
        product_type_code: str | _Unset | None = UNSET,
        category_code: str | _Unset | None = UNSET,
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
        result_type: str | None = (
            row.product_type_code if isinstance(product_type_code, _Unset) else product_type_code
        )
        result_category: str | None = (
            row.category_code if isinstance(category_code, _Unset) else category_code
        )
        scope, prod, ptype, cat = _validate_scope(
            self._session, result_scope, result_product, result_type, result_category
        )
        result_from = _resolve_date(valid_from, row.valid_from)
        result_to = _resolve_date(valid_to, row.valid_to)
        _validate_validity(result_from, result_to)
        row.scope_type = scope
        row.product_id = prod
        row.product_type_code = ptype
        row.category_code = cat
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
            "product_type_code": row.product_type_code,
            "category_code": row.category_code,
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
                    (Discount.scope_type == "TYPE")
                    & (Discount.product_type_code == product.type_code),
                    (Discount.scope_type == "CATEGORY")
                    & (Discount.category_code == product.category_code),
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
        price_list_currency_code: str | None = None
        prices_include_tax = False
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
                price_list_currency_code = found.currency_code
                prices_include_tax = found.prices_include_tax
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
            price_list_currency_code=price_list_currency_code,
            prices_include_tax=prices_include_tax,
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
            currency_code=price_list.currency_code,
            prices_include_tax=price_list.prices_include_tax,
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
            currency_code=price_list.currency_code,
            prices_include_tax=price_list.prices_include_tax,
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
