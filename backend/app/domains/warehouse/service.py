"""Use cases for warehouses, locations and the product/warehouse link.

The services are the only write path for the warehouse aggregate. Location
codes are unique per warehouse, matching the database constraint. Virtual
locations are excluded by the shared sellable predicate so future stock
queries use one contract (DEC-21, P2I-08).
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.quantity import QUANTITY_SCALE, QuantityError, validate_quantity_precision
from app.domains.warehouse.models import Location, ProductWarehouse, Warehouse

_WAREHOUSE_SORT_COLUMNS: dict[str, Any] = {
    "code": Warehouse.code,
    "name": Warehouse.name,
    "created_at": Warehouse.created_at,
}
_WAREHOUSE_FILTER_FIELDS = frozenset({"code", "name", "is_active"})

_LOCATION_SORT_COLUMNS: dict[str, Any] = {
    "code": Location.code,
    "zone": Location.zone,
    "rack": Location.rack,
    "shelf": Location.shelf,
    "created_at": Location.created_at,
}
_LOCATION_FILTER_FIELDS = frozenset(
    {"code", "warehouse_id", "zone", "rack", "shelf", "is_virtual", "is_active"}
)


def _normalise_code(value: str, *, field: str) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.")
    return code


def _capacity(value: Decimal | int | str | None, *, field: str) -> Decimal | None:
    if value is None:
        return None
    try:
        quantity = validate_quantity_precision(
            value, QUANTITY_SCALE, allow_zero=True, allow_negative=True
        )
    except QuantityError as exc:
        raise UnprocessableError(f"{field}: {exc}") from exc
    if quantity < 0:
        raise UnprocessableError(f"{field} must not be negative.")
    return quantity


class WarehouseService:
    """Warehouse records and their deactivation lifecycle."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, warehouse_id: uuid.UUID) -> Warehouse:
        warehouse = self._session.get(Warehouse, warehouse_id)
        if warehouse is None:
            raise NotFoundError("Warehouse not found.")
        return warehouse

    def get_by_code(self, code: str) -> Warehouse | None:
        return self._session.execute(
            select(Warehouse).where(Warehouse.code == code.strip().upper())
        ).scalar_one_or_none()

    def is_used(self, warehouse_id: uuid.UUID) -> bool:
        location = self._session.execute(
            select(Location.id).where(Location.warehouse_id == warehouse_id)
        ).scalar_one_or_none()
        if location is not None:
            return True
        link = self._session.execute(
            select(ProductWarehouse.id).where(ProductWarehouse.warehouse_id == warehouse_id)
        ).scalar_one_or_none()
        return link is not None

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Warehouse], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Warehouse.code.ilike(pattern), Warehouse.name.ilike(pattern)))
        if is_active is not None:
            filters.append(Warehouse.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _WAREHOUSE_FILTER_FIELDS):
            if field == "code":
                filters.append(Warehouse.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(Warehouse.name == value)
            elif field == "is_active":
                filters.append(Warehouse.is_active.is_(parse_bool(value, field=field)))
        total = self._session.execute(
            select(func.count()).select_from(Warehouse).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _WAREHOUSE_SORT_COLUMNS, default=[Warehouse.code.asc()])
        warehouses = (
            self._session.execute(
                select(Warehouse)
                .where(*filters)
                .order_by(*ordering, Warehouse.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(warehouses), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Warehouse:
        normalised = _normalise_code(code, field="code")
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Warehouse code {normalised!r} already exists.",
                details={"field": "code"},
            )
        warehouse = Warehouse(
            code=normalised,
            name=name.strip(),
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(warehouse)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "Warehouse code already exists.", details={"field": "code"}
            ) from exc
        self._audit.record(
            actor=actor,
            action="warehouse.warehouse_created",
            entity_type="warehouse",
            entity_id=str(warehouse.id),
            after=self._snapshot(warehouse),
            request_id=request_id,
        )
        self._session.flush()
        return warehouse

    def update(
        self,
        *,
        actor: str,
        warehouse_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Warehouse:
        warehouse = self.get(warehouse_id)
        before = self._snapshot(warehouse)
        if code is not None:
            normalised = _normalise_code(code, field="code")
            if normalised != warehouse.code:
                if self.is_used(warehouse.id):
                    raise ConflictError(
                        "Warehouse code is immutable after use.",
                        details={"field": "code"},
                    )
                duplicate = self.get_by_code(normalised)
                if duplicate is not None and duplicate.id != warehouse.id:
                    raise ConflictError(
                        f"Warehouse code {normalised!r} already exists.",
                        details={"field": "code"},
                    )
                warehouse.code = normalised
        if name is not None:
            warehouse.name = name.strip()
        if is_active is not None:
            warehouse.is_active = is_active
        warehouse.version += 1
        warehouse.updated_by = actor
        self._audit.record(
            actor=actor,
            action="warehouse.warehouse_updated",
            entity_type="warehouse",
            entity_id=str(warehouse.id),
            before=before,
            after=self._snapshot(warehouse),
            request_id=request_id,
        )
        self._session.flush()
        return warehouse

    @staticmethod
    def _snapshot(warehouse: Warehouse) -> dict[str, object]:
        return {
            "code": warehouse.code,
            "name": warehouse.name,
            "is_active": warehouse.is_active,
            "version": warehouse.version,
        }


class LocationService:
    """Locations, per-warehouse code uniqueness and the sellable predicate."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    @staticmethod
    def sellable_location_filter() -> list[Any]:
        """The predicate future stock queries must use for sellable stock."""

        return [Location.is_virtual.is_(False), Location.is_active.is_(True)]

    def sellable_locations(self, *, warehouse_id: uuid.UUID | None = None) -> list[Location]:
        """Return active, non-virtual locations in zone/rack/shelf order."""

        filters = self.sellable_location_filter()
        if warehouse_id is not None:
            filters.append(Location.warehouse_id == warehouse_id)
        return list(
            self._session.execute(
                select(Location)
                .where(*filters)
                .order_by(
                    Location.zone.asc().nulls_last(),
                    Location.rack.asc().nulls_last(),
                    Location.shelf.asc().nulls_last(),
                    Location.code.asc(),
                )
            )
            .scalars()
            .all()
        )

    def get(self, location_id: uuid.UUID) -> Location:
        location = self._session.get(Location, location_id)
        if location is None:
            raise NotFoundError("Location not found.")
        return location

    def get_by_code(self, *, warehouse_id: uuid.UUID, code: str) -> Location | None:
        return self._session.execute(
            select(Location).where(
                Location.warehouse_id == warehouse_id,
                Location.code == code.strip().upper(),
            )
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        warehouse_id: uuid.UUID | None = None,
        is_active: bool | None = None,
        sellable_only: bool = False,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Location], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Location.code.ilike(pattern), Location.name.ilike(pattern)))
        if warehouse_id is not None:
            filters.append(Location.warehouse_id == warehouse_id)
        if is_active is not None:
            filters.append(Location.is_active.is_(is_active))
        if sellable_only:
            filters.extend(self.sellable_location_filter())
        for field, value in parse_filter_terms(filter, _LOCATION_FILTER_FIELDS):
            if field == "code":
                filters.append(Location.code == _normalise_code(value, field="code"))
            elif field in {"zone", "rack", "shelf"}:
                filters.append(getattr(Location, field) == value)
            elif field == "warehouse_id":
                filters.append(Location.warehouse_id == parse_uuid(value, field="warehouse_id"))
            elif field in {"is_virtual", "is_active"}:
                filters.append(getattr(Location, field).is_(parse_bool(value, field=field)))
        total = self._session.execute(
            select(func.count()).select_from(Location).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort,
            _LOCATION_SORT_COLUMNS,
            default=[
                Location.zone.asc().nulls_last(),
                Location.rack.asc().nulls_last(),
                Location.shelf.asc().nulls_last(),
                Location.code.asc(),
            ],
        )
        locations = (
            self._session.execute(
                select(Location)
                .where(*filters)
                .order_by(*ordering, Location.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(locations), int(total)

    def create(
        self,
        *,
        actor: str,
        warehouse_id: uuid.UUID,
        code: str,
        name: str | None = None,
        zone: str | None = None,
        rack: str | None = None,
        shelf: str | None = None,
        capacity_weight_kg: Decimal | int | str | None = None,
        capacity_volume_m3: Decimal | int | str | None = None,
        is_virtual: bool = False,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Location:
        if self._session.get(Warehouse, warehouse_id) is None:
            raise UnprocessableError("Warehouse does not exist.", details={"field": "warehouse_id"})
        normalised = _normalise_code(code, field="code")
        if self.get_by_code(warehouse_id=warehouse_id, code=normalised) is not None:
            raise ConflictError(
                f"Location code {normalised!r} already exists in this warehouse.",
                details={"field": "code"},
            )
        location = Location(
            warehouse_id=warehouse_id,
            code=normalised,
            name=name.strip() if name is not None else None,
            zone=zone.strip() if zone is not None else None,
            rack=rack.strip() if rack is not None else None,
            shelf=shelf.strip() if shelf is not None else None,
            capacity_weight_kg=_capacity(capacity_weight_kg, field="capacity_weight_kg"),
            capacity_volume_m3=_capacity(capacity_volume_m3, field="capacity_volume_m3"),
            is_virtual=is_virtual,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(location)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "Location code already exists in this warehouse.",
                details={"field": "code"},
            ) from exc
        self._audit.record(
            actor=actor,
            action="warehouse.location_created",
            entity_type="location",
            entity_id=str(location.id),
            after=self._snapshot(location),
            request_id=request_id,
        )
        self._session.flush()
        return location

    def update(
        self,
        *,
        actor: str,
        location_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        zone: str | None = None,
        rack: str | None = None,
        shelf: str | None = None,
        capacity_weight_kg: Decimal | int | str | None = None,
        capacity_volume_m3: Decimal | int | str | None = None,
        is_virtual: bool | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Location:
        location = self.get(location_id)
        before = self._snapshot(location)
        if code is not None:
            normalised = _normalise_code(code, field="code")
            if normalised != location.code:
                raise ConflictError(
                    "Location code is immutable after creation.",
                    details={"field": "code"},
                )
        if name is not None:
            location.name = name.strip() or None
        if zone is not None:
            location.zone = zone.strip() or None
        if rack is not None:
            location.rack = rack.strip() or None
        if shelf is not None:
            location.shelf = shelf.strip() or None
        if capacity_weight_kg is not None:
            location.capacity_weight_kg = _capacity(capacity_weight_kg, field="capacity_weight_kg")
        if capacity_volume_m3 is not None:
            location.capacity_volume_m3 = _capacity(capacity_volume_m3, field="capacity_volume_m3")
        if is_virtual is not None:
            location.is_virtual = is_virtual
        if is_active is not None:
            location.is_active = is_active
        location.version += 1
        location.updated_by = actor
        self._audit.record(
            actor=actor,
            action="warehouse.location_updated",
            entity_type="location",
            entity_id=str(location.id),
            before=before,
            after=self._snapshot(location),
            request_id=request_id,
        )
        self._session.flush()
        return location

    @staticmethod
    def _snapshot(location: Location) -> dict[str, object]:
        return {
            "warehouse_id": location.warehouse_id,
            "code": location.code,
            "name": location.name,
            "zone": location.zone,
            "rack": location.rack,
            "shelf": location.shelf,
            "capacity_weight_kg": location.capacity_weight_kg,
            "capacity_volume_m3": location.capacity_volume_m3,
            "is_virtual": location.is_virtual,
            "is_active": location.is_active,
            "version": location.version,
        }


class ProductWarehouseService:
    """The unique product/warehouse link; feature 18 fills the planning fields."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get_for_pair(
        self, *, product_id: uuid.UUID, warehouse_id: uuid.UUID
    ) -> ProductWarehouse | None:
        return self._session.execute(
            select(ProductWarehouse).where(
                ProductWarehouse.product_id == product_id,
                ProductWarehouse.warehouse_id == warehouse_id,
            )
        ).scalar_one_or_none()

    def list_for_product(self, product_id: uuid.UUID) -> list[ProductWarehouse]:
        return list(
            self._session.execute(
                select(ProductWarehouse)
                .where(ProductWarehouse.product_id == product_id)
                .order_by(ProductWarehouse.warehouse_id)
            )
            .scalars()
            .all()
        )

    def list(
        self,
        *,
        offset: int,
        limit: int,
        product_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
    ) -> tuple[list[ProductWarehouse], int]:
        filters: list[Any] = []
        if product_id is not None:
            filters.append(ProductWarehouse.product_id == product_id)
        if warehouse_id is not None:
            filters.append(ProductWarehouse.warehouse_id == warehouse_id)
        total = self._session.execute(
            select(func.count()).select_from(ProductWarehouse).where(*filters)
        ).scalar_one()
        links = (
            self._session.execute(
                select(ProductWarehouse)
                .where(*filters)
                .order_by(ProductWarehouse.product_id, ProductWarehouse.warehouse_id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(links), int(total)

    def link(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        warehouse_id: uuid.UUID,
        request_id: str | None = None,
    ) -> ProductWarehouse:
        if self._session.get(Product, product_id) is None:
            raise UnprocessableError("Product does not exist.", details={"field": "product_id"})
        if self._session.get(Warehouse, warehouse_id) is None:
            raise UnprocessableError("Warehouse does not exist.", details={"field": "warehouse_id"})
        if self.get_for_pair(product_id=product_id, warehouse_id=warehouse_id) is not None:
            raise ConflictError(
                "This product is already linked to the warehouse.",
                details={"field": "warehouse_id"},
            )
        link = ProductWarehouse(
            product_id=product_id,
            warehouse_id=warehouse_id,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(link)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "This product is already linked to the warehouse.",
                details={"field": "warehouse_id"},
            ) from exc
        self._audit.record(
            actor=actor,
            action="warehouse.product_linked",
            entity_type="product_warehouse",
            entity_id=str(link.id),
            after={
                "product_id": link.product_id,
                "warehouse_id": link.warehouse_id,
            },
            request_id=request_id,
        )
        self._session.flush()
        return link
