"""The approved record types for generated views and the inspector (INS-05)."""

from __future__ import annotations

from app.domains.catalog.field_catalogue import PRODUCT_RECORD
from app.domains.partners.field_catalogue import CUSTOMER_RECORD, SUPPLIER_RECORD
from app.domains.purchasing.orders.field_catalogue import PURCHASE_ORDER_RECORD
from app.domains.reporting.field_catalogue import RecordTypeSpec
from app.domains.sales.invoices.field_catalogue import SALES_INVOICE_RECORD
from app.domains.sales.orders.field_catalogue import SALES_ORDER_RECORD

RECORD_TYPES: dict[str, RecordTypeSpec] = {
    record.key: record
    for record in (
        CUSTOMER_RECORD,
        SUPPLIER_RECORD,
        PRODUCT_RECORD,
        SALES_ORDER_RECORD,
        PURCHASE_ORDER_RECORD,
        SALES_INVOICE_RECORD,
    )
}
