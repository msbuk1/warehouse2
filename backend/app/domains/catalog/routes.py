"""Catalog API routes for units of measure, products, categories and types.

Product categories and types reuse the ``catalog:product:view`` and
``catalog:product:edit`` scopes because they exist only to describe a product;
ADR 0024 records the decision.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import Row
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
from app.domains.catalog.models import Product
from app.domains.catalog.schemas import (
    BarcodeLookupOut,
    ItemSupplierCreateRequest,
    ItemSupplierOut,
    ItemSupplierUpdateRequest,
    ProductBarcodeCreateRequest,
    ProductBarcodeOut,
    ProductCategoryCreateRequest,
    ProductCategoryOut,
    ProductCategoryUpdateRequest,
    ProductCreateRequest,
    ProductOut,
    ProductTypeCreateRequest,
    ProductTypeOut,
    ProductTypeUpdateRequest,
    ProductUpdateRequest,
    QuantityValidationOut,
    QuantityValidationRequest,
    SupplierItemCreateRequest,
    SupplierItemOut,
    UomCreateRequest,
    UomOut,
    UomUpdateRequest,
)
from app.domains.catalog.service import (
    SUPPLIER_PRICE_PERMISSION,
    ItemSupplierService,
    ProductBarcodeService,
    ProductCategoryService,
    ProductService,
    ProductTypeService,
    SupplierItemRow,
    UomService,
)

uoms_router = APIRouter(prefix="/uoms", tags=["catalog"])
product_categories_router = APIRouter(prefix="/product-categories", tags=["catalog"])
product_types_router = APIRouter(prefix="/product-types", tags=["catalog"])
products_router = APIRouter(prefix="/products", tags=["catalog"])
supplier_items_router = APIRouter(prefix="/supplier-items", tags=["catalog"])


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _product_out(session: Session, product: Product) -> ProductOut:
    """Product view with the derived default supplier (P2I-36)."""

    result = ProductOut.model_validate(product)
    return result.model_copy(
        update={"default_supplier_id": ItemSupplierService(session).default_supplier_id(product.id)}
    )


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


# --------------------------------------------------------------------------
# Units of measure
# --------------------------------------------------------------------------


@uoms_router.get("", response_model=Page[UomOut], summary="List units of measure")
def list_uoms(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[UomOut]:
    uoms, total = UomService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([UomOut.model_validate(uom) for uom in uoms], paging, total)


@uoms_router.post("", response_model=UomOut, status_code=201, summary="Create a unit of measure")
def create_uom(
    payload: UomCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UomOut:
    uom = UomService(session).create(
        actor=actor.login,
        code=payload.code,
        description=payload.description,
        precision=payload.precision,
        base_uom_id=payload.base_uom_id,
        conversion_factor=payload.conversion_factor,
        request_id=request_id(request),
    )
    result = UomOut.model_validate(uom)
    headers = etag_headers(uom.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@uoms_router.get(
    "/{uom_id}",
    response_model=UomOut,
    summary="Get one unit of measure",
    responses={404: {"description": "Unit of measure not found."}},
)
def get_uom(
    uom_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:view"))],
) -> UomOut:
    uom = UomService(session).get(uom_id)
    response.headers.update(etag_headers(uom.version))
    return UomOut.model_validate(uom)


@uoms_router.patch(
    "/{uom_id}",
    response_model=UomOut,
    summary="Update a unit of measure",
    responses={404: {"description": "Unit of measure not found."}},
)
def update_uom(
    uom_id: uuid.UUID,
    payload: UomUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> UomOut:
    service = UomService(session)
    uom = service.get(uom_id)
    require_if_match(request, uom.version)
    uom = service.update(
        actor=actor.login,
        uom_id=uom_id,
        description=payload.description,
        precision=payload.precision,
        base_uom_id=payload.base_uom_id,
        conversion_factor=payload.conversion_factor,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = UomOut.model_validate(uom)
    headers = etag_headers(uom.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@uoms_router.post(
    "/{uom_id}/validate-quantity",
    response_model=QuantityValidationOut,
    summary="Validate a quantity against the UoM precision",
)
def validate_uom_quantity(
    uom_id: uuid.UUID,
    payload: QuantityValidationRequest,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:uom:view"))],
) -> QuantityValidationOut:
    service = UomService(session)
    quantity = service.validate_quantity(uom_id=uom_id, value=payload.value)
    uom = service.get(uom_id)
    return QuantityValidationOut(value=quantity, precision=uom.precision, uom=uom.code)


# --------------------------------------------------------------------------
# Product categories
# --------------------------------------------------------------------------


@product_categories_router.get(
    "", response_model=Page[ProductCategoryOut], summary="List product categories"
)
def list_product_categories(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[ProductCategoryOut]:
    categories, total = ProductCategoryService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page(
        [ProductCategoryOut.model_validate(category) for category in categories], paging, total
    )


@product_categories_router.post(
    "",
    response_model=ProductCategoryOut,
    status_code=201,
    summary="Create a product category",
)
def create_product_category(
    payload: ProductCategoryCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductCategoryOut:
    category = ProductCategoryService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        description=payload.description,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ProductCategoryOut.model_validate(category)
    headers = etag_headers(category.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@product_categories_router.get(
    "/{category_id}",
    response_model=ProductCategoryOut,
    summary="Get one product category",
    responses={404: {"description": "Product category not found."}},
)
def get_product_category(
    category_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
) -> ProductCategoryOut:
    category = ProductCategoryService(session).get(category_id)
    response.headers.update(etag_headers(category.version))
    return ProductCategoryOut.model_validate(category)


@product_categories_router.patch(
    "/{category_id}",
    response_model=ProductCategoryOut,
    summary="Update a product category",
    responses={404: {"description": "Product category not found."}},
)
def update_product_category(
    category_id: uuid.UUID,
    payload: ProductCategoryUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductCategoryOut:
    service = ProductCategoryService(session)
    category = service.get(category_id)
    require_if_match(request, category.version)
    category = service.update(
        actor=actor.login,
        category_id=category_id,
        code=payload.code,
        name=payload.name,
        description=payload.description,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ProductCategoryOut.model_validate(category)
    headers = etag_headers(category.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Product types
# --------------------------------------------------------------------------


@product_types_router.get("", response_model=Page[ProductTypeOut], summary="List product types")
def list_product_types(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[ProductTypeOut]:
    product_types, total = ProductTypeService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page(
        [ProductTypeOut.model_validate(product_type) for product_type in product_types],
        paging,
        total,
    )


@product_types_router.post(
    "", response_model=ProductTypeOut, status_code=201, summary="Create a product type"
)
def create_product_type(
    payload: ProductTypeCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductTypeOut:
    product_type = ProductTypeService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        requires_refrigeration=payload.requires_refrigeration,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ProductTypeOut.model_validate(product_type)
    headers = etag_headers(product_type.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@product_types_router.get(
    "/{type_id}",
    response_model=ProductTypeOut,
    summary="Get one product type",
    responses={404: {"description": "Product type not found."}},
)
def get_product_type(
    type_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
) -> ProductTypeOut:
    product_type = ProductTypeService(session).get(type_id)
    response.headers.update(etag_headers(product_type.version))
    return ProductTypeOut.model_validate(product_type)


@product_types_router.patch(
    "/{type_id}",
    response_model=ProductTypeOut,
    summary="Update a product type",
    responses={404: {"description": "Product type not found."}},
)
def update_product_type(
    type_id: uuid.UUID,
    payload: ProductTypeUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductTypeOut:
    service = ProductTypeService(session)
    product_type = service.get(type_id)
    require_if_match(request, product_type.version)
    product_type = service.update(
        actor=actor.login,
        type_id=type_id,
        code=payload.code,
        name=payload.name,
        requires_refrigeration=payload.requires_refrigeration,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = ProductTypeOut.model_validate(product_type)
    headers = etag_headers(product_type.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Products
# --------------------------------------------------------------------------


@products_router.get("", response_model=Page[ProductOut], summary="List products")
def list_products(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
    category: Annotated[str | None, Query(max_length=10)] = None,
    type: Annotated[str | None, Query(max_length=20)] = None,
    category_id: Annotated[uuid.UUID | None, Query()] = None,
    type_id: Annotated[uuid.UUID | None, Query()] = None,
    uom_id: Annotated[uuid.UUID | None, Query()] = None,
) -> Page[ProductOut]:
    products, total = ProductService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        category=category,
        type_code=type,
        category_id=category_id,
        type_id=type_id,
        uom_id=uom_id,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([_product_out(session, product) for product in products], paging, total)


@products_router.post("", response_model=ProductOut, status_code=201, summary="Create a product")
def create_product(
    payload: ProductCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductOut:
    product = ProductService(session).create(
        actor=actor.login,
        sku=payload.sku,
        description=payload.description,
        category_id=payload.category_id,
        type_id=payload.type_id,
        uom_id=payload.uom_id,
        retail_price=payload.retail_price,
        lead_time_days=payload.lead_time_days,
        net_weight_kg=payload.net_weight_kg,
        gross_weight_kg=payload.gross_weight_kg,
        unit_volume_m3=payload.unit_volume_m3,
        lot_tracked=payload.lot_tracked,
        lot_policy=payload.lot_policy,
        serial_tracked=payload.serial_tracked,
        expiry_tracked=payload.expiry_tracked,
        sales_uom_id=payload.sales_uom_id,
        sales_uom_conversion=payload.sales_uom_conversion,
        vat_code_id=payload.vat_code_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _product_out(session, product)
    headers = etag_headers(product.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@products_router.get(
    "/by-barcode",
    response_model=BarcodeLookupOut,
    summary="Look up a product by barcode",
    responses={404: {"description": "No product found for barcode."}},
)
def lookup_product_by_barcode(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
    barcode: Annotated[str, Query(min_length=1, max_length=100)],
    uom_id: Annotated[uuid.UUID | None, Query()] = None,
) -> BarcodeLookupOut:
    # Registered before /{product_id} so "by-barcode" is never captured as an id.
    row, product = ProductBarcodeService(session).lookup(barcode=barcode, uom_id=uom_id)
    return BarcodeLookupOut(
        barcode_id=row.id,
        barcode=row.barcode,
        barcode_uom_id=row.uom_id,
        is_primary=row.is_primary,
        product_id=product.id,
        sku=product.sku,
        description=product.description,
        product_uom_id=product.uom_id,
    )


@products_router.get(
    "/{product_id}",
    response_model=ProductOut,
    summary="Get one product",
    responses={404: {"description": "Product not found."}},
)
def get_product(
    product_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
) -> ProductOut:
    product = ProductService(session).get(product_id)
    response.headers.update(etag_headers(product.version))
    return _product_out(session, product)


@products_router.patch(
    "/{product_id}",
    response_model=ProductOut,
    summary="Update a product",
    responses={404: {"description": "Product not found."}},
)
def update_product(
    product_id: uuid.UUID,
    payload: ProductUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductOut:
    service = ProductService(session)
    product = service.get(product_id)
    require_if_match(request, product.version)
    product = service.update(
        actor=actor.login,
        product_id=product_id,
        sku=payload.sku,
        description=payload.description,
        category_id=payload.category_id,
        type_id=payload.type_id,
        uom_id=payload.uom_id,
        retail_price=payload.retail_price,
        lead_time_days=payload.lead_time_days,
        net_weight_kg=payload.net_weight_kg,
        gross_weight_kg=payload.gross_weight_kg,
        unit_volume_m3=payload.unit_volume_m3,
        lot_tracked=payload.lot_tracked,
        lot_policy=payload.lot_policy,
        serial_tracked=payload.serial_tracked,
        expiry_tracked=payload.expiry_tracked,
        sales_uom_id=payload.sales_uom_id,
        sales_uom_conversion=payload.sales_uom_conversion,
        vat_code_id=payload.vat_code_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _product_out(session, product)
    headers = etag_headers(product.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Product barcodes (P2I-37)
# --------------------------------------------------------------------------


@products_router.get(
    "/{product_id}/barcodes",
    response_model=Page[ProductBarcodeOut],
    summary="List a product's barcodes",
    responses={404: {"description": "Product not found."}},
)
def list_product_barcodes(
    product_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
) -> Page[ProductBarcodeOut]:
    rows = ProductBarcodeService(session).list_for_product(product_id)
    page_rows = rows[paging.offset : paging.offset + paging.limit]
    return _page([ProductBarcodeOut.model_validate(row) for row in page_rows], paging, len(rows))


@products_router.post(
    "/{product_id}/barcodes",
    response_model=ProductBarcodeOut,
    status_code=201,
    summary="Add a barcode to a product",
    responses={404: {"description": "Product not found."}},
)
def create_product_barcode(
    product_id: uuid.UUID,
    payload: ProductBarcodeCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ProductBarcodeOut:
    row = ProductBarcodeService(session).create(
        actor=actor.login,
        product_id=product_id,
        barcode=payload.barcode,
        uom_id=payload.uom_id,
        is_primary=payload.is_primary,
        request_id=request_id(request),
    )
    result = ProductBarcodeOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@products_router.delete(
    "/{product_id}/barcodes/{barcode_id}",
    status_code=204,
    summary="Remove a barcode from a product",
    responses={404: {"description": "Product barcode not found."}},
)
def delete_product_barcode(
    product_id: uuid.UUID,
    barcode_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> Response:
    ProductBarcodeService(session).delete(
        actor=actor.login,
        product_id=product_id,
        barcode_id=barcode_id,
        request_id=request_id(request),
    )
    idempotency.complete(status_code=204, body={})
    session.commit()
    return Response(status_code=204)


# --------------------------------------------------------------------------
# Product suppliers (P2I-36)
# --------------------------------------------------------------------------


@products_router.get(
    "/{product_id}/suppliers",
    response_model=Page[ItemSupplierOut],
    summary="List a product's suppliers",
    responses={404: {"description": "Product not found."}},
)
def list_item_suppliers(
    product_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
) -> Page[ItemSupplierOut]:
    rows = ItemSupplierService(session).list_for_product(product_id)
    page_rows = rows[paging.offset : paging.offset + paging.limit]
    return _page([ItemSupplierOut.model_validate(row) for row in page_rows], paging, len(rows))


@products_router.post(
    "/{product_id}/suppliers",
    response_model=ItemSupplierOut,
    status_code=201,
    summary="Link a supplier to a product",
    responses={404: {"description": "Product not found."}},
)
def create_item_supplier(
    product_id: uuid.UUID,
    payload: ItemSupplierCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ItemSupplierOut:
    row = ItemSupplierService(session).create(
        actor=actor.login,
        product_id=product_id,
        **payload.model_dump(),
        can_edit_price=actor.has_permission(SUPPLIER_PRICE_PERMISSION),
        request_id=request_id(request),
    )
    result = ItemSupplierOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@products_router.patch(
    "/{product_id}/suppliers/{link_id}",
    response_model=ItemSupplierOut,
    summary="Update a product supplier link",
    responses={404: {"description": "Item supplier not found."}},
)
def update_item_supplier(
    product_id: uuid.UUID,
    link_id: uuid.UUID,
    payload: ItemSupplierUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ItemSupplierOut:
    service = ItemSupplierService(session)
    row = service.get(link_id)
    require_if_match(request, row.version)
    row = service.update(
        actor=actor.login,
        product_id=product_id,
        link_id=link_id,
        changes=payload.model_dump(exclude_unset=True),
        can_edit_price=actor.has_permission(SUPPLIER_PRICE_PERMISSION),
        request_id=request_id(request),
    )
    result = ItemSupplierOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@products_router.post(
    "/{product_id}/suppliers/{link_id}/deactivate",
    response_model=ItemSupplierOut,
    summary="Deactivate a product supplier link",
    responses={404: {"description": "Item supplier not found."}},
)
def deactivate_item_supplier(
    product_id: uuid.UUID,
    link_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> ItemSupplierOut:
    service = ItemSupplierService(session)
    row = service.get(link_id)
    _require_if_match_when_present(request, row.version)
    row = service.deactivate(
        actor=actor.login,
        product_id=product_id,
        link_id=link_id,
        request_id=request_id(request),
    )
    result = ItemSupplierOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Supplier items (SIT-01): the same records, for every product and supplier
# --------------------------------------------------------------------------


def _supplier_items_out(
    service: ItemSupplierService, rows: Sequence[Row[SupplierItemRow]]
) -> list[SupplierItemOut]:
    repeats = service.repeated_part_numbers([row[0] for row in rows])
    return [
        SupplierItemOut(
            **ItemSupplierOut.model_validate(item).model_dump(),
            product_sku=sku,
            product_description=description,
            supplier_code=code,
            supplier_name=name,
            repeated_part_number_skus=repeats.get(item.id, []),
        )
        for item, sku, description, code, name in rows
    ]


@supplier_items_router.get(
    "", response_model=Page[SupplierItemOut], summary="List and search supplier items"
)
def list_supplier_items(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    supplier_id: Annotated[uuid.UUID | None, Query()] = None,
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[SupplierItemOut]:
    service = ItemSupplierService(session)
    rows, total = service.search_items(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        supplier_id=supplier_id,
        product_id=product_id,
        is_active=is_active,
        sort=paging.sort,
    )
    return _page(_supplier_items_out(service, rows), paging, total)


@supplier_items_router.get(
    "/{item_id}",
    response_model=SupplierItemOut,
    summary="Read one supplier item",
    responses={404: {"description": "Supplier item not found."}},
)
def get_supplier_item(
    item_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:view"))],
) -> SupplierItemOut:
    service = ItemSupplierService(session)
    result = _supplier_items_out(service, [service.get_with_names(item_id)])[0]
    response.headers.update(etag_headers(result.version))
    return result


@supplier_items_router.post(
    "", response_model=SupplierItemOut, status_code=201, summary="Create a supplier item"
)
def create_supplier_item(
    payload: SupplierItemCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SupplierItemOut:
    service = ItemSupplierService(session)
    row = service.create(
        actor=actor.login,
        **payload.model_dump(),
        can_edit_price=actor.has_permission(SUPPLIER_PRICE_PERMISSION),
        request_id=request_id(request),
    )
    result = _supplier_items_out(service, [service.get_with_names(row.id)])[0]
    headers = etag_headers(row.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@supplier_items_router.patch(
    "/{item_id}",
    response_model=SupplierItemOut,
    summary="Update a supplier item",
    responses={404: {"description": "Supplier item not found."}},
)
def update_supplier_item(
    item_id: uuid.UUID,
    payload: ItemSupplierUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("catalog:product:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SupplierItemOut:
    service = ItemSupplierService(session)
    require_if_match(request, service.get(item_id).version)
    row = service.update(
        actor=actor.login,
        link_id=item_id,
        changes=payload.model_dump(exclude_unset=True),
        can_edit_price=actor.has_permission(SUPPLIER_PRICE_PERMISSION),
        request_id=request_id(request),
    )
    result = _supplier_items_out(service, [service.get_with_names(row.id)])[0]
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
