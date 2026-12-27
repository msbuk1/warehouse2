"""Field declarations for customers and suppliers (INS-05, feature 40)."""

from __future__ import annotations

from app.domains.partners.models import Customer, Supplier
from app.domains.partners.schemas import CustomerOut, SupplierOut
from app.domains.reporting.field_catalogue import (
    FieldKind,
    FieldSpec,
    RecordLink,
    RecordTypeSpec,
    Sensitivity,
    master_data_fields,
    restricted,
)

_BANK_DETAILS_REASON = "summarises partner bank details, which are not declared (X-16)"
_API_ONLY = {
    "has_bank_details": _BANK_DETAILS_REASON,
    "account_number_masked": _BANK_DETAILS_REASON,
}


def _contact_and_address(view_permission: str) -> tuple[FieldSpec, ...]:
    """Contact details and street lines stay out of bulk views; the area does not."""

    return (
        restricted("email", "Email", view_permission),
        restricted("phone", "Phone", view_permission),
        restricted("address_line1", "Address line 1", view_permission),
        restricted("address_line2", "Address line 2", view_permission),
        FieldSpec("city", "Town or city"),
        FieldSpec("county", "County"),
        FieldSpec("postcode", "Postcode"),
        FieldSpec("country_code", "Country code"),
    )


_PAYMENT_TERM = FieldSpec(
    "payment_term_id",
    "Payment terms",
    FieldKind.ID,
    link=RecordLink("payment_term", "payment_term"),
)
_VAT_CODE = FieldSpec(
    "vat_code_id", "Default VAT code", FieldKind.ID, link=RecordLink("vat_code", "vat_code")
)
# One of our own bank accounts, not the partner's. Only its name is linked, and
# it needs the permission that already guards the company bank accounts.
_DEFAULT_BANK_ACCOUNT = FieldSpec(
    "default_bank_account_id",
    "Default company bank account",
    FieldKind.ID,
    Sensitivity.RESTRICTED,
    "accounting:bank:view",
    RecordLink("bank_account", "default_bank_account", code_column=None),
)

CUSTOMER_RECORD = RecordTypeSpec(
    key="customer",
    label="Customer",
    view_name="reporting_customers",
    model=Customer,
    api_schema=CustomerOut,
    view_permission="partners:customer:view",
    fields=(
        FieldSpec("id", "Customer ID", FieldKind.ID, view_column="customer_id"),
        FieldSpec("code", "Customer code", view_column="customer_code"),
        FieldSpec("name", "Customer name", view_column="customer_name"),
        FieldSpec(
            "customer_group_id",
            "Customer group",
            FieldKind.ID,
            link=RecordLink("customer_group", "customer_group"),
        ),
        _PAYMENT_TERM,
        FieldSpec("credit_limit", "Credit limit", FieldKind.MONEY),
        FieldSpec("credit_hold", "On credit hold", FieldKind.BOOLEAN),
        FieldSpec("credit_warn_only", "Warn only over credit limit", FieldKind.BOOLEAN),
        FieldSpec("currency", "Currency"),
        FieldSpec("vat_registration_number", "VAT registration number"),
        FieldSpec("tax_status", "Tax status"),
        _VAT_CODE,
        _DEFAULT_BANK_ACCOUNT,
        *_contact_and_address("partners:customer:view"),
        *master_data_fields("partners:customer:view"),
    ),
    api_only=_API_ONLY,
)

SUPPLIER_RECORD = RecordTypeSpec(
    key="supplier",
    label="Supplier",
    view_name="reporting_suppliers",
    model=Supplier,
    api_schema=SupplierOut,
    view_permission="partners:supplier:view",
    fields=(
        FieldSpec("id", "Supplier ID", FieldKind.ID, view_column="supplier_id"),
        FieldSpec("code", "Supplier code", view_column="supplier_code"),
        FieldSpec("name", "Supplier name", view_column="supplier_name"),
        _PAYMENT_TERM,
        FieldSpec("lead_time_days", "Lead time (days)", FieldKind.INTEGER),
        FieldSpec("currency", "Currency"),
        FieldSpec("vat_registration_number", "VAT registration number"),
        FieldSpec("tax_status", "Tax status"),
        _VAT_CODE,
        _DEFAULT_BANK_ACCOUNT,
        *_contact_and_address("partners:supplier:view"),
        *master_data_fields("partners:supplier:view"),
    ),
    api_only=_API_ONLY,
)
