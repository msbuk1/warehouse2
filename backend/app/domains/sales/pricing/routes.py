"""Customer pricing API routes (feature 14/31, O2C-07..15).

Price lists and customer-specific prices share one hierarchy under
``/api/v1/price-lists``: a general list has ``customer_id = NULL``, a customer
structure has ``customer_id`` set and is unique per customer. Every route
declares its ``sales:pricing:*`` scope. Writes require an Idempotency-Key;
single-record GETs carry an ETag and PATCHes enforce If-Match when the caller
sends one (the frontend sends it only when its read returned one).
Deactivation is a POST that only flips ``is_active`` — there is intentionally
no DELETE route (X-20). ``POST /pricing/preview`` is the read-only half of the
one resolution entry point: it runs ``PricingService.resolve`` exactly as order
entry will, and writes nothing, so it needs no idempotency key.
"""

from __future__ import annotations

import uuid
from typing import Annotated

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
from app.core.errors import NotFoundError, UnprocessableError
from app.domains.catalog.models import Product
from app.domains.finance.ledger.determination import UNSET
from app.domains.partners.models import Customer
from app.domains.sales.pricing.models import PriceList, PriceListRange
from app.domains.sales.pricing.schemas import (
    DiscountCreateRequest,
    DiscountOut,
    DiscountUpdateRequest,
    PriceListBreakInput,
    PriceListCreateRequest,
    PriceListKind,
    PriceListOut,
    PriceListProductInput,
    PriceListProductOut,
    PriceListRangeCreateRequest,
    PriceListRangeInput,
    PriceListRangeOut,
    PriceListRangeProductBreaksUpdateRequest,
    PriceListRangeProductsAddOut,
    PriceListRangeProductsAddRequest,
    PriceListRangeProductUpdateRequest,
    PriceListRangeUpdateRequest,
    PriceListUpdateRequest,
    PricingPreviewOut,
    PricingPreviewRequest,
    RepriceOut,
    RepriceRequest,
)
from app.domains.sales.pricing.service import (
    DiscountService,
    PriceListBreakSpec,
    PriceListProductSpec,
    PriceListRangeSpec,
    PriceListService,
    PricingService,
)

price_lists_router = APIRouter(prefix="/price-lists", tags=["pricing"])
discounts_router = APIRouter(prefix="/discounts", tags=["pricing"])
pricing_router = APIRouter(prefix="/pricing", tags=["pricing"])


class _DeactivateBody(BaseModel):
    """Body accepted for symmetry; deactivation needs no payload."""


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


def _break_spec(row: PriceListBreakInput) -> PriceListBreakSpec:
    return PriceListBreakSpec(min_qty=row.min_qty, unit_price=row.unit_price)


def _product_spec(row: PriceListProductInput) -> PriceListProductSpec:
    return PriceListProductSpec(
        product_id=row.product_id,
        unit_price=row.unit_price,
        breaks=[_break_spec(break_row) for break_row in row.breaks],
    )


def _range_spec(row: PriceListRangeInput) -> PriceListRangeSpec:
    return PriceListRangeSpec(
        valid_from=row.valid_from,
        valid_to=row.valid_to,
        products=[_product_spec(product) for product in row.products],
    )


def _range_out(
    price_range: PriceListRange, *, counts: tuple[int, int] | None = None
) -> PriceListRangeOut:
    """Present a range; summary callers pass saved counts and no products."""
    if counts is None:
        return PriceListRangeOut.model_validate(price_range)
    product_count, break_count = counts
    return PriceListRangeOut(
        id=price_range.id,
        valid_from=price_range.valid_from,
        valid_to=price_range.valid_to,
        products=[],
        product_count=product_count,
        break_count=break_count,
    )


def _price_list_out(
    price_list: PriceList,
    *,
    include_products: bool,
    counts: dict[uuid.UUID, tuple[int, int]] | None = None,
) -> PriceListOut:
    """Present a price list; the editor reads the summary without products."""
    if include_products:
        return PriceListOut.model_validate(price_list)
    range_counts = counts or {}
    return PriceListOut(
        id=price_list.id,
        name=price_list.name,
        customer_id=price_list.customer_id,
        customer_code=price_list.customer_code,
        customer_name=price_list.customer_name,
        is_active=price_list.is_active,
        currency_code=price_list.currency_code,
        prices_include_tax=price_list.prices_include_tax,
        ranges=[
            _range_out(price_range, counts=range_counts.get(price_range.id, (0, 0)))
            for price_range in price_list.ranges
        ],
        version=price_list.version,
        created_by=price_list.created_by,
        updated_by=price_list.updated_by,
        created_at=price_list.created_at,
        updated_at=price_list.updated_at,
    )


# ---------------------------------------------------------------------------
# Price lists (general lists and customer price structures)
# ---------------------------------------------------------------------------


@price_lists_router.get("", response_model=Page[PriceListOut], summary="List price lists")
def list_price_lists(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
    kind: Annotated[PriceListKind, Query()] = "GENERAL",
    customer_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[PriceListOut]:
    rows, total = PriceListService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        kind=kind,
        customer_id=customer_id,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([PriceListOut.model_validate(row) for row in rows], paging, total)


@price_lists_router.post(
    "", response_model=PriceListOut, status_code=201, summary="Create a price list"
)
def create_price_list(
    payload: PriceListCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PriceListOut:
    price_list = PriceListService(session).create(
        actor=actor.login,
        name=payload.name,
        customer_id=payload.customer_id,
        is_active=payload.is_active,
        currency_code=payload.currency_code,
        prices_include_tax=payload.prices_include_tax,
        ranges=[_range_spec(price_range) for price_range in payload.ranges],
        request_id=request_id(request),
    )
    result = PriceListOut.model_validate(price_list)
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.get(
    "/{price_list_id}",
    response_model=PriceListOut,
    summary="Get one price list",
    responses={404: {"description": "Price list not found."}},
)
def get_price_list(
    price_list_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
    include_products: Annotated[bool, Query()] = True,
) -> PriceListOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    response.headers.update(etag_headers(price_list.version))
    counts = None if include_products else service.range_counts(price_list_id)
    return _price_list_out(price_list, include_products=include_products, counts=counts)


@price_lists_router.patch(
    "/{price_list_id}",
    response_model=PriceListOut,
    summary="Update a price list",
    responses={404: {"description": "Price list not found."}},
)
def update_price_list(
    price_list_id: uuid.UUID,
    payload: PriceListUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    include_products: Annotated[bool, Query()] = True,
) -> PriceListOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    fields = payload.model_fields_set
    updated = service.update(
        actor=actor.login,
        price_list_id=price_list_id,
        name=payload.name,
        is_active=payload.is_active,
        currency_code=payload.currency_code if "currency_code" in fields else None,
        prices_include_tax=(payload.prices_include_tax if "prices_include_tax" in fields else None),
        ranges=(
            [_range_spec(price_range) for price_range in payload.ranges]
            if "ranges" in fields and payload.ranges is not None
            else None
        ),
        request_id=request_id(request),
    )
    counts = None if include_products else service.range_counts(price_list_id)
    result = _price_list_out(updated, include_products=include_products, counts=counts)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.post(
    "/{price_list_id}/ranges",
    response_model=PriceListRangeOut,
    status_code=201,
    summary="Add an effective range to a price list",
    responses={404: {"description": "Price list not found."}},
)
def add_price_list_range(
    price_list_id: uuid.UUID,
    payload: PriceListRangeCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PriceListRangeOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    price_range = service.add_range(
        actor=actor.login,
        price_list_id=price_list_id,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        request_id=request_id(request),
    )
    result = _range_out(price_range, counts=(0, 0))
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.patch(
    "/{price_list_id}/ranges/{range_id}",
    response_model=PriceListRangeOut,
    summary="Update one effective range's dates",
    responses={404: {"description": "Price list or range not found."}},
)
def update_price_list_range(
    price_list_id: uuid.UUID,
    range_id: uuid.UUID,
    payload: PriceListRangeUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PriceListRangeOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    fields = payload.model_fields_set
    updated = service.update_range(
        actor=actor.login,
        price_list_id=price_list_id,
        range_id=range_id,
        valid_from=payload.valid_from if "valid_from" in fields else UNSET,
        valid_to=payload.valid_to if "valid_to" in fields else UNSET,
        request_id=request_id(request),
    )
    counts = service.range_counts(price_list_id).get(range_id, (0, 0))
    result = _range_out(updated, counts=counts)
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.delete(
    "/{price_list_id}/ranges/{range_id}",
    status_code=204,
    summary="Remove an effective range from a price list",
    responses={404: {"description": "Price list or range not found."}},
)
def delete_price_list_range(
    price_list_id: uuid.UUID,
    range_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    service.delete_range(
        actor=actor.login,
        price_list_id=price_list_id,
        range_id=range_id,
        request_id=request_id(request),
    )
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=204, body={}, headers=headers)
    session.commit()
    return Response(status_code=204, headers=headers)


@price_lists_router.get(
    "/{price_list_id}/ranges/{range_id}/products",
    response_model=Page[PriceListProductOut],
    summary="List products in one price-list range (server paged and searched)",
    responses={404: {"description": "Price list or range not found."}},
)
def list_price_list_range_products(
    price_list_id: uuid.UUID,
    range_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
) -> Page[PriceListProductOut]:
    rows, total = PriceListService(session).list_range_products(
        price_list_id,
        range_id,
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([PriceListProductOut.model_validate(row) for row in rows], paging, total)


@price_lists_router.post(
    "/{price_list_id}/ranges/{range_id}/products",
    response_model=PriceListRangeProductsAddOut,
    status_code=201,
    summary="Bulk-add products to one price-list range",
    responses={404: {"description": "Price list or range not found."}},
)
def add_price_list_range_products(
    price_list_id: uuid.UUID,
    range_id: uuid.UUID,
    payload: PriceListRangeProductsAddRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PriceListRangeProductsAddOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    added, skipped = service.add_products(
        actor=actor.login,
        price_list_id=price_list_id,
        range_id=range_id,
        products=[_product_spec(row) for row in payload.products],
        request_id=request_id(request),
    )
    result = PriceListRangeProductsAddOut(
        added=[PriceListProductOut.model_validate(row) for row in added],
        skipped_product_ids=skipped,
    )
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.patch(
    "/{price_list_id}/ranges/{range_id}/products/{product_row_id}",
    response_model=PriceListProductOut,
    summary="Edit one product row's base price in place",
    responses={404: {"description": "Price list, range or product row not found."}},
)
def update_price_list_range_product(
    price_list_id: uuid.UUID,
    range_id: uuid.UUID,
    product_row_id: uuid.UUID,
    payload: PriceListRangeProductUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PriceListProductOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    row = service.update_product_price(
        actor=actor.login,
        price_list_id=price_list_id,
        range_id=range_id,
        product_row_id=product_row_id,
        unit_price=payload.unit_price,
        request_id=request_id(request),
    )
    result = PriceListProductOut.model_validate(row)
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.put(
    "/{price_list_id}/ranges/{range_id}/products/{product_row_id}/breaks",
    response_model=PriceListProductOut,
    summary="Replace a product row's quantity breaks as one unit",
    responses={404: {"description": "Price list, range or product row not found."}},
)
def update_price_list_range_product_breaks(
    price_list_id: uuid.UUID,
    range_id: uuid.UUID,
    product_row_id: uuid.UUID,
    payload: PriceListRangeProductBreaksUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PriceListProductOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    row = service.update_product_breaks(
        actor=actor.login,
        price_list_id=price_list_id,
        range_id=range_id,
        product_row_id=product_row_id,
        breaks=[_break_spec(break_row) for break_row in payload.breaks],
        request_id=request_id(request),
    )
    result = PriceListProductOut.model_validate(row)
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.delete(
    "/{price_list_id}/ranges/{range_id}/products/{product_row_id}",
    status_code=204,
    summary="Remove a product row from a price-list range",
    responses={404: {"description": "Price list, range or product row not found."}},
)
def delete_price_list_range_product(
    price_list_id: uuid.UUID,
    range_id: uuid.UUID,
    product_row_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    service.remove_product(
        actor=actor.login,
        price_list_id=price_list_id,
        range_id=range_id,
        product_row_id=product_row_id,
        request_id=request_id(request),
    )
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=204, body={}, headers=headers)
    session.commit()
    return Response(status_code=204, headers=headers)


@price_lists_router.post(
    "/{price_list_id}/deactivate",
    response_model=PriceListOut,
    summary="Deactivate a price list",
    responses={404: {"description": "Price list not found."}},
)
def deactivate_price_list(
    price_list_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> PriceListOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    updated = service.deactivate(
        actor=actor.login,
        price_list_id=price_list_id,
        request_id=request_id(request),
    )
    result = PriceListOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@price_lists_router.post(
    "/{price_list_id}/reprice",
    response_model=RepriceOut,
    summary="Reprice a list from its base-currency counterpart",
    responses={
        404: {"description": "Price list not found."},
        422: {
            "description": (
                "No base price list for the scope, no rate on the date, a "
                "ladder on a trade list, or the multi-currency flag is off."
            )
        },
    },
)
def reprice_price_list(
    price_list_id: uuid.UUID,
    payload: RepriceRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> RepriceOut:
    """Reprice from the base-currency list of the same scope (32B section 8).

    Needs an Idempotency-Key and If-Match on the list's version. A dry run
    consumes both and writes nothing.
    """
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    require_if_match(request, price_list.version)
    outcome = service.reprice(
        actor=actor.login,
        price_list_id=price_list_id,
        rate=payload.rate,
        rate_date=payload.rate_date,
        dry_run=payload.dry_run,
        price_point_rounding=payload.price_point_rounding,
        request_id=request_id(request),
    )
    result = RepriceOut.model_validate(outcome)
    headers = etag_headers(price_list.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Discounts
# ---------------------------------------------------------------------------


@discounts_router.get("", response_model=Page[DiscountOut], summary="List discounts")
def list_discounts(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[DiscountOut]:
    rows, total = DiscountService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([DiscountOut.model_validate(row) for row in rows], paging, total)


@discounts_router.post("", response_model=DiscountOut, status_code=201, summary="Create a discount")
def create_discount(
    payload: DiscountCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DiscountOut:
    row = DiscountService(session).create(
        actor=actor.login,
        scope_type=payload.scope_type,
        product_id=payload.product_id,
        product_type_code=payload.product_type_code,
        category_code=payload.category_code,
        discount_pct=payload.discount_pct,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DiscountOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@discounts_router.get(
    "/{discount_id}",
    response_model=DiscountOut,
    summary="Get one discount",
    responses={404: {"description": "Discount not found."}},
)
def get_discount(
    discount_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
) -> DiscountOut:
    row = DiscountService(session).get(discount_id)
    response.headers.update(etag_headers(row.version))
    return DiscountOut.model_validate(row)


@discounts_router.patch(
    "/{discount_id}",
    response_model=DiscountOut,
    summary="Update a discount",
    responses={404: {"description": "Discount not found."}},
)
def update_discount(
    discount_id: uuid.UUID,
    payload: DiscountUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> DiscountOut:
    service = DiscountService(session)
    row = service.get(discount_id)
    _require_if_match_when_present(request, row.version)
    fields = payload.model_fields_set
    updated = service.update(
        actor=actor.login,
        discount_id=discount_id,
        scope_type=payload.scope_type,
        product_id=payload.product_id if "product_id" in fields else UNSET,
        product_type_code=(payload.product_type_code if "product_type_code" in fields else UNSET),
        category_code=payload.category_code if "category_code" in fields else UNSET,
        discount_pct=payload.discount_pct,
        valid_from=payload.valid_from if "valid_from" in fields else UNSET,
        valid_to=payload.valid_to if "valid_to" in fields else UNSET,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = DiscountOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@discounts_router.post(
    "/{discount_id}/deactivate",
    response_model=DiscountOut,
    summary="Deactivate a discount",
    responses={404: {"description": "Discount not found."}},
)
def deactivate_discount(
    discount_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> DiscountOut:
    service = DiscountService(session)
    row = service.get(discount_id)
    _require_if_match_when_present(request, row.version)
    updated = service.deactivate(
        actor=actor.login,
        discount_id=discount_id,
        request_id=request_id(request),
    )
    result = DiscountOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# ---------------------------------------------------------------------------
# Pricing preview (O2C-15: same service order entry uses)
# ---------------------------------------------------------------------------


@pricing_router.post(
    "/preview",
    response_model=PricingPreviewOut,
    summary="Preview a price resolution",
    responses={
        404: {"description": "Product, customer or price list not found."},
    },
)
def preview_pricing(
    payload: PricingPreviewRequest,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
) -> PricingPreviewOut:
    """Resolve one line through ``PricingService`` without writing anything."""

    product = session.get(Product, payload.product_id)
    if product is None:
        raise NotFoundError("Product not found.")
    customer = None
    if payload.customer_id is not None:
        customer = session.get(Customer, payload.customer_id)
        if customer is None:
            raise NotFoundError("Customer not found.")
    header_price_list = None
    if payload.header_price_list_id is not None:
        header_price_list = PriceListService(session).get(payload.header_price_list_id)
        if header_price_list.customer_id is not None:
            raise UnprocessableError(
                "A customer-specific price structure cannot be selected as a header price list.",
                details={"field": "price_list_id", "reason": "customer_price_list_not_selectable"},
            )
    resolution = PricingService(session).resolve(
        product,
        customer,
        payload.quantity,
        header_price_list,
        payload.document_date,
        line_override_price=payload.line_override_price,
        line_override_discount_pct=payload.line_override_discount_pct,
    )
    return PricingPreviewOut(
        unit_price=resolution.unit_price,
        discount_pct=resolution.discount_pct,
        line_total=resolution.line_total,
        source=resolution.source,
        matched_min_qty=resolution.matched_min_qty,
        price_list_id=resolution.price_list_id,
        price_list_name=resolution.price_list_name,
        price_list_currency_code=resolution.price_list_currency_code,
        prices_include_tax=resolution.prices_include_tax,
    )
