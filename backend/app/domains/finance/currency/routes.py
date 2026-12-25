"""Currency reference, exchange-rate and currency-settings API routes (feature 32)."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response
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
from app.domains.finance.currency.feed import ExchangeRateFeedService
from app.domains.finance.currency.schemas import (
    CurrencyOut,
    CurrencySettingOut,
    CurrencySettingUpdateRequest,
    ExchangeRateCreateRequest,
    ExchangeRateOut,
)
from app.domains.finance.currency.service import (
    CurrencyService,
    CurrencySettingService,
    ExchangeRateService,
)

currencies_router = APIRouter(prefix="/currencies", tags=["finance"])
exchange_rates_router = APIRouter(prefix="/exchange-rates", tags=["finance"])
currency_settings_router = APIRouter(prefix="/currency-settings", tags=["finance"])

_VIEW = "accounting:currency:view"
_EDIT = "accounting:currency:edit"


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


# --------------------------------------------------------------------------
# Currencies
# --------------------------------------------------------------------------


@currencies_router.get("", response_model=Page[CurrencyOut], summary="List currencies")
def list_currencies(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[CurrencyOut]:
    currencies, total = CurrencyService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([CurrencyOut.model_validate(currency) for currency in currencies], paging, total)


@currencies_router.get(
    "/{code}",
    response_model=CurrencyOut,
    summary="Get one currency",
    responses={404: {"description": "Currency not found."}},
)
def get_currency(
    code: str,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> CurrencyOut:
    currency = CurrencyService(session).get(code)
    response.headers.update(etag_headers(currency.version))
    return CurrencyOut.model_validate(currency)


@currencies_router.post(
    "/{code}/activate",
    response_model=CurrencyOut,
    summary="Activate a currency",
    responses={
        404: {"description": "Currency not found."},
        422: {"description": "Currency has no minor unit."},
    },
)
def activate_currency(
    code: str,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
) -> CurrencyOut:
    service = CurrencyService(session)
    currency = service.get(code)
    _require_if_match_when_present(request, currency.version)
    currency = service.activate(actor=actor.login, code=code, request_id=request_id(request))
    result = CurrencyOut.model_validate(currency)
    headers = etag_headers(currency.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@currencies_router.post(
    "/{code}/deactivate",
    response_model=CurrencyOut,
    summary="Deactivate a currency",
    responses={
        404: {"description": "Currency not found."},
        409: {"description": "The base currency cannot be deactivated."},
    },
)
def deactivate_currency(
    code: str,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
) -> CurrencyOut:
    service = CurrencyService(session)
    currency = service.get(code)
    _require_if_match_when_present(request, currency.version)
    currency = service.deactivate(actor=actor.login, code=code, request_id=request_id(request))
    result = CurrencyOut.model_validate(currency)
    headers = etag_headers(currency.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Exchange rates
# --------------------------------------------------------------------------


@exchange_rates_router.get("", response_model=Page[ExchangeRateOut], summary="List exchange rates")
def list_exchange_rates(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
    currency_code: Annotated[str | None, Query(min_length=3, max_length=3)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> Page[ExchangeRateOut]:
    rates, total = ExchangeRateService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        currency_code=currency_code,
        date_from=date_from,
        date_to=date_to,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([ExchangeRateOut.model_validate(rate) for rate in rates], paging, total)


@exchange_rates_router.post(
    "",
    response_model=ExchangeRateOut,
    status_code=200,
    summary="Enter a manual exchange rate",
    responses={
        404: {"description": "Currency not found."},
        422: {"description": "Base currency, inactive currency or invalid rate."},
    },
)
def enter_exchange_rate(
    payload: ExchangeRateCreateRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
) -> ExchangeRateOut:
    rate = ExchangeRateService(session).enter_manual(
        actor=actor.login,
        currency_code=payload.currency_code,
        rate_date=payload.rate_date,
        rate=payload.rate,
        request_id=request_id(request),
    )
    result = ExchangeRateOut.model_validate(rate)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
    session.commit()
    return result


@exchange_rates_router.post(
    "/fetch",
    status_code=202,
    summary="Queue the Bank of England rate fetch",
    responses={
        202: {"description": "Fetch job queued."},
        409: {"description": "A fetch job is already queued or running."},
    },
)
def fetch_exchange_rates(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
) -> Response:
    settings = request.app.state.settings
    job = ExchangeRateFeedService(session).queue_fetch(
        actor=actor.login, request_id_value=request_id(request)
    )
    payload: dict[str, Any] = {"job_id": str(job.id)}
    headers = {"Location": f"{settings.api_v1_prefix}/jobs/{job.id}"}
    idempotency.complete(status_code=202, body=payload, headers=headers)
    session.commit()
    return JSONResponse(status_code=202, content=payload, headers=headers)


# --------------------------------------------------------------------------
# Company base-currency setting
# --------------------------------------------------------------------------


@currency_settings_router.get(
    "", response_model=CurrencySettingOut, summary="Get the company base-currency setting"
)
def get_currency_setting(
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_VIEW))],
) -> CurrencySettingOut:
    setting = CurrencySettingService(session).get()
    response.headers.update(etag_headers(setting.version))
    return CurrencySettingOut.model_validate(setting)


@currency_settings_router.patch(
    "",
    response_model=CurrencySettingOut,
    summary="Change the company base currency",
    responses={
        404: {"description": "Currency not found."},
        409: {"description": "Transactions exist; the base currency is immutable."},
        422: {"description": "Currency is not active."},
    },
)
def update_currency_setting(
    payload: CurrencySettingUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_EDIT))],
) -> CurrencySettingOut:
    service = CurrencySettingService(session)
    current = service.get()
    _require_if_match_when_present(request, current.version)
    setting = service.update_base_currency(
        actor=actor.login,
        base_currency_code=payload.base_currency_code,
        request_id=request_id(request),
    )
    result = CurrencySettingOut.model_validate(setting)
    headers = etag_headers(setting.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
