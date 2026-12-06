"""Property-style rounding tests for line amounts and document totals."""

from __future__ import annotations

import random
from decimal import ROUND_HALF_UP, Decimal

from app.domains.platform.money import (
    LINE_QUANTUM,
    line_gross,
    line_net,
    line_vat,
    round_line_money,
    sum_line_totals,
)


def test_rounding_is_half_up_for_random_money() -> None:
    rng = random.Random(20261206)
    for _ in range(500):
        value = Decimal(rng.randint(-10_000_000, 10_000_000)) / Decimal(1_000_000)
        expected = value.quantize(LINE_QUANTUM, rounding=ROUND_HALF_UP)
        assert round_line_money(value) == expected


def test_line_net_vat_and_gross_reconcile_for_random_values() -> None:
    rng = random.Random(42)
    for _ in range(500):
        quantity = Decimal(rng.randint(1, 10_000)) / Decimal(100)
        unit_price = Decimal(rng.randint(1, 100_000)) / Decimal(1000)
        discount = Decimal(rng.randint(0, 10_000)) / Decimal(100)
        vat_rate = Decimal(rng.choice([0, 5, 20]))

        net = line_net(quantity, unit_price, discount)
        expected_net = (quantity * unit_price * (Decimal(1) - discount / Decimal(100))).quantize(
            LINE_QUANTUM, rounding=ROUND_HALF_UP
        )
        assert net == expected_net

        vat = line_vat(net, vat_rate)
        assert vat == (net * vat_rate / Decimal(100)).quantize(LINE_QUANTUM, rounding=ROUND_HALF_UP)
        assert line_gross(net, vat) == net + vat


def test_document_total_equals_sum_of_rounded_lines() -> None:
    rng = random.Random(7)
    for _ in range(200):
        raw_lines = [
            Decimal(rng.randint(-2_000_000, 2_000_000)) / Decimal(1_000_000)
            for _ in range(rng.randint(1, 25))
        ]
        rounded_total = sum_line_totals(raw_lines)
        direct_sum = sum(
            (value.quantize(LINE_QUANTUM, rounding=ROUND_HALF_UP) for value in raw_lines),
            Decimal(0),
        )
        assert rounded_total == direct_sum.quantize(LINE_QUANTUM, rounding=ROUND_HALF_UP)
