"""Fulfilment method settings service (feature 47 slice 1).

Routes call this service; it audits every write and is the only path for
creating or changing a method. ``resolve_for_order`` and
``require_assignable`` are shared by the sales order and customer write paths
so the required-field and deactivation rules live in one place (FFM-10,
FFM-13).
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_filter_terms, parse_sort
from app.domains.sales.fulfilment_methods.models import (
    ALLOCATION_MODES,
    INVOICE_TIMINGS,
    NON_STOCK_INVOICING_MODES,
    STANDARD_FULFILMENT_METHOD_ID,
    DespatchMethod,
    FulfilmentMethod,
)
from app.domains.warehouse.models import Warehouse


class _Unset:
    """Sentinel distinguishing an omitted PATCH field from an explicit null."""

    def __repr__(self) -> str:
        return "UNSET"


UNSET = _Unset()

_FILTER_FIELDS = frozenset({"code", "name", "is_active"})
_SORT_COLUMNS: dict[str, Any] = {
    "code": FulfilmentMethod.code,
    "name": FulfilmentMethod.name,
    "created_at": FulfilmentMethod.created_at,
}


def _normalise_code(value: str, *, field: str, max_length: int = 30) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(code) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return code


def _text(value: str, *, field: str, max_length: int) -> str:
    text = value.strip()
    if not text:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return text


def _check_code_immutable(current: str, provided: str | None, *, label: str) -> None:
    if provided is None:
        return
    normalised = _normalise_code(provided, field="code")
    if normalised != current:
        raise UnprocessableError(
            f"{label} code is immutable and cannot be changed.", details={"field": "code"}
        )


def _flush(session: Session, message: str, *, field: str = "code") -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": field}) from exc


def _validate_choice(value: str, allowed: tuple[str, ...], *, field: str) -> str:
    if value not in allowed:
        raise UnprocessableError(
            f"{field} must be one of: {', '.join(allowed)}.", details={"field": field}
        )
    return value


class FulfilmentMethodService:
    """Fulfilment method settings: list, create, edit, deactivate and delete."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    # -- reads ----------------------------------------------------------------

    def get(self, method_id: uuid.UUID) -> FulfilmentMethod:
        method = self._session.get(FulfilmentMethod, method_id)
        if method is None:
            raise NotFoundError("Fulfilment method not found.")
        return method

    def get_by_code(self, code: str) -> FulfilmentMethod | None:
        return self._session.execute(
            select(FulfilmentMethod).where(FulfilmentMethod.code == code.strip().upper())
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
    ) -> tuple[list[FulfilmentMethod], int]:
        filters: list[Any] = []
        if search and search.strip():
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(FulfilmentMethod.code.ilike(pattern), FulfilmentMethod.name.ilike(pattern))
            )
        if is_active is not None:
            filters.append(FulfilmentMethod.is_active.is_(is_active))
        for field, value in parse_filter_terms(filter, _FILTER_FIELDS):
            if field == "code":
                filters.append(FulfilmentMethod.code == _normalise_code(value, field="code"))
            elif field == "name":
                filters.append(FulfilmentMethod.name == value.strip())
            elif field == "is_active":
                cleaned = value.strip().lower()
                if cleaned not in {"true", "false"}:
                    raise UnprocessableError(
                        "is_active must be true or false.", details={"field": "is_active"}
                    )
                filters.append(FulfilmentMethod.is_active.is_(cleaned == "true"))
        total = self._session.execute(
            select(func.count()).select_from(FulfilmentMethod).where(*filters)
        ).scalar_one()
        ordering = parse_sort(
            sort, _SORT_COLUMNS, default=[FulfilmentMethod.code.asc(), FulfilmentMethod.id]
        )
        methods = (
            self._session.execute(
                select(FulfilmentMethod)
                .where(*filters)
                .order_by(*ordering, FulfilmentMethod.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(methods), int(total)

    # -- shared assignment rules ------------------------------------------------

    def require_assignable(
        self, method_id: uuid.UUID, *, field: str = "fulfilment_method_id"
    ) -> FulfilmentMethod:
        """Return an active method or refuse a missing or deactivated one (FFM-10)."""

        method = self._session.get(FulfilmentMethod, method_id)
        if method is None:
            raise UnprocessableError("Fulfilment method does not exist.", details={"field": field})
        if not method.is_active:
            raise UnprocessableError(
                f"Fulfilment method {method.code!r} is inactive and cannot be assigned.",
                details={"field": field, "reason": "inactive_fulfilment_method"},
            )
        return method

    def company_default(self) -> FulfilmentMethod:
        """Return the company default method, falling back to Standard (FFM-01)."""

        from app.domains.finance.ledger.models import CompanyAccountingSetting

        row = self._session.get(CompanyAccountingSetting, 1)
        default_id = row.default_fulfilment_method_id if row is not None else None
        method = (
            self._session.get(FulfilmentMethod, default_id)
            if default_id is not None
            else self._session.get(FulfilmentMethod, STANDARD_FULFILMENT_METHOD_ID)
        )
        if method is None:
            method = self.get_by_code("STANDARD")
        if method is None:
            raise UnprocessableError(
                "The company default fulfilment method is not configured.",
                details={"field": "fulfilment_method_id", "reason": "no_default_method"},
            )
        return method

    def resolve_for_order(
        self,
        requested_method_id: uuid.UUID | None,
        *,
        customer_method_id: uuid.UUID | None,
    ) -> FulfilmentMethod:
        """Resolve the method a new order inherits or was explicitly given (FFM-01)."""

        if requested_method_id is not None:
            return self.require_assignable(requested_method_id)
        if customer_method_id is not None:
            customer_method = self._session.get(FulfilmentMethod, customer_method_id)
            if customer_method is not None and customer_method.is_active:
                return customer_method
        default = self.company_default()
        if not default.is_active:
            raise UnprocessableError(
                "The company default fulfilment method is inactive.",
                details={"field": "fulfilment_method_id", "reason": "inactive_default_method"},
            )
        return default

    def is_in_use(self, method_id: uuid.UUID) -> bool:
        """Whether any customer, order or the company default references the method."""

        from app.domains.finance.ledger.models import CompanyAccountingSetting
        from app.domains.partners.models import Customer
        from app.domains.sales.orders.models import SalesOrder

        customers = self._session.execute(
            select(func.count())
            .select_from(Customer)
            .where(Customer.fulfilment_method_id == method_id)
        ).scalar_one()
        orders = self._session.execute(
            select(func.count())
            .select_from(SalesOrder)
            .where(SalesOrder.fulfilment_method_id == method_id)
        ).scalar_one()
        default_rows = self._session.execute(
            select(func.count())
            .select_from(CompanyAccountingSetting)
            .where(CompanyAccountingSetting.default_fulfilment_method_id == method_id)
        ).scalar_one()
        return bool(customers or orders or default_rows)

    # -- writes ------------------------------------------------------------------

    def create(
        self,
        *,
        actor: str,
        code: str,
        name: str,
        allocation_mode: str = "AUTOMATIC",
        ship_complete: bool = False,
        non_stock_invoicing: str = "WITH_GOODS",
        invoice_timing: str = "ON_DESPATCH",
        despatch_method_id: uuid.UUID | None = None,
        default_warehouse_id: uuid.UUID | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> FulfilmentMethod:
        normalised = _normalise_code(code, field="code")
        clean_name = _text(name, field="name", max_length=200)
        _validate_choice(allocation_mode, ALLOCATION_MODES, field="allocation_mode")
        _validate_choice(
            non_stock_invoicing, NON_STOCK_INVOICING_MODES, field="non_stock_invoicing"
        )
        _validate_choice(invoice_timing, INVOICE_TIMINGS, field="invoice_timing")
        self._require_despatch_method(despatch_method_id)
        self._require_warehouse(default_warehouse_id)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Fulfilment method code {normalised!r} already exists.", details={"field": "code"}
            )
        method = FulfilmentMethod(
            code=normalised,
            name=clean_name,
            allocation_mode=allocation_mode,
            ship_complete=ship_complete,
            non_stock_invoicing=non_stock_invoicing,
            invoice_timing=invoice_timing,
            despatch_method_id=despatch_method_id,
            default_warehouse_id=default_warehouse_id,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(method)
        _flush(self._session, "Fulfilment method code already exists.")
        self._audit.record(
            actor=actor,
            action="sales.fulfilment_method_created",
            entity_type="fulfilment_method",
            entity_id=str(method.id),
            after=self._snapshot(method),
            request_id=request_id,
        )
        self._session.flush()
        return method

    def update(
        self,
        *,
        actor: str,
        method_id: uuid.UUID,
        code: str | None = None,
        name: str | None = None,
        allocation_mode: str | None = None,
        ship_complete: bool | None = None,
        non_stock_invoicing: str | None = None,
        invoice_timing: str | None = None,
        despatch_method_id: uuid.UUID | _Unset | None = UNSET,
        default_warehouse_id: uuid.UUID | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> FulfilmentMethod:
        method = self.get(method_id)
        before = self._snapshot(method)
        _check_code_immutable(method.code, code, label="Fulfilment method")
        if name is not None:
            method.name = _text(name, field="name", max_length=200)
        if allocation_mode is not None:
            method.allocation_mode = _validate_choice(
                allocation_mode, ALLOCATION_MODES, field="allocation_mode"
            )
        if ship_complete is not None:
            method.ship_complete = ship_complete
        if non_stock_invoicing is not None:
            method.non_stock_invoicing = _validate_choice(
                non_stock_invoicing, NON_STOCK_INVOICING_MODES, field="non_stock_invoicing"
            )
        if invoice_timing is not None:
            method.invoice_timing = _validate_choice(
                invoice_timing, INVOICE_TIMINGS, field="invoice_timing"
            )
        if not isinstance(despatch_method_id, _Unset):
            self._require_despatch_method(despatch_method_id)
            method.despatch_method_id = despatch_method_id
        if not isinstance(default_warehouse_id, _Unset):
            self._require_warehouse(default_warehouse_id)
            method.default_warehouse_id = default_warehouse_id
        if is_active is not None:
            if not is_active and self._is_company_default(method_id):
                raise ConflictError(
                    "Set another company default fulfilment method before deactivating this one.",
                    details={"field": "is_active", "reason": "company_default_method"},
                )
            method.is_active = is_active
        method.version += 1
        method.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.fulfilment_method_updated",
            entity_type="fulfilment_method",
            entity_id=str(method.id),
            before=before,
            after=self._snapshot(method),
            request_id=request_id,
        )
        self._session.flush()
        return method

    def deactivate(
        self, *, actor: str, method_id: uuid.UUID, request_id: str | None = None
    ) -> FulfilmentMethod:
        method = self.get(method_id)
        if self._is_company_default(method_id):
            raise ConflictError(
                "Set another company default fulfilment method before deactivating this one.",
                details={"field": "is_active", "reason": "company_default_method"},
            )
        before = self._snapshot(method)
        method.is_active = False
        method.version += 1
        method.updated_by = actor
        self._audit.record(
            actor=actor,
            action="sales.fulfilment_method_deactivated",
            entity_type="fulfilment_method",
            entity_id=str(method.id),
            before=before,
            after=self._snapshot(method),
            request_id=request_id,
        )
        self._session.flush()
        return method

    def delete(self, *, actor: str, method_id: uuid.UUID, request_id: str | None = None) -> None:
        """Delete an unused method; a method in use is refused (FFM-10)."""

        method = self.get(method_id)
        if self.is_in_use(method_id):
            raise ConflictError(
                "Fulfilment method is in use by customers, orders or the company default; "
                "deactivate it instead.",
                details={"reason": "fulfilment_method_in_use"},
            )
        before = self._snapshot(method)
        self._session.delete(method)
        self._audit.record(
            actor=actor,
            action="sales.fulfilment_method_deleted",
            entity_type="fulfilment_method",
            entity_id=str(method_id),
            before=before,
            request_id=request_id,
        )
        self._session.flush()

    # -- helpers -------------------------------------------------------------------

    def _is_company_default(self, method_id: uuid.UUID) -> bool:
        from app.domains.finance.ledger.models import CompanyAccountingSetting

        row = self._session.get(CompanyAccountingSetting, 1)
        return row is not None and row.default_fulfilment_method_id == method_id

    def _require_despatch_method(self, despatch_method_id: uuid.UUID | None) -> None:
        if despatch_method_id is None:
            return
        if self._session.get(DespatchMethod, despatch_method_id) is None:
            raise UnprocessableError(
                "Despatch method does not exist.", details={"field": "despatch_method_id"}
            )

    def _require_warehouse(self, warehouse_id: uuid.UUID | None) -> None:
        if warehouse_id is None:
            return
        if self._session.get(Warehouse, warehouse_id) is None:
            raise UnprocessableError(
                "Warehouse does not exist.", details={"field": "default_warehouse_id"}
            )

    @staticmethod
    def _snapshot(method: FulfilmentMethod) -> dict[str, object]:
        return {
            "code": method.code,
            "name": method.name,
            "allocation_mode": method.allocation_mode,
            "ship_complete": method.ship_complete,
            "non_stock_invoicing": method.non_stock_invoicing,
            "invoice_timing": method.invoice_timing,
            "despatch_method_id": method.despatch_method_id,
            "default_warehouse_id": method.default_warehouse_id,
            "is_active": method.is_active,
            "version": method.version,
        }


__all__ = ["UNSET", "FulfilmentMethodService"]
