"""Pure spreading arithmetic for budgets (R2R-78)."""

from __future__ import annotations

from collections.abc import Sequence
from decimal import ROUND_DOWN, Decimal

from app.core.errors import UnprocessableError
from app.domains.platform.money import HUNDRED, LINE_QUANTUM, ZERO

PERIOD_COUNT = 12


def spread_evenly(total: Decimal) -> list[Decimal]:
    """Split ``total`` over the 12 periods; the final period takes the residual."""

    share = (total / PERIOD_COUNT).quantize(LINE_QUANTUM, rounding=ROUND_DOWN)
    return _with_residual(total, [share] * PERIOD_COUNT, PERIOD_COUNT - 1)


def spread_by_percentages(total: Decimal, percentages: Sequence[Decimal]) -> list[Decimal]:
    """Split ``total`` by a percentage for each period; they must total 100.

    The residual goes to the final period that has a percentage, so a period
    planned at 0% stays at exactly zero.
    """

    if len(percentages) != PERIOD_COUNT:
        raise UnprocessableError(
            f"Give one percentage for each of the {PERIOD_COUNT} periods.",
            details={"field": "percentages"},
        )
    if any(percentage < ZERO for percentage in percentages):
        raise UnprocessableError(
            "Percentages must not be negative.", details={"field": "percentages"}
        )
    if sum(percentages, ZERO) != HUNDRED:
        raise UnprocessableError(
            "The percentages must add up to 100.",
            details={"field": "percentages", "total": str(sum(percentages, ZERO))},
        )
    shares = [
        (total * percentage / HUNDRED).quantize(LINE_QUANTUM, rounding=ROUND_DOWN)
        for percentage in percentages
    ]
    final = max(index for index, percentage in enumerate(percentages) if percentage > ZERO)
    return _with_residual(total, shares, final)


def _with_residual(total: Decimal, shares: list[Decimal], index: int) -> list[Decimal]:
    # Shares are rounded towards zero, so the residual always has the same
    # sign as the total and can never turn a small period negative.
    result = list(shares)
    result[index] += total - sum(shares, ZERO)
    return result
