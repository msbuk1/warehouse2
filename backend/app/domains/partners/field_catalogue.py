"""Field declarations for customers and suppliers (INS-05, feature 40)."""

from __future__ import annotations

from app.domains.partners.models import Customer, Supplier
from app.domains.partners.schemas import CustomerOut, SupplierOut
from app.domains.reporting.field_catalogue import (
    PAYMENT_TERM_FIELD,
    FieldKind,
    FieldSpec,
    RecordLink,
    RecordTypeSpec,
    RelationSpec,
    Sensitivity,
    document_fields,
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


_VAT_CODE = FieldSpec(
    "vat_code_id",
    "Default VAT code",
    FieldKind.ID,
    link=RecordLink("vat_code", "vat_code", view_permission="accounting:vat:view"),
    in_view=False,
)
# Feature 47: the customer's default fulfilment method. Restricted rather
# than Open so the generated reporting_customers view stays as it was.
_FULFILMENT_METHOD = FieldSpec(
    "fulfilment_method_id",
    "Fulfilment method",
    FieldKind.ID,
    Sensitivity.RESTRICTED,
    "sales:fulfilment-method:view",
    RecordLink(
        "fulfilment_method",
        "fulfilment_method",
        view_permission="sales:fulfilment-method:view",
    ),
)
# One of our own bank accounts, not the partner's. Only its name is linked, and
# it needs the permission that already guards the company bank accounts.
_DEFAULT_BANK_ACCOUNT = FieldSpec(
    "default_bank_account_id",
    "Default company bank account",
    FieldKind.ID,
    Sensitivity.RESTRICTED,
    "accounting:bank:view",
    RecordLink(
        "bank_account",
        "default_bank_account",
        code_column=None,
        view_permission="accounting:bank:view",
    ),
)

_PAYMENT_FIELDS = (
    FieldSpec("document_number", "Number"),
    FieldSpec("document_date", "Date", FieldKind.DATE),
    FieldSpec("status", "Status", FieldKind.STATUS),
    FieldSpec("amount", "Amount", FieldKind.MONEY),
    FieldSpec("unallocated_amount", "Unallocated", FieldKind.MONEY),
    FieldSpec("currency_code", "Currency"),
    FieldSpec("reference", "Reference"),
)

# Partner bank details are left out of both lists on purpose (X-16).
_CUSTOMER_RELATIONS = (
    RelationSpec(
        "delivery_addresses",
        "Delivery addresses",
        "customer_delivery_address",
        "customer_id",
        "partners:customer:view",
        (
            FieldSpec("code", "Code"),
            FieldSpec("name", "Name"),
            FieldSpec("city", "Town or city"),
            FieldSpec("postcode", "Postcode"),
            FieldSpec("is_default", "Default", FieldKind.BOOLEAN),
            FieldSpec("is_active", "Active", FieldKind.BOOLEAN),
        ),
    ),
    RelationSpec(
        "sales_orders",
        "Sales orders",
        "sales_order",
        "customer_id",
        "sales:order:view",
        document_fields("order_date"),
    ),
    RelationSpec(
        "shipments",
        "Shipments",
        "shipment",
        "customer_id",
        "sales:shipment:view",
        document_fields("dispatch_date", total=False),
    ),
    RelationSpec(
        "sales_invoices",
        "Sales invoices and credit notes",
        "sales_invoice",
        "customer_id",
        "sales:invoice:view",
        (FieldSpec("invoice_type", "Type"), *document_fields("document_date")),
    ),
    RelationSpec(
        "sales_returns",
        "Sales returns",
        "sales_return",
        "customer_id",
        "sales:return:view",
        document_fields(total=False),
    ),
    RelationSpec(
        "receipts",
        "Receipts",
        "payment",
        "customer_id",
        "finance:receipt:view",
        _PAYMENT_FIELDS,
        only=("payment_type", "RECEIPT"),
    ),
)

_SUPPLIER_RELATIONS = (
    RelationSpec(
        "products",
        "Products supplied",
        "item_supplier",
        "supplier_id",
        "catalog:product:view",
        (
            FieldSpec(
                "product_id",
                "Product",
                FieldKind.ID,
                link=RecordLink(
                    "product",
                    "product",
                    name_column="description",
                    code_column="sku",
                    view_permission="catalog:product:view",
                ),
            ),
            FieldSpec("supplier_part_number", "Supplier part number"),
            FieldSpec("unit_cost", "Unit cost", FieldKind.MONEY),
            FieldSpec("lead_time_days", "Lead time (days)", FieldKind.INTEGER),
            FieldSpec("is_default", "Default supplier", FieldKind.BOOLEAN),
            FieldSpec("is_active", "Active", FieldKind.BOOLEAN),
        ),
    ),
    RelationSpec(
        "purchase_orders",
        "Purchase orders",
        "purchase_order",
        "supplier_id",
        "purchasing:order:view",
        document_fields("order_date"),
    ),
    RelationSpec(
        "goods_receipts",
        "Goods receipts",
        "goods_receipt",
        "supplier_id",
        "purchasing:receipt:view",
        document_fields("receipt_date", total=False),
    ),
    RelationSpec(
        "purchase_invoices",
        "Purchase invoices",
        "purchase_invoice",
        "supplier_id",
        "purchasing:invoice:view",
        document_fields("document_date"),
    ),
    RelationSpec(
        "purchase_returns",
        "Purchase returns",
        "purchase_return",
        "supplier_id",
        "purchasing:return:view",
        document_fields("document_date"),
    ),
    RelationSpec(
        "payments",
        "Payments",
        "payment",
        "supplier_id",
        "purchasing:payment:view",
        _PAYMENT_FIELDS,
        only=("payment_type", "PAYMENT"),
    ),
)

CUSTOMER_RECORD = RecordTypeSpec(
    key="customer",
    label="Customer",
    view_name="reporting_customers",
    model=Customer,
    api_schema=CustomerOut,
    view_permission="partners:customer:view",
    fields=(
        FieldSpec("id", "Customer ID", FieldKind.ID, view_column="customer_id", in_view=False),
        FieldSpec("code", "Customer code", view_column="customer_code"),
        FieldSpec("name", "Customer name", view_column="customer_name"),
        FieldSpec(
            "customer_group_id",
            "Customer group",
            FieldKind.ID,
            link=RecordLink(
                "customer_group", "customer_group", view_permission="partners:customer-group:view"
            ),
            in_view=False,
        ),
        PAYMENT_TERM_FIELD,
        _FULFILMENT_METHOD,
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
    relations=_CUSTOMER_RELATIONS,
)

SUPPLIER_RECORD = RecordTypeSpec(
    key="supplier",
    label="Supplier",
    view_name="reporting_suppliers",
    model=Supplier,
    api_schema=SupplierOut,
    view_permission="partners:supplier:view",
    fields=(
        FieldSpec("id", "Supplier ID", FieldKind.ID, view_column="supplier_id", in_view=False),
        FieldSpec("code", "Supplier code", view_column="supplier_code"),
        FieldSpec("name", "Supplier name", view_column="supplier_name"),
        PAYMENT_TERM_FIELD,
        FieldSpec("lead_time_days", "Lead time (days)", FieldKind.INTEGER),
        FieldSpec("incoterm_code", "Delivery term"),
        FieldSpec("incoterm_version", "Delivery term version"),
        FieldSpec("incoterm_location", "Delivery term place"),
        FieldSpec("currency", "Currency"),
        FieldSpec("vat_registration_number", "VAT registration number"),
        FieldSpec("tax_status", "Tax status"),
        _VAT_CODE,
        _DEFAULT_BANK_ACCOUNT,
        *_contact_and_address("partners:supplier:view"),
        *master_data_fields("partners:supplier:view"),
    ),
    api_only=_API_ONLY,
    relations=_SUPPLIER_RELATIONS,
)
