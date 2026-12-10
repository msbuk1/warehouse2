"""Customer pricing API routes (feature 14, O2C-07..15).

Every route declares its ``sales:pricing:*`` scope. Writes require an
Idempotency-Key; single-record GETs carry an ETag and PATCHes enforce
If-Match when the caller sends one (the frontend sends it only when its
read returned one). Deactivation is a POST that only flips ``is_active``
— there is intentionally no DELETE route (X-20). ``POST /pricing/preview``
is the read-only half of the one resolution entry point: it runs
``PricingService.resolve`` exactly as order entry will, and writes
nothing, so it needs no idempotency key.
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
from app.core.errors import NotFoundError
from app.domains.catalog.models import Product
from app.domains.finance.ledger.determination import UNSET
from app.domains.partners.models import Customer
from app.domains.sales.pricing.schemas import (
    CustomerPriceCreateRequest,
    CustomerPriceOut,
    CustomerPriceUpdateRequest,
    DiscountCreateRequest,
    DiscountOut,
    DiscountUpdateRequest,
    PriceListCreateRequest,
    PriceListLineInput,
    PriceListOut,
    PriceListUpdateRequest,
    PricingPreviewOut,
    PricingPreviewRequest,
)
from app.domains.sales.pricing.service import (
    CustomerPriceService,
    DiscountService,
    PriceListLineSpec,
    PriceListService,
    PricingService,
)

price_lists_router = APIRouter(prefix="/price-lists", tags=["pricing"])
customer_prices_router = APIRouter(prefix="/customer-prices", tags=["pricing"])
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


def _line_spec(line: PriceListLineInput) -> PriceListLineSpec:
    return PriceListLineSpec(
        product_id=line.product_id,
        min_qty=line.min_qty,
        unit_price=line.unit_price,
        valid_from=line.valid_from,
        valid_to=line.valid_to,
        is_active=line.is_active,
    )


# ---------------------------------------------------------------------------
# Price lists
# ---------------------------------------------------------------------------


@price_lists_router.get("", response_model=Page[PriceListOut], summary="List price lists")
def list_price_lists(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[PriceListOut]:
    rows, total = PriceListService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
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
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        is_active=payload.is_active,
        lines=[_line_spec(line) for line in payload.lines],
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
) -> PriceListOut:
    price_list = PriceListService(session).get(price_list_id)
    response.headers.update(etag_headers(price_list.version))
    return PriceListOut.model_validate(price_list)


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
) -> PriceListOut:
    service = PriceListService(session)
    price_list = service.get(price_list_id)
    _require_if_match_when_present(request, price_list.version)
    fields = payload.model_fields_set
    updated = service.update(
        actor=actor.login,
        price_list_id=price_list_id,
        name=payload.name,
        valid_from=payload.valid_from if "valid_from" in fields else UNSET,
        valid_to=payload.valid_to if "valid_to" in fields else UNSET,
        is_active=payload.is_active,
        lines=(
            [_line_spec(line) for line in payload.lines]
            if "lines" in fields and payload.lines is not None
            else None
        ),
        request_id=request_id(request),
    )
    result = PriceListOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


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


# ---------------------------------------------------------------------------
# Customer prices
# ---------------------------------------------------------------------------


@customer_prices_router.get(
    "", response_model=Page[CustomerPriceOut], summary="List customer prices"
)
def list_customer_prices(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[CustomerPriceOut]:
    rows, total = CustomerPriceService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([CustomerPriceOut.model_validate(row) for row in rows], paging, total)


@customer_prices_router.post(
    "", response_model=CustomerPriceOut, status_code=201, summary="Create a customer price"
)
def create_customer_price(
    payload: CustomerPriceCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerPriceOut:
    row = CustomerPriceService(session).create(
        actor=actor.login,
        customer_id=payload.customer_id,
        product_id=payload.product_id,
        min_qty=payload.min_qty,
        unit_price=payload.unit_price,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = CustomerPriceOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customer_prices_router.get(
    "/{customer_price_id}",
    response_model=CustomerPriceOut,
    summary="Get one customer price",
    responses={404: {"description": "Customer price not found."}},
)
def get_customer_price(
    customer_price_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:view"))],
) -> CustomerPriceOut:
    row = CustomerPriceService(session).get(customer_price_id)
    response.headers.update(etag_headers(row.version))
    return CustomerPriceOut.model_validate(row)


@customer_prices_router.patch(
    "/{customer_price_id}",
    response_model=CustomerPriceOut,
    summary="Update a customer price",
    responses={404: {"description": "Customer price not found."}},
)
def update_customer_price(
    customer_price_id: uuid.UUID,
    payload: CustomerPriceUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerPriceOut:
    service = CustomerPriceService(session)
    row = service.get(customer_price_id)
    _require_if_match_when_present(request, row.version)
    fields = payload.model_fields_set
    updated = service.update(
        actor=actor.login,
        customer_price_id=customer_price_id,
        customer_id=payload.customer_id,
        product_id=payload.product_id,
        min_qty=payload.min_qty,
        unit_price=payload.unit_price,
        valid_from=payload.valid_from if "valid_from" in fields else UNSET,
        valid_to=payload.valid_to if "valid_to" in fields else UNSET,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = CustomerPriceOut.model_validate(updated)
    headers = etag_headers(updated.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customer_prices_router.post(
    "/{customer_price_id}/deactivate",
    response_model=CustomerPriceOut,
    summary="Deactivate a customer price",
    responses={404: {"description": "Customer price not found."}},
)
def deactivate_customer_price(
    customer_price_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("sales:pricing:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    payload: _DeactivateBody | None = None,
) -> CustomerPriceOut:
    service = CustomerPriceService(session)
    row = service.get(customer_price_id)
    _require_if_match_when_present(request, row.version)
    updated = service.deactivate(
        actor=actor.login,
        customer_price_id=customer_price_id,
        request_id=request_id(request),
    )
    result = CustomerPriceOut.model_validate(updated)
    headers = etag_headers(updated.version)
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
        product_type_id=payload.product_type_id,
        category_id=payload.category_id,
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
        product_type_id=payload.product_type_id if "product_type_id" in fields else UNSET,
        category_id=payload.category_id if "category_id" in fields else UNSET,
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
        customer_price_id=resolution.customer_price_id,
    )
