"""Declarative base and timestamp mixin tests."""

from __future__ import annotations

from sqlalchemy import Float, MetaData
from sqlalchemy.orm import MappedColumn

from app.domains.assistant import models as assistant_models
from app.models.base import Base, TimestampMixin

# Importing the assistant model module registers its tables with the metadata;
# nothing in the application import chain pulls it in yet (slice 2 adds the
# routes that will).
_ = assistant_models


def test_naming_convention_covers_constraint_kinds() -> None:
    convention = Base.metadata.naming_convention

    assert convention["pk"] == "pk_%(table_name)s"
    assert convention["fk"] == "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s"
    assert convention["uq"] == "uq_%(table_name)s_%(column_0_name)s"
    assert convention["ck"] == "ck_%(table_name)s_%(constraint_name)s"
    assert convention["ix"] == "ix_%(column_0_label)s"


def test_metadata_contains_the_platform_tables() -> None:
    assert isinstance(Base.metadata, MetaData)
    assert set(Base.metadata.tables) == {
        "account",
        "account_determination_rule",
        "accounting_period",
        "app_user",
        "approval",
        "approval_threshold",
        "assistant_conversation",
        "assistant_message",
        "assistant_usage_counter",
        "attachment",
        "audit_event",
        "bank_account",
        "bank_transaction",
        "budget",
        "budget_line",
        "charge_definition",
        "company_accounting_setting",
        "company_currency_setting",
        "company_document_profile",
        "company_email_setting",
        "company_setting",
        "currency",
        "customer",
        "customer_bank_details",
        "customer_delivery_address",
        "customer_group",
        "debit_note",
        "debit_note_line",
        "demand_forecast",
        "dimension",
        "dimension_default",
        "dimension_value",
        "discount",
        "document_logo",
        "document_sequence",
        "document_template",
        "email_outbox",
        "exchange_rate",
        "fiscal_year",
        "fulfilment_method",
        "despatch_method",
        "goods_receipt",
        "goods_receipt_charge",
        "goods_receipt_line",
        "idempotency_key",
        "import_batch",
        "import_batch_change",
        "import_code_alias",
        "import_document_result",
        "import_mapping_profile",
        "import_order_source",
        "import_row_result",
        "incoterm",
        "inventory_balance",
        "inventory_lot",
        "inventory_lot_balance",
        "invoice_dispute",
        "item_supplier",
        "job",
        "journal_entry",
        "journal_line",
        "journal_line_dimension",
        "journal_template",
        "journal_template_line",
        "label_language",
        "label_text",
        "load_session",
        "load_session_file",
        "location",
        "message_template",
        "mfa_credential",
        "outbox_message",
        "party_credit",
        "payment",
        "payment_allocation",
        "payment_method",
        "payment_run",
        "payment_run_exception",
        "payment_run_line",
        "payment_run_line_allocation",
        "payment_run_supplier",
        "payment_term",
        "permission",
        "planned_purchase_order",
        "planned_purchase_order_line",
        "price_list",
        "price_list_break",
        "price_list_product",
        "price_list_range",
        "product",
        "product_barcode",
        "product_category",
        "product_type",
        "product_warehouse",
        "promise_to_pay",
        "purchase_invoice",
        "purchase_invoice_charge",
        "purchase_invoice_line",
        "purchase_order",
        "purchase_order_charge",
        "purchase_order_line",
        "purchase_return",
        "purchase_return_line",
        "query_run",
        "receiving_discrepancy",
        "reconciliation",
        "reconciliation_match",
        "recurring_journal",
        "recurring_journal_line",
        "recurring_journal_run",
        "recurring_journal_run_line",
        "reminder",
        "reminder_invoice",
        "reminder_policy",
        "reminder_policy_step",
        "reorder_suggestion",
        "report_export",
        "role",
        "role_permission",
        "sales_invoice",
        "sales_invoice_charge",
        "sales_invoice_line",
        "sales_order",
        "sales_order_allocation",
        "sales_order_charge",
        "sales_order_line",
        "sales_return",
        "sales_return_line",
        "saved_query",
        "scheduled_reversal",
        "shipment",
        "shipment_charge",
        "shipment_line",
        "shipment_package",
        "statement",
        "statement_run",
        "stock_count",
        "stock_count_line",
        "stock_document",
        "stock_document_line",
        "stock_log",
        "supplier",
        "supplier_bank_details",
        "uom",
        "user_permission",
        "user_role",
        "user_session",
        "vat_code",
        "vat_rate",
        "warehouse",
        "write_off_allocation",
    }
    assert "document_chain" not in Base.metadata.tables


def test_platform_tables_have_no_float_columns() -> None:
    for table in Base.metadata.tables.values():
        for column in table.columns:
            assert not isinstance(column.type, Float), (
                f"{table.name}.{column.name} must not be a binary float"
            )


def test_timestamp_mixin_defines_timestamp_columns() -> None:
    attributes = vars(TimestampMixin)

    assert isinstance(attributes["created_at"], MappedColumn)
    assert isinstance(attributes["updated_at"], MappedColumn)
