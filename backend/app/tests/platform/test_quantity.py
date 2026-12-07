"""Quantity precision is exact and governed by the unit of measure."""

from __future__ import annotations

from decimal import Decimal
from typing import Any, cast

import pytest
from sqlalchemy import Numeric
from sqlalchemy.engine import Dialect

from app.domains.platform.quantity import (
    MAX_UOM_PRECISION,
    Measurement,
    Quantity,
    QuantityError,
    precision_for_uom,
    quantize_quantity,
    sum_quantities,
    to_quantity,
    validate_measurement_precision,
    validate_quantity,
)


def test_X_04_uom_precision_applies_to_stock() -> None:
    assert precision_for_uom("EA") == 0
    assert precision_for_uom("KG") == 3
    assert to_quantity("3.49", "EA") == Decimal("3")
    assert to_quantity("3.50", "EA") == Decimal("4")
    assert to_quantity("1.23456", "KG") == Decimal("1.235")
    assert sum_quantities([Decimal("0.1"), Decimal("0.2")], "KG") == Decimal("0.300")

    bad_float: Any = 1.5
    with pytest.raises(QuantityError):
        to_quantity(bad_float, "EA")
    with pytest.raises(QuantityError):
        validate_quantity(Decimal("0"), "EA")
    with pytest.raises(QuantityError):
        validate_quantity(Decimal("-1"), "KG")
    with pytest.raises(QuantityError):
        precision_for_uom("L")

    quantity_type = Quantity()
    assert isinstance(quantity_type.impl, Numeric)
    assert quantity_type.impl.precision == 18
    assert quantity_type.impl.scale == 4


def test_quantity_precision_is_round_half_up() -> None:
    assert quantize_quantity(Decimal("2.5"), 0) == Decimal("3")
    assert quantize_quantity(Decimal("-2.5"), 0) == Decimal("-3")


def test_X_04_uom_precision_cannot_exceed_the_stored_scale() -> None:
    assert MAX_UOM_PRECISION == 4
    assert quantize_quantity(Decimal("1.2345"), MAX_UOM_PRECISION) == Decimal("1.2345")

    with pytest.raises(QuantityError):
        quantize_quantity(Decimal("1.23456"), 5)
    with pytest.raises(QuantityError):
        quantize_quantity(Decimal("1.23456"), MAX_UOM_PRECISION + 1)


def test_quantity_bind_rejects_values_beyond_the_stored_scale() -> None:
    quantity_type = Quantity()
    dialect = cast(Dialect, None)

    assert quantity_type.process_bind_param(Decimal("1.2345"), dialect) == Decimal("1.2345")
    assert quantity_type.process_bind_param(Decimal("1.23000"), dialect) == Decimal("1.2300")
    with pytest.raises(QuantityError):
        quantity_type.process_bind_param(Decimal("1.23456"), dialect)


def test_P2I_35_measurement_uses_three_decimal_places() -> None:
    measurement_type = Measurement()
    dialect = cast(Dialect, None)

    assert isinstance(measurement_type.impl, Numeric)
    assert measurement_type.impl.precision == 18
    assert measurement_type.impl.scale == 3
    assert measurement_type.process_bind_param(Decimal("1.234"), dialect) == Decimal("1.234")
    assert measurement_type.process_bind_param(Decimal("1.23000"), dialect) == Decimal("1.230")
    with pytest.raises(QuantityError):
        measurement_type.process_bind_param(Decimal("1.2345"), dialect)

    assert validate_measurement_precision("1.234") == Decimal("1.234")
    with pytest.raises(QuantityError):
        validate_measurement_precision("1.2345")
    with pytest.raises(QuantityError):
        validate_measurement_precision("-0.001", allow_negative=False)
