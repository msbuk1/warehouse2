"""Use cases for units of measure and products.

Routes call these services; nothing else writes the catalog tables. The services
own duplicate-code checks, code immutability after use, tracking-policy
validation and the audit record, and they flush without committing so the route
can complete the idempotency record in the same transaction.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.catalog.models import Product, Uom
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import MoneyError, to_money
from app.domains.platform.quantity import (
    QUANTITY_SCALE,
    QuantityError,
    validate_precision,
    validate_quantity_precision,
)
from app.domains.warehouse.models import ProductWarehouse

LOT_POLICIES = frozenset({"FEFO", "FIFO"})

_UOM_SORT_COLUMNS: dict[str, Any] = {
    "code": Uom.code,
    "description": Uom.description,
    "precision": Uom.precision,
    "created_at": Uom.created_at,
}
_UOM_FILTER_FIELDS = frozenset({"code", "description", "is_active", "precision"})

_PRODUCT_SORT_COLUMNS: dict[str, Any] = {
    "sku": Product.sku,
    "description": Product.description,
    "category": Product.category,
    "retail_price": Product.retail_price,
    "lead_time_days": Product.lead_time_days,
    "created_at": Product.created_at,
}
_PRODUCT_FILTER_FIELDS = frozenset(
    {"sku", "description", "category", "is_active", "uom_id", "lot_tracked", "serial_tracked"}
)


def _normalise_code(value: str, *, field: str) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.")
    return code


def _money(value: Decimal | int | str, *, field: str) -> Decimal:
    try:
        return to_money(value)
    except MoneyError as exc:
        raise UnprocessableError(f"{field}: {exc}") from exc


def _quantity(value: Decimal | int | str, *, field: str) -> Decimal:
    try:
        return validate_quantity_precision(
            value, QUANTITY_SCALE, allow_zero=True, allow_negative=True
        )
    except QuantityError as exc:
        raise UnprocessableError(f"{field}: {exc}") from exc


def _non_negative(value: Decimal | int | str, *, field: str) -> Decimal:
    quantity = _quantity(value, field=field)
    if quantity < 0:
        raise UnprocessableError(f"{field} must not be negative.")
    return quantity


class UomService:
    """Units of measure and their precision contract."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, uom_id: uuid.UUID) -> Uom:
        uom = self._session.get(Uom, uom_id)
        if uom is None:
            raise NotFoundError("Unit of measure not found.")
        return uom

    def get_by_code(self, code: str) -> Uom | None:
        return self._session.execute(
            select(Uom).where(Uom.code == code.strip().upper())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Uom], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Uom.code.ilike(pattern), Uom.description.ilike(pattern)))
        if is_active is not None:
            filters.append(Uom.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _UOM_FILTER_FIELDS):
            if field == "code":
                filters.append(Uom.code == _normalise_code(value, field="code"))
            elif field == "description":
                filters.append(Uom.description == value)
            elif field == "is_active":
                filters.append(Uom.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "precision":
                try:
                    filters.append(Uom.precision == int(value))
                except ValueError as exc:
                    raise UnprocessableError("precision must be an integer.") from exc
        total = self._session.execute(
            select(func.count()).select_from(Uom).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _UOM_SORT_COLUMNS, default=[Uom.code.asc()])
        uoms = (
            self._session.execute(
                select(Uom).where(*filters).order_by(*ordering, Uom.id).offset(offset).limit(limit)
            )
            .scalars()
            .all()
        )
        return list(uoms), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        description: str,
        precision: int,
        base_uom_id: uuid.UUID | None = None,
        conversion_factor: Decimal | int | str | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Uom:
        normalised = _normalise_code(code, field="code")
        self._validate_precision(precision)
        factor = self._conversion(base_uom_id, conversion_factor, existing=None)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"UoM code {normalised!r} already exists.", details={"field": "code"}
            )
        uom_id = uuid.uuid4()
        if base_uom_id == uom_id:
            raise UnprocessableError("A UoM cannot use itself as its base UoM.")
        uom = Uom(
            id=uom_id,
            code=normalised,
            description=description.strip(),
            precision=precision,
            base_uom_id=base_uom_id,
            conversion_factor=factor,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(uom)
        self._flush("UoM code already exists.")
        self._audit.record(
            actor=actor,
            action="catalog.uom_created",
            entity_type="uom",
            entity_id=str(uom.id),
            after=self._snapshot(uom),
            request_id=request_id,
        )
        self._session.flush()
        return uom

    def update(
        self,
        *,
        actor: str,
        uom_id: uuid.UUID,
        description: str | None = None,
        precision: int | None = None,
        base_uom_id: uuid.UUID | None = None,
        conversion_factor: Decimal | int | str | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Uom:
        uom = self.get(uom_id)
        before = self._snapshot(uom)
        if precision is not None:
            self._validate_precision(precision)
            uom.precision = precision
        if description is not None:
            uom.description = description.strip()
        if base_uom_id is not None:
            if base_uom_id == uom.id:
                raise UnprocessableError("A UoM cannot use itself as its base UoM.")
            self._validate_base_exists(base_uom_id)
            uom.base_uom_id = base_uom_id
        if conversion_factor is not None or base_uom_id is not None:
            uom.conversion_factor = self._conversion(
                uom.base_uom_id,
                conversion_factor,
                existing=uom.conversion_factor,
            )
        if is_active is not None:
            uom.is_active = is_active
        uom.version += 1
        uom.updated_by = actor
        self._audit.record(
            actor=actor,
            action="catalog.uom_updated",
            entity_type="uom",
            entity_id=str(uom.id),
            before=before,
            after=self._snapshot(uom),
            request_id=request_id,
        )
        self._session.flush()
        return uom

    def validate_quantity(
        self,
        *,
        uom_id: uuid.UUID,
        value: Decimal | int | str,
        allow_zero: bool = True,
        allow_negative: bool = False,
    ) -> Decimal:
        """Validate a quantity against the stored UoM precision (X-04)."""

        uom = self.get(uom_id)
        try:
            return validate_quantity_precision(
                value,
                uom.precision,
                allow_zero=allow_zero,
                allow_negative=allow_negative,
            )
        except QuantityError as exc:
            raise UnprocessableError(
                str(exc), details={"uom": uom.code, "precision": uom.precision}
            ) from exc

    def _validate_precision(self, precision: int) -> None:
        try:
            validate_precision(precision)
        except QuantityError as exc:
            raise UnprocessableError(str(exc), details={"field": "precision"}) from exc

    def _validate_base_exists(self, base_uom_id: uuid.UUID) -> None:
        if self._session.get(Uom, base_uom_id) is None:
            raise UnprocessableError("Base UoM does not exist.", details={"field": "base_uom_id"})

    def _conversion(
        self,
        base_uom_id: uuid.UUID | None,
        conversion_factor: Decimal | int | str | None,
        *,
        existing: Decimal | None,
    ) -> Decimal | None:
        factor = (
            _quantity(conversion_factor, field="conversion_factor")
            if conversion_factor is not None
            else existing
        )
        if base_uom_id is None:
            if factor is not None:
                raise UnprocessableError(
                    "A conversion factor requires a base UoM.",
                    details={"field": "conversion_factor"},
                )
            return None
        self._validate_base_exists(base_uom_id)
        if factor is None or factor <= 0:
            raise UnprocessableError(
                "A base UoM requires a positive conversion factor.",
                details={"field": "conversion_factor"},
            )
        return factor

    def _flush(self, message: str) -> None:
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(message, details={"field": "code"}) from exc

    @staticmethod
    def _snapshot(uom: Uom) -> dict[str, object]:
        return {
            "code": uom.code,
            "description": uom.description,
            "precision": uom.precision,
            "base_uom_id": uom.base_uom_id,
            "conversion_factor": uom.conversion_factor,
            "is_active": uom.is_active,
            "version": uom.version,
        }


class ProductService:
    """Products, their pricing and tracking policy."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, product_id: uuid.UUID) -> Product:
        product = self._session.get(Product, product_id)
        if product is None:
            raise NotFoundError("Product not found.")
        return product

    def get_by_sku(self, sku: str) -> Product | None:
        return self._session.execute(
            select(Product).where(Product.sku == sku.strip().upper())
        ).scalar_one_or_none()

    def is_referenced(self, product_id: uuid.UUID) -> bool:
        return (
            self._session.execute(
                select(ProductWarehouse.id).where(ProductWarehouse.product_id == product_id)
            ).scalar_one_or_none()
            is not None
        )

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        category: str | None = None,
        uom_id: uuid.UUID | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[Product], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Product.sku.ilike(pattern), Product.description.ilike(pattern)))
        if is_active is not None:
            filters.append(Product.is_active.is_(is_active))
        if category is not None:
            filters.append(Product.category == category.strip())
        if uom_id is not None:
            filters.append(Product.uom_id == uom_id)
        for field, value in parse_filter_terms(filter, _PRODUCT_FILTER_FIELDS):
            if field in {"sku", "description", "category"}:
                filters.append(getattr(Product, field) == value)
            elif field in {"is_active", "lot_tracked", "serial_tracked"}:
                filters.append(getattr(Product, field).is_(parse_bool(value, field=field)))
            elif field == "uom_id":
                filters.append(Product.uom_id == parse_uuid(value, field="uom_id"))
        total = self._session.execute(
            select(func.count()).select_from(Product).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _PRODUCT_SORT_COLUMNS, default=[Product.sku.asc()])
        products = (
            self._session.execute(
                select(Product)
                .where(*filters)
                .order_by(*ordering, Product.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(products), int(total)

    def create(
        self,
        *,
        actor: str,
        sku: str,
        description: str,
        uom_id: uuid.UUID,
        category: str | None = None,
        retail_price: Decimal | int | str = Decimal("0"),
        lead_time_days: int = 1,
        unit_weight_kg: Decimal | int | str = Decimal("0"),
        unit_volume_m3: Decimal | int | str = Decimal("0"),
        lot_tracked: bool = False,
        lot_policy: str | None = None,
        serial_tracked: bool = False,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Product:
        normalised_sku = _normalise_code(sku, field="sku")
        self._require_uom(uom_id)
        self._validate_tracking(lot_tracked, lot_policy, serial_tracked)
        if lead_time_days <= 0:
            raise UnprocessableError(
                "lead_time_days must be greater than zero.",
                details={"field": "lead_time_days"},
            )
        if self.get_by_sku(normalised_sku) is not None:
            raise ConflictError(
                f"Product SKU {normalised_sku!r} already exists.",
                details={"field": "sku"},
            )
        product = Product(
            sku=normalised_sku,
            description=description.strip(),
            category=category.strip() if category is not None else None,
            uom_id=uom_id,
            retail_price=_money(retail_price, field="retail_price"),
            wac=Decimal("0"),
            lead_time_days=lead_time_days,
            unit_weight_kg=_non_negative(unit_weight_kg, field="unit_weight_kg"),
            unit_volume_m3=_non_negative(unit_volume_m3, field="unit_volume_m3"),
            lot_tracked=lot_tracked,
            lot_policy=lot_policy if lot_tracked else None,
            serial_tracked=serial_tracked,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(product)
        self._flush("Product SKU already exists.")
        self._audit.record(
            actor=actor,
            action="catalog.product_created",
            entity_type="product",
            entity_id=str(product.id),
            after=self._snapshot(product),
            request_id=request_id,
        )
        self._session.flush()
        return product

    def update(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        sku: str | None = None,
        description: str | None = None,
        category: str | None = None,
        uom_id: uuid.UUID | None = None,
        retail_price: Decimal | int | str | None = None,
        lead_time_days: int | None = None,
        unit_weight_kg: Decimal | int | str | None = None,
        unit_volume_m3: Decimal | int | str | None = None,
        lot_tracked: bool | None = None,
        lot_policy: str | None = None,
        serial_tracked: bool | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Product:
        product = self.get(product_id)
        before = self._snapshot(product)
        if sku is not None:
            normalised_sku = _normalise_code(sku, field="sku")
            if normalised_sku != product.sku:
                if self.is_referenced(product.id):
                    raise ConflictError(
                        "Product SKU is immutable after use.",
                        details={"field": "sku"},
                    )
                duplicate = self.get_by_sku(normalised_sku)
                if duplicate is not None and duplicate.id != product.id:
                    raise ConflictError(
                        f"Product SKU {normalised_sku!r} already exists.",
                        details={"field": "sku"},
                    )
                product.sku = normalised_sku
        if description is not None:
            product.description = description.strip()
        if category is not None:
            product.category = category.strip() or None
        if uom_id is not None:
            self._require_uom(uom_id)
            product.uom_id = uom_id
        if retail_price is not None:
            product.retail_price = _money(retail_price, field="retail_price")
        if lead_time_days is not None:
            if lead_time_days <= 0:
                raise UnprocessableError(
                    "lead_time_days must be greater than zero.",
                    details={"field": "lead_time_days"},
                )
            product.lead_time_days = lead_time_days
        if unit_weight_kg is not None:
            product.unit_weight_kg = _non_negative(unit_weight_kg, field="unit_weight_kg")
        if unit_volume_m3 is not None:
            product.unit_volume_m3 = _non_negative(unit_volume_m3, field="unit_volume_m3")
        result_lot_tracked = lot_tracked if lot_tracked is not None else product.lot_tracked
        result_serial_tracked = (
            serial_tracked if serial_tracked is not None else product.serial_tracked
        )
        result_lot_policy = lot_policy if lot_policy is not None else product.lot_policy
        if not result_lot_tracked and lot_policy is None:
            result_lot_policy = None
        self._validate_tracking(result_lot_tracked, result_lot_policy, result_serial_tracked)
        product.lot_tracked = result_lot_tracked
        product.serial_tracked = result_serial_tracked
        product.lot_policy = result_lot_policy if result_lot_tracked else None
        if is_active is not None:
            product.is_active = is_active
        product.version += 1
        product.updated_by = actor
        self._audit.record(
            actor=actor,
            action="catalog.product_updated",
            entity_type="product",
            entity_id=str(product.id),
            before=before,
            after=self._snapshot(product),
            request_id=request_id,
        )
        self._session.flush()
        return product

    def _require_uom(self, uom_id: uuid.UUID) -> None:
        if self._session.get(Uom, uom_id) is None:
            raise UnprocessableError("Base UoM does not exist.", details={"field": "uom_id"})

    @staticmethod
    def _validate_tracking(lot_tracked: bool, lot_policy: str | None, serial_tracked: bool) -> None:
        if lot_tracked and serial_tracked:
            raise UnprocessableError(
                "A product cannot be both lot-tracked and serial-tracked.",
                details={"field": "serial_tracked"},
            )
        if lot_tracked:
            if lot_policy not in LOT_POLICIES:
                raise UnprocessableError(
                    "A lot-tracked product requires a lot policy of FEFO or FIFO.",
                    details={"field": "lot_policy"},
                )
        elif lot_policy is not None:
            raise UnprocessableError(
                "A lot policy is only allowed on a lot-tracked product.",
                details={"field": "lot_policy"},
            )

    def _flush(self, message: str) -> None:
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(message, details={"field": "sku"}) from exc

    @staticmethod
    def _snapshot(product: Product) -> dict[str, object]:
        return {
            "sku": product.sku,
            "description": product.description,
            "category": product.category,
            "uom_id": product.uom_id,
            "retail_price": product.retail_price,
            "wac": product.wac,
            "lead_time_days": product.lead_time_days,
            "unit_weight_kg": product.unit_weight_kg,
            "unit_volume_m3": product.unit_volume_m3,
            "lot_tracked": product.lot_tracked,
            "lot_policy": product.lot_policy,
            "serial_tracked": product.serial_tracked,
            "is_active": product.is_active,
            "version": product.version,
        }
