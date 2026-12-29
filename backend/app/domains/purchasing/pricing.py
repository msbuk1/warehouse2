"""Finds a purchase price and says where it came from (feature 41, ADR-0053).

The first step with a price wins (SIT-03):

1. Typed: the buyer entered it.
2. Agreement: reserved for feature 42.
3. Supplier item: the agreed price for this supplier and product.
4. Supplier price list: reserved.
5. Last purchase: the last confirmed order line from this supplier.

Every purchase price question goes through this service, so the screen, the
API and planned purchase orders always give the same answer.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.catalog.models import ItemSupplier
from app.domains.purchasing.orders.models import (
    PRICE_LAST_PURCHASE,
    PRICE_SUPPLIER_ITEM,
    PRICE_TYPED,
    PurchaseOrder,
    PurchaseOrderLine,
)


@dataclass(frozen=True)
class PurchasePrice:
    """A price with its source; ``None`` as the source means it was not recorded."""

    unit_cost: Decimal
    source: str | None
    # The order a last purchase price came from.
    order_number: str | None = None
    order_date: date | None = None


def settle_price(
    *,
    sent: Decimal | None,
    find_again: bool,
    held: PurchasePrice | None,
    same_basis: bool,
) -> PurchasePrice | None:
    """Return the price a line keeps or was given, or None when it must be looked up.

    ``held`` is what the line has now. ``same_basis`` is whether it still has the
    supplier, product and currency that its price was found for. An unchanged
    line keeps its price and source, and a typed price survives any change.
    """

    if sent is not None:
        if (
            held is not None
            and held.unit_cost == sent
            and (same_basis or held.source in (None, PRICE_TYPED))
        ):
            return held
        return PurchasePrice(sent, PRICE_TYPED)
    if held is None or find_again:
        return None
    return held if same_basis or held.source in (None, PRICE_TYPED) else None


class PurchasePricingService:
    """Looks up prices; it never writes."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def resolve(
        self,
        *,
        supplier_id: uuid.UUID | None,
        product_ids: Iterable[uuid.UUID],
        currency_code: str = "GBP",
        exclude_order_id: uuid.UUID | None = None,
    ) -> dict[uuid.UUID, PurchasePrice]:
        """Return the price of each product that has one.

        Only prices in the order's own currency count: nothing is converted.
        ``exclude_order_id`` keeps an order from being its own last purchase.
        """

        wanted = set(product_ids)
        if supplier_id is None or not wanted:
            return {}
        # Later steps first, so that each earlier step replaces them.
        last_purchase = (
            select(
                PurchaseOrderLine.product_id,
                PurchaseOrderLine.unit_cost,
                PurchaseOrder.document_number,
                PurchaseOrder.order_date,
            )
            .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderLine.purchase_order_id)
            .where(
                PurchaseOrder.supplier_id == supplier_id,
                PurchaseOrder.currency_code == currency_code,
                PurchaseOrder.confirmed_at.is_not(None),
                PurchaseOrder.status != 99,
                PurchaseOrderLine.product_id.in_(wanted),
                PurchaseOrderLine.unit_cost > 0,
            )
            .distinct(PurchaseOrderLine.product_id)
            .order_by(
                PurchaseOrderLine.product_id,
                PurchaseOrder.confirmed_at.desc(),
                PurchaseOrder.document_number.desc(),
                PurchaseOrderLine.line_number.desc(),
            )
        )
        if exclude_order_id is not None:
            last_purchase = last_purchase.where(PurchaseOrder.id != exclude_order_id)
        prices = {
            row.product_id: PurchasePrice(
                row.unit_cost, PRICE_LAST_PURCHASE, row.document_number, row.order_date
            )
            for row in self._session.execute(last_purchase)
        }
        agreed = select(ItemSupplier.product_id, ItemSupplier.unit_cost).where(
            ItemSupplier.supplier_id == supplier_id,
            ItemSupplier.product_id.in_(wanted),
            ItemSupplier.is_active.is_(True),
            ItemSupplier.unit_cost.is_not(None),
            ItemSupplier.currency_code == currency_code,
        )
        for product_id, unit_cost in self._session.execute(agreed):
            assert unit_cost is not None
            prices[product_id] = PurchasePrice(unit_cost, PRICE_SUPPLIER_ITEM)
        return prices
