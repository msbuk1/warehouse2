"""GL account determination API routes (feature 06A, GLD-01..GLD-12).

Every route declares its ``accounting:determination:*`` scope. Writes require
an Idempotency-Key and complete the stored response in the same transaction;
``POST /simulate`` is audited (GLD-10) but writes no posting.
"""

from __future__ import annotations

import uuid
from datetime import date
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
from app.domains.finance.ledger.determination import (
    UNSET,
    AccountDeterminationService,
    ResolutionContext,
    ResolvedAccount,
)
from app.domains.finance.ledger.determination_schemas import (
    DeterminationRuleCreateRequest,
    DeterminationRuleOut,
    DeterminationRuleUpdateRequest,
    EffectiveAccountOut,
    SimulateRequest,
)
from app.domains.platform.audit import json_safe

router = APIRouter(prefix="/account-determination", tags=["finance"])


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


class _DeactivateBody(BaseModel):
    """Body accepted for symmetry; deactivation needs no payload."""


@router.get("/rules", response_model=Page[DeterminationRuleOut], summary="List determination rules")
def list_rules(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:determination:view"))
    ],
    role: Annotated[str | None, Query(max_length=40)] = None,
    transaction_type: Annotated[str | None, Query(max_length=30)] = None,
    is_active: Annotated[bool | None, Query()] = None,
    account_id: Annotated[uuid.UUID | None, Query()] = None,
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    category_code: Annotated[str | None, Query(max_length=10)] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_group_id: Annotated[uuid.UUID | None, Query()] = None,
    country: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
    charge_definition_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[DeterminationRuleOut]:
    rules, total = AccountDeterminationService(session).list_rules(
        offset=paging.offset,
        limit=paging.limit,
        role=role,
        transaction_type=transaction_type,
        is_active=is_active,
        account_id=account_id,
        warehouse_id=warehouse_id,
        product_id=product_id,
        product_category_code=category_code,
        supplier_id=supplier_id,
        customer_id=customer_id,
        customer_group_id=customer_group_id,
        country=country,
        charge_definition_id=charge_definition_id,
        sort=paging.sort,
    )
    return _page([DeterminationRuleOut.model_validate(rule) for rule in rules], paging, total)


@router.post(
    "/rules",
    response_model=DeterminationRuleOut,
    status_code=201,
    summary="Create a determination rule",
)
def create_rule(
    payload: DeterminationRuleCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:determination:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DeterminationRuleOut:
    rule = AccountDeterminationService(session).create_rule(
        actor=actor.login,
        transaction_type=payload.transaction_type,
        role=payload.role,
        account_id=payload.account_id,
        warehouse_id=payload.warehouse_id,
        product_category_code=payload.product_category_code,
        product_id=payload.product_id,
        supplier_id=payload.supplier_id,
        customer_id=payload.customer_id,
        customer_group_id=payload.customer_group_id,
        country=payload.country,
        charge_definition_id=payload.charge_definition_id,
        priority=payload.priority,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        notes=payload.notes,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DeterminationRuleOut.model_validate(rule)
    headers = etag_headers(rule.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/rules/{rule_id}",
    response_model=DeterminationRuleOut,
    summary="Get one determination rule",
    responses={404: {"description": "Account determination rule not found."}},
)
def get_rule(
    rule_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:determination:view"))
    ],
) -> DeterminationRuleOut:
    rule = AccountDeterminationService(session).get_rule(rule_id)
    response.headers.update(etag_headers(rule.version))
    return DeterminationRuleOut.model_validate(rule)


@router.patch(
    "/rules/{rule_id}",
    response_model=DeterminationRuleOut,
    summary="Update a determination rule",
    responses={404: {"description": "Account determination rule not found."}},
)
def update_rule(
    rule_id: uuid.UUID,
    payload: DeterminationRuleUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:determination:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DeterminationRuleOut:
    service = AccountDeterminationService(session)
    rule = service.get_rule(rule_id)
    require_if_match(request, rule.version)
    fields = payload.model_fields_set
    updated = service.update_rule(
        actor=actor.login,
        rule_id=rule_id,
        transaction_type=payload.transaction_type,
        role=payload.role,
        account_id=payload.account_id,
        warehouse_id=payload.warehouse_id if "warehouse_id" in fields else UNSET,
        product_category_code=(
            payload.product_category_code if "product_category_code" in fields else UNSET
        ),
        product_id=payload.product_id if "product_id" in fields else UNSET,
        supplier_id=payload.supplier_id if "supplier_id" in fields else UNSET,
        customer_id=payload.customer_id if "customer_id" in fields else UNSET,
        customer_group_id=(payload.customer_group_id if "customer_group_id" in fields else UNSET),
        country=payload.country if "country" in fields else UNSET,
        charge_definition_id=(
            payload.charge_definition_id if "charge_definition_id" in fields else UNSET
        ),
        priority=payload.priority,
        valid_from=payload.valid_from if "valid_from" in fields else UNSET,
        valid_to=payload.valid_to if "valid_to" in fields else UNSET,
        notes=payload.notes if "notes" in fields else UNSET,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DeterminationRuleOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.post(
    "/rules/{rule_id}/deactivate",
    response_model=DeterminationRuleOut,
    summary="Deactivate a determination rule",
    responses={404: {"description": "Account determination rule not found."}},
)
def deactivate_rule(
    rule_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:determination:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> DeterminationRuleOut:
    rule = AccountDeterminationService(session).deactivate_rule(
        actor=actor.login, rule_id=rule_id, request_id=request_id(request)
    )
    result = DeterminationRuleOut.model_validate(rule)
    headers = etag_headers(rule.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.get(
    "/effective",
    response_model=EffectiveAccountOut,
    summary="Effective account for a role and dimensions",
)
def get_effective(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:determination:view"))
    ],
    role: Annotated[str, Query(max_length=40)],
    transaction_type: Annotated[str, Query(max_length=30)],
    warehouse_id: Annotated[uuid.UUID | None, Query()] = None,
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    category_code: Annotated[str | None, Query(max_length=10)] = None,
    product_category_code: Annotated[str | None, Query(max_length=10)] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
    customer_group_id: Annotated[uuid.UUID | None, Query()] = None,
    country: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
    charge_definition_id: Annotated[uuid.UUID | None, Query()] = None,
    vat_code_id: Annotated[uuid.UUID | None, Query()] = None,
    on_date: Annotated[date | None, Query()] = None,
) -> EffectiveAccountOut:
    resolved = AccountDeterminationService(session).effective_for(
        ResolutionContext(
            transaction_type=transaction_type,
            role=role,
            warehouse_id=warehouse_id,
            product_category_code=product_category_code or category_code,
            product_id=product_id,
            supplier_id=supplier_id,
            customer_id=customer_id,
            customer_group_id=customer_group_id,
            country=country,
            charge_definition_id=charge_definition_id,
            vat_code_id=vat_code_id,
            on_date=on_date,
        )
    )
    return _effective_out(resolved)


@router.post(
    "/simulate",
    response_model=EffectiveAccountOut,
    summary="Simulate a determination (audited, writes no posting)",
)
def simulate(
    payload: SimulateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:determination:simulate"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> EffectiveAccountOut:
    resolved = AccountDeterminationService(session).simulate(
        ResolutionContext(
            transaction_type=payload.transaction_type,
            role=payload.role,
            warehouse_id=payload.warehouse_id,
            product_category_code=payload.product_category_code,
            product_id=payload.product_id,
            supplier_id=payload.supplier_id,
            customer_id=payload.customer_id,
            customer_group_id=payload.customer_group_id,
            country=payload.country,
            charge_definition_id=payload.charge_definition_id,
            vat_code_id=payload.vat_code_id,
            on_date=payload.on_date,
        ),
        actor=actor.login,
        request_id=request_id(request),
    )
    result = _effective_out(resolved)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result
