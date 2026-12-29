"""Use cases for units of measure, products, categories and types.

Routes call these services; nothing else writes the catalog tables. The services
own duplicate-code checks, code immutability after use, tracking-policy
validation and the audit record, and they flush without committing so the route
can complete the idempotency record in the same transaction. Product categories
and types share the product permission scopes (ADR 0024).
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any

from sqlalchemy import Row, Select, and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from app.core.errors import (
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
    UnprocessableError,
)
from app.domains.catalog.models import (
    ItemSupplier,
    Product,
    ProductBarcode,
    ProductCategory,
    ProductType,
    Uom,
)
from app.domains.finance.ledger.models import VatCode
from app.domains.partners.incoterms import (
    INCOTERM_FIELDS,
    IncotermChoice,
    IncotermService,
    incoterm_snapshot,
)
from app.domains.partners.models import Supplier
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import MoneyError, to_money
from app.domains.platform.quantity import (
    QUANTITY_SCALE,
    QuantityError,
    validate_measurement_precision,
    validate_precision,
    validate_quantity_precision,
)
from app.domains.warehouse.models import ProductWarehouse

LOT_POLICIES = frozenset({"FEFO", "FIFO"})
SUPPLIER_PRICE_PERMISSION = "catalog:supplier-price:edit"

# A supplier item, then its product's SKU and description and its supplier's code and name.
type SupplierItemRow = tuple[ItemSupplier, str, str, str, str]

_UOM_SORT_COLUMNS: dict[str, Any] = {
    "code": Uom.code,
    "description": Uom.description,
    "precision": Uom.precision,
    "created_at": Uom.created_at,
}
_UOM_FILTER_FIELDS = frozenset({"code", "description", "is_active", "precision"})

_PRODUCT_CATEGORY_SORT_COLUMNS: dict[str, Any] = {
    "code": ProductCategory.code,
    "name": ProductCategory.name,
    "created_at": ProductCategory.created_at,
}
_PRODUCT_CATEGORY_FILTER_FIELDS = frozenset({"code", "name", "is_active"})

_PRODUCT_TYPE_SORT_COLUMNS: dict[str, Any] = {
    "code": ProductType.code,
    "name": ProductType.name,
    "created_at": ProductType.created_at,
}
_PRODUCT_TYPE_FILTER_FIELDS = frozenset({"code", "name", "requires_refrigeration", "is_active"})

_PRODUCT_SORT_COLUMNS: dict[str, Any] = {
    "sku": Product.sku,
    "description": Product.description,
    "retail_price": Product.retail_price,
    "lead_time_days": Product.lead_time_days,
    "created_at": Product.created_at,
}
_SUPPLIER_ITEM_SORT_COLUMNS: dict[str, Any] = {
    "supplier_code": Supplier.code,
    "supplier_name": Supplier.name,
    "product_sku": Product.sku,
    "product_description": Product.description,
    "supplier_part_number": ItemSupplier.supplier_part_number,
    "unit_cost": ItemSupplier.unit_cost,
    "lead_time_days": ItemSupplier.lead_time_days,
    "created_at": ItemSupplier.created_at,
}
_PRODUCT_FILTER_FIELDS = frozenset(
    {
        "sku",
        "description",
        "is_active",
        "uom_id",
        "category_id",
        "type_id",
        "category_code",
        "type_code",
        "lot_tracked",
        "serial_tracked",
    }
)


def _normalise_code(value: str, *, field: str, max_length: int | None = None) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.")
    if max_length is not None and len(code) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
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


def _measurement(value: Decimal | int | str, *, field: str) -> Decimal:
    try:
        return validate_measurement_precision(value, allow_zero=True, allow_negative=False)
    except QuantityError as exc:
        raise UnprocessableError(f"{field}: {exc}", details={"field": field}) from exc


def _text(value: str, *, field: str, max_length: int) -> str:
    text = value.strip()
    if not text:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return text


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


class ProductCategoryService:
    """Product categories; the legacy prefix is the immutable-in-use code."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, category_id: uuid.UUID) -> ProductCategory:
        category = self._session.get(ProductCategory, category_id)
        if category is None:
            raise NotFoundError("Product category not found.")
        return category

    def get_by_code(self, code: str) -> ProductCategory | None:
        return self._session.execute(
            select(ProductCategory).where(ProductCategory.code == code.strip().upper())
        ).scalar_one_or_none()

    def get_by_name(self, name: str) -> ProductCategory | None:
        return self._session.execute(
            select(ProductCategory).where(ProductCategory.name == name.strip())
        ).scalar_one_or_none()

    def is_referenced(self, category_id: uuid.UUID) -> bool:
        return (
            self._session.execute(
                select(Product.id).where(Product.category_id == category_id).limit(1)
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
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[ProductCategory], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    ProductCategory.code.ilike(pattern),
                    ProductCategory.name.ilike(pattern),
                    ProductCategory.description.ilike(pattern),
                )
            )
        if is_active is not None:
            filters.append(ProductCategory.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _PRODUCT_CATEGORY_FILTER_FIELDS):
            if field == "code":
                filters.append(
                    ProductCategory.code == _normalise_code(value, field="code", max_length=10)
                )
            elif field == "name":
                filters.append(ProductCategory.name == value.strip())
            elif field == "is_active":
                filters.append(ProductCategory.is_active.is_(parse_bool(value, field="is_active")))
        total = self._session.execute(
            select(func.count()).select_from(ProductCategory).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _PRODUCT_CATEGORY_SORT_COLUMNS, default=[ProductCategory.code.asc()]
        )
        categories = (
            self._session.execute(
                select(ProductCategory)
                .where(*filters)
                .order_by(*ordering, ProductCategory.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(categories), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        description: str | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> ProductCategory:
        normalised = _normalise_code(code, field="code", max_length=10)
        clean_name = _text(name, field="name", max_length=100)
        clean_description = (
            _text(description, field="description", max_length=200)
            if description is not None
            else None
        )
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Product category code {normalised!r} already exists.",
                details={"field": "code"},
            )
        if self.get_by_name(clean_name) is not None:
            raise ConflictError(
                f"Product category name {clean_name!r} already exists.",
                details={"field": "name"},
            )
        category = ProductCategory(
            code=normalised,
            name=clean_name,
            description=clean_description,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(category)
        self._flush("Product category code or name already exists.")
        self._audit.record(
            actor=actor,
            action="catalog.product_category_created",
            entity_type="product_category",
            entity_id=str(category.id),
            after=self._snapshot(category),
            request_id=request_id,
        )
        self._session.flush()
        return category

    def update(
        self,
        *,
        actor: str,
        category_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        description: str | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> ProductCategory:
        category = self.get(category_id)
        before = self._snapshot(category)
        if code is not None:
            normalised = _normalise_code(code, field="code", max_length=10)
            if normalised != category.code:
                if self.is_referenced(category.id):
                    raise ConflictError(
                        "Product category code is immutable after use.",
                        details={"field": "code"},
                    )
                duplicate = self.get_by_code(normalised)
                if duplicate is not None and duplicate.id != category.id:
                    raise ConflictError(
                        f"Product category code {normalised!r} already exists.",
                        details={"field": "code"},
                    )
                category.code = normalised
        if name is not None:
            clean_name = _text(name, field="name", max_length=100)
            duplicate_name = self.get_by_name(clean_name)
            if duplicate_name is not None and duplicate_name.id != category.id:
                raise ConflictError(
                    f"Product category name {clean_name!r} already exists.",
                    details={"field": "name"},
                )
            category.name = clean_name
        if description is not None:
            category.description = _text(description, field="description", max_length=200)
        if is_active is not None:
            category.is_active = is_active
        category.version += 1
        category.updated_by = actor
        self._audit.record(
            actor=actor,
            action="catalog.product_category_updated",
            entity_type="product_category",
            entity_id=str(category.id),
            before=before,
            after=self._snapshot(category),
            request_id=request_id,
        )
        self._session.flush()
        return category

    def _flush(self, message: str) -> None:
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(message, details={"field": "code"}) from exc

    @staticmethod
    def _snapshot(category: ProductCategory) -> dict[str, object]:
        return {
            "code": category.code,
            "name": category.name,
            "description": category.description,
            "is_active": category.is_active,
            "version": category.version,
        }


class ProductTypeService:
    """Product types, including the refrigeration requirement."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, type_id: uuid.UUID) -> ProductType:
        product_type = self._session.get(ProductType, type_id)
        if product_type is None:
            raise NotFoundError("Product type not found.")
        return product_type

    def get_by_code(self, code: str) -> ProductType | None:
        return self._session.execute(
            select(ProductType).where(ProductType.code == code.strip().upper())
        ).scalar_one_or_none()

    def get_by_name(self, name: str) -> ProductType | None:
        return self._session.execute(
            select(ProductType).where(ProductType.name == name.strip())
        ).scalar_one_or_none()

    def is_referenced(self, type_id: uuid.UUID) -> bool:
        return (
            self._session.execute(
                select(Product.id).where(Product.type_id == type_id).limit(1)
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
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[ProductType], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(ProductType.code.ilike(pattern), ProductType.name.ilike(pattern)))
        if is_active is not None:
            filters.append(ProductType.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _PRODUCT_TYPE_FILTER_FIELDS):
            if field == "code":
                filters.append(
                    ProductType.code == _normalise_code(value, field="code", max_length=20)
                )
            elif field == "name":
                filters.append(ProductType.name == value.strip())
            elif field == "requires_refrigeration":
                filters.append(
                    ProductType.requires_refrigeration.is_(
                        parse_bool(value, field="requires_refrigeration")
                    )
                )
            elif field == "is_active":
                filters.append(ProductType.is_active.is_(parse_bool(value, field="is_active")))
        total = self._session.execute(
            select(func.count()).select_from(ProductType).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _PRODUCT_TYPE_SORT_COLUMNS, default=[ProductType.code.asc()])
        product_types = (
            self._session.execute(
                select(ProductType)
                .where(*filters)
                .order_by(*ordering, ProductType.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(product_types), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        requires_refrigeration: bool = False,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> ProductType:
        normalised = _normalise_code(code, field="code", max_length=20)
        clean_name = _text(name, field="name", max_length=100)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Product type code {normalised!r} already exists.",
                details={"field": "code"},
            )
        if self.get_by_name(clean_name) is not None:
            raise ConflictError(
                f"Product type name {clean_name!r} already exists.",
                details={"field": "name"},
            )
        product_type = ProductType(
            code=normalised,
            name=clean_name,
            requires_refrigeration=requires_refrigeration,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(product_type)
        self._flush("Product type code or name already exists.")
        self._audit.record(
            actor=actor,
            action="catalog.product_type_created",
            entity_type="product_type",
            entity_id=str(product_type.id),
            after=self._snapshot(product_type),
            request_id=request_id,
        )
        self._session.flush()
        return product_type

    def update(
        self,
        *,
        actor: str,
        type_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        requires_refrigeration: bool | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> ProductType:
        product_type = self.get(type_id)
        before = self._snapshot(product_type)
        if code is not None:
            normalised = _normalise_code(code, field="code", max_length=20)
            if normalised != product_type.code:
                if self.is_referenced(product_type.id):
                    raise ConflictError(
                        "Product type code is immutable after use.",
                        details={"field": "code"},
                    )
                duplicate = self.get_by_code(normalised)
                if duplicate is not None and duplicate.id != product_type.id:
                    raise ConflictError(
                        f"Product type code {normalised!r} already exists.",
                        details={"field": "code"},
                    )
                product_type.code = normalised
        if name is not None:
            clean_name = _text(name, field="name", max_length=100)
            duplicate_name = self.get_by_name(clean_name)
            if duplicate_name is not None and duplicate_name.id != product_type.id:
                raise ConflictError(
                    f"Product type name {clean_name!r} already exists.",
                    details={"field": "name"},
                )
            product_type.name = clean_name
        if requires_refrigeration is not None:
            product_type.requires_refrigeration = requires_refrigeration
        if is_active is not None:
            product_type.is_active = is_active
        product_type.version += 1
        product_type.updated_by = actor
        self._audit.record(
            actor=actor,
            action="catalog.product_type_updated",
            entity_type="product_type",
            entity_id=str(product_type.id),
            before=before,
            after=self._snapshot(product_type),
            request_id=request_id,
        )
        self._session.flush()
        return product_type

    def _flush(self, message: str) -> None:
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(message, details={"field": "code"}) from exc

    @staticmethod
    def _snapshot(product_type: ProductType) -> dict[str, object]:
        return {
            "code": product_type.code,
            "name": product_type.name,
            "requires_refrigeration": product_type.requires_refrigeration,
            "is_active": product_type.is_active,
            "version": product_type.version,
        }


class ProductService:
    """Products, their pricing, category, type and tracking policy."""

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
        if (
            self._session.execute(
                select(ProductWarehouse.id).where(ProductWarehouse.product_id == product_id)
            ).scalar_one_or_none()
            is not None
        ):
            return True
        if (
            self._session.execute(
                select(ProductBarcode.id).where(ProductBarcode.product_id == product_id)
            ).scalar_one_or_none()
            is not None
        ):
            return True
        return (
            self._session.execute(
                select(ItemSupplier.id).where(ItemSupplier.product_id == product_id)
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
        type_code: str | None = None,
        category_id: uuid.UUID | None = None,
        type_id: uuid.UUID | None = None,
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
            filters.append(
                Product.category.has(
                    ProductCategory.code
                    == _normalise_code(category, field="category", max_length=10)
                )
            )
        if type_code is not None:
            filters.append(
                Product.product_type.has(
                    ProductType.code == _normalise_code(type_code, field="type", max_length=20)
                )
            )
        if category_id is not None:
            filters.append(Product.category_id == category_id)
        if type_id is not None:
            filters.append(Product.type_id == type_id)
        if uom_id is not None:
            filters.append(Product.uom_id == uom_id)
        for field, value in parse_filter_terms(filter, _PRODUCT_FILTER_FIELDS):
            if field in {"sku", "description"}:
                filters.append(getattr(Product, field) == value)
            elif field in {"is_active", "lot_tracked", "serial_tracked"}:
                filters.append(getattr(Product, field).is_(parse_bool(value, field=field)))
            elif field == "uom_id":
                filters.append(Product.uom_id == parse_uuid(value, field="uom_id"))
            elif field == "category_id":
                filters.append(Product.category_id == parse_uuid(value, field="category_id"))
            elif field == "type_id":
                filters.append(Product.type_id == parse_uuid(value, field="type_id"))
            elif field == "category_code":
                filters.append(
                    Product.category.has(
                        ProductCategory.code
                        == _normalise_code(value, field="category_code", max_length=10)
                    )
                )
            elif field == "type_code":
                filters.append(
                    Product.product_type.has(
                        ProductType.code == _normalise_code(value, field="type_code", max_length=20)
                    )
                )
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
            .unique()
            .all()
        )
        return list(products), int(total)

    def create(
        self,
        *,
        actor: str,
        sku: str,
        description: str,
        category_id: uuid.UUID,
        type_id: uuid.UUID,
        uom_id: uuid.UUID,
        retail_price: Decimal | int | str = Decimal("0"),
        lead_time_days: int = 1,
        net_weight_kg: Decimal | int | str = Decimal("0"),
        gross_weight_kg: Decimal | int | str = Decimal("0"),
        unit_volume_m3: Decimal | int | str = Decimal("0"),
        lot_tracked: bool = False,
        lot_policy: str | None = None,
        serial_tracked: bool = False,
        expiry_tracked: bool = False,
        sales_uom_id: uuid.UUID | None = None,
        sales_uom_conversion: Decimal | int | str | None = None,
        vat_code_id: uuid.UUID | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Product:
        normalised_sku = _normalise_code(sku, field="sku", max_length=40)
        clean_description = _text(description, field="description", max_length=200)
        category = self._require_category(category_id, require_active=True)
        product_type = self._require_type(type_id, require_active=True)
        self._require_uom(uom_id)
        clean_conversion = self._validate_sales_uom(sales_uom_id, sales_uom_conversion)
        self._require_vat_code(vat_code_id)
        self._validate_tracking(
            lot_tracked, lot_policy, serial_tracked, expiry_tracked=expiry_tracked
        )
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
        net = _measurement(net_weight_kg, field="net_weight_kg")
        gross = _measurement(gross_weight_kg, field="gross_weight_kg")
        volume = _measurement(unit_volume_m3, field="unit_volume_m3")
        self._validate_weights(net, gross)
        product = Product(
            sku=normalised_sku,
            description=clean_description,
            category=category,
            product_type=product_type,
            uom_id=uom_id,
            retail_price=_money(retail_price, field="retail_price"),
            wac=Decimal("0"),
            lead_time_days=lead_time_days,
            net_weight_kg=net,
            gross_weight_kg=gross,
            unit_volume_m3=volume,
            lot_tracked=lot_tracked,
            lot_policy=lot_policy if lot_tracked else None,
            serial_tracked=serial_tracked,
            expiry_tracked=expiry_tracked,
            sales_uom_id=sales_uom_id,
            sales_uom_conversion=clean_conversion,
            vat_code_id=vat_code_id,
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
        category_id: uuid.UUID | None = None,
        type_id: uuid.UUID | None = None,
        uom_id: uuid.UUID | None = None,
        retail_price: Decimal | int | str | None = None,
        lead_time_days: int | None = None,
        net_weight_kg: Decimal | int | str | None = None,
        gross_weight_kg: Decimal | int | str | None = None,
        unit_volume_m3: Decimal | int | str | None = None,
        lot_tracked: bool | None = None,
        lot_policy: str | None = None,
        serial_tracked: bool | None = None,
        expiry_tracked: bool | None = None,
        sales_uom_id: uuid.UUID | None = None,
        sales_uom_conversion: Decimal | int | str | None = None,
        vat_code_id: uuid.UUID | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Product:
        product = self.get(product_id)
        before = self._snapshot(product)
        if sku is not None:
            normalised_sku = _normalise_code(sku, field="sku", max_length=40)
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
            product.description = _text(description, field="description", max_length=200)
        if category_id is not None and category_id != product.category_id:
            product.category = self._require_category(category_id, require_active=True)
        if type_id is not None and type_id != product.type_id:
            product.product_type = self._require_type(type_id, require_active=True)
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
        result_net = (
            _measurement(net_weight_kg, field="net_weight_kg")
            if net_weight_kg is not None
            else product.net_weight_kg
        )
        result_gross = (
            _measurement(gross_weight_kg, field="gross_weight_kg")
            if gross_weight_kg is not None
            else product.gross_weight_kg
        )
        result_volume = (
            _measurement(unit_volume_m3, field="unit_volume_m3")
            if unit_volume_m3 is not None
            else product.unit_volume_m3
        )
        self._validate_weights(result_net, result_gross)
        product.net_weight_kg = result_net
        product.gross_weight_kg = result_gross
        product.unit_volume_m3 = result_volume
        result_lot_tracked = lot_tracked if lot_tracked is not None else product.lot_tracked
        result_serial_tracked = (
            serial_tracked if serial_tracked is not None else product.serial_tracked
        )
        result_lot_policy = lot_policy if lot_policy is not None else product.lot_policy
        if not result_lot_tracked and lot_policy is None:
            result_lot_policy = None
        result_expiry_tracked = (
            expiry_tracked if expiry_tracked is not None else product.expiry_tracked
        )
        self._validate_tracking(
            result_lot_tracked,
            result_lot_policy,
            result_serial_tracked,
            expiry_tracked=result_expiry_tracked,
        )
        product.lot_tracked = result_lot_tracked
        product.serial_tracked = result_serial_tracked
        product.lot_policy = result_lot_policy if result_lot_tracked else None
        product.expiry_tracked = result_expiry_tracked
        result_sales_uom_id = sales_uom_id if sales_uom_id is not None else product.sales_uom_id
        result_conversion_raw = (
            sales_uom_conversion
            if sales_uom_conversion is not None
            else product.sales_uom_conversion
        )
        product.sales_uom_conversion = self._validate_sales_uom(
            result_sales_uom_id, result_conversion_raw
        )
        product.sales_uom_id = result_sales_uom_id
        if vat_code_id is not None:
            self._require_vat_code(vat_code_id)
            product.vat_code_id = vat_code_id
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

    def _require_category(self, category_id: uuid.UUID, *, require_active: bool) -> ProductCategory:
        category = self._session.get(ProductCategory, category_id)
        if category is None:
            raise UnprocessableError(
                "Product category does not exist.", details={"field": "category_id"}
            )
        if require_active and not category.is_active:
            raise UnprocessableError(
                "Product category is inactive.", details={"field": "category_id"}
            )
        return category

    def _require_type(self, type_id: uuid.UUID, *, require_active: bool) -> ProductType:
        product_type = self._session.get(ProductType, type_id)
        if product_type is None:
            raise UnprocessableError("Product type does not exist.", details={"field": "type_id"})
        if require_active and not product_type.is_active:
            raise UnprocessableError("Product type is inactive.", details={"field": "type_id"})
        return product_type

    @staticmethod
    def _validate_weights(net: Decimal, gross: Decimal) -> None:
        if gross < net:
            raise UnprocessableError(
                "gross_weight_kg must be greater than or equal to net_weight_kg.",
                details={"field": "gross_weight_kg"},
            )

    def _validate_sales_uom(
        self,
        sales_uom_id: uuid.UUID | None,
        conversion: Decimal | int | str | None,
    ) -> Decimal | None:
        """Validate the sales-UoM pair (O2C-38): both set or both absent."""

        if sales_uom_id is None and conversion is None:
            return None
        if sales_uom_id is None:
            raise UnprocessableError(
                "sales_uom_conversion requires a sales UoM.",
                details={"field": "sales_uom_conversion"},
            )
        if conversion is None:
            raise UnprocessableError(
                "A sales UoM requires a positive sales_uom_conversion.",
                details={"field": "sales_uom_conversion"},
            )
        if self._session.get(Uom, sales_uom_id) is None:
            raise UnprocessableError("Sales UoM does not exist.", details={"field": "sales_uom_id"})
        factor = _quantity(conversion, field="sales_uom_conversion")
        if factor <= 0:
            raise UnprocessableError(
                "sales_uom_conversion must be greater than zero.",
                details={"field": "sales_uom_conversion"},
            )
        return factor

    def _require_vat_code(self, vat_code_id: uuid.UUID | None) -> None:
        if vat_code_id is not None and self._session.get(VatCode, vat_code_id) is None:
            raise UnprocessableError("VAT code does not exist.", details={"field": "vat_code_id"})

    @staticmethod
    def _validate_tracking(
        lot_tracked: bool,
        lot_policy: str | None,
        serial_tracked: bool,
        *,
        expiry_tracked: bool = False,
    ) -> None:
        if expiry_tracked and not lot_tracked:
            raise UnprocessableError(
                "Expiry tracking requires a lot-tracked product.",
                details={"field": "expiry_tracked"},
            )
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
            "category_id": product.category_id,
            "type_id": product.type_id,
            "uom_id": product.uom_id,
            "retail_price": product.retail_price,
            "wac": product.wac,
            "lead_time_days": product.lead_time_days,
            "net_weight_kg": product.net_weight_kg,
            "gross_weight_kg": product.gross_weight_kg,
            "unit_volume_m3": product.unit_volume_m3,
            "lot_tracked": product.lot_tracked,
            "lot_policy": product.lot_policy,
            "serial_tracked": product.serial_tracked,
            "expiry_tracked": product.expiry_tracked,
            "sales_uom_id": product.sales_uom_id,
            "sales_uom_conversion": product.sales_uom_conversion,
            "vat_code_id": product.vat_code_id,
            "is_active": product.is_active,
            "version": product.version,
        }


class ProductBarcodeService:
    """Product barcodes: unique scans that resolve to one product (P2I-37)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, barcode_id: uuid.UUID) -> ProductBarcode:
        row = self._session.get(ProductBarcode, barcode_id)
        if row is None:
            raise NotFoundError("Product barcode not found.")
        return row

    def list_for_product(self, product_id: uuid.UUID) -> list[ProductBarcode]:
        ProductService(self._session).get(product_id)
        return list(
            self._session.execute(
                select(ProductBarcode)
                .where(
                    ProductBarcode.product_id == product_id,
                    ProductBarcode.is_active.is_(True),
                )
                .order_by(ProductBarcode.barcode)
            )
            .scalars()
            .all()
        )

    def get_by_barcode(self, barcode: str) -> ProductBarcode | None:
        return self._session.execute(
            select(ProductBarcode).where(
                ProductBarcode.barcode == barcode.strip(),
                ProductBarcode.is_active.is_(True),
            )
        ).scalar_one_or_none()

    def lookup(
        self, *, barcode: str, uom_id: uuid.UUID | None = None
    ) -> tuple[ProductBarcode, Product]:
        """Resolve a scanned barcode to its product (404 when unknown)."""

        row = self.get_by_barcode(barcode)
        if row is None or (uom_id is not None and row.uom_id != uom_id):
            raise NotFoundError("No product found for barcode.")
        return row, ProductService(self._session).get(row.product_id)

    def create(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        barcode: str,
        uom_id: uuid.UUID | None = None,
        is_primary: bool = False,
        request_id: str | None = None,
    ) -> ProductBarcode:
        ProductService(self._session).get(product_id)
        clean = barcode.strip()
        if not clean:
            raise UnprocessableError("barcode must not be blank.", details={"field": "barcode"})
        if len(clean) > 100:
            raise UnprocessableError(
                "barcode must be at most 100 characters.", details={"field": "barcode"}
            )
        if uom_id is not None and self._session.get(Uom, uom_id) is None:
            raise UnprocessableError("UoM does not exist.", details={"field": "uom_id"})
        if self.get_by_barcode(clean) is not None:
            raise ConflictError(f"Barcode {clean!r} already exists.", details={"field": "barcode"})
        if is_primary:
            self._clear_primary(product_id, actor=actor)
        row = ProductBarcode(
            product_id=product_id,
            barcode=clean,
            uom_id=uom_id,
            is_primary=is_primary,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(row)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError("Barcode already exists.", details={"field": "barcode"}) from exc
        self._audit.record(
            actor=actor,
            action="catalog.product_barcode_created",
            entity_type="product_barcode",
            entity_id=str(row.id),
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def delete(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        barcode_id: uuid.UUID,
        request_id: str | None = None,
    ) -> None:
        """Hard-delete a barcode link row (identifier, not master data)."""

        row = self.get(barcode_id)
        if row.product_id != product_id:
            raise NotFoundError("Product barcode not found.")
        before = self._snapshot(row)
        self._session.delete(row)
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="catalog.product_barcode_deleted",
            entity_type="product_barcode",
            entity_id=str(barcode_id),
            before=before,
            request_id=request_id,
        )
        self._session.flush()

    def _clear_primary(self, product_id: uuid.UUID, *, actor: str) -> None:
        siblings = list(
            self._session.execute(
                select(ProductBarcode).where(
                    ProductBarcode.product_id == product_id,
                    ProductBarcode.is_primary.is_(True),
                )
            )
            .scalars()
            .all()
        )
        for sibling in siblings:
            sibling.is_primary = False
            sibling.version += 1
            sibling.updated_by = actor
        if siblings:
            self._session.flush()

    @staticmethod
    def _snapshot(row: ProductBarcode) -> dict[str, object]:
        return {
            "product_id": row.product_id,
            "barcode": row.barcode,
            "uom_id": row.uom_id,
            "is_primary": row.is_primary,
            "is_active": row.is_active,
            "version": row.version,
        }


class ItemSupplierService:
    """Supplier items: one per supplier and product, one default per product (P2I-36, SIT-01)."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, link_id: uuid.UUID) -> ItemSupplier:
        row = self._session.get(ItemSupplier, link_id)
        if row is None:
            raise NotFoundError("Item supplier not found.")
        return row

    def list_for_product(self, product_id: uuid.UUID) -> list[ItemSupplier]:
        ProductService(self._session).get(product_id)
        return list(
            self._session.execute(
                select(ItemSupplier)
                .where(ItemSupplier.product_id == product_id)
                .order_by(ItemSupplier.supplier_id)
            )
            .scalars()
            .all()
        )

    def search_items(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        supplier_id: uuid.UUID | None = None,
        product_id: uuid.UUID | None = None,
        is_active: bool | None = None,
        sort: str | None = None,
    ) -> tuple[Sequence[Row[SupplierItemRow]], int]:
        """Supplier items with their names, searched by supplier, product or part number."""

        filters: list[Any] = []
        if search and search.strip():
            filters.append(
                or_(
                    *(
                        column.icontains(search.strip(), autoescape=True)
                        for column in (
                            ItemSupplier.supplier_part_number,
                            Product.sku,
                            Product.description,
                            Supplier.code,
                            Supplier.name,
                        )
                    )
                )
            )
        if supplier_id is not None:
            filters.append(ItemSupplier.supplier_id == supplier_id)
        if product_id is not None:
            filters.append(ItemSupplier.product_id == product_id)
        if is_active is not None:
            filters.append(ItemSupplier.is_active.is_(is_active))
        query = self._with_names().where(*filters)
        total = self._session.execute(
            select(func.count()).select_from(query.order_by(None).subquery())
        ).scalar_one()
        ordering = parse_sort(
            sort, _SUPPLIER_ITEM_SORT_COLUMNS, default=[Supplier.code.asc(), Product.sku.asc()]
        )
        rows = self._session.execute(
            query.order_by(*ordering, ItemSupplier.id).offset(offset).limit(limit)
        ).all()
        return rows, int(total)

    def get_with_names(self, link_id: uuid.UUID) -> Row[SupplierItemRow]:
        row = self._session.execute(
            self._with_names().where(ItemSupplier.id == link_id)
        ).one_or_none()
        if row is None:
            raise NotFoundError("Supplier item not found.")
        return row

    @staticmethod
    def _with_names() -> Select[SupplierItemRow]:
        return (
            select(ItemSupplier, Product.sku, Product.description, Supplier.code, Supplier.name)
            .join(Product, Product.id == ItemSupplier.product_id)
            .join(Supplier, Supplier.id == ItemSupplier.supplier_id)
        )

    def repeated_part_numbers(self, items: Sequence[ItemSupplier]) -> dict[uuid.UUID, list[str]]:
        """SKUs that the same supplier sells us under the same part number."""

        ids = [item.id for item in items if item.supplier_part_number]
        if not ids:
            return {}
        other = aliased(ItemSupplier)
        repeats: dict[uuid.UUID, list[str]] = {}
        for item_id, sku in self._session.execute(
            select(ItemSupplier.id, Product.sku)
            .join(
                other,
                and_(
                    other.supplier_id == ItemSupplier.supplier_id,
                    other.id != ItemSupplier.id,
                    func.lower(other.supplier_part_number)
                    == func.lower(ItemSupplier.supplier_part_number),
                ),
            )
            .join(Product, Product.id == other.product_id)
            .where(ItemSupplier.id.in_(ids))
            .order_by(Product.sku)
        ):
            repeats.setdefault(item_id, []).append(sku)
        return repeats

    def default_supplier_id(self, product_id: uuid.UUID) -> uuid.UUID | None:
        """The derived default supplier for API responses (no stored column)."""

        return self._session.execute(
            select(ItemSupplier.supplier_id).where(
                ItemSupplier.product_id == product_id,
                ItemSupplier.is_default.is_(True),
                ItemSupplier.is_active.is_(True),
            )
        ).scalar_one_or_none()

    def active_default(self, product_id: uuid.UUID) -> ItemSupplier | None:
        """The active default row itself, for per-field planning pre-fill."""

        return self._session.execute(
            select(ItemSupplier).where(
                ItemSupplier.product_id == product_id,
                ItemSupplier.is_default.is_(True),
                ItemSupplier.is_active.is_(True),
            )
        ).scalar_one_or_none()

    def create(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        supplier_id: uuid.UUID,
        supplier_part_number: str | None = None,
        lead_time_days: int | None = None,
        unit_cost: Decimal | int | str | None = None,
        moq: Decimal | int | str | None = None,
        order_multiple: Decimal | int | str | None = None,
        incoterm_code: str | None = None,
        incoterm_version: str | None = None,
        incoterm_location: str | None = None,
        is_default: bool = False,
        is_active: bool = True,
        can_edit_price: bool,
        request_id: str | None = None,
    ) -> ItemSupplier:
        ProductService(self._session).get(product_id)
        if self._session.get(Supplier, supplier_id) is None:
            raise UnprocessableError("Supplier does not exist.", details={"field": "supplier_id"})
        clean_lead = self._validate_lead_time(lead_time_days)
        clean_part = self._clean_part_number(supplier_part_number)
        clean_cost = self._validate_unit_cost(unit_cost)
        if clean_cost is not None:
            self._require_price_permission(can_edit_price)
        clean_moq = self._validate_moq(moq)
        clean_multiple = self._validate_order_multiple(order_multiple)
        existing = self._session.execute(
            select(ItemSupplier).where(
                ItemSupplier.product_id == product_id,
                ItemSupplier.supplier_id == supplier_id,
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                "This supplier is already linked to the product.",
                details={"field": "supplier_id"},
            )
        if is_default:
            self._require_active_default(is_active)
            self._clear_default(product_id, actor=actor)
        row = ItemSupplier(
            product_id=product_id,
            supplier_id=supplier_id,
            supplier_part_number=clean_part,
            lead_time_days=clean_lead,
            unit_cost=clean_cost,
            moq=clean_moq,
            order_multiple=clean_multiple,
            is_default=is_default,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        IncotermService(self._session).apply(
            row, IncotermChoice(incoterm_code, incoterm_version, incoterm_location)
        )
        self._session.add(row)
        try:
            self._session.flush()
        except IntegrityError as exc:
            self._session.rollback()
            raise ConflictError(
                "This supplier is already linked to the product.",
                details={"field": "supplier_id"},
            ) from exc
        self._audit.record(
            actor=actor,
            action="catalog.item_supplier_created",
            entity_type="item_supplier",
            entity_id=str(row.id),
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def update(
        self,
        *,
        actor: str,
        link_id: uuid.UUID,
        changes: Mapping[str, Any],
        can_edit_price: bool,
        product_id: uuid.UUID | None = None,
        request_id: str | None = None,
    ) -> ItemSupplier:
        """Apply ``changes``: a null clears an optional field (SIT-02)."""

        row = self.get(link_id)
        if product_id is not None and row.product_id != product_id:
            raise NotFoundError("Item supplier not found.")
        before = self._snapshot(row)
        if "supplier_part_number" in changes:
            row.supplier_part_number = self._clean_part_number(changes["supplier_part_number"])
        if "lead_time_days" in changes:
            row.lead_time_days = self._validate_lead_time(changes["lead_time_days"])
        if "unit_cost" in changes:
            unit_cost = self._validate_unit_cost(changes["unit_cost"])
            if unit_cost != row.unit_cost:
                self._require_price_permission(can_edit_price)
                row.unit_cost = unit_cost
        if "moq" in changes:
            row.moq = self._validate_moq(changes["moq"])
        if "order_multiple" in changes:
            row.order_multiple = self._validate_order_multiple(changes["order_multiple"])
        if INCOTERM_FIELDS & changes.keys():
            IncotermService(self._session).apply(row, IncotermChoice.from_fields(changes))
        is_active, is_default = changes.get("is_active"), changes.get("is_default")
        if is_active is not None:
            row.is_active = is_active
            if not is_active:
                row.is_default = False
        if is_default is not None:
            if is_default:
                self._require_active_default(row.is_active)
                self._clear_default(row.product_id, actor=actor, exclude_id=row.id)
            row.is_default = is_default
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="catalog.item_supplier_updated",
            entity_type="item_supplier",
            entity_id=str(row.id),
            before=before,
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def deactivate(
        self,
        *,
        actor: str,
        product_id: uuid.UUID,
        link_id: uuid.UUID,
        request_id: str | None = None,
    ) -> ItemSupplier:
        row = self.get(link_id)
        if row.product_id != product_id:
            raise NotFoundError("Item supplier not found.")
        before = self._snapshot(row)
        row.is_active = False
        row.is_default = False
        row.version += 1
        row.updated_by = actor
        self._audit.record(
            actor=actor,
            action="catalog.item_supplier_deactivated",
            entity_type="item_supplier",
            entity_id=str(row.id),
            before=before,
            after=self._snapshot(row),
            request_id=request_id,
        )
        self._session.flush()
        return row

    def _clear_default(
        self, product_id: uuid.UUID, *, actor: str, exclude_id: uuid.UUID | None = None
    ) -> None:
        filters = [
            ItemSupplier.product_id == product_id,
            ItemSupplier.is_default.is_(True),
        ]
        if exclude_id is not None:
            filters.append(ItemSupplier.id != exclude_id)
        siblings = list(self._session.execute(select(ItemSupplier).where(*filters)).scalars().all())
        for sibling in siblings:
            sibling.is_default = False
            sibling.version += 1
            sibling.updated_by = actor
        if siblings:
            self._session.flush()

    @staticmethod
    def _require_price_permission(can_edit_price: bool) -> None:
        """SIT-07: editing products is not enough to change an agreed price."""

        if not can_edit_price:
            raise PermissionDeniedError(
                "You do not have permission to change an agreed purchase price.",
                details={"required_scope": SUPPLIER_PRICE_PERMISSION, "field": "unit_cost"},
            )

    @staticmethod
    def _require_active_default(is_active: bool) -> None:
        if not is_active:
            raise UnprocessableError(
                "An inactive supplier item cannot be the default.",
                details={"field": "is_default"},
            )

    @staticmethod
    def _clean_part_number(value: str | None) -> str | None:
        return (value or "").strip() or None

    @staticmethod
    def _validate_lead_time(lead_time_days: int | None) -> int | None:
        if lead_time_days is not None and lead_time_days < 0:
            raise UnprocessableError(
                "lead_time_days must not be negative.", details={"field": "lead_time_days"}
            )
        return lead_time_days

    @staticmethod
    def _validate_unit_cost(unit_cost: Decimal | int | str | None) -> Decimal | None:
        if unit_cost is None:
            return None
        amount = _money(unit_cost, field="unit_cost")
        if amount < 0:
            raise UnprocessableError(
                "unit_cost must not be negative.", details={"field": "unit_cost"}
            )
        return amount

    @staticmethod
    def _validate_moq(moq: Decimal | int | str | None) -> Decimal | None:
        if moq is None:
            return None
        amount = _quantity(moq, field="moq")
        if amount < 0:
            raise UnprocessableError("moq must not be negative.", details={"field": "moq"})
        return amount

    @staticmethod
    def _validate_order_multiple(
        order_multiple: Decimal | int | str | None,
    ) -> Decimal | None:
        if order_multiple is None:
            return None
        amount = _quantity(order_multiple, field="order_multiple")
        if amount <= 0:
            raise UnprocessableError(
                "order_multiple must be greater than zero.", details={"field": "order_multiple"}
            )
        return amount

    @staticmethod
    def _snapshot(row: ItemSupplier) -> dict[str, object]:
        return {
            "product_id": row.product_id,
            "supplier_id": row.supplier_id,
            "supplier_part_number": row.supplier_part_number,
            "lead_time_days": row.lead_time_days,
            "unit_cost": row.unit_cost,
            "currency_code": row.currency_code,
            "moq": row.moq,
            "order_multiple": row.order_multiple,
            **incoterm_snapshot(row),
            "is_default": row.is_default,
            "is_active": row.is_active,
            "version": row.version,
        }
