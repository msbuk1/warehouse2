"""Declarative base and timestamp mixin tests."""

from __future__ import annotations

from sqlalchemy import Float, MetaData
from sqlalchemy.orm import MappedColumn

from app.models.base import Base, TimestampMixin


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
        "attachment",
        "charge_definition",
        "dimension",
        "dimension_default",
        "dimension_value",
        "journal_line_dimension",
        "approval",
        "approval_threshold",
        "audit_event",
        "item_supplier",
        "company_accounting_setting",
        "company_document_profile",
        "customer",
        "customer_bank_details",
        "customer_group",
        "customer_price",
        "discount",
        "document_logo",
        "document_sequence",
        "document_template",
        "fiscal_year",
        "goods_receipt",
        "goods_receipt_charge",
        "goods_receipt_line",
        "idempotency_key",
        "import_batch",
        "inventory_balance",
        "inventory_lot",
        "inventory_lot_balance",
        "job",
        "journal_entry",
        "journal_line",
        "journal_template",
        "journal_template_line",
        "location",
        "mfa_credential",
        "outbox_message",
        "payment_method",
        "payment_term",
        "permission",
        "price_list",
        "price_list_line",
        "product",
        "product_barcode",
        "product_category",
        "product_type",
        "product_warehouse",
        "purchase_order",
        "purchase_order_charge",
        "purchase_order_line",
        "purchase_invoice",
        "purchase_invoice_charge",
        "purchase_invoice_line",
        "payment",
        "payment_allocation",
        "party_credit",
        "purchase_return",
        "purchase_return_line",
        "debit_note",
        "debit_note_line",
        "demand_forecast",
        "recurring_journal",
        "recurring_journal_line",
        "recurring_journal_run",
        "recurring_journal_run_line",
        "receiving_discrepancy",
        "reorder_suggestion",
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
        "write_off_allocation",
        "shipment",
        "shipment_charge",
        "shipment_line",
        "shipment_package",
        "scheduled_reversal",
        "stock_document",
        "stock_document_line",
        "stock_log",
        "supplier",
        "supplier_bank_details",
        "uom",
        "user_permission",
        "vat_code",
        "vat_rate",
        "user_role",
        "user_session",
        "warehouse",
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
