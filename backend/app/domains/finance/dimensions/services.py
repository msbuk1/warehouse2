"""Use cases for accounting dimensions (DIM-01..08, ADR-0019).

One write path per aggregate (X-12): ``DimensionRegistry`` owns dimensions,
their values and the master-record defaults; ``DimensionValidationService``
is the only authority that validates a document/journal dimension map and
the required-dimension rule; ``DimensionResolutionService`` owns the fixed
resolution order so no caller re-implements it. ``DimensionReportingService``
reads the posted snapshots. Services flush without committing so routes
complete the idempotency record in the same transaction (X-10).
"""

from __future__ import annotations

import builtins
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import (
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
    UnprocessableError,
)
from app.domains.catalog.models import Product, ProductCategory
from app.domains.finance.dimensions.models import (
    DIMENSION_CODE_MAX_LENGTH,
    DIMENSION_NAME_MAX_LENGTH,
    DIMENSION_OWNER_TYPES,
    DIMENSION_REQUIRED_FOR,
    PL_ACCOUNT_TYPES,
    Dimension,
    DimensionDefault,
    DimensionValue,
    JournalLineDimension,
)
from app.domains.finance.ledger.models import JournalEntry, JournalLine
from app.domains.partners.models import Customer, CustomerGroup, Supplier
from app.domains.platform.audit import AuditService
from app.domains.warehouse.models import Warehouse

OVERRIDE_PERMISSION = "accounting:dimension:override"


class _Unset:
    """Sentinel distinguishing an omitted PATCH field from an explicit null."""

    def __repr__(self) -> str:
        return "UNSET"


UNSET = _Unset()


def _normalise_code(value: str, *, field: str, max_length: int = DIMENSION_CODE_MAX_LENGTH) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(code) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return code


def _text(value: str, *, field: str, max_length: int = DIMENSION_NAME_MAX_LENGTH) -> str:
    text = value.strip()
    if not text:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return text


def _flush(session: Session, message: str, *, field: str = "code") -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": field}) from exc


def _parse_uuid(value: Any, *, line_label: str, field: str) -> uuid.UUID:
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError) as exc:
        raise UnprocessableError(
            f"{line_label}: {field} is not a valid UUID.",
            details={"field": "dimensions", "line": line_label},
        ) from exc


def _validate_required_for(value: str) -> str:
    normalised = value.strip().upper()
    if normalised not in DIMENSION_REQUIRED_FOR:
        raise UnprocessableError(
            "required_for must be one of NONE, PL_ONLY or ALL.",
            details={"field": "required_for"},
        )
    return normalised


def _validate_owner_type(value: str) -> str:
    cleaned = value.strip()
    if cleaned not in DIMENSION_OWNER_TYPES:
        raise UnprocessableError(
            "owner_type must be one of customer, supplier, product, warehouse, "
            "product_category or customer_group.",
            details={"field": "owner_type"},
        )
    return cleaned


_OWNER_MODELS: dict[str, type[Any]] = {
    "customer": Customer,
    "supplier": Supplier,
    "product": Product,
    "warehouse": Warehouse,
    "product_category": ProductCategory,
    "customer_group": CustomerGroup,
}
_OWNER_LABELS: dict[str, str] = {
    "customer": "Customer",
    "supplier": "Supplier",
    "product": "Product",
    "warehouse": "Warehouse",
    "product_category": "Product category",
    "customer_group": "Customer group",
}


def _owner_key(owner_type: str, owner_id: str) -> Any:
    """The primary key to look an owner up by (ADR 0056).

    A category keys on its code; every other owner type stores its UUID as
    text, so parse it back before the lookup.
    """

    if owner_type == "product_category":
        return owner_id
    try:
        return uuid.UUID(str(owner_id))
    except ValueError as exc:
        raise NotFoundError(f"{_OWNER_LABELS[owner_type]} not found.") from exc


def _owner_text(owner_type: str, owner_id: str) -> str:
    """The canonical text an owner id is stored as (query-side, ADR 0056)."""

    if owner_type == "product_category":
        return str(owner_id)
    return str(_owner_key(owner_type, owner_id))


def _require_value_for_dimension(
    session: Session,
    dimension: Dimension,
    value_id: uuid.UUID,
    *,
    line_label: str | None = None,
    field: str = "value_id",
) -> DimensionValue:
    """Load a value and prove it belongs to ``dimension`` and is active (DIM-08 validation)."""

    prefix = f"{line_label}: " if line_label else ""
    value = session.get(DimensionValue, value_id)
    if value is None:
        raise UnprocessableError(
            f"{prefix}value {value_id} does not exist for dimension {dimension.code!r}.",
            details={
                "field": field,
                "line": line_label,
                "dimension_id": str(dimension.id),
                "dimension_code": dimension.code,
                "value_id": str(value_id),
            },
        )
    if value.dimension_id != dimension.id:
        raise UnprocessableError(
            f"{prefix}value {value.code!r} does not belong to dimension "
            f"{dimension.code!r}; it belongs to another dimension.",
            details={
                "field": field,
                "line": line_label,
                "dimension_id": str(dimension.id),
                "dimension_code": dimension.code,
                "value_id": str(value_id),
                "value_code": value.code,
                "reason": "cross_dimension",
            },
        )
    if not value.is_active:
        raise UnprocessableError(
            f"{prefix}value {value.code!r} of dimension {dimension.code!r} is inactive.",
            details={
                "field": field,
                "line": line_label,
                "dimension_id": str(dimension.id),
                "dimension_code": dimension.code,
                "value_id": str(value_id),
                "value_code": value.code,
                "reason": "inactive_value",
            },
        )
    return value


# ---------------------------------------------------------------------------
# Registry (DIM-01, DIM-05 master defaults, DIM-08)
# ---------------------------------------------------------------------------


class DimensionRegistry:
    """Dimension/value master data and master-record defaults; the only writer."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    # -- dimensions ---------------------------------------------------------

    def get(self, dimension_id: uuid.UUID) -> Dimension:
        dimension = self._session.get(Dimension, dimension_id)
        if dimension is None:
            raise NotFoundError("Dimension not found.")
        return dimension

    def get_by_code(self, code: str) -> Dimension | None:
        return self._session.execute(
            select(Dimension).where(Dimension.code == code.strip().upper())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
    ) -> tuple[builtins.list[Dimension], int]:
        filters: builtins.list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(or_(Dimension.code.ilike(pattern), Dimension.name.ilike(pattern)))
        if is_active is not None:
            filters.append(Dimension.is_active.is_(is_active))
        total = self._session.execute(
            select(func.count()).select_from(Dimension).where(*filters)
        ).scalar_one()
        dimensions = (
            self._session.execute(
                select(Dimension)
                .where(*filters)
                .order_by(Dimension.code, Dimension.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(dimensions), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        required_for: str,
        default_value_id: uuid.UUID | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> Dimension:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name")
        clean_required = _validate_required_for(required_for)
        if default_value_id is not None:
            # A value cannot belong to a dimension that does not exist yet;
            # the default is set via PATCH once values have been created.
            raise UnprocessableError(
                "default_value_id must belong to this dimension; create the "
                "dimension and its values first, then set the default.",
                details={"field": "default_value_id"},
            )
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Dimension code {normalised!r} already exists.", details={"field": "code"}
            )
        dimension = Dimension(
            code=normalised,
            name=clean_name,
            required_for=clean_required,
            default_value_id=None,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(dimension)
        _flush(self._session, "Dimension code already exists.")
        self._audit.record(
            actor=actor,
            action="finance.dimension_created",
            entity_type="dimension",
            entity_id=str(dimension.id),
            after=self._dimension_snapshot(dimension),
            request_id=request_id,
        )
        self._session.flush()
        return dimension

    def update(
        self,
        *,
        actor: str,
        dimension_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        required_for: str | None = None,
        default_value_id: uuid.UUID | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> Dimension:
        dimension = self.get(dimension_id)
        before = self._dimension_snapshot(dimension)
        if code is not None and _normalise_code(code, field="code") != dimension.code:
            raise UnprocessableError(
                "Dimension code is immutable and cannot be changed.",
                details={"field": "code"},
            )
        if name is not None:
            dimension.name = _text(name, field="name")
        if required_for is not None:
            dimension.required_for = _validate_required_for(required_for)
        if not isinstance(default_value_id, _Unset):
            dimension.default_value_id = self._validate_default_value(dimension, default_value_id)
        if is_active is not None:
            dimension.is_active = is_active
        dimension.version += 1
        dimension.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.dimension_updated",
            entity_type="dimension",
            entity_id=str(dimension.id),
            before=before,
            after=self._dimension_snapshot(dimension),
            request_id=request_id,
        )
        self._session.flush()
        return dimension

    def deactivate(
        self, *, actor: str, dimension_id: uuid.UUID, request_id: str | None = None
    ) -> Dimension:
        dimension = self.get(dimension_id)
        before = self._dimension_snapshot(dimension)
        dimension.is_active = False
        dimension.version += 1
        dimension.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.dimension_deactivated",
            entity_type="dimension",
            entity_id=str(dimension.id),
            before=before,
            after=self._dimension_snapshot(dimension),
            request_id=request_id,
        )
        self._session.flush()
        return dimension

    def _validate_default_value(
        self, dimension: Dimension, value_id: uuid.UUID | None
    ) -> uuid.UUID | None:
        if value_id is None:
            return None
        value = _require_value_for_dimension(self._session, dimension, value_id)
        return value.id

    @staticmethod
    def _dimension_snapshot(dimension: Dimension) -> dict[str, object]:
        return {
            "code": dimension.code,
            "name": dimension.name,
            "required_for": dimension.required_for,
            "default_value_id": (
                str(dimension.default_value_id) if dimension.default_value_id else None
            ),
            "is_active": dimension.is_active,
            "version": dimension.version,
        }

    # -- values -------------------------------------------------------------

    def get_value(self, dimension_id: uuid.UUID, value_id: uuid.UUID) -> DimensionValue:
        self.get(dimension_id)
        value = self._session.get(DimensionValue, value_id)
        if value is None or value.dimension_id != dimension_id:
            raise NotFoundError("Dimension value not found.")
        return value

    def list_values(
        self, dimension_id: uuid.UUID, *, offset: int, limit: int
    ) -> tuple[builtins.list[DimensionValue], int]:
        self.get(dimension_id)
        filters = [DimensionValue.dimension_id == dimension_id]
        total = self._session.execute(
            select(func.count()).select_from(DimensionValue).where(*filters)
        ).scalar_one()
        values = (
            self._session.execute(
                select(DimensionValue)
                .where(*filters)
                .order_by(DimensionValue.code, DimensionValue.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(values), int(total)

    def create_value(
        self,
        *,
        actor: str,
        dimension_id: uuid.UUID,
        code: str,
        name: str,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> DimensionValue:
        self.get(dimension_id)
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name")
        existing = self._session.execute(
            select(DimensionValue).where(
                DimensionValue.dimension_id == dimension_id,
                DimensionValue.code == normalised,
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                f"Dimension value code {normalised!r} already exists in this dimension.",
                details={"field": "code"},
            )
        value = DimensionValue(
            dimension_id=dimension_id,
            code=normalised,
            name=clean_name,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(value)
        _flush(self._session, "Dimension value code already exists in this dimension.")
        self._audit.record(
            actor=actor,
            action="finance.dimension_value_created",
            entity_type="dimension_value",
            entity_id=str(value.id),
            after=self._value_snapshot(value),
            request_id=request_id,
        )
        self._session.flush()
        return value

    def update_value(
        self,
        *,
        actor: str,
        dimension_id: uuid.UUID,
        value_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> DimensionValue:
        value = self.get_value(dimension_id, value_id)
        before = self._value_snapshot(value)
        if code is not None:
            normalised = _normalise_code(code, field="code")
            if normalised != value.code:
                if self._value_is_used(value.id):
                    raise UnprocessableError(
                        f"Dimension value {value.code!r} is used by posted journals or "
                        "defaults and its code cannot be changed (DIM-08); "
                        "deactivate it instead.",
                        details={"field": "code", "reason": "used_value"},
                    )
                clash = self._session.execute(
                    select(DimensionValue).where(
                        DimensionValue.dimension_id == dimension_id,
                        DimensionValue.code == normalised,
                    )
                ).scalar_one_or_none()
                if clash is not None:
                    raise ConflictError(
                        f"Dimension value code {normalised!r} already exists in this dimension.",
                        details={"field": "code"},
                    )
                value.code = normalised
        if name is not None:
            value.name = _text(name, field="name")
        if is_active is not None:
            value.is_active = is_active
        value.version += 1
        value.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.dimension_value_updated",
            entity_type="dimension_value",
            entity_id=str(value.id),
            before=before,
            after=self._value_snapshot(value),
            request_id=request_id,
        )
        self._session.flush()
        return value

    def deactivate_value(
        self,
        *,
        actor: str,
        dimension_id: uuid.UUID,
        value_id: uuid.UUID,
        request_id: str | None = None,
    ) -> DimensionValue:
        value = self.get_value(dimension_id, value_id)
        before = self._value_snapshot(value)
        value.is_active = False
        value.version += 1
        value.updated_by = actor
        self._audit.record(
            actor=actor,
            action="finance.dimension_value_deactivated",
            entity_type="dimension_value",
            entity_id=str(value.id),
            before=before,
            after=self._value_snapshot(value),
            request_id=request_id,
        )
        self._session.flush()
        return value

    def _value_is_used(self, value_id: uuid.UUID) -> bool:
        """Whether any posted row, master default or dimension default uses the value (DIM-08)."""

        in_journal = self._session.execute(
            select(JournalLineDimension.id)
            .where(JournalLineDimension.value_id == value_id)
            .limit(1)
        ).scalar_one_or_none()
        if in_journal is not None:
            return True
        in_defaults = self._session.execute(
            select(DimensionDefault.id).where(DimensionDefault.value_id == value_id).limit(1)
        ).scalar_one_or_none()
        if in_defaults is not None:
            return True
        return (
            self._session.execute(
                select(Dimension.id).where(Dimension.default_value_id == value_id).limit(1)
            ).scalar_one_or_none()
            is not None
        )

    @staticmethod
    def _value_snapshot(value: DimensionValue) -> dict[str, object]:
        return {
            "dimension_id": str(value.dimension_id),
            "code": value.code,
            "name": value.name,
            "is_active": value.is_active,
            "version": value.version,
        }

    # -- master defaults (DIM-05) --------------------------------------------

    def require_owner(self, owner_type: str, owner_id: str) -> None:
        """Prove the master record exists for its declared type (404 otherwise).

        ``owner_id`` is text for every owner type (ADR 0056): a category
        stores its code, every other owner stores its UUID as text.
        """

        clean_type = _validate_owner_type(owner_type)
        model = _OWNER_MODELS[clean_type]
        if self._session.get(model, _owner_key(clean_type, owner_id)) is None:
            raise NotFoundError(f"{_OWNER_LABELS[clean_type]} not found.")

    def get_defaults(self, owner_type: str, owner_id: str) -> builtins.list[DimensionDefault]:
        self.require_owner(owner_type, owner_id)
        stored = _owner_text(owner_type.strip(), owner_id)
        rows = (
            self._session.execute(
                select(DimensionDefault)
                .where(
                    DimensionDefault.owner_type == owner_type.strip(),
                    DimensionDefault.owner_id == stored,
                )
                .order_by(DimensionDefault.dimension_id)
            )
            .scalars()
            .all()
        )
        return list(rows)

    def put_defaults(
        self,
        *,
        actor: str,
        owner_type: str,
        owner_id: str,
        defaults: Iterable[tuple[uuid.UUID, uuid.UUID | None]],
        request_id: str | None = None,
    ) -> builtins.list[DimensionDefault]:
        """Upsert supplied defaults; a null value deletes that dimension's default."""

        clean_type = _validate_owner_type(owner_type)
        self.require_owner(clean_type, owner_id)
        stored = _owner_text(clean_type, owner_id)
        entries = list(defaults)
        seen: set[uuid.UUID] = set()
        for dimension_id, _value_id in entries:
            if dimension_id in seen:
                raise UnprocessableError(
                    "Each dimension may appear only once in the defaults.",
                    details={"field": "defaults", "dimension_id": str(dimension_id)},
                )
            seen.add(dimension_id)
        existing = {
            row.dimension_id: row
            for row in self._session.execute(
                select(DimensionDefault).where(
                    DimensionDefault.owner_type == clean_type,
                    DimensionDefault.owner_id == stored,
                )
            )
            .scalars()
            .all()
        }
        for dimension_id, value_id in entries:
            dimension = self._session.get(Dimension, dimension_id)
            if dimension is None:
                raise UnprocessableError(
                    f"Dimension {dimension_id} does not exist.",
                    details={"field": "dimension_id", "dimension_id": str(dimension_id)},
                )
            if not dimension.is_active:
                raise UnprocessableError(
                    f"Dimension {dimension.code!r} is inactive and cannot carry a default.",
                    details={
                        "field": "dimension_id",
                        "dimension_id": str(dimension_id),
                        "dimension_code": dimension.code,
                        "reason": "inactive_dimension",
                    },
                )
            if value_id is None:
                row = existing.pop(dimension_id, None)
                if row is not None:
                    self._session.delete(row)
                continue
            value = _require_value_for_dimension(self._session, dimension, value_id)
            row = existing.get(dimension_id)
            if row is None:
                self._session.add(
                    DimensionDefault(
                        owner_type=clean_type,
                        owner_id=stored,
                        dimension_id=dimension_id,
                        value_id=value.id,
                    )
                )
            else:
                row.value_id = value.id
        _flush(self._session, "Dimension defaults could not be stored.", field="defaults")
        rows = self.get_defaults(clean_type, owner_id)
        self._audit.record(
            actor=actor,
            action="finance.dimension_defaults_updated",
            entity_type="dimension_default",
            entity_id=f"{clean_type}:{owner_id}",
            after={
                "owner_type": clean_type,
                "owner_id": str(owner_id),
                "defaults": [
                    {"dimension_id": str(row.dimension_id), "value_id": str(row.value_id)}
                    for row in rows
                ],
            },
            request_id=request_id,
        )
        self._session.flush()
        return rows


# ---------------------------------------------------------------------------
# Resolution (DIM-04)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class DimensionResolutionContext:
    """Everything one resolution needs: the dimension plus each candidate value.

    The optional owner ids (``product_id``/``customer_id``/``supplier_id``/
    ``warehouse_id``) enrich the MASTER tier when no explicit
    ``master_value_id`` is supplied, via
    :meth:`DimensionResolutionService.master_default_value_id`.
    """

    dimension_id: uuid.UUID
    explicit_value_id: uuid.UUID | None = None
    source_line_value_id: uuid.UUID | None = None
    source_header_value_id: uuid.UUID | None = None
    master_value_id: uuid.UUID | None = None
    product_id: uuid.UUID | None = None
    customer_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    warehouse_id: uuid.UUID | None = None


@dataclass(frozen=True)
class DimensionResolution:
    """The winning value, its code snapshot and where it came from.

    ``master_owner_type`` names the owner that supplied a MASTER value
    enriched from owner context (e.g. ``product_category`` when a product
    inherited its category default); it is null when no MASTER value won
    or when the caller passed ``master_value_id`` directly.
    """

    value_id: uuid.UUID | None
    value_code: str | None
    source: str
    master_owner_type: str | None = None


class DimensionResolutionService:
    """The one resolution order (DIM-04): LINE > SOURCE_LINE > SOURCE_HEADER > MASTER > DEFAULT.

    Supplied candidates are validated as they are reached — a missing,
    wrong-dimension or inactive value on the winning tier is a 422 naming
    the dimension and value; tiers below the winner are not consulted (a
    stale master default cannot block an explicit line value). The
    dimension's own default is validated leniently: a default that was
    deactivated since it was set resolves as ``NONE`` rather than failing
    the preview, and the required-dimension check still guards posting.
    """

    def __init__(self, session: Session) -> None:
        self._session = session

    def master_default_value_id(
        self,
        dimension_id: uuid.UUID,
        *,
        product_id: uuid.UUID | None = None,
        customer_id: uuid.UUID | None = None,
        supplier_id: uuid.UUID | None = None,
        warehouse_id: uuid.UUID | None = None,
    ) -> tuple[uuid.UUID | None, str | None]:
        """The master-record default for one dimension, with DIM-04 inheritance.

        Walks the supplied owners in a fixed precedence and returns
        ``(value_id, owner_type)`` for the first default found, or
        ``(None, None)`` when none of them carries one: product (its own
        default, then its category via ``product.category_code`` as
        ``product_category``) -> customer (its own, then its group via
        ``customer.customer_group_id`` as ``customer_group``) -> supplier
        (own only — no supplier-group master exists) -> warehouse (own
        only). Every supplied owner id is validated up front (404, as in
        ``DimensionRegistry.require_owner``).

        Document flows (features 07/10/11/15/16/17/20) call this helper —
        or ``resolve`` with the owner ids — per line: e.g. sales-invoice
        revenue lines pass ``product_id`` so they inherit
        product->category, while the AR control line passes
        ``customer_id`` to inherit customer->group. Manual journals have
        no owner context, so journal posting is unchanged and its
        required-dimension fill still comes from dimension defaults only.
        """

        product: Product | None = None
        if product_id is not None:
            product = self._session.get(Product, product_id)
            if product is None:
                raise NotFoundError(f"{_OWNER_LABELS['product']} not found.")
        customer: Customer | None = None
        if customer_id is not None:
            customer = self._session.get(Customer, customer_id)
            if customer is None:
                raise NotFoundError(f"{_OWNER_LABELS['customer']} not found.")
        if supplier_id is not None and self._session.get(Supplier, supplier_id) is None:
            raise NotFoundError(f"{_OWNER_LABELS['supplier']} not found.")
        if warehouse_id is not None and self._session.get(Warehouse, warehouse_id) is None:
            raise NotFoundError(f"{_OWNER_LABELS['warehouse']} not found.")

        candidates: builtins.list[tuple[str, str]] = []
        if product_id is not None and product is not None:
            candidates.append(("product", str(product_id)))
            candidates.append(("product_category", product.category_code))
        if customer_id is not None and customer is not None:
            candidates.append(("customer", str(customer_id)))
            if customer.customer_group_id is not None:
                candidates.append(("customer_group", str(customer.customer_group_id)))
        if supplier_id is not None:
            candidates.append(("supplier", str(supplier_id)))
        if warehouse_id is not None:
            candidates.append(("warehouse", str(warehouse_id)))

        for owner_type, owner_id in candidates:
            value_id = self._session.execute(
                select(DimensionDefault.value_id).where(
                    DimensionDefault.owner_type == owner_type,
                    DimensionDefault.owner_id == owner_id,
                    DimensionDefault.dimension_id == dimension_id,
                )
            ).scalar_one_or_none()
            if value_id is not None:
                return value_id, owner_type
        return None, None

    def resolve(
        self, context: DimensionResolutionContext | Mapping[str, Any] | Any
    ) -> DimensionResolution:
        fields = self._fields(context)
        dimension_id_raw = fields.get("dimension_id")
        if dimension_id_raw is None:
            raise UnprocessableError("dimension_id is required.", details={"field": "dimension_id"})
        dimension_id = _parse_uuid(dimension_id_raw, line_label="resolve", field="dimension_id")
        dimension = self._session.get(Dimension, dimension_id)
        if dimension is None:
            raise NotFoundError("Dimension not found.")
        candidates: tuple[tuple[Any, str], ...] = (
            (fields.get("explicit_value_id"), "LINE"),
            (fields.get("source_line_value_id"), "SOURCE_LINE"),
            (fields.get("source_header_value_id"), "SOURCE_HEADER"),
        )
        for raw_value_id, source in candidates:
            if raw_value_id is None:
                continue
            value_id = _parse_uuid(raw_value_id, line_label="resolve", field="value_id")
            value = _require_value_for_dimension(self._session, dimension, value_id)
            return DimensionResolution(value_id=value.id, value_code=value.code, source=source)
        # MASTER tier: an explicit master_value_id always beats enrichment
        # from owner context; without one, the supplied owner ids fill it
        # lazily here so an owner problem cannot block a winning value above.
        master_raw = fields.get("master_value_id")
        if master_raw is not None:
            master_value_id = _parse_uuid(master_raw, line_label="resolve", field="value_id")
            value = _require_value_for_dimension(self._session, dimension, master_value_id)
            return DimensionResolution(value_id=value.id, value_code=value.code, source="MASTER")
        owner_ids: dict[str, uuid.UUID | None] = {}
        for field_name in ("product_id", "customer_id", "supplier_id", "warehouse_id"):
            raw_owner_id = fields.get(field_name)
            owner_ids[field_name] = (
                _parse_uuid(raw_owner_id, line_label="resolve", field=field_name)
                if raw_owner_id is not None
                else None
            )
        if any(owner_id is not None for owner_id in owner_ids.values()):
            enriched_id, master_owner_type = self.master_default_value_id(
                dimension_id,
                product_id=owner_ids["product_id"],
                customer_id=owner_ids["customer_id"],
                supplier_id=owner_ids["supplier_id"],
                warehouse_id=owner_ids["warehouse_id"],
            )
            if enriched_id is not None:
                value = _require_value_for_dimension(self._session, dimension, enriched_id)
                return DimensionResolution(
                    value_id=value.id,
                    value_code=value.code,
                    source="MASTER",
                    master_owner_type=master_owner_type,
                )
        if dimension.default_value_id is not None:
            default = self._session.get(DimensionValue, dimension.default_value_id)
            if default is not None and default.is_active and default.dimension_id == dimension.id:
                return DimensionResolution(
                    value_id=default.id, value_code=default.code, source="DEFAULT"
                )
        return DimensionResolution(value_id=None, value_code=None, source="NONE")

    @staticmethod
    def _fields(context: DimensionResolutionContext | Mapping[str, Any] | Any) -> dict[str, Any]:
        if isinstance(context, DimensionResolutionContext):
            return {
                "dimension_id": context.dimension_id,
                "explicit_value_id": context.explicit_value_id,
                "source_line_value_id": context.source_line_value_id,
                "source_header_value_id": context.source_header_value_id,
                "master_value_id": context.master_value_id,
                "product_id": context.product_id,
                "customer_id": context.customer_id,
                "supplier_id": context.supplier_id,
                "warehouse_id": context.warehouse_id,
            }
        if isinstance(context, Mapping):
            mapping: Mapping[str, Any] = context
            return dict(mapping)
        return {
            name: getattr(context, name, None)
            for name in (
                "dimension_id",
                "explicit_value_id",
                "source_line_value_id",
                "source_header_value_id",
                "master_value_id",
                "product_id",
                "customer_id",
                "supplier_id",
                "warehouse_id",
            )
        }


# ---------------------------------------------------------------------------
# Validation (DIM-02, DIM-03, DIM-05 maps, DIM-06 overrides)
# ---------------------------------------------------------------------------


class DimensionValidationService:
    """Validates dimension maps and the required-dimension posting rule."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def validate_map(
        self, map_value: Any, *, line_label: str
    ) -> builtins.list[tuple[Dimension, DimensionValue]]:
        """Validate a map against the active registry; return (dimension, value) pairs.

        Accepts the canonical list form, the mapping form and ``None``
        (empty). Unknown or inactive dimensions/values, a value owned by
        another dimension and duplicate dimensions are 422s naming the
        line and field (DIM-02, DIM-05).
        """

        entries = self._normalise_entries(map_value, line_label=line_label)
        pairs: builtins.list[tuple[Dimension, DimensionValue]] = []
        for dimension_id, value_id in entries:
            dimension = self._session.get(Dimension, dimension_id)
            if dimension is None:
                raise UnprocessableError(
                    f"{line_label}: dimension {dimension_id} does not exist.",
                    details={
                        "field": "dimensions",
                        "line": line_label,
                        "dimension_id": str(dimension_id),
                        "reason": "unknown_dimension",
                    },
                )
            if not dimension.is_active:
                raise UnprocessableError(
                    f"{line_label}: dimension {dimension.code!r} is inactive.",
                    details={
                        "field": "dimensions",
                        "line": line_label,
                        "dimension_id": str(dimension.id),
                        "dimension_code": dimension.code,
                        "reason": "inactive_dimension",
                    },
                )
            value = _require_value_for_dimension(
                self._session, dimension, value_id, line_label=line_label
            )
            pairs.append((dimension, value))
        return pairs

    def required_dimensions(self) -> builtins.list[Dimension]:
        """Every active dimension that posting must satisfy, ordered by code."""

        rows = (
            self._session.execute(
                select(Dimension)
                .where(
                    Dimension.is_active.is_(True),
                    Dimension.required_for != "NONE",
                )
                .order_by(Dimension.code)
            )
            .scalars()
            .all()
        )
        return list(rows)

    def required_dimensions_for(self, account_type: str) -> builtins.list[Dimension]:
        """The required dimensions applicable to one line's account type (DIM-03)."""

        return [
            dimension
            for dimension in self.required_dimensions()
            if dimension.required_for == "ALL"
            or (dimension.required_for == "PL_ONLY" and account_type in PL_ACCOUNT_TYPES)
        ]

    def check_applicable(
        self,
        pairs: Iterable[tuple[Dimension, DimensionValue]],
        *,
        account_type: str,
        line: int,
    ) -> None:
        """Reject explicit values outside their dimension's applicability (DIM-03).

        ``required_for`` is applicability scope: ``ALL`` and ``NONE`` may be
        captured on any account type, ``PL_ONLY`` only on P&L accounts. An
        explicit PL_ONLY value on a balance-sheet line is a 422 naming the
        line and dimension. (The reverse — a missing applicable dimension —
        never blocks posting; it is simply not captured.)
        """

        for dimension, _value in pairs:
            if dimension.required_for == "PL_ONLY" and account_type not in PL_ACCOUNT_TYPES:
                raise UnprocessableError(
                    f"Line {line}: dimension {dimension.code!r} applies only to "
                    "profit-and-loss accounts.",
                    details={
                        "field": "dimensions",
                        "line": line,
                        "dimension_id": str(dimension.id),
                        "dimension_code": dimension.code,
                        "reason": "dimension_not_applicable",
                    },
                )

    def filter_applicable_map(
        self, mapping: Mapping[Any, Any] | None, *, account_type: str
    ) -> dict[str, str]:
        """Copy ``mapping`` keeping only dimensions applicable to ``account_type``.

        System-generated journals copy a source line's map onto lines of
        several account types: a PL_ONLY entry is dropped for balance-sheet
        lines instead of tripping the explicit-capture rejection above.
        Unknown dimension ids pass through untouched so the journal
        validator stays the authority that rejects them.
        """

        if not mapping:
            return {}
        result: dict[str, str] = {}
        for dimension_id, value_id in mapping.items():
            if dimension_id is None or value_id is None:
                continue
            dimension: Dimension | None = None
            try:
                dimension = self._session.get(Dimension, uuid.UUID(str(dimension_id)))
            except ValueError:
                dimension = None
            if (
                dimension is not None
                and dimension.required_for == "PL_ONLY"
                and account_type not in PL_ACCOUNT_TYPES
            ):
                continue
            result[str(dimension_id)] = str(value_id)
        return result

    def apply_override(
        self,
        map_value: Any,
        *,
        dimension_id: uuid.UUID,
        value_id: uuid.UUID,
        reason: str,
        actor: str,
        permissions: Iterable[str],
        request_id: str | None = None,
    ) -> builtins.list[dict[str, str]]:
        """Replace one dimension's value on a document-line map (DIM-06).

        Requires the ``accounting:dimension:override`` scope and a
        non-empty reason. The returned canonical list map carries the
        override as the explicit line value, so later defaults never
        overwrite it (resolution tier LINE wins, DIM-04); the act itself
        is audited as ``finance.dimension_overridden``.
        """

        if OVERRIDE_PERMISSION not in set(permissions):
            raise PermissionDeniedError(
                "You do not have permission to perform this action.",
                details={"required_scope": OVERRIDE_PERMISSION},
            )
        clean_reason = reason.strip() if reason else ""
        if not clean_reason:
            raise UnprocessableError("An override reason is required.", details={"field": "reason"})
        dimension = self._session.get(Dimension, dimension_id)
        if dimension is None:
            raise NotFoundError("Dimension not found.")
        if not dimension.is_active:
            raise UnprocessableError(
                f"Dimension {dimension.code!r} is inactive.",
                details={
                    "field": "dimension_id",
                    "dimension_id": str(dimension.id),
                    "dimension_code": dimension.code,
                    "reason": "inactive_dimension",
                },
            )
        value = _require_value_for_dimension(self._session, dimension, value_id)
        prior = self._normalise_entries(map_value, line_label="override")
        merged: dict[uuid.UUID, uuid.UUID] = {dim_id: val_id for dim_id, val_id in prior}
        merged[dimension.id] = value.id
        self._audit.record(
            actor=actor,
            action="finance.dimension_overridden",
            entity_type="dimension",
            entity_id=str(dimension.id),
            after={
                "dimension_id": str(dimension.id),
                "dimension_code": dimension.code,
                "value_id": str(value.id),
                "value_code": value.code,
                "reason": clean_reason,
            },
            reason=clean_reason,
            request_id=request_id,
        )
        self._session.flush()
        return [
            {"dimension_id": str(dim_id), "value_id": str(val_id)}
            for dim_id, val_id in sorted(merged.items(), key=lambda item: str(item[0]))
        ]

    @staticmethod
    def _normalise_entries(
        map_value: Any, *, line_label: str
    ) -> builtins.list[tuple[uuid.UUID, uuid.UUID]]:
        """Parse any accepted map form into (dimension_id, value_id) pairs.

        Null values read as "not set on this line" and are skipped.
        Duplicate dimensions are rejected here (DIM-02).
        """

        raw_pairs: builtins.list[tuple[Any, Any]] = []
        if map_value is None:
            return []
        if isinstance(map_value, Mapping):
            raw_pairs = [(key, value) for key, value in map_value.items()]
        elif isinstance(map_value, (list, tuple)):
            for entry in map_value:
                if isinstance(entry, Mapping):
                    raw_pairs.append((entry.get("dimension_id"), entry.get("value_id")))
                elif isinstance(entry, (list, tuple)) and len(entry) == 2:
                    raw_pairs.append((entry[0], entry[1]))
                else:
                    raw_pairs.append(
                        (getattr(entry, "dimension_id", None), getattr(entry, "value_id", None))
                    )
        else:
            raise UnprocessableError(
                f"{line_label}: dimensions must be a list or mapping.",
                details={"field": "dimensions", "line": line_label},
            )
        parsed: builtins.list[tuple[uuid.UUID, uuid.UUID]] = []
        seen: set[uuid.UUID] = set()
        for raw_dimension, raw_value in raw_pairs:
            if raw_dimension is None or raw_value is None:
                continue
            dimension_id = _parse_uuid(raw_dimension, line_label=line_label, field="dimension_id")
            value_id = _parse_uuid(raw_value, line_label=line_label, field="value_id")
            if dimension_id in seen:
                raise UnprocessableError(
                    f"{line_label}: dimension {dimension_id} appears more than once; "
                    "a line carries at most one value per dimension.",
                    details={
                        "field": "dimensions",
                        "line": line_label,
                        "dimension_id": str(dimension_id),
                        "reason": "duplicate_dimension",
                    },
                )
            seen.add(dimension_id)
            parsed.append((dimension_id, value_id))
        return parsed


# ---------------------------------------------------------------------------
# Reporting (DIM-07)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class AccountDimensionTotal:
    """Debit/credit sums for one (account, dimension value) bucket (DIM-07)."""

    account_id: uuid.UUID
    dimension_value_id: uuid.UUID | None
    debit: Decimal
    credit: Decimal


class DimensionReportingService:
    """Dimensioned totals over posted journal lines, reconciling to the whole."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def totals_by_dimension(
        self,
        dimension_id: uuid.UUID,
        *,
        account_ids: Iterable[uuid.UUID] | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
    ) -> builtins.list[dict[str, Any]]:
        """Debit/credit per value of one dimension, plus the UNASSIGNED bucket.

        Rows are ``{value_id, value_code, debit, credit}``; the unassigned
        row (lines with no value for this dimension) carries null ids and
        is appended last, only when such lines exist. Summing every bucket
        reconciles to the undimensioned total over the same filters
        (DIM-07).
        """

        dimension = self._session.get(Dimension, dimension_id)
        if dimension is None:
            raise NotFoundError("Dimension not found.")
        account_filter = list(account_ids) if account_ids is not None else None
        line_filters: builtins.list[Any] = [
            JournalEntry.status.in_(("POSTED", "REVERSED")),
        ]
        if account_filter is not None:
            line_filters.append(JournalLine.account_id.in_(account_filter))
        if date_from is not None:
            line_filters.append(JournalEntry.accounting_date >= date_from)
        if date_to is not None:
            line_filters.append(JournalEntry.accounting_date <= date_to)
        assigned = self._session.execute(
            select(
                JournalLineDimension.value_id,
                JournalLineDimension.value_code,
                func.coalesce(func.sum(JournalLine.debit), 0),
                func.coalesce(func.sum(JournalLine.credit), 0),
            )
            .join(JournalLine, JournalLineDimension.journal_line_id == JournalLine.id)
            .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
            .where(JournalLineDimension.dimension_id == dimension_id, *line_filters)
            .group_by(JournalLineDimension.value_id, JournalLineDimension.value_code)
            .order_by(JournalLineDimension.value_code)
        ).all()
        rows: builtins.list[dict[str, Any]] = [
            {
                "value_id": value_id,
                "value_code": value_code,
                "debit": Decimal(str(debit)),
                "credit": Decimal(str(credit)),
            }
            for value_id, value_code, debit, credit in assigned
        ]
        unassigned_exists = (
            select(JournalLineDimension.id)
            .where(
                JournalLineDimension.journal_line_id == JournalLine.id,
                JournalLineDimension.dimension_id == dimension_id,
            )
            .exists()
        )
        unassigned_count, unassigned_debit, unassigned_credit = self._session.execute(
            select(
                func.count(JournalLine.id),
                func.coalesce(func.sum(JournalLine.debit), 0),
                func.coalesce(func.sum(JournalLine.credit), 0),
            )
            .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
            .where(~unassigned_exists, *line_filters)
        ).one()
        if int(unassigned_count) > 0:
            rows.append(
                {
                    "value_id": None,
                    "value_code": None,
                    "debit": Decimal(str(unassigned_debit)),
                    "credit": Decimal(str(unassigned_credit)),
                }
            )
        return rows

    def account_dimension_matrix(
        self,
        *,
        dimension_id: uuid.UUID | None = None,
        dimension_value_id: uuid.UUID | None = None,
        account_ids: Iterable[uuid.UUID] | None = None,
        from_date: date | None = None,
        to_date: date | None = None,
        as_at: date | None = None,
        include_closing: bool = False,
    ) -> builtins.list[AccountDimensionTotal]:
        """Per-(account, dimension value) debit/credit sums over posted lines.

        Modes (DIM-07):

        - **Group** (``dimension_id`` set, no value): every ``(account_id,
          value_id)`` group including a ``None`` bucket for lines lacking
          that dimension, via one outer-join query grouped by IDs.
        - **Filter** (``dimension_value_id`` set): only lines carrying that
          exact value; the dimension is implied by the value and validated.
        - **No dimension** (neither set): plain per-account sums with
          ``dimension_value_id=None``.

        Only ``POSTED``/``REVERSED`` journals count (reversal pairs net);
        closing entries are excluded unless ``include_closing``. Date bounds
        apply to ``accounting_date`` (``<= as_at`` and/or within
        ``[from_date, to_date]``). Grouping is by value **ID**, never code,
        so a renamed value cannot split a bucket; display codes are resolved
        caller-side by ID.
        """
        if from_date is not None and to_date is not None and from_date > to_date:
            raise UnprocessableError(
                "from_date must be on or before to_date.", details={"field": "from_date"}
            )
        effective_dimension_id = dimension_id
        if dimension_value_id is not None:
            value = self._session.get(DimensionValue, dimension_value_id)
            if value is None:
                raise UnprocessableError(
                    "dimension_value_id does not exist.",
                    details={"field": "dimension_value_id"},
                )
            effective_dimension_id = value.dimension_id
            if dimension_id is not None and dimension_id != effective_dimension_id:
                raise UnprocessableError(
                    "dimension_value_id does not belong to dimension_id.",
                    details={"field": "dimension_value_id"},
                )
        elif dimension_id is not None and self._session.get(Dimension, dimension_id) is None:
            raise UnprocessableError(
                "dimension_id does not exist.", details={"field": "dimension_id"}
            )
        account_filter = list(account_ids) if account_ids is not None else None
        if account_filter is not None and not account_filter:
            return []
        filters: builtins.list[Any] = [JournalEntry.status.in_(("POSTED", "REVERSED"))]
        if not include_closing:
            filters.append(JournalEntry.is_closing.is_(False))
        if account_filter is not None:
            filters.append(JournalLine.account_id.in_(account_filter))
        if from_date is not None:
            filters.append(JournalEntry.accounting_date >= from_date)
        if to_date is not None:
            filters.append(JournalEntry.accounting_date <= to_date)
        if as_at is not None:
            filters.append(JournalEntry.accounting_date <= as_at)
        debit_sum = func.coalesce(func.sum(JournalLine.debit), Decimal("0"))
        credit_sum = func.coalesce(func.sum(JournalLine.credit), Decimal("0"))
        if dimension_value_id is not None:
            rows = self._session.execute(
                select(JournalLine.account_id, JournalLineDimension.value_id, debit_sum, credit_sum)
                .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
                .join(
                    JournalLineDimension,
                    and_(
                        JournalLineDimension.journal_line_id == JournalLine.id,
                        JournalLineDimension.value_id == dimension_value_id,
                    ),
                )
                .where(*filters)
                .group_by(JournalLine.account_id, JournalLineDimension.value_id)
            ).all()
        elif effective_dimension_id is not None:
            rows = self._session.execute(
                select(JournalLine.account_id, JournalLineDimension.value_id, debit_sum, credit_sum)
                .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
                .outerjoin(
                    JournalLineDimension,
                    and_(
                        JournalLineDimension.journal_line_id == JournalLine.id,
                        JournalLineDimension.dimension_id == effective_dimension_id,
                    ),
                )
                .where(*filters)
                .group_by(JournalLine.account_id, JournalLineDimension.value_id)
            ).all()
        else:
            plain_rows = self._session.execute(
                select(JournalLine.account_id, debit_sum, credit_sum)
                .join(JournalEntry, JournalLine.journal_entry_id == JournalEntry.id)
                .where(*filters)
                .group_by(JournalLine.account_id)
            ).all()
            return [
                AccountDimensionTotal(
                    account_id=account_id,
                    dimension_value_id=None,
                    debit=Decimal(str(debit)),
                    credit=Decimal(str(credit)),
                )
                for account_id, debit, credit in plain_rows
            ]
        return [
            AccountDimensionTotal(
                account_id=account_id,
                dimension_value_id=value_id,
                debit=Decimal(str(debit)),
                credit=Decimal(str(credit)),
            )
            for account_id, value_id, debit, credit in rows
        ]


__all__ = [
    "OVERRIDE_PERMISSION",
    "UNSET",
    "AccountDimensionTotal",
    "DimensionRegistry",
    "DimensionReportingService",
    "DimensionResolution",
    "DimensionResolutionContext",
    "DimensionResolutionService",
    "DimensionValidationService",
]
