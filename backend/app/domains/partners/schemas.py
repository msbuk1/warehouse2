"""Pydantic request and response models for partner endpoints.

Bank fields are deliberately absent from the supplier create/update schemas:
bank details are only ever read or written through the permissioned
bank-details endpoints (X-16, R2R-28). ``SupplierOut`` therefore carries at
most a masked account number plus a ``has_bank_details`` flag, never account
data itself.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

_CODE = Field(min_length=1, max_length=30)
_NAME = Field(min_length=1, max_length=200)

# Structured postal address block (X-33), shared by suppliers and customers.
_ADDRESS_LINE1 = Field(default=None, max_length=200)
_ADDRESS_LINE2 = Field(default=None, max_length=200)
_CITY = Field(default=None, max_length=100)
_COUNTY = Field(default=None, max_length=100)
_POSTCODE = Field(default=None, max_length=20)
_COUNTRY_CODE = Field(default=None, min_length=2, max_length=2)


class PaymentTermOut(BaseModel):
    """A payment term as returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    days: int
    valid_from: date | None
    valid_to: date | None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class PaymentTermCreateRequest(BaseModel):
    """Create a payment term."""

    code: str = _CODE
    name: str = _NAME
    days: int = Field(gt=0)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool = True


class PaymentTermUpdateRequest(BaseModel):
    """Change an editable payment-term field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    days: int | None = Field(default=None, gt=0)
    valid_from: date | None = None
    valid_to: date | None = None
    is_active: bool | None = None


class PaymentMethodOut(BaseModel):
    """A payment method as returned by the API (R2R-84)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class PaymentMethodCreateRequest(BaseModel):
    """Create a payment method."""

    code: str = _CODE
    name: str = _NAME
    is_active: bool = True


class PaymentMethodUpdateRequest(BaseModel):
    """Change an editable payment-method field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    is_active: bool | None = None


class CustomerGroupOut(BaseModel):
    """A customer group as returned by the API.

    ``default_price_list_id`` is the group's one default price list in v1
    (feature 14, ADR-0026); the name is resolved by the pricing screens
    from the price-list list, so only the id crosses this API.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    default_price_list_id: uuid.UUID | None = None
    is_active: bool
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class CustomerGroupCreateRequest(BaseModel):
    """Create a customer group, optionally with its default price list."""

    code: str = _CODE
    name: str = _NAME
    default_price_list_id: uuid.UUID | None = None
    is_active: bool = True


class CustomerGroupUpdateRequest(BaseModel):
    """Change an editable customer-group field; omitted fields are unchanged.

    ``default_price_list_id`` may be set to null explicitly (supplied field
    wins over the omitted-means-unchanged rule, like the charges updates).
    """

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    default_price_list_id: uuid.UUID | None = None
    is_active: bool | None = None


class IncotermOut(BaseModel):
    """One delivery rule from the Incoterms list (SIT-06)."""

    model_config = ConfigDict(from_attributes=True)

    code: str
    version: str = Field(description="The edition, such as 2020")
    name: str
    transport_mode: Literal["ANY", "SEA"] = Field(description="SEA includes inland waterway")
    seller_unloads: bool
    requires_named_place: bool
    is_active: bool
    row_version: int = Field(description="Sent back as If-Match")


class IncotermUpdateRequest(BaseModel):
    """Only the active flag can change: the rules are the ICC's."""

    model_config = ConfigDict(extra="forbid")

    is_active: bool


class SupplierOut(BaseModel):
    """A supplier as returned by the API; bank data is masked or absent."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    is_active: bool
    payment_term_id: uuid.UUID | None
    vat_registration_number: str | None
    tax_status: str | None
    currency: str
    email: str | None
    phone: str | None
    lead_time_days: int | None
    incoterm_code: str | None
    incoterm_version: str | None
    incoterm_location: str | None
    address_line1: str | None
    address_line2: str | None
    city: str | None
    county: str | None
    postcode: str | None
    country_code: str | None
    vat_code_id: uuid.UUID | None
    # Default company bank account for supplier payments (feature 13,
    # R2R-30) — not this supplier's own bank details below.
    default_bank_account_id: uuid.UUID | None = Field(
        default=None, description="Default company bank account"
    )
    has_bank_details: bool = False
    account_number_masked: str | None = None
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class SupplierCreateRequest(BaseModel):
    """Create a supplier. Bank fields belong on the bank-details endpoint."""

    code: str = _CODE
    name: str = _NAME
    payment_term_id: uuid.UUID | None = None
    vat_registration_number: str | None = Field(default=None, max_length=50)
    tax_status: str | None = Field(default=None, max_length=50)
    currency: str = Field(default="GBP", min_length=3, max_length=3)
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    lead_time_days: int | None = Field(default=None, ge=0)
    # The three change together: sending any one of them replaces all three.
    incoterm_code: str | None = Field(default=None, max_length=3)
    incoterm_version: str | None = Field(default=None, max_length=4)
    incoterm_location: str | None = Field(default=None, max_length=100)
    address_line1: str | None = _ADDRESS_LINE1
    address_line2: str | None = _ADDRESS_LINE2
    city: str | None = _CITY
    county: str | None = _COUNTY
    postcode: str | None = _POSTCODE
    country_code: str | None = _COUNTRY_CODE
    vat_code_id: uuid.UUID | None = None
    default_bank_account_id: uuid.UUID | None = Field(
        default=None, description="Default company bank account"
    )
    is_active: bool = True


class SupplierUpdateRequest(BaseModel):
    """Change an editable supplier field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    payment_term_id: uuid.UUID | None = None
    vat_registration_number: str | None = Field(default=None, max_length=50)
    tax_status: str | None = Field(default=None, max_length=50)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    lead_time_days: int | None = Field(default=None, ge=0)
    # The three change together: sending any one of them replaces all three.
    incoterm_code: str | None = Field(default=None, max_length=3)
    incoterm_version: str | None = Field(default=None, max_length=4)
    incoterm_location: str | None = Field(default=None, max_length=100)
    address_line1: str | None = _ADDRESS_LINE1
    address_line2: str | None = _ADDRESS_LINE2
    city: str | None = _CITY
    county: str | None = _COUNTY
    postcode: str | None = _POSTCODE
    country_code: str | None = _COUNTRY_CODE
    vat_code_id: uuid.UUID | None = None
    # Supplied-null clears the default company bank account; omitted leaves it.
    default_bank_account_id: uuid.UUID | None = Field(
        default=None, description="Default company bank account"
    )
    is_active: bool | None = None


class BankDetailsOut(BaseModel):
    """Full supplier bank details; only returned behind ``partners:banking:view``."""

    supplier_id: uuid.UUID
    account_name: str | None
    account_number: str | None
    sort_code: str | None
    iban: str | None
    swift_bic: str | None
    version: int | None
    created_at: datetime | None
    updated_at: datetime | None


class BankDetailsUpdateRequest(BaseModel):
    """Upsert supplier bank details; omitted fields are unchanged."""

    account_name: str | None = Field(default=None, max_length=200)
    account_number: str | None = Field(default=None, max_length=50)
    sort_code: str | None = Field(default=None, max_length=20)
    iban: str | None = Field(default=None, max_length=40)
    swift_bic: str | None = Field(default=None, max_length=20)


class CustomerBankDetailsOut(BaseModel):
    """Full customer bank details; only returned behind ``partners:banking:view``."""

    customer_id: uuid.UUID
    account_name: str | None
    account_number: str | None
    sort_code: str | None
    iban: str | None
    swift_bic: str | None
    version: int | None
    created_at: datetime | None
    updated_at: datetime | None


class CustomerOut(BaseModel):
    """A customer as returned by the API; bank data is masked or absent."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    is_active: bool
    payment_term_id: uuid.UUID | None
    credit_limit: Decimal
    currency: str
    vat_registration_number: str | None
    tax_status: str | None
    customer_group_id: uuid.UUID | None
    credit_hold: bool
    credit_warn_only: bool = False
    fulfilment_method_id: uuid.UUID | None = None
    email: str | None
    phone: str | None
    address_line1: str | None
    address_line2: str | None
    city: str | None
    county: str | None
    postcode: str | None
    country_code: str | None
    vat_code_id: uuid.UUID | None
    # Default company bank account for customer receipts (feature 13,
    # R2R-30) — not this customer's own bank details below.
    default_bank_account_id: uuid.UUID | None = Field(
        default=None, description="Default company bank account"
    )
    has_bank_details: bool = False
    account_number_masked: str | None = None
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class CustomerCreateRequest(BaseModel):
    """Create a customer."""

    code: str = _CODE
    name: str = _NAME
    payment_term_id: uuid.UUID | None = None
    credit_limit: Decimal = Field(default=Decimal("0"), ge=0)
    currency: str = Field(default="GBP", min_length=3, max_length=3)
    vat_registration_number: str | None = Field(default=None, max_length=50)
    tax_status: str | None = Field(default=None, max_length=50)
    customer_group_id: uuid.UUID | None = None
    credit_hold: bool = False
    credit_warn_only: bool = False
    fulfilment_method_id: uuid.UUID | None = None
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    address_line1: str | None = _ADDRESS_LINE1
    address_line2: str | None = _ADDRESS_LINE2
    city: str | None = _CITY
    county: str | None = _COUNTY
    postcode: str | None = _POSTCODE
    country_code: str | None = _COUNTRY_CODE
    vat_code_id: uuid.UUID | None = None
    default_bank_account_id: uuid.UUID | None = Field(
        default=None, description="Default company bank account"
    )
    is_active: bool = True


class CustomerUpdateRequest(BaseModel):
    """Change an editable customer field; omitted fields are unchanged."""

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    payment_term_id: uuid.UUID | None = None
    credit_limit: Decimal | None = Field(default=None, ge=0)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    vat_registration_number: str | None = Field(default=None, max_length=50)
    tax_status: str | None = Field(default=None, max_length=50)
    customer_group_id: uuid.UUID | None = None
    # Supplied null clears the customer's fulfilment method; omitted leaves it.
    fulfilment_method_id: uuid.UUID | None = None
    credit_hold: bool | None = None
    credit_warn_only: bool | None = None
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    address_line1: str | None = _ADDRESS_LINE1
    address_line2: str | None = _ADDRESS_LINE2
    city: str | None = _CITY
    county: str | None = _COUNTY
    postcode: str | None = _POSTCODE
    country_code: str | None = _COUNTRY_CODE
    vat_code_id: uuid.UUID | None = None
    # Supplied-null clears the default company bank account; omitted leaves it.
    default_bank_account_id: uuid.UUID | None = Field(
        default=None, description="Default company bank account"
    )
    is_active: bool | None = None


class CustomerDeliveryAddressOut(BaseModel):
    """A saved delivery address with its effective address values (CDA-02).

    When ``same_as_billing`` is true the address fields are the customer's
    current billing address (CDA-03).
    """

    id: uuid.UUID
    customer_id: uuid.UUID
    code: str
    name: str
    same_as_billing: bool
    is_default: bool
    is_active: bool
    address_line1: str | None
    address_line2: str | None
    city: str | None
    county: str | None
    postcode: str | None
    country_code: str | None
    version: int
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


class CustomerDeliveryAddressCreateRequest(BaseModel):
    """Add a delivery address; ``is_default`` replaces the current default."""

    model_config = ConfigDict(extra="forbid")

    code: str = _CODE
    name: str = _NAME
    same_as_billing: bool = False
    is_default: bool = False
    address_line1: str | None = _ADDRESS_LINE1
    address_line2: str | None = _ADDRESS_LINE2
    city: str | None = _CITY
    county: str | None = _COUNTY
    postcode: str | None = _POSTCODE
    country_code: str | None = _COUNTRY_CODE


class CustomerDeliveryAddressUpdateRequest(BaseModel):
    """Change a delivery address; omitted fields are unchanged.

    A supplied null clears an address field. Clearing ``same_as_billing``
    starts from the billing values, overlaid with any supplied fields.
    """

    model_config = ConfigDict(extra="forbid")

    code: str | None = Field(default=None, min_length=1, max_length=30)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    same_as_billing: bool | None = None
    is_default: bool | None = None
    is_active: bool | None = None
    address_line1: str | None = _ADDRESS_LINE1
    address_line2: str | None = _ADDRESS_LINE2
    city: str | None = _CITY
    county: str | None = _COUNTY
    postcode: str | None = _POSTCODE
    country_code: str | None = _COUNTRY_CODE
