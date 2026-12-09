"""Charge definition API routes (feature 06C, X-28).

Every route declares its ``charges:definition:*`` scope. Writes require an
Idempotency-Key and entity PATCHes require If-Match against the current
version, like the partner routes. Deactivation is a POST that only flips
``is_active`` — there is intentionally no DELETE route (X-20). The
effective-account route resolves through feature 06A with the
``charge_definition`` dimension and returns the UNRESOLVED shape (200) when
nothing resolves, so the panel can show "NOT SET". ``POST /calculate`` is
the authoritative preview the charges panel calls instead of re-implementing
calculation: it runs the existing snapshot path (active/effective checks,
`ChargeCalculationService`, VAT `rate_on`) plus the effective account, and
writes nothing, so it needs no idempotency key.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    etag_headers,
    pagination,
    request_id,
    require_authenticated,
    require_idempotency,
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import UnprocessableError
from app.domains.charges.document import DocumentChargeService
from app.domains.charges.schemas import (
    ChargeCalculateOut,
    ChargeCalculateRequest,
    ChargeDefinitionCreateRequest,
    ChargeDefinitionOut,
    ChargeDefinitionUpdateRequest,
)
from app.domains.charges.service import ChargeDefinitionService
from app.domains.finance.ledger.determination import UNSET, ResolvedAccount
from app.domains.finance.ledger.determination_schemas import EffectiveAccountOut
from app.domains.platform.audit import json_safe

router = APIRouter(prefix="/charge-definitions", tags=["charges"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _effective_out(resolved: ResolvedAccount) -> EffectiveAccountOut:
    trace: list[dict[str, Any]] = [dict(entry) for entry in json_safe(resolved.trace)]
    return EffectiveAccountOut(
        account_id=resolved.account.id if resolved.account is not None else None,
        code=resolved.account.code if resolved.account is not None else None,
        name=resolved.account.name if resolved.account is not None else None,
        source=resolved.source,
        rule_id=resolved.rule.id if resolved.rule is not None else None,
        role=resolved.role,
        transaction_type=resolved.transaction_type,
        trace=trace,
    )


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


def _fulfilled_quantities(
    raw: dict[str, Decimal] | None,
) -> dict[int | uuid.UUID | str, Decimal] | None:
    """Convert string line-index keys to the calculation service's int keys."""

    if raw is None:
        return None
    parsed: dict[int | uuid.UUID | str, Decimal] = {}
    for key, value in raw.items():
        try:
            index = int(key.strip())
        except (AttributeError, ValueError) as exc:
            raise UnprocessableError(
                "fulfilled_quantities keys must be zero-based line indexes.",
                details={"field": "fulfilled_quantities"},
            ) from exc
        if index < 0:
            raise UnprocessableError(
                "fulfilled_quantities keys must be zero-based line indexes.",
                details={"field": "fulfilled_quantities"},
            )
        parsed[index] = value
    return parsed


class _DeactivateBody(BaseModel):
    """Body accepted for symmetry; deactivation needs no payload."""


@router.get("", response_model=Page[ChargeDefinitionOut], summary="List charge definitions")
def list_charge_definitions(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("charges:definition:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
    side: Annotated[str | None, Query(max_length=10)] = None,
    basis: Annotated[str | None, Query(max_length=10)] = None,
    applies_per: Annotated[str | None, Query(max_length=10)] = None,
    account_role: Annotated[str | None, Query(max_length=30)] = None,
) -> Page[ChargeDefinitionOut]:
    definitions, total = ChargeDefinitionService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        side=side,
        basis=basis,
        applies_per=applies_per,
        account_role=account_role,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page(
        [ChargeDefinitionOut.model_validate(definition) for definition in definitions],
        paging,
        total,
    )


@router.post(
    "",
    response_model=ChargeDefinitionOut,
    status_code=201,
    summary="Create a charge definition",
)
def create_charge_definition(
    payload: ChargeDefinitionCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("charges:definition:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ChargeDefinitionOut:
    definition = ChargeDefinitionService(session).create(
        actor=actor.login,
        code=payload.code,
        description=payload.description,
        side=payload.side,
        basis=payload.basis,
        applies_per=payload.applies_per,
        rate=payload.rate,
        vat_code_id=payload.vat_code_id,
        account_role=payload.account_role,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ChargeDefinitionOut.model_validate(definition)
    headers = etag_headers(definition.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.post(
    "/calculate",
    response_model=ChargeCalculateOut,
    summary="Preview a charge calculation",
    responses={404: {"description": "Charge definition not found."}},
)
def calculate_charge_definition(
    payload: ChargeCalculateRequest,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("charges:definition:view"))],
) -> ChargeCalculateOut:
    """Authoritative preview for the charges panel: calculates exactly as a
    document snapshot would, resolves the effective account, writes nothing.
    """

    definitions = ChargeDefinitionService(session)
    definition = definitions.get(payload.definition_id)
    document_date = payload.document_date or date.today()
    lines: list[dict[str, Any]] = [
        {
            "product_id": line.product_id,
            "quantity": line.quantity_stock,
            **({"is_stock": line.is_stock} if line.is_stock is not None else {}),
        }
        for line in payload.lines
    ]
    snapshot = DocumentChargeService(session).snapshot(
        definition,
        lines,
        _fulfilled_quantities(payload.fulfilled_quantities),
        document_date=document_date,
    )
    resolved = definitions.effective_account(definition, on_date=document_date)
    trace: list[dict[str, Any]] = [dict(entry) for entry in json_safe(resolved.trace)]
    return ChargeCalculateOut(
        definition_id=definition.id,
        basis_quantity=format(snapshot.basis_quantity, "f"),
        amount=format(snapshot.amount, "f"),
        vat_code_id=snapshot.vat_code_id,
        vat_rate_pct=(
            format(snapshot.vat_rate_pct, "f") if snapshot.vat_rate_pct is not None else None
        ),
        account_id=resolved.account.id if resolved.account is not None else None,
        account_code=resolved.account.code if resolved.account is not None else None,
        account_name=resolved.account.name if resolved.account is not None else None,
        account_role=definition.account_role,
        source=resolved.source,
        rule_id=resolved.rule.id if resolved.rule is not None else None,
        trace=trace,
    )


@router.get(
    "/{definition_id}",
    response_model=ChargeDefinitionOut,
    summary="Get one charge definition",
    responses={404: {"description": "Charge definition not found."}},
)
def get_charge_definition(
    definition_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("charges:definition:view"))],
) -> ChargeDefinitionOut:
    definition = ChargeDefinitionService(session).get(definition_id)
    response.headers.update(etag_headers(definition.version))
    return ChargeDefinitionOut.model_validate(definition)


@router.patch(
    "/{definition_id}",
    response_model=ChargeDefinitionOut,
    summary="Update a charge definition",
    responses={404: {"description": "Charge definition not found."}},
)
def update_charge_definition(
    definition_id: uuid.UUID,
    payload: ChargeDefinitionUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("charges:definition:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ChargeDefinitionOut:
    service = ChargeDefinitionService(session)
    definition = service.get(definition_id)
    require_if_match(request, definition.version)
    fields = payload.model_fields_set
    updated = service.update(
        actor=actor.login,
        definition_id=definition_id,
        code=payload.code,
        description=payload.description if "description" in fields else UNSET,
        side=payload.side,
        basis=payload.basis,
        applies_per=payload.applies_per,
        rate=payload.rate,
        vat_code_id=payload.vat_code_id if "vat_code_id" in fields else UNSET,
        account_role=payload.account_role,
        valid_from=payload.valid_from if "valid_from" in fields else UNSET,
        valid_to=payload.valid_to if "valid_to" in fields else UNSET,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ChargeDefinitionOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.post(
    "/{definition_id}/deactivate",
    response_model=ChargeDefinitionOut,
    summary="Deactivate a charge definition",
    responses={404: {"description": "Charge definition not found."}},
)
def deactivate_charge_definition(
    definition_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("charges:definition:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> ChargeDefinitionOut:
    service = ChargeDefinitionService(session)
    definition = service.get(definition_id)
    _require_if_match_when_present(request, definition.version)
    updated = service.deactivate(
        actor=actor.login,
        definition_id=definition_id,
        request_id=request_id(request),
    )
    result = ChargeDefinitionOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/{definition_id}/effective-account",
    response_model=EffectiveAccountOut,
    summary="Effective account for a charge definition",
    responses={404: {"description": "Charge definition not found."}},
)
def get_effective_account(
    definition_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("charges:definition:view"))],
    on_date: Annotated[date | None, Query()] = None,
) -> EffectiveAccountOut:
    service = ChargeDefinitionService(session)
    definition = service.get(definition_id)
    return _effective_out(service.effective_account(definition, on_date=on_date))
