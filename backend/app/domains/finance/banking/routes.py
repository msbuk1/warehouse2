"""Company bank account API routes (feature 13 chunk 1, R2R-30).

Routes only translate HTTP into ``BankAccountService`` calls. Every
route declares its ``accounting:bank:*`` scope. Writes require an
Idempotency-Key; PATCH requires If-Match against the current version.
Create/update/reveal responses complete the idempotency record with
masked account numbers — plaintext bank details must never be written
to the idempotency table (X-16, the partners precedent) — while the
response returned to a reveal-holding caller still carries whatever
that endpoint is entitled to show. Statement import and reconciliation
routes land in chunk 2.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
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
from app.core.config import Settings
from app.core.db import get_db
from app.core.field_crypto import FieldCipher
from app.domains.finance.banking.models import BankAccount
from app.domains.finance.banking.schemas import (
    BankAccountCreateRequest,
    BankAccountOut,
    BankAccountUpdateRequest,
)
from app.domains.finance.banking.services import REVEAL_SCOPE, BankAccountService, BankAccountView
from app.domains.finance.ledger.determination import UNSET

router = APIRouter(prefix="/bank-accounts", tags=["banking"])

_VIEW = "accounting:bank:view"
_EDIT = "accounting:bank:edit"


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _service(session: Session, request: Request) -> BankAccountService:
    return BankAccountService(session, FieldCipher.from_settings(_settings(request)))


def _out(view: BankAccountView) -> BankAccountOut:
    account = view.account
    return BankAccountOut(
        id=account.id,
        name=account.name,
        gl_account_id=account.gl_account_id,
        gl_account_code=view.gl_account_code,
        gl_account_name=view.gl_account_name,
        account_number=view.account_number,
        sort_code=view.sort_code,
        currency_code=account.currency_code,
        opening_balance=account.opening_balance,
        opening_balance_date=account.opening_balance_date,
        is_active=account.is_active,
        has_full_details=view.has_full_details,
        version=account.version,
        created_by=account.created_by,
        updated_by=account.updated_by,
        created_at=account.created_at,
        updated_at=account.updated_at,
    )


def _complete(
    idempotency: IdempotencyContext,
    session: Session,
    response: Response,
    result: BankAccountOut,
    *,
    status_code: int,
    stored: BankAccountOut | None = None,
) -> BankAccountOut:
    headers = etag_headers(result.version)
    idempotency.complete(
        status_code=status_code,
        body=(stored if stored is not None else result).model_dump(mode="json"),
        headers=headers,
    )
    session.commit()
    response.headers.update(headers)
    return result


@router.get("", response_model=Page[BankAccountOut], summary="List company bank accounts")
def list_bank_accounts(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[BankAccountOut]:
    service = _service(session, request)
    accounts, total = service.list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return Page[BankAccountOut](
        data=[_out(service.view(account, permissions=actor.permissions)) for account in accounts],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.post(
    "", response_model=BankAccountOut, status_code=201, summary="Create a company bank account"
)
def create_bank_account(
    payload: BankAccountCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BankAccountOut:
    service = _service(session, request)
    account = service.create(
        actor=actor.login,
        name=payload.name,
        gl_account_id=payload.gl_account_id,
        account_number=payload.account_number,
        sort_code=payload.sort_code,
        currency_code=payload.currency_code,
        opening_balance=payload.opening_balance,
        opening_balance_date=payload.opening_balance_date,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    # Stored (idempotent-replay) and returned create views are masked:
    # the caller just supplied the numbers, and plaintext bank details
    # must never land in the idempotency table (X-16).
    result = _out(service.view(account))
    return _complete(idempotency, session, response, result, status_code=201)


@router.get(
    "/{bank_account_id}",
    response_model=BankAccountOut,
    summary="Get one company bank account",
    responses={404: {"description": "Bank account not found."}},
)
def get_bank_account(
    bank_account_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> BankAccountOut:
    service = _service(session, request)
    account: BankAccount = service.get(bank_account_id)
    result = _out(service.view(account, permissions=actor.permissions))
    response.headers.update(etag_headers(account.version))
    return result


@router.patch(
    "/{bank_account_id}",
    response_model=BankAccountOut,
    summary="Update a company bank account",
    responses={404: {"description": "Bank account not found."}},
)
def update_bank_account(
    bank_account_id: uuid.UUID,
    payload: BankAccountUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BankAccountOut:
    service = _service(session, request)
    account = service.get(bank_account_id)
    require_if_match(request, account.version)
    supplied = payload.model_fields_set
    account = service.update(
        actor=actor.login,
        bank_account_id=bank_account_id,
        name=payload.name,
        gl_account_id=payload.gl_account_id,
        account_number=payload.account_number if "account_number" in supplied else UNSET,
        sort_code=payload.sort_code if "sort_code" in supplied else UNSET,
        currency_code=payload.currency_code,
        opening_balance=payload.opening_balance,
        opening_balance_date=(
            payload.opening_balance_date if "opening_balance_date" in supplied else UNSET
        ),
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _out(service.view(account))
    return _complete(idempotency, session, response, result, status_code=200)


@router.post(
    "/{bank_account_id}/reveal",
    response_model=BankAccountOut,
    summary="Reveal full bank account details (audited)",
    responses={404: {"description": "Bank account not found."}},
)
def reveal_bank_account(
    bank_account_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(REVEAL_SCOPE))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BankAccountOut:
    service = _service(session, request)
    account, _plain = service.reveal(actor, bank_account_id, request_id=request_id(request))
    result = _out(service.view(account, permissions=actor.permissions))
    # The stored idempotency response is masked: plaintext bank details
    # must never be written to the idempotency table (X-16).
    stored = _out(service.view(account))
    return _complete(idempotency, session, response, result, status_code=200, stored=stored)


__all__ = ["router"]
