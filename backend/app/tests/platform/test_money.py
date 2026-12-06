"""Money primitives: Decimal only, NUMERIC(18,4), ROUND_HALF_UP."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import Numeric

from app.domains.platform.money import (
    MONEY_PRECISION,
    MONEY_SCALE,
    Money,
    MoneyError,
    as_decimal,
    line_gross,
    line_net,
    line_vat,
    round_line_money,
    sum_line_totals,
    to_money,
)


def test_X_02_money_is_decimal_not_float() -> None:
    assert to_money("1.23456") == Decimal("1.2346")
    assert to_money(Decimal("2.5")) == Decimal("2.5000")
    assert round_line_money(Decimal("2.345")) == Decimal("2.35")

    bad_float: Any = 0.1
    with pytest.raises(MoneyError):
        as_decimal(bad_float)
    with pytest.raises(MoneyError):
        to_money(bad_float)
    with pytest.raises(MoneyError):
        as_decimal(True)
    with pytest.raises(MoneyError):
        to_money("not money")

    money_type = Money()
    assert isinstance(money_type.impl, Numeric)
    assert money_type.impl.precision == MONEY_PRECISION
    assert money_type.impl.scale == MONEY_SCALE


def test_money_line_calculation_rounds_each_component() -> None:
    net = line_net(Decimal("3"), Decimal("1.115"), Decimal("10"))
    assert net == Decimal("3.01")

    vat = line_vat(net, Decimal("20"))
    assert vat == Decimal("0.60")
    assert line_gross(net, vat) == Decimal("3.61")


def test_document_total_is_sum_of_rounded_lines() -> None:
    values = [Decimal("1.005"), Decimal("2.005"), Decimal("3.004")]
    assert sum_line_totals(values) == Decimal("6.02")
    assert sum_line_totals(values) == sum(round_line_money(value) for value in values)
