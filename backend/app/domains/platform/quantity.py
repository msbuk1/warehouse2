"""Exact quantity arithmetic governed by unit-of-measure precision (X-04).

Quantities are exact decimals, never floats. ``Uom.precision`` determines the
number of decimal places: EA is 0, KG is 3. The same precision applies to
stock, allocations, counts and conversions. The database stores quantities as
``NUMERIC(18,4)``; the UoM precision is applied by the domain primitive before
anything is persisted, and it may not exceed the stored scale (4). A value with
more than four decimal places is rejected when bound rather than silently
rounded by PostgreSQL.

Product weights and volume are measurements rather than UoM-governed
quantities: they are stored as ``NUMERIC(18,3)`` and rejected when a caller
supplies more than three decimal places (P2I-35).
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from sqlalchemy import Numeric
from sqlalchemy.engine import Dialect
from sqlalchemy.types import TypeDecorator

from app.domains.platform.money import MoneyError, as_decimal

QUANTITY_PRECISION = 18
QUANTITY_SCALE = 4
QUANTITY_QUANTUM = Decimal(1).scaleb(-QUANTITY_SCALE)
DEFAULT_UOM_PRECISION: dict[str, int] = {"EA": 0, "KG": 3}
MAX_UOM_PRECISION = QUANTITY_SCALE

MEASUREMENT_PRECISION = 18
MEASUREMENT_SCALE = 3
MEASUREMENT_QUANTUM = Decimal(1).scaleb(-MEASUREMENT_SCALE)


class QuantityError(ValueError):
    """A quantity is invalid for the given unit of measure."""


def _precision_quantum(precision: int) -> Decimal:
    if isinstance(precision, bool) or not isinstance(precision, int):
        raise QuantityError("UoM precision must be an integer.")
    if precision < 0 or precision > MAX_UOM_PRECISION:
        raise QuantityError(
            f"UoM precision must be between 0 and {MAX_UOM_PRECISION} (the stored quantity scale)."
        )
    return Decimal(1).scaleb(-precision)


def precision_for_uom(uom_code: str) -> int:
    """Return the configured precision for a UoM code.

    Feature 04 replaces this small registry with the ``uom`` master table; the
    primitive is deliberately the single place that reads precision.
    """

    try:
        return DEFAULT_UOM_PRECISION[uom_code.upper()]
    except KeyError as exc:
        raise QuantityError(f"Unknown unit of measure: {uom_code!r}.") from exc


def validate_precision(precision: int) -> int:
    """Return ``precision`` after checking it is between 0 and the stored scale."""

    _precision_quantum(precision)
    return precision


def quantize_quantity(value: Decimal | int | str, precision: int) -> Decimal:
    """Quantise ``value`` to the UoM precision with ``ROUND_HALF_UP``."""

    try:
        return as_decimal(value).quantize(_precision_quantum(precision), rounding=ROUND_HALF_UP)
    except MoneyError as exc:
        raise QuantityError(str(exc)) from exc


def validate_quantity_precision(
    value: Decimal | int | str,
    precision: int,
    *,
    allow_zero: bool = True,
    allow_negative: bool = True,
) -> Decimal:
    """Validate a quantity against a UoM precision without rounding it.

    A value with more decimal places than the UoM allows is rejected, not
    silently rounded (X-04). The same function is used by the service and the
    API validator endpoint, so both apply the identical rule.
    """

    quantum = _precision_quantum(precision)
    try:
        quantity = as_decimal(value)
    except MoneyError as exc:
        raise QuantityError(str(exc)) from exc
    if quantity != quantity.quantize(quantum):
        raise QuantityError(
            f"Quantity {quantity} has more than {precision} decimal places "
            "for this unit of measure."
        )
    if not allow_negative and quantity < 0:
        raise QuantityError("Quantity must not be negative.")
    if not allow_zero and quantity == 0:
        raise QuantityError("Quantity must be greater than zero.")
    return quantity.quantize(quantum)


def validate_measurement_precision(
    value: Decimal | int | str,
    *,
    allow_zero: bool = True,
    allow_negative: bool = True,
) -> Decimal:
    """Validate a weight or volume against the stored three-decimal scale.

    Like quantities, a value with more decimal places is rejected rather than
    rounded, so the API and the service apply the same rule (P2I-35).
    """

    return validate_quantity_precision(
        value,
        MEASUREMENT_SCALE,
        allow_zero=allow_zero,
        allow_negative=allow_negative,
    )


def to_quantity(value: Decimal | int | str, uom_code: str) -> Decimal:
    """Return a quantity quantised to the UoM's precision."""

    return quantize_quantity(value, precision_for_uom(uom_code))


def validate_quantity(
    value: Decimal | int | str,
    uom_code: str,
    *,
    allow_zero: bool = False,
    allow_negative: bool = False,
) -> Decimal:
    """Validate and quantise a quantity for stock or allocation use."""

    quantity = to_quantity(value, uom_code)
    if not allow_negative and quantity < 0:
        raise QuantityError("Quantity must not be negative.")
    if not allow_zero and quantity == 0:
        raise QuantityError("Quantity must be greater than zero.")
    return quantity


def sum_quantities(values: list[Decimal], uom_code: str) -> Decimal:
    """Sum exact quantities and re-apply the UoM precision."""

    total = Decimal(0)
    for value in values:
        total += to_quantity(value, uom_code)
    return to_quantity(total, uom_code)


class Measurement(TypeDecorator[Decimal]):
    """SQLAlchemy type for weights and volumes stored as ``NUMERIC(18,3)``."""

    impl = Numeric(MEASUREMENT_PRECISION, MEASUREMENT_SCALE)
    cache_ok = True

    def process_bind_param(self, value: Any, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        try:
            decimal_value = as_decimal(value)
            quantized = decimal_value.quantize(MEASUREMENT_QUANTUM)
        except (MoneyError, InvalidOperation) as exc:
            raise QuantityError(str(exc)) from exc
        if quantized != decimal_value:
            raise QuantityError(
                f"Measurement {decimal_value} has more than {MEASUREMENT_SCALE} decimal "
                "places and would be rounded by the database."
            )
        return quantized

    def process_result_value(self, value: Any, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        return as_decimal(value)


class Quantity(TypeDecorator[Decimal]):
    """SQLAlchemy type for exact quantities stored as ``NUMERIC(18,4)``."""

    impl = Numeric(QUANTITY_PRECISION, QUANTITY_SCALE)
    cache_ok = True

    def process_bind_param(self, value: Any, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        try:
            decimal_value = as_decimal(value)
            quantized = decimal_value.quantize(QUANTITY_QUANTUM)
        except (MoneyError, InvalidOperation) as exc:
            raise QuantityError(str(exc)) from exc
        if quantized != decimal_value:
            raise QuantityError(
                f"Quantity {decimal_value} has more than {QUANTITY_SCALE} decimal "
                "places and would be rounded by the database."
            )
        return quantized

    def process_result_value(self, value: Any, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        return as_decimal(value)
