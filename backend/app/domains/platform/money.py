"""Decimal money arithmetic.

Money is ``Decimal`` in application code and ``NUMERIC(18,4)`` in PostgreSQL.
Binary floating point is rejected at every entry point. Line net, VAT and
gross are rounded to two decimal places with ``ROUND_HALF_UP``; document totals
are the sum of the rounded line amounts (X-02, X-03, X-06).
"""

from __future__ import annotations

from collections.abc import Iterable
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from sqlalchemy import Numeric
from sqlalchemy.engine import Dialect
from sqlalchemy.types import TypeDecorator

MONEY_PRECISION = 18
MONEY_SCALE = 4
MONEY_QUANTUM = Decimal("0.0001")
LINE_QUANTUM = Decimal("0.01")
ZERO = Decimal("0")
ONE = Decimal("1")
HUNDRED = Decimal("100")


class MoneyError(ValueError):
    """A value cannot be represented as money."""


def as_decimal(value: Decimal | int | str) -> Decimal:
    """Return ``value`` as an exact ``Decimal``.

    Floats are rejected: they cannot represent decimal money exactly, and
    accepting them would silently introduce binary rounding into the ledger.
    """

    if isinstance(value, bool):
        raise MoneyError("Booleans are not valid decimal values.")
    if isinstance(value, float):
        raise MoneyError("Binary floating point is not allowed for money; use Decimal.")
    if isinstance(value, Decimal):
        decimal_value = value
    elif isinstance(value, (int, str)):
        try:
            decimal_value = Decimal(str(value).strip())
        except InvalidOperation as exc:
            raise MoneyError(f"{value!r} is not a decimal value.") from exc
    else:
        raise MoneyError(f"{type(value).__name__} is not a decimal value.")
    if not decimal_value.is_finite():
        raise MoneyError("Money must be finite.")
    return decimal_value


def to_money(value: Decimal | int | str) -> Decimal:
    """Quantise ``value`` to the stored money scale (4 dp)."""

    return as_decimal(value).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)


def round_line_money(value: Decimal | int | str) -> Decimal:
    """Round a line net, VAT or gross amount to 2 dp (``ROUND_HALF_UP``)."""

    return as_decimal(value).quantize(LINE_QUANTUM, rounding=ROUND_HALF_UP)


def line_net(
    quantity: Decimal,
    unit_price: Decimal | int | str,
    discount_percent: Decimal | int | str = ZERO,
) -> Decimal:
    """Calculate a rounded line net: qty x unit price x (1 - discount%)."""

    discount = to_money(discount_percent)
    if discount < ZERO or discount > HUNDRED:
        raise MoneyError("discount_percent must be between 0 and 100.")
    raw = as_decimal(quantity) * to_money(unit_price) * (ONE - discount / HUNDRED)
    return round_line_money(raw)


def line_vat(net: Decimal | int | str, vat_rate_percent: Decimal | int | str) -> Decimal:
    """Calculate rounded VAT for a line from a snapshotted tax rate."""

    rate = to_money(vat_rate_percent)
    if rate < ZERO:
        raise MoneyError("vat_rate_percent must not be negative.")
    return round_line_money(as_decimal(net) * rate / HUNDRED)


def line_gross(net: Decimal | int | str, vat: Decimal | int | str) -> Decimal:
    """Return a rounded gross amount from already-rounded net and VAT."""

    return round_line_money(as_decimal(net) + as_decimal(vat))


def sum_line_totals(values: Iterable[Decimal | int | str]) -> Decimal:
    """Sum rounded line totals.

    Document totals are the sum of the already-rounded line amounts; the total
    is not re-derived from unrounded unit prices.
    """

    total = ZERO
    for value in values:
        total += round_line_money(value)
    return round_line_money(total)


class Money(TypeDecorator[Decimal]):
    """SQLAlchemy type for money: ``NUMERIC(18,4)`` with Decimal results."""

    impl = Numeric(MONEY_PRECISION, MONEY_SCALE)
    cache_ok = True

    def process_bind_param(self, value: Any, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        return to_money(value)

    def process_result_value(self, value: Any, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        return to_money(value)
