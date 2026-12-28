"""What a purchase order line takes from the supplier item (feature 41, SIT-05).

The price is found by ``PurchasePricingService``. Everything else that a line
picks up from its supplier, and the lead time, is found here.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.catalog.models import ItemSupplier
from app.domains.partners.incoterms import NO_INCOTERM, IncotermChoice
from app.domains.partners.models import Supplier
from app.domains.warehouse.models import ProductWarehouse


@dataclass(frozen=True)
class SupplierLine:
    """One product as this supplier sells it. A blank means it was not agreed."""

    part_number: str | None = None
    incoterm: IncotermChoice = NO_INCOTERM
    moq: Decimal | None = None
    order_multiple: Decimal | None = None
    lead_time_days: int | None = None

    def expected_date(self, order_date: date) -> date | None:
        if self.lead_time_days is None:
            return None
        return order_date + timedelta(days=self.lead_time_days)

    def own_incoterm(self, order_incoterm: IncotermChoice) -> IncotermChoice:
        """The line's delivery terms, which are blank when they match the order's."""

        return NO_INCOTERM if self.incoterm == order_incoterm else self.incoterm


NOT_AGREED = SupplierLine()


class SupplierLineService:
    """Looks up supplier items; it never writes."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def find(
        self,
        *,
        supplier_id: uuid.UUID | None,
        warehouse_id: uuid.UUID | None,
        product_ids: Iterable[uuid.UUID],
    ) -> dict[uuid.UUID, SupplierLine]:
        """Return one entry for every product, whether or not there is a supplier item.

        The lead time is the supplier item's, then the warehouse's own setting for
        the product, then the supplier's general one.
        """

        wanted = set(product_ids)
        if supplier_id is None or not wanted:
            return dict.fromkeys(wanted, NOT_AGREED)
        items = {
            item.product_id: item
            for item in self._session.execute(
                select(ItemSupplier).where(
                    ItemSupplier.supplier_id == supplier_id,
                    ItemSupplier.product_id.in_(wanted),
                    ItemSupplier.is_active.is_(True),
                )
            ).scalars()
        }
        warehouse_leads: dict[uuid.UUID, int] = {}
        if warehouse_id is not None:
            settings = select(ProductWarehouse.product_id, ProductWarehouse.lead_time_days).where(
                ProductWarehouse.warehouse_id == warehouse_id,
                ProductWarehouse.product_id.in_(wanted),
            )
            for product_id, days in self._session.execute(settings):
                if days is not None:
                    warehouse_leads[product_id] = days
        supplier_lead = self._session.execute(
            select(Supplier.lead_time_days).where(Supplier.id == supplier_id)
        ).scalar_one_or_none()

        found: dict[uuid.UUID, SupplierLine] = {}
        for product_id in wanted:
            lead = warehouse_leads.get(product_id, supplier_lead)
            item = items.get(product_id)
            if item is None:
                found[product_id] = SupplierLine(lead_time_days=lead)
                continue
            found[product_id] = SupplierLine(
                part_number=item.supplier_part_number,
                incoterm=IncotermChoice.of(item),
                moq=item.moq,
                order_multiple=item.order_multiple,
                lead_time_days=lead if item.lead_time_days is None else item.lead_time_days,
            )
        return found
