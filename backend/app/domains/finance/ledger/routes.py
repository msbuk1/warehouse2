"""Ledger API routes: accounts, journals, fiscal calendar, settings and VAT.

Every route declares its ``accounting:*`` scope. Writes require an
Idempotency-Key and complete the stored response in the same transaction.
Journals are immutable: there is deliberately no PATCH journal route.
Manual journal creation and CSV import require BOTH
``accounting:journal:create`` and ``accounting:journal:post`` (R2R-09) --
the dependency enforces create, the route enforces post from the actor.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, File, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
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
from app.core.errors import ConflictError, PermissionDeniedError, UnprocessableError
from app.domains.finance.ledger.schemas import (
    AccountBalanceOut,
    AccountCreateRequest,
    AccountingSettingsOut,
    AccountingSettingsUpdateRequest,
    AccountMovementOut,
    AccountMovementsOut,
    AccountOut,
    AccountUpdateRequest,
    FiscalYearCloseRequest,
    FiscalYearCreateRequest,
    FiscalYearOut,
    JournalCreateRequest,
    JournalLineDimensionOut,
    JournalOut,
    JournalReverseRequest,
    PeriodCloseRequest,
    PeriodOut,
    PeriodReopenRequest,
    VatCodeCreateRequest,
    VatCodeOut,
    VatCodeUpdateRequest,
    VatRateCreateRequest,
    VatRateOut,
)
from app.domains.finance.ledger.service import (
    UNSET,
    AccountService,
    FiscalCalendarService,
    JournalPostingService,
    VatRateService,
)
from app.domains.platform.idempotency import (
    IdempotencyConflict,
    IdempotencyInProgress,
    IdempotencyReplay,
    IdempotencyService,
)

accounts_router = APIRouter(prefix="/accounts", tags=["finance"])
journals_router = APIRouter(prefix="/journals", tags=["finance"])
fiscal_years_router = APIRouter(prefix="/fiscal-years", tags=["finance"])
periods_router = APIRouter(prefix="/periods", tags=["finance"])
accounting_settings_router = APIRouter(prefix="/accounting-settings", tags=["finance"])
vat_codes_router = APIRouter(prefix="/vat-codes", tags=["finance"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _require_post(actor: ActorContext) -> None:
    if not actor.has_permission("accounting:journal:post"):
        raise PermissionDeniedError(
            "You do not have permission to perform this action.",
            details={"required_scope": "accounting:journal:post"},
        )


def _reserve_multipart_idempotency(
    request: Request, session: Session, actor: ActorContext, fingerprint_material: bytes
) -> IdempotencyContext:
    """Reserve an idempotency key for the multipart CSV import.

    Mirrors the attachments routes: FastAPI parses the multipart form before
    dependencies run, so the raw body is gone; the file hash is the
    equivalent fingerprint material.
    """

    key = request.headers.get("Idempotency-Key")
    if key is None or not key.strip():
        raise UnprocessableError("The Idempotency-Key header is required for this write.")
    service = IdempotencyService(session)
    try:
        reservation = service.reserve(
            key=key,
            method=request.method,
            path=request.url.path,
            query=request.url.query,
            body=fingerprint_material,
            actor_id=actor.user_id,
        )
    except IdempotencyReplay:
        raise
    except IdempotencyConflict as exc:
        raise ConflictError(str(exc)) from exc
    except IdempotencyInProgress as exc:
        raise ConflictError(str(exc)) from exc
    return IdempotencyContext(service=service, record=reservation.record)


# ---------------------------------------------------------------------------
# Accounts
# ---------------------------------------------------------------------------


@accounts_router.get("", response_model=Page[AccountOut], summary="List accounts")
def list_accounts(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:account:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
    account_type: Annotated[str | None, Query(max_length=20)] = None,
) -> Page[AccountOut]:
    accounts, total = AccountService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        account_type=account_type,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([AccountOut.model_validate(account) for account in accounts], paging, total)


@accounts_router.post("", response_model=AccountOut, status_code=201, summary="Create an account")
def create_account(
    payload: AccountCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:account:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> AccountOut:
    account = AccountService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        description=payload.description,
        account_type=payload.account_type,
        parent_id=payload.parent_id,
        is_header=payload.is_header,
        is_control=payload.is_control,
        is_active=payload.is_active,
        report_category=payload.report_category,
        request_id=request_id(request),
    )
    result = AccountOut.model_validate(account)
    headers = etag_headers(account.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@accounts_router.get(
    "/{account_id}",
    response_model=AccountOut,
    summary="Get one account",
    responses={404: {"description": "Account not found."}},
)
def get_account(
    account_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:account:view"))],
) -> AccountOut:
    account = AccountService(session).get(account_id)
    response.headers.update(etag_headers(account.version))
    return AccountOut.model_validate(account)


@accounts_router.get(
    "/{account_id}/balance",
    response_model=AccountBalanceOut,
    summary="Get an account balance as at a date",
    responses={404: {"description": "Account not found."}},
)
def get_account_balance(
    account_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:account:view"))],
    as_at: Annotated[date | None, Query()] = None,
) -> AccountBalanceOut:
    result = AccountService(session).get_balance(account_id, as_at)
    account = result.account
    return AccountBalanceOut(
        account_id=account.id,
        account_code=account.code,
        account_name=account.name,
        account_type=account.account_type,
        is_header=account.is_header,
        normal_side=result.normal_side,
        as_at=result.as_at,
        balance=result.balance,
        total_debit=result.total_debit,
        total_credit=result.total_credit,
    )


@accounts_router.get(
    "/{account_id}/movements",
    response_model=AccountMovementsOut,
    summary="List an account's movement history",
    responses={404: {"description": "Account not found."}},
)
def list_account_movements(
    account_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:account:view"))],
    from_date: Annotated[date | None, Query()] = None,
    to_date: Annotated[date | None, Query()] = None,
) -> AccountMovementsOut:
    result = AccountService(session).list_movements(
        account_id,
        from_date=from_date,
        to_date=to_date,
        offset=paging.offset,
        limit=paging.limit,
    )
    account = result.account
    return AccountMovementsOut(
        account_id=account.id,
        account_code=account.code,
        account_name=account.name,
        account_type=account.account_type,
        is_header=account.is_header,
        normal_side=result.normal_side,
        from_date=result.from_date,
        to_date=result.to_date,
        opening_balance=result.opening_balance,
        closing_balance=result.closing_balance,
        total_debit=result.total_debit,
        total_credit=result.total_credit,
        data=[
            AccountMovementOut(
                journal_line_id=row.journal_line_id,
                line_number=row.line_number,
                account_id=row.account_id,
                account_code=row.account_code,
                account_name=row.account_name,
                accounting_date=row.accounting_date,
                document_date=row.document_date,
                journal_id=row.journal_id,
                journal_number=row.journal_number,
                journal_description=row.journal_description,
                journal_status=row.journal_status,
                is_closing=row.is_closing,
                source_type=row.source_type,
                source_id=row.source_id,
                reverses_id=row.reverses_id,
                reversed_by_id=row.reversed_by_id,
                description=row.description,
                debit=row.debit,
                credit=row.credit,
                running_balance=row.running_balance,
                dimensions=[
                    JournalLineDimensionOut.model_validate(dimension)
                    for dimension in row.dimensions
                ],
            )
            for row in result.rows
        ],
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=result.total),
    )


@accounts_router.patch(
    "/{account_id}",
    response_model=AccountOut,
    summary="Update an account",
    responses={404: {"description": "Account not found."}},
)
def update_account(
    account_id: uuid.UUID,
    payload: AccountUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:account:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> AccountOut:
    service = AccountService(session)
    account = service.get(account_id)
    require_if_match(request, account.version)
    updated = service.update(
        actor=actor.login,
        account_id=account_id,
        code=payload.code,
        name=payload.name,
        description=(payload.description if "description" in payload.model_fields_set else UNSET),
        account_type=payload.account_type,
        parent_id=payload.parent_id if "parent_id" in payload.model_fields_set else UNSET,
        is_header=payload.is_header,
        is_control=payload.is_control,
        is_active=payload.is_active,
        report_category=(
            payload.report_category if "report_category" in payload.model_fields_set else UNSET
        ),
        request_id=request_id(request),
    )
    result = AccountOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@accounts_router.delete(
    "/{account_id}",
    status_code=204,
    summary="Delete an unused account",
    responses={404: {"description": "Account not found."}},
)
def delete_account(
    account_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:account:edit"))],
) -> Response:
    # Naturally idempotent-ish: a second DELETE on the missing id is a 404.
    AccountService(session).delete(
        actor=actor.login, account_id=account_id, request_id=request_id(request)
    )
    session.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Journals
# ---------------------------------------------------------------------------


@journals_router.get("", response_model=Page[JournalOut], summary="List journals")
def list_journals(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:journal:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    status: Annotated[str | None, Query(max_length=20)] = None,
) -> Page[JournalOut]:
    entries, total = JournalPostingService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        status=status,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([JournalOut.model_validate(entry) for entry in entries], paging, total)


@journals_router.post("", response_model=JournalOut, status_code=201, summary="Post a journal")
def create_journal(
    payload: JournalCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:journal:create"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> JournalOut:
    _require_post(actor)
    entry = JournalPostingService(session).post(
        actor,
        [line.model_dump() for line in payload.lines],
        payload.document_date,
        payload.description,
        accounting_date=payload.accounting_date,
        request_id=request_id(request),
    )
    result = JournalOut.model_validate(entry)
    headers = etag_headers(entry.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@journals_router.post(
    "/import",
    response_model=JournalOut,
    status_code=201,
    summary="Import a journal from CSV (posts one journal)",
)
async def import_journals(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:journal:create"))
    ],
    file: Annotated[UploadFile, File()],
) -> Response:
    _require_post(actor)
    content = await file.read()
    fingerprint = b"\x00".join(
        [
            b"journals.import",
            (file.filename or "").encode("utf-8"),
            (file.content_type or "").encode("utf-8"),
            hashlib.sha256(content).digest(),
        ]
    )
    idempotency = _reserve_multipart_idempotency(request, session, actor, fingerprint)
    entry = JournalPostingService(session).import_csv(
        actor, content, request_id=request_id(request)
    )
    payload = JournalOut.model_validate(entry).model_dump(mode="json")
    headers = etag_headers(entry.version)
    idempotency.complete(status_code=201, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=201, content=payload, headers=headers)


@journals_router.get(
    "/{journal_id}",
    response_model=JournalOut,
    summary="Get one journal",
    responses={404: {"description": "Journal entry not found."}},
)
def get_journal(
    journal_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:journal:view"))],
) -> JournalOut:
    entry = JournalPostingService(session).get(journal_id)
    return JournalOut.model_validate(entry)


@journals_router.post(
    "/{journal_id}/reverse",
    response_model=JournalOut,
    summary="Reverse a posted journal",
    responses={404: {"description": "Journal entry not found."}},
)
def reverse_journal(
    journal_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:journal:reverse"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: JournalReverseRequest | None = None,
) -> JournalOut:
    body = payload or JournalReverseRequest()
    entry = JournalPostingService(session).reverse(
        actor,
        journal_id,
        body.accounting_date,
        body.description,
        request_id=request_id(request),
    )
    result = JournalOut.model_validate(entry)
    headers = etag_headers(entry.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Fiscal years, periods and settings
# ---------------------------------------------------------------------------


@fiscal_years_router.get("", response_model=Page[FiscalYearOut], summary="List fiscal years")
def list_fiscal_years(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:settings:view"))
    ],
) -> Page[FiscalYearOut]:
    years, total = FiscalCalendarService(session).list_fiscal_years(
        offset=paging.offset, limit=paging.limit, sort=paging.sort
    )
    return _page([FiscalYearOut.model_validate(year) for year in years], paging, total)


@fiscal_years_router.post(
    "", response_model=FiscalYearOut, status_code=201, summary="Generate a fiscal year"
)
def create_fiscal_year(
    payload: FiscalYearCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:settings:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> FiscalYearOut:
    year = FiscalCalendarService(session).generate_fiscal_year(
        payload.start_month, actor=actor.login, request_id=request_id(request)
    )
    result = FiscalYearOut.model_validate(year)
    headers = etag_headers(year.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@fiscal_years_router.post(
    "/{fiscal_year_id}/close",
    response_model=FiscalYearOut,
    summary="Close a fiscal year (year-end)",
    responses={404: {"description": "Fiscal year not found."}},
)
def close_fiscal_year(
    fiscal_year_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:fiscalyear:close"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: FiscalYearCloseRequest | None = None,
) -> FiscalYearOut:
    year = FiscalCalendarService(session).close_fiscal_year(
        actor, fiscal_year_id, request_id=request_id(request)
    )
    result = FiscalYearOut.model_validate(year)
    headers = etag_headers(year.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@periods_router.get("", response_model=Page[PeriodOut], summary="List accounting periods")
def list_periods(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:settings:view"))
    ],
    status: Annotated[str | None, Query(max_length=20)] = None,
    fiscal_year_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[PeriodOut]:
    periods, total = FiscalCalendarService(session).list_periods(
        offset=paging.offset,
        limit=paging.limit,
        status=status,
        fiscal_year_id=fiscal_year_id,
        sort=paging.sort,
    )
    return _page([PeriodOut.model_validate(period) for period in periods], paging, total)


@periods_router.post(
    "/{period_id}/close",
    response_model=PeriodOut,
    summary="Close an accounting period",
    responses={404: {"description": "Accounting period not found."}},
)
def close_period(
    period_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:period:close"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: PeriodCloseRequest | None = None,
) -> PeriodOut:
    period = FiscalCalendarService(session).close_period(
        actor=actor.login, period_id=period_id, request_id=request_id(request)
    )
    result = PeriodOut.model_validate(period)
    headers = etag_headers(period.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@periods_router.post(
    "/{period_id}/reopen",
    response_model=PeriodOut,
    summary="Reopen a closed accounting period",
    responses={404: {"description": "Accounting period not found."}},
)
def reopen_period(
    period_id: uuid.UUID,
    payload: PeriodReopenRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:period:reopen"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PeriodOut:
    period = FiscalCalendarService(session).reopen_period(
        actor=actor.login,
        period_id=period_id,
        reason=payload.reason,
        request_id=request_id(request),
    )
    result = PeriodOut.model_validate(period)
    headers = etag_headers(period.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@accounting_settings_router.get(
    "", response_model=AccountingSettingsOut, summary="Get accounting settings"
)
def get_accounting_settings(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:settings:view"))
    ],
) -> AccountingSettingsOut:
    row = FiscalCalendarService(session).get_settings()
    return AccountingSettingsOut.model_validate(row)


@accounting_settings_router.patch(
    "",
    response_model=AccountingSettingsOut,
    summary="Update accounting settings",
)
def update_accounting_settings(
    payload: AccountingSettingsUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:settings:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> AccountingSettingsOut:
    row = FiscalCalendarService(session).update_settings(
        actor=actor.login,
        fiscal_year_start_month=payload.fiscal_year_start_month,
        ap_cutoff_days=payload.ap_cutoff_days,
        grni_account_id=(
            payload.grni_account_id if "grni_account_id" in payload.model_fields_set else UNSET
        ),
        vat_clearing_account_id=(
            payload.vat_clearing_account_id
            if "vat_clearing_account_id" in payload.model_fields_set
            else UNSET
        ),
        year_end_clearing_account_id=(
            payload.year_end_clearing_account_id
            if "year_end_clearing_account_id" in payload.model_fields_set
            else UNSET
        ),
        payment_run_sun=(
            payload.payment_run_sun if "payment_run_sun" in payload.model_fields_set else UNSET
        ),
        originating_sort_code=(
            payload.originating_sort_code
            if "originating_sort_code" in payload.model_fields_set
            else UNSET
        ),
        originating_account_number=(
            payload.originating_account_number
            if "originating_account_number" in payload.model_fields_set
            else UNSET
        ),
        over_receipt_tolerance_percent=payload.over_receipt_tolerance_percent,
        over_receipt_tolerance_quantity=payload.over_receipt_tolerance_quantity,
        invoice_price_tolerance_percent=payload.invoice_price_tolerance_percent,
        sales_leadtime_days=payload.sales_leadtime_days,
        request_id=request_id(request),
    )
    result = AccountingSettingsOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# VAT codes and rates
# ---------------------------------------------------------------------------


@vat_codes_router.get("", response_model=Page[VatCodeOut], summary="List VAT codes")
def list_vat_codes(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:vat:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[VatCodeOut]:
    codes, total = VatRateService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([VatCodeOut.model_validate(code) for code in codes], paging, total)


@vat_codes_router.post("", response_model=VatCodeOut, status_code=201, summary="Create a VAT code")
def create_vat_code(
    payload: VatCodeCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:vat:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> VatCodeOut:
    vat_code = VatRateService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        category=payload.category,
        applies_to=payload.applies_to,
        output_account_id=payload.output_account_id,
        input_account_id=payload.input_account_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = VatCodeOut.model_validate(vat_code)
    headers = etag_headers(vat_code.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@vat_codes_router.get(
    "/{vat_code_id}",
    response_model=VatCodeOut,
    summary="Get one VAT code",
    responses={404: {"description": "VAT code not found."}},
)
def get_vat_code(
    vat_code_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:vat:view"))],
) -> VatCodeOut:
    vat_code = VatRateService(session).get(vat_code_id)
    response.headers.update(etag_headers(vat_code.version))
    return VatCodeOut.model_validate(vat_code)


@vat_codes_router.patch(
    "/{vat_code_id}",
    response_model=VatCodeOut,
    summary="Update a VAT code",
    responses={404: {"description": "VAT code not found."}},
)
def update_vat_code(
    vat_code_id: uuid.UUID,
    payload: VatCodeUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:vat:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> VatCodeOut:
    service = VatRateService(session)
    vat_code = service.get(vat_code_id)
    require_if_match(request, vat_code.version)
    updated = service.update(
        actor=actor.login,
        vat_code_id=vat_code_id,
        code=payload.code,
        name=payload.name,
        category=payload.category,
        applies_to=payload.applies_to,
        output_account_id=(
            payload.output_account_id if "output_account_id" in payload.model_fields_set else UNSET
        ),
        input_account_id=(
            payload.input_account_id if "input_account_id" in payload.model_fields_set else UNSET
        ),
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = VatCodeOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@vat_codes_router.delete(
    "/{vat_code_id}",
    status_code=204,
    summary="Delete an unused VAT code",
    responses={404: {"description": "VAT code not found."}},
)
def delete_vat_code(
    vat_code_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:vat:edit"))],
) -> Response:
    # Naturally idempotent-ish: a second DELETE on the missing id is a 404.
    VatRateService(session).delete_vat_code(
        actor=actor.login, vat_code_id=vat_code_id, request_id=request_id(request)
    )
    session.commit()
    return Response(status_code=204)


@vat_codes_router.post(
    "/{vat_code_id}/rates",
    response_model=VatRateOut,
    status_code=201,
    summary="Add a VAT rate",
    responses={404: {"description": "VAT code not found."}},
)
def create_vat_rate(
    vat_code_id: uuid.UUID,
    payload: VatRateCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("accounting:vat:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> VatRateOut:
    rate = VatRateService(session).create_rate(
        actor=actor.login,
        vat_code_id=vat_code_id,
        rate_pct=payload.rate_pct,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        request_id=request_id(request),
    )
    result = VatRateOut.model_validate(rate)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"))
    session.commit()
    return result
