"""Feature-16 allocation port for sales orders (O2C-16, O2C-18..22).

Acknowledgment triggers allocation for STOCK lines only, through this port;
feature 16 (allocation/picking/shipping) supplies the real adapter over the
stock engine's reserve/release primitive. Until then the default adapter is
the stub below: it allocates nothing and releases nothing, so every stock
line reports a full shortfall — which must never block acknowledgment
(O2C-16). Quantities on the port are stock-UoM quantities (the entered sales
quantity converted via the line's snapshotted O2C-38 conversion).

The port is deliberately line-oriented (no locations/lots): location choice,
FEFO/FIFO lot policy and serial reservation are feature 16's allocation
strategy (O2C-19), not this feature's concern.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Protocol

from app.domains.platform.money import ZERO


@dataclass(frozen=True)
class AllocationRequestLine:
    """One stock line asking the allocator for ``quantity`` stock units."""

    line_id: uuid.UUID
    line_number: int
    product_id: uuid.UUID
    warehouse_id: uuid.UUID
    quantity: Decimal


@dataclass(frozen=True)
class AllocationLineResult:
    """Per-line outcome: how much was allocated, how much fell short."""

    line_id: uuid.UUID
    line_number: int
    requested_quantity: Decimal
    allocated_quantity: Decimal

    @property
    def shortfall_quantity(self) -> Decimal:
        """Requested quantity the allocator could not reserve (>= 0)."""
        shortfall = self.requested_quantity - self.allocated_quantity
        return shortfall if shortfall > ZERO else ZERO


@dataclass(frozen=True)
class AllocationOutcome:
    """The allocator's answer for one order-level request."""

    results: tuple[AllocationLineResult, ...] = ()

    @property
    def allocated_line_count(self) -> int:
        return sum(1 for result in self.results if result.allocated_quantity > ZERO)

    @property
    def shortfall_line_count(self) -> int:
        return sum(1 for result in self.results if result.shortfall_quantity > ZERO)


class SalesAllocationPort(Protocol):
    """Allocate stock lines at acknowledgment; release them at cancel (O2C-22)."""

    def allocate_for_order(
        self,
        *,
        sales_order_id: uuid.UUID,
        lines: Sequence[AllocationRequestLine],
    ) -> AllocationOutcome:
        """Reserve what is available; shortfalls are reported, never raised."""
        ...

    def release_for_order(
        self,
        *,
        sales_order_id: uuid.UUID,
        lines: Sequence[AllocationRequestLine],
    ) -> AllocationOutcome:
        """Release active allocations for the given stock lines."""
        ...


@dataclass
class StubSalesAllocationPort:
    """No-op adapter until feature 16: nothing is ever allocated or released.

    Both calls are recorded so tests can assert which lines were (and were
    not) offered to the allocator without a stock engine.
    """

    allocate_calls: list[tuple[uuid.UUID, tuple[AllocationRequestLine, ...]]] = field(
        default_factory=list
    )
    release_calls: list[tuple[uuid.UUID, tuple[AllocationRequestLine, ...]]] = field(
        default_factory=list
    )

    def allocate_for_order(
        self,
        *,
        sales_order_id: uuid.UUID,
        lines: Sequence[AllocationRequestLine],
    ) -> AllocationOutcome:
        recorded = tuple(lines)
        self.allocate_calls.append((sales_order_id, recorded))
        return AllocationOutcome(
            results=tuple(
                AllocationLineResult(
                    line_id=line.line_id,
                    line_number=line.line_number,
                    requested_quantity=line.quantity,
                    allocated_quantity=ZERO,
                )
                for line in recorded
            )
        )

    def release_for_order(
        self,
        *,
        sales_order_id: uuid.UUID,
        lines: Sequence[AllocationRequestLine],
    ) -> AllocationOutcome:
        recorded = tuple(lines)
        self.release_calls.append((sales_order_id, recorded))
        return AllocationOutcome(
            results=tuple(
                AllocationLineResult(
                    line_id=line.line_id,
                    line_number=line.line_number,
                    requested_quantity=line.quantity,
                    allocated_quantity=ZERO,
                )
                for line in recorded
            )
        )


__all__ = [
    "AllocationLineResult",
    "AllocationOutcome",
    "AllocationRequestLine",
    "SalesAllocationPort",
    "StubSalesAllocationPort",
]
