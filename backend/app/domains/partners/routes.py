"""Partner API routes: suppliers, customers, groups, terms and bank details.

Every route declares its ``partners:*`` scope. Writes require an
Idempotency-Key; entity PATCHes require If-Match against the current
version, like the catalog routes. Deactivation is a POST that only flips
``is_active`` — there is intentionally no DELETE route (X-20).

Bank details are the exception to the stored-response rule: the
idempotency record completes with masked values, never plaintext, so a
replay returns the masked snapshot while the encrypted row stays the
source of truth behind the permissioned GET (X-16, R2R-28).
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
from app.domains.finance.ledger.determination import UNSET
from app.domains.identity.sensitive import mask_value
from app.domains.partners.incoterms import INCOTERM_FIELDS, IncotermChoice, IncotermService
from app.domains.partners.models import Customer, CustomerDeliveryAddress, Supplier
from app.domains.partners.schemas import (
    BankDetailsOut,
    BankDetailsUpdateRequest,
    CustomerBankDetailsOut,
    CustomerCreateRequest,
    CustomerDeliveryAddressCreateRequest,
    CustomerDeliveryAddressOut,
    CustomerDeliveryAddressUpdateRequest,
    CustomerGroupCreateRequest,
    CustomerGroupOut,
    CustomerGroupUpdateRequest,
    CustomerOut,
    CustomerUpdateRequest,
    IncotermOut,
    IncotermUpdateRequest,
    PaymentMethodCreateRequest,
    PaymentMethodOut,
    PaymentMethodUpdateRequest,
    PaymentTermCreateRequest,
    PaymentTermOut,
    PaymentTermUpdateRequest,
    SupplierCreateRequest,
    SupplierOut,
    SupplierUpdateRequest,
)
from app.domains.partners.service import (
    ADDRESS_FIELDS,
    CustomerBankDetailsService,
    CustomerDeliveryAddressService,
    CustomerGroupService,
    CustomerService,
    PaymentMethodService,
    PaymentTermService,
    SupplierBankDetailsService,
    SupplierService,
    mask_account_number,
    row_has_bank_details,
)

suppliers_router = APIRouter(prefix="/suppliers", tags=["partners"])
customers_router = APIRouter(prefix="/customers", tags=["partners"])
customer_groups_router = APIRouter(prefix="/customer-groups", tags=["partners"])
incoterms_router = APIRouter(prefix="/incoterms", tags=["partners"])
payment_terms_router = APIRouter(prefix="/payment-terms", tags=["partners"])
payment_methods_router = APIRouter(prefix="/payment-methods", tags=["partners"])


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _page[T](data: list[T], paging: PaginationParams, total: int) -> Page[T]:
    return Page[T](
        data=data,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


def _supplier_out(session: Session, supplier: Supplier, cipher: FieldCipher) -> SupplierOut:
    """Build the API view of a supplier with its masked bank summary."""

    row = SupplierService(session).get_bank_details_row(supplier.id)
    plaintext = (
        cipher.decrypt(row.account_number) if row is not None and row.account_number else None
    )
    result = SupplierOut.model_validate(supplier)
    return result.model_copy(
        update={
            "has_bank_details": row_has_bank_details(row),
            "account_number_masked": mask_account_number(plaintext),
        }
    )


def _customer_out(session: Session, customer: Customer, cipher: FieldCipher) -> CustomerOut:
    """Build the API view of a customer with its masked bank summary."""

    row = CustomerService(session).get_bank_details_row(customer.id)
    plaintext = (
        cipher.decrypt(row.account_number) if row is not None and row.account_number else None
    )
    result = CustomerOut.model_validate(customer)
    return result.model_copy(
        update={
            "has_bank_details": row_has_bank_details(row),
            "account_number_masked": mask_account_number(plaintext),
        }
    )


def _delivery_address_out(
    address: CustomerDeliveryAddress, customer: Customer
) -> CustomerDeliveryAddressOut:
    """Build the API view of a delivery address with its effective values."""

    return CustomerDeliveryAddressOut(
        id=address.id,
        customer_id=address.customer_id,
        code=address.code,
        name=address.name,
        same_as_billing=address.same_as_billing,
        is_default=address.is_default,
        is_active=address.is_active,
        **CustomerDeliveryAddressService.address_values(address, customer),
        version=address.version,
        created_by=address.created_by,
        updated_by=address.updated_by,
        created_at=address.created_at,
        updated_at=address.updated_at,
    )


def _supplied_address(
    payload: CustomerDeliveryAddressCreateRequest | CustomerDeliveryAddressUpdateRequest,
) -> dict[str, str | None]:
    return {
        field: getattr(payload, field)
        for field in ADDRESS_FIELDS
        if field in payload.model_fields_set
    }


def _require_if_match_when_present(request: Request, version: int) -> None:
    if request.headers.get("If-Match") is not None:
        require_if_match(request, version)


# --------------------------------------------------------------------------
# Suppliers
# --------------------------------------------------------------------------


@suppliers_router.get("", response_model=Page[SupplierOut], summary="List suppliers")
def list_suppliers(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:supplier:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[SupplierOut]:
    suppliers, total = SupplierService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    cipher = FieldCipher.from_settings(_settings(request))
    return _page(
        [_supplier_out(session, supplier, cipher) for supplier in suppliers], paging, total
    )


@suppliers_router.post("", response_model=SupplierOut, status_code=201, summary="Create a supplier")
def create_supplier(
    payload: SupplierCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:supplier:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SupplierOut:
    supplier = SupplierService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        payment_term_id=payload.payment_term_id,
        vat_registration_number=payload.vat_registration_number,
        tax_status=payload.tax_status,
        currency=payload.currency,
        email=payload.email,
        phone=payload.phone,
        lead_time_days=payload.lead_time_days,
        incoterm=IncotermChoice.from_fields(payload.model_dump()),
        address_line1=payload.address_line1,
        address_line2=payload.address_line2,
        city=payload.city,
        county=payload.county,
        postcode=payload.postcode,
        country_code=payload.country_code,
        vat_code_id=payload.vat_code_id,
        default_bank_account_id=payload.default_bank_account_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _supplier_out(session, supplier, FieldCipher.from_settings(_settings(request)))
    headers = etag_headers(supplier.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@suppliers_router.get(
    "/{supplier_id}",
    response_model=SupplierOut,
    summary="Get one supplier",
    responses={404: {"description": "Supplier not found."}},
)
def get_supplier(
    supplier_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:supplier:view"))],
) -> SupplierOut:
    supplier = SupplierService(session).get(supplier_id)
    result = _supplier_out(session, supplier, FieldCipher.from_settings(_settings(request)))
    response.headers.update(etag_headers(supplier.version))
    return result


@suppliers_router.patch(
    "/{supplier_id}",
    response_model=SupplierOut,
    summary="Update a supplier",
    responses={404: {"description": "Supplier not found."}},
)
def update_supplier(
    supplier_id: uuid.UUID,
    payload: SupplierUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:supplier:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SupplierOut:
    service = SupplierService(session)
    supplier = service.get(supplier_id)
    require_if_match(request, supplier.version)
    supplier = service.update(
        actor=actor.login,
        supplier_id=supplier_id,
        code=payload.code,
        name=payload.name,
        payment_term_id=payload.payment_term_id,
        vat_registration_number=payload.vat_registration_number,
        tax_status=payload.tax_status,
        currency=payload.currency,
        email=payload.email,
        phone=payload.phone,
        lead_time_days=payload.lead_time_days,
        incoterm=(
            IncotermChoice.from_fields(payload.model_dump())
            if INCOTERM_FIELDS & payload.model_fields_set
            else UNSET
        ),
        address_line1=payload.address_line1,
        address_line2=payload.address_line2,
        city=payload.city,
        county=payload.county,
        postcode=payload.postcode,
        country_code=payload.country_code,
        vat_code_id=payload.vat_code_id,
        default_bank_account_id=(
            payload.default_bank_account_id
            if "default_bank_account_id" in payload.model_fields_set
            else UNSET
        ),
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _supplier_out(session, supplier, FieldCipher.from_settings(_settings(request)))
    headers = etag_headers(supplier.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@suppliers_router.post(
    "/{supplier_id}/deactivate",
    response_model=SupplierOut,
    summary="Deactivate a supplier",
    responses={404: {"description": "Supplier not found."}},
)
def deactivate_supplier(
    supplier_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:supplier:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> SupplierOut:
    service = SupplierService(session)
    supplier = service.get(supplier_id)
    _require_if_match_when_present(request, supplier.version)
    supplier = service.deactivate(
        actor=actor.login,
        supplier_id=supplier_id,
        request_id=request_id(request),
    )
    result = _supplier_out(session, supplier, FieldCipher.from_settings(_settings(request)))
    headers = etag_headers(supplier.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Supplier bank details (X-16, R2R-28)
# --------------------------------------------------------------------------


@suppliers_router.get(
    "/{supplier_id}/bank-details",
    response_model=BankDetailsOut,
    summary="Read full supplier bank details (audited)",
    responses={404: {"description": "Supplier not found."}},
)
def get_supplier_bank_details(
    supplier_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:banking:view"))],
) -> BankDetailsOut:
    service = SupplierBankDetailsService(session, FieldCipher.from_settings(_settings(request)))
    plain = service.read(actor=actor, supplier_id=supplier_id, request_id=request_id(request))
    row = service.get_row(supplier_id)
    result = BankDetailsOut(
        supplier_id=supplier_id,
        account_name=plain["account_name"],
        account_number=plain["account_number"],
        sort_code=plain["sort_code"],
        iban=plain["iban"],
        swift_bic=plain["swift_bic"],
        version=row.version if row is not None else None,
        created_at=row.created_at if row is not None else None,
        updated_at=row.updated_at if row is not None else None,
    )
    if row is not None:
        response.headers.update(etag_headers(row.version))
    return result


@suppliers_router.patch(
    "/{supplier_id}/bank-details",
    response_model=BankDetailsOut,
    summary="Update supplier bank details (audited)",
    responses={404: {"description": "Supplier not found."}},
)
def update_supplier_bank_details(
    supplier_id: uuid.UUID,
    payload: BankDetailsUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:banking:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> BankDetailsOut:
    service = SupplierBankDetailsService(session, FieldCipher.from_settings(_settings(request)))
    SupplierService(session).get(supplier_id)
    existing = service.get_row(supplier_id)
    if existing is not None:
        _require_if_match_when_present(request, existing.version)
    changes: dict[str, str | None] = payload.model_dump(exclude_unset=True)
    row, plain = service.upsert(
        actor=actor,
        supplier_id=supplier_id,
        changes=changes,
        request_id=request_id(request),
    )
    result = BankDetailsOut(
        supplier_id=supplier_id,
        account_name=plain["account_name"],
        account_number=plain["account_number"],
        sort_code=plain["sort_code"],
        iban=plain["iban"],
        swift_bic=plain["swift_bic"],
        version=row.version,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )
    # The stored idempotency response is masked: plaintext bank details
    # must never be written to the idempotency table (X-16).
    stored: dict[str, object] = result.model_dump(mode="json")
    for field in ("account_name", "account_number", "sort_code", "iban", "swift_bic"):
        stored[field] = mask_value(plain[field])
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=stored, headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Customers
# --------------------------------------------------------------------------


@customers_router.get("", response_model=Page[CustomerOut], summary="List customers")
def list_customers(
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
    credit_hold: Annotated[bool | None, Query()] = None,
) -> Page[CustomerOut]:
    customers, total = CustomerService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        credit_hold=credit_hold,
        sort=paging.sort,
        filter=paging.filter,
    )
    cipher = FieldCipher.from_settings(_settings(request))
    return _page(
        [_customer_out(session, customer, cipher) for customer in customers], paging, total
    )


@customers_router.post("", response_model=CustomerOut, status_code=201, summary="Create a customer")
def create_customer(
    payload: CustomerCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerOut:
    customer = CustomerService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        payment_term_id=payload.payment_term_id,
        credit_limit=payload.credit_limit,
        currency=payload.currency,
        vat_registration_number=payload.vat_registration_number,
        tax_status=payload.tax_status,
        customer_group_id=payload.customer_group_id,
        fulfilment_method_id=payload.fulfilment_method_id,
        credit_hold=payload.credit_hold,
        credit_warn_only=payload.credit_warn_only,
        email=payload.email,
        phone=payload.phone,
        address_line1=payload.address_line1,
        address_line2=payload.address_line2,
        city=payload.city,
        county=payload.county,
        postcode=payload.postcode,
        country_code=payload.country_code,
        vat_code_id=payload.vat_code_id,
        default_bank_account_id=payload.default_bank_account_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _customer_out(session, customer, FieldCipher.from_settings(_settings(request)))
    headers = etag_headers(customer.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customers_router.get(
    "/{customer_id}",
    response_model=CustomerOut,
    summary="Get one customer",
    responses={404: {"description": "Customer not found."}},
)
def get_customer(
    customer_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:view"))],
) -> CustomerOut:
    customer = CustomerService(session).get(customer_id)
    result = _customer_out(session, customer, FieldCipher.from_settings(_settings(request)))
    response.headers.update(etag_headers(customer.version))
    return result


@customers_router.patch(
    "/{customer_id}",
    response_model=CustomerOut,
    summary="Update a customer",
    responses={404: {"description": "Customer not found."}},
)
def update_customer(
    customer_id: uuid.UUID,
    payload: CustomerUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerOut:
    service = CustomerService(session)
    customer = service.get(customer_id)
    require_if_match(request, customer.version)
    customer = service.update(
        actor=actor.login,
        customer_id=customer_id,
        code=payload.code,
        name=payload.name,
        payment_term_id=payload.payment_term_id,
        credit_limit=payload.credit_limit,
        currency=payload.currency,
        vat_registration_number=payload.vat_registration_number,
        tax_status=payload.tax_status,
        customer_group_id=payload.customer_group_id,
        fulfilment_method_id=(
            payload.fulfilment_method_id
            if "fulfilment_method_id" in payload.model_fields_set
            else UNSET
        ),
        credit_hold=payload.credit_hold,
        credit_warn_only=payload.credit_warn_only,
        email=payload.email,
        phone=payload.phone,
        address_line1=payload.address_line1,
        address_line2=payload.address_line2,
        city=payload.city,
        county=payload.county,
        postcode=payload.postcode,
        country_code=payload.country_code,
        vat_code_id=payload.vat_code_id,
        default_bank_account_id=(
            payload.default_bank_account_id
            if "default_bank_account_id" in payload.model_fields_set
            else UNSET
        ),
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = _customer_out(session, customer, FieldCipher.from_settings(_settings(request)))
    headers = etag_headers(customer.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customers_router.post(
    "/{customer_id}/deactivate",
    response_model=CustomerOut,
    summary="Deactivate a customer",
    responses={404: {"description": "Customer not found."}},
)
def deactivate_customer(
    customer_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerOut:
    service = CustomerService(session)
    customer = service.get(customer_id)
    _require_if_match_when_present(request, customer.version)
    customer = service.deactivate(
        actor=actor.login,
        customer_id=customer_id,
        request_id=request_id(request),
    )
    result = _customer_out(session, customer, FieldCipher.from_settings(_settings(request)))
    headers = etag_headers(customer.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Customer delivery addresses (X-33, CDA-02, CDA-03)
# --------------------------------------------------------------------------


@customers_router.get(
    "/{customer_id}/delivery-addresses",
    response_model=Page[CustomerDeliveryAddressOut],
    summary="List a customer's delivery addresses",
    responses={404: {"description": "Customer not found."}},
)
def list_customer_delivery_addresses(
    customer_id: uuid.UUID,
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:view"))],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[CustomerDeliveryAddressOut]:
    customer = CustomerService(session).get(customer_id)
    addresses, total = CustomerDeliveryAddressService(session).list(
        customer_id,
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([_delivery_address_out(row, customer) for row in addresses], paging, total)


@customers_router.post(
    "/{customer_id}/delivery-addresses",
    response_model=CustomerDeliveryAddressOut,
    status_code=201,
    summary="Add a delivery address to a customer",
    responses={404: {"description": "Customer not found."}},
)
def create_customer_delivery_address(
    customer_id: uuid.UUID,
    payload: CustomerDeliveryAddressCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerDeliveryAddressOut:
    address = CustomerDeliveryAddressService(session).create(
        actor=actor.login,
        customer_id=customer_id,
        code=payload.code,
        name=payload.name,
        same_as_billing=payload.same_as_billing,
        is_default=payload.is_default,
        address=_supplied_address(payload),
        request_id=request_id(request),
    )
    result = _delivery_address_out(address, address.customer)
    headers = etag_headers(address.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customers_router.patch(
    "/{customer_id}/delivery-addresses/{address_id}",
    response_model=CustomerDeliveryAddressOut,
    summary="Update, deactivate or make default a customer's delivery address",
    responses={404: {"description": "Delivery address not found."}},
)
def update_customer_delivery_address(
    customer_id: uuid.UUID,
    address_id: uuid.UUID,
    payload: CustomerDeliveryAddressUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:customer:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerDeliveryAddressOut:
    service = CustomerDeliveryAddressService(session)
    version = service.get(customer_id, address_id).version
    require_if_match(request, version)
    address = service.update(
        actor=actor.login,
        customer_id=customer_id,
        address_id=address_id,
        expected_version=version,
        code=payload.code,
        name=payload.name,
        same_as_billing=payload.same_as_billing,
        is_default=payload.is_default,
        is_active=payload.is_active,
        address=_supplied_address(payload),
        request_id=request_id(request),
    )
    result = _delivery_address_out(address, address.customer)
    headers = etag_headers(address.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Customer bank details (X-16, R2R-28)
# --------------------------------------------------------------------------


@customers_router.get(
    "/{customer_id}/bank-details",
    response_model=CustomerBankDetailsOut,
    summary="Read full customer bank details (audited)",
    responses={404: {"description": "Customer not found."}},
)
def get_customer_bank_details(
    customer_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:banking:view"))],
) -> CustomerBankDetailsOut:
    service = CustomerBankDetailsService(session, FieldCipher.from_settings(_settings(request)))
    plain = service.read(actor=actor, customer_id=customer_id, request_id=request_id(request))
    row = service.get_row(customer_id)
    result = CustomerBankDetailsOut(
        customer_id=customer_id,
        account_name=plain["account_name"],
        account_number=plain["account_number"],
        sort_code=plain["sort_code"],
        iban=plain["iban"],
        swift_bic=plain["swift_bic"],
        version=row.version if row is not None else None,
        created_at=row.created_at if row is not None else None,
        updated_at=row.updated_at if row is not None else None,
    )
    if row is not None:
        response.headers.update(etag_headers(row.version))
    return result


@customers_router.patch(
    "/{customer_id}/bank-details",
    response_model=CustomerBankDetailsOut,
    summary="Update customer bank details (audited)",
    responses={404: {"description": "Customer not found."}},
)
def update_customer_bank_details(
    customer_id: uuid.UUID,
    payload: BankDetailsUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:banking:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerBankDetailsOut:
    service = CustomerBankDetailsService(session, FieldCipher.from_settings(_settings(request)))
    CustomerService(session).get(customer_id)
    existing = service.get_row(customer_id)
    if existing is not None:
        _require_if_match_when_present(request, existing.version)
    changes: dict[str, str | None] = payload.model_dump(exclude_unset=True)
    row, plain = service.upsert(
        actor=actor,
        customer_id=customer_id,
        changes=changes,
        request_id=request_id(request),
    )
    result = CustomerBankDetailsOut(
        customer_id=customer_id,
        account_name=plain["account_name"],
        account_number=plain["account_number"],
        sort_code=plain["sort_code"],
        iban=plain["iban"],
        swift_bic=plain["swift_bic"],
        version=row.version,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )
    # The stored idempotency response is masked: plaintext bank details
    # must never be written to the idempotency table (X-16).
    stored: dict[str, object] = result.model_dump(mode="json")
    for field in ("account_name", "account_number", "sort_code", "iban", "swift_bic"):
        stored[field] = mask_value(plain[field])
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=stored, headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Customer groups
# --------------------------------------------------------------------------


@customer_groups_router.get(
    "", response_model=Page[CustomerGroupOut], summary="List customer groups"
)
def list_customer_groups(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:customer-group:view"))
    ],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[CustomerGroupOut]:
    groups, total = CustomerGroupService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([CustomerGroupOut.model_validate(group) for group in groups], paging, total)


@customer_groups_router.post(
    "", response_model=CustomerGroupOut, status_code=201, summary="Create a customer group"
)
def create_customer_group(
    payload: CustomerGroupCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:customer-group:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerGroupOut:
    group = CustomerGroupService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        default_price_list_id=payload.default_price_list_id,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = CustomerGroupOut.model_validate(group)
    headers = etag_headers(group.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customer_groups_router.get(
    "/{group_id}",
    response_model=CustomerGroupOut,
    summary="Get one customer group",
    responses={404: {"description": "Customer group not found."}},
)
def get_customer_group(
    group_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:customer-group:view"))
    ],
) -> CustomerGroupOut:
    group = CustomerGroupService(session).get(group_id)
    response.headers.update(etag_headers(group.version))
    return CustomerGroupOut.model_validate(group)


@customer_groups_router.patch(
    "/{group_id}",
    response_model=CustomerGroupOut,
    summary="Update a customer group",
    responses={404: {"description": "Customer group not found."}},
)
def update_customer_group(
    group_id: uuid.UUID,
    payload: CustomerGroupUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:customer-group:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerGroupOut:
    service = CustomerGroupService(session)
    group = service.get(group_id)
    require_if_match(request, group.version)
    group = service.update(
        actor=actor.login,
        group_id=group_id,
        code=payload.code,
        name=payload.name,
        default_price_list_id=(
            payload.default_price_list_id
            if "default_price_list_id" in payload.model_fields_set
            else UNSET
        ),
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = CustomerGroupOut.model_validate(group)
    headers = etag_headers(group.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@customer_groups_router.post(
    "/{group_id}/deactivate",
    response_model=CustomerGroupOut,
    summary="Deactivate a customer group",
    responses={404: {"description": "Customer group not found."}},
)
def deactivate_customer_group(
    group_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:customer-group:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CustomerGroupOut:
    service = CustomerGroupService(session)
    group = service.get(group_id)
    _require_if_match_when_present(request, group.version)
    group = service.deactivate(
        actor=actor.login,
        group_id=group_id,
        request_id=request_id(request),
    )
    result = CustomerGroupOut.model_validate(group)
    headers = etag_headers(group.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Payment terms
# --------------------------------------------------------------------------


@payment_terms_router.get("", response_model=Page[PaymentTermOut], summary="List payment terms")
def list_payment_terms(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-term:view"))
    ],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[PaymentTermOut]:
    terms, total = PaymentTermService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([PaymentTermOut.model_validate(term) for term in terms], paging, total)


@payment_terms_router.post(
    "", response_model=PaymentTermOut, status_code=201, summary="Create a payment term"
)
def create_payment_term(
    payload: PaymentTermCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-term:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentTermOut:
    term = PaymentTermService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        days=payload.days,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = PaymentTermOut.model_validate(term)
    headers = etag_headers(term.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@payment_terms_router.get(
    "/{term_id}",
    response_model=PaymentTermOut,
    summary="Get one payment term",
    responses={404: {"description": "Payment term not found."}},
)
def get_payment_term(
    term_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-term:view"))
    ],
) -> PaymentTermOut:
    term = PaymentTermService(session).get(term_id)
    response.headers.update(etag_headers(term.version))
    return PaymentTermOut.model_validate(term)


@payment_terms_router.patch(
    "/{term_id}",
    response_model=PaymentTermOut,
    summary="Update a payment term",
    responses={404: {"description": "Payment term not found."}},
)
def update_payment_term(
    term_id: uuid.UUID,
    payload: PaymentTermUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-term:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentTermOut:
    service = PaymentTermService(session)
    term = service.get(term_id)
    require_if_match(request, term.version)
    term = service.update(
        actor=actor.login,
        term_id=term_id,
        code=payload.code,
        name=payload.name,
        days=payload.days,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = PaymentTermOut.model_validate(term)
    headers = etag_headers(term.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@payment_terms_router.post(
    "/{term_id}/deactivate",
    response_model=PaymentTermOut,
    summary="Deactivate a payment term",
    responses={404: {"description": "Payment term not found."}},
)
def deactivate_payment_term(
    term_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-term:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentTermOut:
    service = PaymentTermService(session)
    term = service.get(term_id)
    _require_if_match_when_present(request, term.version)
    term = service.deactivate(
        actor=actor.login,
        term_id=term_id,
        request_id=request_id(request),
    )
    result = PaymentTermOut.model_validate(term)
    headers = etag_headers(term.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Payment methods (R2R-84)
# --------------------------------------------------------------------------


@payment_methods_router.get(
    "", response_model=Page[PaymentMethodOut], summary="List payment methods"
)
def list_payment_methods(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-method:view"))
    ],
    search: Annotated[str | None, Query(max_length=100)] = None,
    is_active: Annotated[bool | None, Query()] = None,
) -> Page[PaymentMethodOut]:
    methods, total = PaymentMethodService(session).list(
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        is_active=is_active,
        sort=paging.sort,
        filter=paging.filter,
    )
    return _page([PaymentMethodOut.model_validate(method) for method in methods], paging, total)


@payment_methods_router.post(
    "", response_model=PaymentMethodOut, status_code=201, summary="Create a payment method"
)
def create_payment_method(
    payload: PaymentMethodCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-method:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentMethodOut:
    method = PaymentMethodService(session).create(
        actor=actor.login,
        code=payload.code,
        name=payload.name,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = PaymentMethodOut.model_validate(method)
    headers = etag_headers(method.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@payment_methods_router.get(
    "/{method_id}",
    response_model=PaymentMethodOut,
    summary="Get one payment method",
    responses={404: {"description": "Payment method not found."}},
)
def get_payment_method(
    method_id: uuid.UUID,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-method:view"))
    ],
) -> PaymentMethodOut:
    method = PaymentMethodService(session).get(method_id)
    response.headers.update(etag_headers(method.version))
    return PaymentMethodOut.model_validate(method)


@payment_methods_router.patch(
    "/{method_id}",
    response_model=PaymentMethodOut,
    summary="Update a payment method",
    responses={404: {"description": "Payment method not found."}},
)
def update_payment_method(
    method_id: uuid.UUID,
    payload: PaymentMethodUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-method:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentMethodOut:
    service = PaymentMethodService(session)
    method = service.get(method_id)
    require_if_match(request, method.version)
    method = service.update(
        actor=actor.login,
        method_id=method_id,
        code=payload.code,
        name=payload.name,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    result = PaymentMethodOut.model_validate(method)
    headers = etag_headers(method.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@payment_methods_router.post(
    "/{method_id}/deactivate",
    response_model=PaymentMethodOut,
    summary="Deactivate a payment method",
    responses={404: {"description": "Payment method not found."}},
)
def deactivate_payment_method(
    method_id: uuid.UUID,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("partners:payment-method:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> PaymentMethodOut:
    service = PaymentMethodService(session)
    method = service.get(method_id)
    _require_if_match_when_present(request, method.version)
    method = service.deactivate(
        actor=actor.login,
        method_id=method_id,
        request_id=request_id(request),
    )
    result = PaymentMethodOut.model_validate(method)
    headers = etag_headers(method.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


# --------------------------------------------------------------------------
# Delivery terms (SIT-06)
# --------------------------------------------------------------------------


@incoterms_router.get(
    "",
    response_model=list[IncotermOut],
    summary="List delivery terms",
    description="A short fixed list of published rules, so it is not paged.",
)
def list_incoterms(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:supplier:view"))],
) -> list[IncotermOut]:
    return [IncotermOut.model_validate(rule) for rule in IncotermService(session).list()]


@incoterms_router.patch(
    "/{code}/{version}",
    response_model=IncotermOut,
    summary="Offer or stop offering a delivery term",
    responses={404: {"description": "Delivery term not found."}},
)
def update_incoterm(
    code: str,
    version: str,
    payload: IncotermUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission("partners:supplier:edit"))],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> IncotermOut:
    service = IncotermService(session)
    rule = service.get(code, version)
    require_if_match(request, rule.row_version)
    service.set_active(
        rule, actor=actor.login, is_active=payload.is_active, request_id=request_id(request)
    )
    result = IncotermOut.model_validate(rule)
    headers = etag_headers(rule.row_version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
