"""Charge definition master-data service (X-28, ADR-0014).

Routes call this service; nothing else writes ``charge_definition``. It owns
code uniqueness/immutability, side/basis/``applies_per`` and account-role
validation (422), VAT-code existence/activity/direction checks, effective
date validation, deactivation (never deletion) and the audit record. The
effective account for a definition resolves through feature 06A with the
``charge_definition`` dimension and the definition's account role, returning
an ``UNRESOLVED`` result instead of raising so the panel can show NOT SET.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.charges.models import (
    CHARGE_ACCOUNT_ROLES_BY_SIDE,
    CHARGE_APPLIES_PER,
    CHARGE_BASES,
    CHARGE_SIDES,
    CHARGE_TRANSACTION_TYPE_BY_SIDE,
    ChargeDefinition,
)
from app.domains.finance.ledger.determination import (
    UNSET,
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
    _Unset,
)
from app.domains.finance.ledger.models import VatCode
from app.domains.platform.audit import AuditService
from app.domains.platform.listing import parse_bool, parse_filter_terms, parse_sort, parse_uuid
from app.domains.platform.money import MoneyError, to_money

_SORT_COLUMNS: dict[str, Any] = {
    "code": ChargeDefinition.code,
    "side": ChargeDefinition.side,
    "basis": ChargeDefinition.basis,
    "applies_per": ChargeDefinition.applies_per,
    "rate": ChargeDefinition.rate,
    "account_role": ChargeDefinition.account_role,
    "created_at": ChargeDefinition.created_at,
}
_FILTER_FIELDS = frozenset(
    {"code", "side", "basis", "applies_per", "account_role", "is_active", "vat_code_id"}
)


def _normalise_code(value: str, *, field: str = "code", max_length: int = 30) -> str:
    code = value.strip().upper()
    if not code:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    if len(code) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return code


def _check_code_immutable(current: str, provided: str | None) -> None:
    """Reject a code change on PATCH; codes never change once issued (X-20)."""

    if provided is None:
        return
    if _normalise_code(provided) != current:
        raise UnprocessableError(
            "Charge definition code is immutable and cannot be changed.",
            details={"field": "code"},
        )


def _upper(value: str, *, field: str) -> str:
    cleaned = value.strip().upper()
    if not cleaned:
        raise UnprocessableError(f"{field} must not be blank.", details={"field": field})
    return cleaned


def validate_side(value: str) -> str:
    side = _upper(value, field="side")
    if side not in CHARGE_SIDES:
        raise UnprocessableError("side is not a recognised charge side.", details={"field": "side"})
    return side


def validate_basis(value: str) -> str:
    basis = _upper(value, field="basis")
    if basis not in CHARGE_BASES:
        raise UnprocessableError(
            "basis is not a recognised charge basis.", details={"field": "basis"}
        )
    return basis


def validate_applies_per(value: str) -> str:
    applies_per = _upper(value, field="applies_per")
    if applies_per not in CHARGE_APPLIES_PER:
        raise UnprocessableError(
            "applies_per is not a recognised charge application.",
            details={"field": "applies_per"},
        )
    return applies_per


def validate_charge_combination(side: str, applies_per: str, account_role: str) -> None:
    """Reject a side that does not allow the fulfilment value or account role."""

    allowed_applies = ("ORDER", "SHIPMENT") if side == "SALES" else ("ORDER", "RECEIPT")
    if applies_per not in allowed_applies:
        raise UnprocessableError(
            f"A {side} charge cannot apply per {applies_per}; use one of "
            f"{', '.join(allowed_applies)}.",
            details={"field": "applies_per", "side": side},
        )
    allowed_roles = CHARGE_ACCOUNT_ROLES_BY_SIDE[side]
    if account_role not in allowed_roles:
        raise UnprocessableError(
            f"Account role {account_role} is not allowed for a {side} charge; "
            f"use one of {', '.join(allowed_roles)}.",
            details={"field": "account_role", "side": side},
        )


def validate_vat_code_for_side(vat_code: VatCode, side: str) -> None:
    """Reuse the determination direction rule: SALES/PURCHASE/BOTH only."""

    if vat_code.applies_to not in {side, "BOTH"}:
        raise UnprocessableError(
            f"VAT code {vat_code.code!r} applies to {vat_code.applies_to} "
            f"and cannot be used for a {side} charge.",
            details={
                "field": "vat_code_id",
                "applies_to": vat_code.applies_to,
                "side": side,
            },
        )


def require_vat_code(session: Session, vat_code_id: uuid.UUID | None, side: str) -> VatCode | None:
    """Load and validate a definition VAT code (exists, active, direction)."""

    if vat_code_id is None:
        return None
    vat_code = session.get(VatCode, vat_code_id)
    if vat_code is None:
        raise UnprocessableError("VAT code does not exist.", details={"field": "vat_code_id"})
    if not vat_code.is_active:
        raise UnprocessableError(
            f"VAT code {vat_code.code!r} is inactive and cannot be used.",
            details={"field": "vat_code_id"},
        )
    validate_vat_code_for_side(vat_code, side)
    return vat_code


def _rate(value: Decimal | int | str) -> Decimal:
    try:
        rate = to_money(value)
    except MoneyError as exc:
        raise UnprocessableError(f"rate: {exc}", details={"field": "rate"}) from exc
    if rate < 0:
        raise UnprocessableError("rate must not be negative.", details={"field": "rate"})
    return rate


def _optional_text(value: str | None, *, field: str, max_length: int) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    if len(text) > max_length:
        raise UnprocessableError(
            f"{field} must be at most {max_length} characters.", details={"field": field}
        )
    return text


def _validate_validity(valid_from: date | None, valid_to: date | None) -> None:
    if valid_from is not None and valid_to is not None and valid_to < valid_from:
        raise UnprocessableError(
            "valid_to must not be before valid_from.", details={"field": "valid_to"}
        )


def _flush(session: Session, message: str) -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(message, details={"field": "code"}) from exc


class ChargeDefinitionService:
    """Charge definitions: CRUD, deactivation and the effective account."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def get(self, definition_id: uuid.UUID) -> ChargeDefinition:
        definition = self._session.get(ChargeDefinition, definition_id)
        if definition is None:
            raise NotFoundError("Charge definition not found.")
        return definition

    def get_by_code(self, code: str) -> ChargeDefinition | None:
        return self._session.execute(
            select(ChargeDefinition).where(ChargeDefinition.code == code.strip().upper())
        ).scalar_one_or_none()

    def list(
        self,
        *,
        offset: int,
        limit: int,
        search: str | None = None,
        is_active: bool | None = None,
        side: str | None = None,
        basis: str | None = None,
        applies_per: str | None = None,
        account_role: str | None = None,
        sort: str | None = None,
        filter: str | None = None,
    ) -> tuple[list[ChargeDefinition], int]:
        filters: list[Any] = []
        if search:
            pattern = f"%{search.strip()}%"
            filters.append(
                or_(
                    ChargeDefinition.code.ilike(pattern),
                    ChargeDefinition.description.ilike(pattern),
                )
            )
        if is_active is not None:
            filters.append(ChargeDefinition.is_active.is_(is_active))
        if side:
            filters.append(ChargeDefinition.side == validate_side(side))
        if basis:
            filters.append(ChargeDefinition.basis == validate_basis(basis))
        if applies_per:
            filters.append(ChargeDefinition.applies_per == validate_applies_per(applies_per))
        if account_role:
            filters.append(
                ChargeDefinition.account_role == _upper(account_role, field="account_role")
            )
        for field, value in parse_filter_terms(filter, _FILTER_FIELDS):
            if field == "code":
                filters.append(ChargeDefinition.code == _normalise_code(value))
            elif field == "side":
                filters.append(ChargeDefinition.side == validate_side(value))
            elif field == "basis":
                filters.append(ChargeDefinition.basis == validate_basis(value))
            elif field == "applies_per":
                filters.append(ChargeDefinition.applies_per == validate_applies_per(value))
            elif field == "account_role":
                filters.append(ChargeDefinition.account_role == _upper(value, field="account_role"))
            elif field == "is_active":
                filters.append(ChargeDefinition.is_active.is_(parse_bool(value, field="is_active")))
            elif field == "vat_code_id":
                filters.append(
                    ChargeDefinition.vat_code_id == parse_uuid(value, field="vat_code_id")
                )
        total = self._session.execute(
            select(func.count()).select_from(ChargeDefinition).where(*filters)
        ).scalar_one()
        ordering = parse_sort(sort, _SORT_COLUMNS, default=[ChargeDefinition.code.asc()])
        definitions = (
            self._session.execute(
                select(ChargeDefinition)
                .where(*filters)
                .order_by(*ordering, ChargeDefinition.id)
                .offset(offset)
                .limit(limit)
            )
            .scalars()
            .all()
        )
        return list(definitions), int(total)

    def create(
        self,
        *,
        actor: str,
        code: str,
        side: str,
        basis: str,
        applies_per: str,
        rate: Decimal | int | str,
        account_role: str,
        description: str | None = None,
        vat_code_id: uuid.UUID | None = None,
        valid_from: date | None = None,
        valid_to: date | None = None,
        is_active: bool = True,
        request_id: str | None = None,
    ) -> ChargeDefinition:
        normalised = _normalise_code(code)
        clean_side = validate_side(side)
        clean_basis = validate_basis(basis)
        clean_applies = validate_applies_per(applies_per)
        clean_role = _upper(account_role, field="account_role")
        validate_charge_combination(clean_side, clean_applies, clean_role)
        clean_rate = _rate(rate)
        require_vat_code(self._session, vat_code_id, clean_side)
        _validate_validity(valid_from, valid_to)
        if self.get_by_code(normalised) is not None:
            raise ConflictError(
                f"Charge definition code {normalised!r} already exists.",
                details={"field": "code"},
            )
        definition = ChargeDefinition(
            code=normalised,
            description=_optional_text(description, field="description", max_length=500),
            side=clean_side,
            basis=clean_basis,
            applies_per=clean_applies,
            rate=clean_rate,
            vat_code_id=vat_code_id,
            account_role=clean_role,
            valid_from=valid_from,
            valid_to=valid_to,
            is_active=is_active,
            created_by=actor,
            updated_by=actor,
        )
        self._session.add(definition)
        _flush(self._session, "Charge definition code already exists.")
        self._audit.record(
            actor=actor,
            action="charges.charge_definition_created",
            entity_type="charge_definition",
            entity_id=str(definition.id),
            after=self._snapshot(definition),
            request_id=request_id,
        )
        self._session.flush()
        return definition

    def update(
        self,
        *,
        actor: str,
        definition_id: uuid.UUID,
        code: str | None = None,
        description: str | _Unset | None = UNSET,
        side: str | None = None,
        basis: str | None = None,
        applies_per: str | None = None,
        rate: Decimal | int | str | None = None,
        vat_code_id: uuid.UUID | _Unset | None = UNSET,
        account_role: str | None = None,
        valid_from: date | _Unset | None = UNSET,
        valid_to: date | _Unset | None = UNSET,
        is_active: bool | None = None,
        request_id: str | None = None,
    ) -> ChargeDefinition:
        definition = self.get(definition_id)
        before = self._snapshot(definition)
        _check_code_immutable(definition.code, code)
        clean_side = validate_side(side) if side is not None else definition.side
        clean_basis = validate_basis(basis) if basis is not None else definition.basis
        clean_applies = (
            validate_applies_per(applies_per) if applies_per is not None else definition.applies_per
        )
        clean_role = (
            _upper(account_role, field="account_role")
            if account_role is not None
            else definition.account_role
        )
        validate_charge_combination(clean_side, clean_applies, clean_role)
        clean_rate = _rate(rate) if rate is not None else definition.rate
        clean_description = (
            definition.description
            if isinstance(description, _Unset)
            else _optional_text(description, field="description", max_length=500)
        )
        clean_vat_id: uuid.UUID | None = (
            definition.vat_code_id if isinstance(vat_code_id, _Unset) else vat_code_id
        )
        require_vat_code(self._session, clean_vat_id, clean_side)
        clean_from: date | None = (
            definition.valid_from if isinstance(valid_from, _Unset) else valid_from
        )
        clean_to: date | None = definition.valid_to if isinstance(valid_to, _Unset) else valid_to
        _validate_validity(clean_from, clean_to)
        clean_active = definition.is_active if is_active is None else is_active

        definition.description = clean_description
        definition.side = clean_side
        definition.basis = clean_basis
        definition.applies_per = clean_applies
        definition.rate = clean_rate
        definition.vat_code_id = clean_vat_id
        definition.account_role = clean_role
        definition.valid_from = clean_from
        definition.valid_to = clean_to
        definition.is_active = clean_active
        definition.version += 1
        definition.updated_by = actor
        self._audit.record(
            actor=actor,
            action="charges.charge_definition_updated",
            entity_type="charge_definition",
            entity_id=str(definition.id),
            before=before,
            after=self._snapshot(definition),
            request_id=request_id,
        )
        self._session.flush()
        return definition

    def deactivate(
        self, *, actor: str, definition_id: uuid.UUID, request_id: str | None = None
    ) -> ChargeDefinition:
        definition = self.get(definition_id)
        before = self._snapshot(definition)
        definition.is_active = False
        definition.version += 1
        definition.updated_by = actor
        self._audit.record(
            actor=actor,
            action="charges.charge_definition_deactivated",
            entity_type="charge_definition",
            entity_id=str(definition.id),
            before=before,
            after=self._snapshot(definition),
            request_id=request_id,
        )
        self._session.flush()
        return definition

    def effective_account(
        self, definition: ChargeDefinition, on_date: date | None = None
    ) -> ResolvedAccount:
        """Resolve the panel account (GLD-03 shape, UNRESOLVED when unset).

        The transaction type is the side's invoice type so invoice-type
        charge rules and GENERIC defaults both participate; the
        ``charge_definition`` dimension (weight 90) is the most specific.
        """

        return AccountDeterminationService(self._session).effective_for(
            ResolutionContext(
                transaction_type=CHARGE_TRANSACTION_TYPE_BY_SIDE[definition.side],
                role=definition.account_role,
                charge_definition_id=definition.id,
                on_date=on_date,
            )
        )

    @staticmethod
    def _snapshot(definition: ChargeDefinition) -> dict[str, object]:
        return {
            "code": definition.code,
            "description": definition.description,
            "side": definition.side,
            "basis": definition.basis,
            "applies_per": definition.applies_per,
            "rate": definition.rate,
            "vat_code_id": definition.vat_code_id,
            "account_role": definition.account_role,
            "valid_from": definition.valid_from,
            "valid_to": definition.valid_to,
            "is_active": definition.is_active,
            "version": definition.version,
        }


__all__ = [
    "ChargeDefinitionService",
    "require_vat_code",
    "validate_charge_combination",
    "validate_vat_code_for_side",
]
