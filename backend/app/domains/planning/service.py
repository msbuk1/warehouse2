"""Use cases for the planning domain (feature 18 chunk 1: policies only).

The reorder policy values live on the ``product_warehouse`` row (P2I-03),
so this service delegates reads to ``ProductWarehouseService`` and the
single row-mutation path ``update_planning_values`` — routes and this
service never write the table directly. Forecast entry/import, the
inventory-position calculation, suggestion generation and accuracy are
chunk 2 and land beside this class.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from typing import Any

from sqlalchemy.orm import Session

from app.domains.warehouse.models import ProductWarehouse
from app.domains.warehouse.service import ProductWarehouseService


class ProductWarehousePolicyService:
    """Reorder-policy reads and updates for one product/warehouse row."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._links = ProductWarehouseService(session)

    def get(self, link_id: uuid.UUID) -> ProductWarehouse:
        return self._links.get(link_id)

    def list(
        self,
        *,
        offset: int,
        limit: int,
        product_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
    ) -> tuple[list[ProductWarehouse], int]:
        return self._links.list(
            offset=offset,
            limit=limit,
            product_id=product_id,
            warehouse_id=warehouse_id,
        )

    def update(
        self,
        *,
        actor: str,
        link_id: uuid.UUID,
        values: Mapping[str, Any],
        request_id: str | None = None,
    ) -> ProductWarehouse:
        """Apply the sent planning values through the single write path."""
        return self._links.update_planning_values(
            actor=actor,
            link_id=link_id,
            values=values,
            request_id=request_id,
        )
