"""Field declarations for sales orders (INS-05, feature 40)."""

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
    user_link,
)
from app.domains.sales.orders.models import SalesOrder
from app.domains.sales.orders.schemas import SalesOrderOut

_VIEW = "sales:order:view"
_METHOD_VIEW = "sales:fulfilment-method:view"

_FULFILMENT_FIELDS = (
    FieldSpec(
        "fulfilment_method_id",
        "Fulfilment method",
        FieldKind.ID,
        link=RecordLink("fulfilment_method", "fulfilment_method", view_permission=_METHOD_VIEW),
    ),
    FieldSpec("fulfilment_method_code", "Fulfilment method code on the order"),
    FieldSpec("fulfilment_method_name", "Fulfilment method name on the order"),
    FieldSpec("fulfilment_allocation_mode", "Allocation"),
    FieldSpec("fulfilment_ship_complete", "Ship complete", FieldKind.BOOLEAN),
    FieldSpec("fulfilment_non_stock_invoicing", "Non-stock invoicing"),
    FieldSpec("fulfilment_invoice_timing", "Invoice timing"),
    FieldSpec(
        "fulfilment_despatch_method_id",
        "Despatch method",
        FieldKind.ID,
        link=RecordLink("despatch_method", "despatch_method", view_permission=_METHOD_VIEW),
    ),
    FieldSpec(
        "fulfilment_default_warehouse_id",
        "Fulfilment method warehouse",
        FieldKind.ID,
        link=RecordLink(
            "warehouse", "fulfilment_warehouse", view_permission="warehouse:warehouse:view"
        ),
    ),
)

_RELATIONS = (
    RelationSpec(
        "lines",
        "Lines",
        "sales_order_line",
        "sales_order_id",
        _VIEW,
        (
            *line_fields("unit_price", "Unit price"),
            FieldSpec("fulfilment_status", "Status", FieldKind.STATUS),
            FieldSpec("quantity_allocated", "Allocated", FieldKind.QUANTITY),
            FieldSpec("quantity_fulfilled", "Fulfilled", FieldKind.QUANTITY),
            FieldSpec("quantity_invoiced", "Invoiced", FieldKind.QUANTITY),
        ),
        order_by="line_number",
    ),
    RelationSpec(
        "charges",
        "Charges",
        "sales_order_charge",
        "sales_order_id",
        _VIEW,
        CHARGE_FIELDS,
        order_by="line_number",
    ),
    RelationSpec(
        "allocations",
        "Stock allocations",
        "sales_order_allocation",
        "sales_order_id",
        "sales:allocation:view",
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
            FieldSpec(
                "location_id",
                "Location",
                FieldKind.ID,
                link=RecordLink("location", "location", view_permission="warehouse:location:view"),
            ),
            FieldSpec("lot_number", "Lot"),
            FieldSpec("serial_number", "Serial number"),
            FieldSpec("quantity", "Quantity", FieldKind.QUANTITY),
            FieldSpec("state", "Status", FieldKind.STATUS),
            FieldSpec("created_at", "Created", FieldKind.TIMESTAMP),
        ),
    ),
    RelationSpec(
        "shipments",
        "Shipments",
        "shipment",
        "sales_order_id",
        "sales:shipment:view",
        document_fields("dispatch_date", total=False),
    ),
    RelationSpec(
        "sales_invoices",
        "Sales invoices and credit notes",
        "sales_invoice",
        "sales_order_id",
        "sales:invoice:view",
        (FieldSpec("invoice_type", "Type"), *document_fields("document_date")),
    ),
    RelationSpec(
        "sales_returns",
        "Sales returns",
        "sales_return",
        "sales_order_id",
        "sales:return:view",
        document_fields(total=False),
    ),
)

SALES_ORDER_RECORD = RecordTypeSpec(
    key="sales_order",
    label="Sales order",
    view_name=None,
    model=SalesOrder,
    api_schema=SalesOrderOut,
    view_permission=_VIEW,
    fields=(
        FieldSpec("id", "Sales order ID", FieldKind.ID),
        FieldSpec("document_number", "Order number"),
        FieldSpec("status", "Status", FieldKind.STATUS),
        FieldSpec(
            "customer_id",
            "Customer",
            FieldKind.ID,
            link=RecordLink("customer", "customer", view_permission="partners:customer:view"),
        ),
        FieldSpec("reference", "Customer reference"),
        FieldSpec("order_date", "Order date", FieldKind.DATE),
        FieldSpec("required_date", "Required date", FieldKind.DATE),
        FieldSpec("due_date", "Due date", FieldKind.DATE),
        PAYMENT_TERM_FIELD,
        FieldSpec(
            "price_list_id",
            "Price list",
            FieldKind.ID,
            link=RecordLink(
                "price_list", "price_list", code_column=None, view_permission="sales:pricing:view"
            ),
        ),
        FieldSpec("warehouse_id", "Warehouse", FieldKind.ID, link=WAREHOUSE_LINK),
        *_FULFILMENT_FIELDS,
        *document_total_fields(),
        FieldSpec("customer_code", "Customer code on the order"),
        FieldSpec("customer_name", "Customer name on the order"),
        *address_fields("customer", "Customer", _VIEW),
        FieldSpec(
            "delivery_address_id",
            "Delivery address",
            FieldKind.ID,
            link=RecordLink(
                "customer_delivery_address",
                "delivery_address",
                view_permission="partners:customer:view",
            ),
        ),
        *address_fields("delivery", "Delivery", _VIEW),
        FieldSpec("warehouse_code", "Warehouse code on the order"),
        FieldSpec("warehouse_name", "Warehouse name on the order"),
        FieldSpec("acknowledged_at", "Acknowledged", FieldKind.TIMESTAMP),
        restricted("acknowledged_by", "Acknowledged by", _VIEW),
        user_link("acknowledged_by_user_id", "Acknowledged by (user)", _VIEW),
        FieldSpec(
            "credit_exposure_at_acknowledgement",
            "Credit exposure at acknowledgement",
            FieldKind.MONEY,
        ),
        FieldSpec("credit_override_reason", "Credit override reason"),
        FieldSpec("credit_override_at", "Credit overridden", FieldKind.TIMESTAMP),
        restricted("credit_override_by", "Credit overridden by", _VIEW),
        FieldSpec(
            "approval_id",
            "Approval",
            FieldKind.ID,
            link=RecordLink(
                "approval",
                "approval",
                name_column="status",
                code_column=None,
                view_permission="approvals:view",
            ),
        ),
        FieldSpec("cancel_reason", "Cancellation reason"),
        FieldSpec("cancelled_at", "Cancelled", FieldKind.TIMESTAMP),
        restricted("cancelled_by", "Cancelled by", _VIEW),
        FieldSpec("closed_at", "Closed", FieldKind.TIMESTAMP),
        restricted("closed_by", "Closed by", _VIEW),
        *document_header_fields(_VIEW),
        user_link("created_by_user_id", "Created by (user)", _VIEW),
    ),
    api_only={
        **DOCUMENT_API_ONLY,
        "delivery_address_name": "the name of the linked delivery address",
        "price_list_currency_code": "the price list's currency, not the order's",
        "currency_mismatch": "compares the order's currency with the price list's",
    },
    relations=_RELATIONS,
)
