"""Field declarations for sales invoices and credit notes (INS-05, feature 40)."""

from __future__ import annotations

from app.domains.reporting.field_catalogue import (
    CHARGE_FIELDS,
    DOCUMENT_API_ONLY,
    PAYMENT_TERM_FIELD,
    WAREHOUSE_LINK,
    FieldKind,
    FieldSpec,
    RecordLink,
    RecordTypeSpec,
    RelationSpec,
    address_fields,
    document_fields,
    document_header_fields,
    document_total_fields,
    line_fields,
    restricted,
)
from app.domains.sales.invoices.models import SalesInvoice
from app.domains.sales.invoices.schemas import SalesInvoiceOut

_VIEW = "sales:invoice:view"


def _numbered_link(
    key: str,
    label: str,
    table: str,
    view_permission: str,
    *,
    number_column: str = "document_number",
) -> FieldSpec:
    """Declare a link to a record that is known by its number."""

    return FieldSpec(
        key,
        label,
        FieldKind.ID,
        link=RecordLink(
            table,
            key.removesuffix("_id"),
            name_column=number_column,
            code_column=None,
            view_permission=view_permission,
        ),
    )


_RELATIONS = (
    RelationSpec(
        "lines",
        "Lines",
        "sales_invoice_line",
        "sales_invoice_id",
        _VIEW,
        line_fields("unit_price", "Unit price"),
        order_by="line_number",
    ),
    RelationSpec(
        "charges",
        "Charges",
        "sales_invoice_charge",
        "sales_invoice_id",
        _VIEW,
        CHARGE_FIELDS,
        order_by="line_number",
    ),
    RelationSpec(
        "credit_notes",
        "Credit notes",
        "sales_invoice",
        "original_invoice_id",
        _VIEW,
        document_fields("document_date"),
    ),
    RelationSpec(
        "sales_returns",
        "Sales returns",
        "sales_return",
        "sales_invoice_id",
        "sales:return:view",
        document_fields(total=False),
    ),
    RelationSpec(
        "receipt_allocations",
        "Receipts and credits applied",
        "payment_allocation",
        "sales_invoice_id",
        "finance:receipt:view",
        (
            FieldSpec("source_type", "Source"),
            FieldSpec("amount", "Amount", FieldKind.MONEY),
            FieldSpec("status", "Status", FieldKind.STATUS),
            _numbered_link("payment_id", "Receipt", "payment", "finance:receipt:view"),
            FieldSpec("created_at", "Created", FieldKind.TIMESTAMP),
        ),
    ),
    RelationSpec(
        "write_offs",
        "Write-offs",
        "write_off_allocation",
        "sales_invoice_id",
        _VIEW,
        (
            FieldSpec("reason_code", "Reason"),
            FieldSpec("amount", "Amount", FieldKind.MONEY),
            FieldSpec("status", "Status", FieldKind.STATUS),
            FieldSpec("created_at", "Created", FieldKind.TIMESTAMP),
        ),
    ),
)

SALES_INVOICE_RECORD = RecordTypeSpec(
    key="sales_invoice",
    label="Sales invoice",
    view_name=None,
    model=SalesInvoice,
    api_schema=SalesInvoiceOut,
    view_permission=_VIEW,
    fields=(
        FieldSpec("id", "Sales invoice ID", FieldKind.ID),
        FieldSpec("document_number", "Invoice number"),
        FieldSpec("invoice_type", "Type"),
        FieldSpec("status", "Status", FieldKind.STATUS),
        FieldSpec(
            "customer_id",
            "Customer",
            FieldKind.ID,
            link=RecordLink("customer", "customer", view_permission="partners:customer:view"),
        ),
        _numbered_link("sales_order_id", "Sales order", "sales_order", "sales:order:view"),
        _numbered_link("shipment_id", "Main shipment", "shipment", "sales:shipment:view"),
        _numbered_link("original_invoice_id", "Invoice credited", "sales_invoice", _VIEW),
        FieldSpec("document_date", "Invoice date", FieldKind.DATE),
        FieldSpec("accounting_date", "Accounting date", FieldKind.DATE),
        FieldSpec("due_date", "Due date", FieldKind.DATE),
        PAYMENT_TERM_FIELD,
        FieldSpec("warehouse_id", "Warehouse", FieldKind.ID, link=WAREHOUSE_LINK),
        FieldSpec("is_opening", "Opening balance", FieldKind.BOOLEAN),
        *document_total_fields(),
        FieldSpec("applied_amount", "Applied", FieldKind.MONEY),
        FieldSpec("unapplied_amount", "Not applied", FieldKind.MONEY),
        FieldSpec("applied_amount_base", "Applied (GBP)", FieldKind.MONEY),
        FieldSpec("unapplied_amount_base", "Not applied (GBP)", FieldKind.MONEY),
        FieldSpec("customer_code", "Customer code on the invoice"),
        FieldSpec("customer_name", "Customer name on the invoice"),
        *address_fields("customer", "Customer", _VIEW),
        FieldSpec(
            "ar_control_account_id",
            "Receivables control account",
            FieldKind.ID,
            link=RecordLink(
                "account", "ar_control_account", view_permission="accounting:account:view"
            ),
        ),
        _numbered_link(
            "journal_entry_id",
            "Journal",
            "journal_entry",
            "accounting:journal:view",
            number_column="journal_number",
        ),
        _numbered_link(
            "reversal_journal_entry_id",
            "Reversal journal",
            "journal_entry",
            "accounting:journal:view",
            number_column="journal_number",
        ),
        _numbered_link(
            "party_credit_id",
            "Customer credit",
            "party_credit",
            "finance:receipt:view",
            number_column="reference",
        ),
        FieldSpec("void_reason", "Void reason"),
        FieldSpec("voided_at", "Voided", FieldKind.TIMESTAMP),
        restricted("voided_by", "Voided by", _VIEW),
        *document_header_fields(_VIEW),
    ),
    api_only={
        **DOCUMENT_API_ONLY,
        "open_balance": "worked out from the total and what has been applied",
        "receipt_allocations": "separate records, shown under related records",
        "shipment_ids": "worked out from the lines",
    },
    relations=_RELATIONS,
)
