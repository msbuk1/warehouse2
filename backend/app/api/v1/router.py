"""Version 1 API router composition."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1.routes import documents, health, imports, jobs
from app.domains.assistant.chat_routes import router as assistant_chat_router
from app.domains.assistant.conversation_routes import router as assistant_conversations_router
from app.domains.assistant.routes import router as assistant_router
from app.domains.catalog.routes import (
    product_categories_router,
    product_types_router,
    products_router,
    supplier_items_router,
    uoms_router,
)
from app.domains.charges.routes import router as charge_definitions_router
from app.domains.documents.routes import router as documents_design_router
from app.domains.emailing.routes import (
    email_outbox_router,
    email_settings_router,
)
from app.domains.finance.banking.reconciliation_routes import (
    bank_transactions_router,
    reconciliations_router,
    statements_router,
)
from app.domains.finance.banking.routes import router as bank_accounts_router
from app.domains.finance.budgets.routes import budgets_router
from app.domains.finance.creditcontrol.disputes import router as creditcontrol_disputes_router
from app.domains.finance.creditcontrol.history import router as creditcontrol_history_router
from app.domains.finance.creditcontrol.promises import router as creditcontrol_promises_router
from app.domains.finance.creditcontrol.reminders import router as creditcontrol_reminders_router
from app.domains.finance.creditcontrol.routes import router as creditcontrol_statements_router
from app.domains.finance.currency.routes import (
    currencies_router,
    currency_settings_router,
    exchange_rates_router,
)
from app.domains.finance.dimensions.routes import (
    dimension_defaults_router,
    dimensions_router,
)
from app.domains.finance.ledger.determination_routes import (
    router as account_determination_router,
)
from app.domains.finance.ledger.recurring_routes import (
    journal_reversal_router,
    recurring_router,
    reversals_router,
    runs_router,
    templates_router,
)
from app.domains.finance.ledger.routes import (
    accounting_settings_router,
    accounts_router,
    fiscal_years_router,
    journals_router,
    periods_router,
    vat_codes_router,
)
from app.domains.finance.paymentruns.routes import router as payment_runs_router
from app.domains.finance.payments.routes import party_credits_router
from app.domains.finance.payments.routes import router as payments_router
from app.domains.identity.routes import router as identity_router
from app.domains.inventory.counts.routes import router as stock_counts_router
from app.domains.inventory.lots.routes import router as lots_router
from app.domains.inventory.lots.routes import serials_router
from app.domains.inventory.stock.routes import router as stock_router
from app.domains.labels.routes import router as labels_router
from app.domains.partners.routes import (
    customer_groups_router,
    customers_router,
    incoterms_router,
    payment_methods_router,
    payment_terms_router,
    suppliers_router,
)
from app.domains.planning.routes import accuracy_router as planning_accuracy_router
from app.domains.planning.routes import forecasts_router as planning_forecasts_router
from app.domains.planning.routes import planned_pos_router as planned_pos_router
from app.domains.planning.routes import router as planning_policies_router
from app.domains.planning.routes import suggestions_router as planning_suggestions_router
from app.domains.platform.attachments.routes import router as attachments_router
from app.domains.platform.company_settings.routes import router as company_settings_router
from app.domains.purchasing.invoices.routes import router as purchase_invoices_router
from app.domains.purchasing.orders.routes import pricing_router as purchase_pricing_router
from app.domains.purchasing.orders.routes import router as purchase_orders_router
from app.domains.purchasing.receiving.routes import (
    discrepancies_router as receiving_discrepancies_router,
)
from app.domains.purchasing.receiving.routes import router as goods_receipts_router
from app.domains.purchasing.returns.routes import performance_router as supplier_performance_router
from app.domains.purchasing.returns.routes import router as purchase_returns_router
from app.domains.reporting.inspector_routes import router as inspector_router
from app.domains.reporting.querywriter_routes import router as query_writer_router
from app.domains.reporting.routes import dashboard_router as reporting_dashboard_router
from app.domains.reporting.routes import exports_router as reporting_exports_router
from app.domains.reporting.routes import operational_router as reporting_operational_router
from app.domains.reporting.routes import router as reporting_financial_router
from app.domains.sales.bulk_routes import (
    orders_bulk_router,
    shipments_bulk_router,
)
from app.domains.sales.fulfilment.routes import allocation_actions_router
from app.domains.sales.fulfilment.routes import allocations_router as sales_allocations_router
from app.domains.sales.fulfilment.routes import router as shipments_router
from app.domains.sales.fulfilment_methods.routes import router as fulfilment_methods_router
from app.domains.sales.invoices.routes import credit_notes_router, writeoffs_router
from app.domains.sales.invoices.routes import returns_router as sales_returns_router
from app.domains.sales.invoices.routes import router as sales_invoices_router
from app.domains.sales.orders.routes import customers_router as sales_customers_router
from app.domains.sales.orders.routes import router as sales_orders_router
from app.domains.sales.pricing.routes import (
    discounts_router,
    price_lists_router,
    pricing_router,
)
from app.domains.warehouse.routes import (
    locations_router,
    product_warehouses_router,
    warehouses_router,
)

router = APIRouter()
router.include_router(health.router)
router.include_router(identity_router)
router.include_router(labels_router)
router.include_router(jobs.router)
router.include_router(documents.router)
router.include_router(imports.router)
router.include_router(attachments_router)
router.include_router(company_settings_router)
router.include_router(documents_design_router)
router.include_router(email_settings_router)
router.include_router(email_outbox_router)
router.include_router(uoms_router)
router.include_router(product_categories_router)
router.include_router(product_types_router)
router.include_router(products_router)
router.include_router(supplier_items_router)
router.include_router(warehouses_router)
router.include_router(locations_router)
router.include_router(product_warehouses_router)
router.include_router(planning_policies_router)
router.include_router(planning_forecasts_router)
router.include_router(planning_suggestions_router)
router.include_router(planning_accuracy_router)
router.include_router(planned_pos_router)
router.include_router(suppliers_router)
router.include_router(customers_router)
router.include_router(customer_groups_router)
router.include_router(incoterms_router)
router.include_router(payment_terms_router)
router.include_router(payment_methods_router)
router.include_router(fulfilment_methods_router)
router.include_router(accounts_router)
router.include_router(journals_router)
router.include_router(fiscal_years_router)
router.include_router(periods_router)
router.include_router(accounting_settings_router)
router.include_router(vat_codes_router)
router.include_router(currencies_router)
router.include_router(exchange_rates_router)
router.include_router(currency_settings_router)
router.include_router(account_determination_router)
router.include_router(templates_router)
router.include_router(recurring_router)
router.include_router(runs_router)
router.include_router(reversals_router)
router.include_router(journal_reversal_router)
router.include_router(charge_definitions_router)
router.include_router(dimensions_router)
router.include_router(dimension_defaults_router)
router.include_router(budgets_router)
router.include_router(stock_router)
router.include_router(stock_counts_router)
router.include_router(lots_router)
router.include_router(serials_router)
router.include_router(purchase_orders_router)
router.include_router(purchase_pricing_router)
router.include_router(goods_receipts_router)
router.include_router(receiving_discrepancies_router)
router.include_router(purchase_invoices_router)
router.include_router(payments_router)
router.include_router(party_credits_router)
router.include_router(payment_runs_router)
router.include_router(bank_accounts_router)
router.include_router(statements_router)
router.include_router(reconciliations_router)
router.include_router(bank_transactions_router)
router.include_router(purchase_returns_router)
router.include_router(supplier_performance_router)
router.include_router(price_lists_router)
router.include_router(discounts_router)
router.include_router(pricing_router)
router.include_router(orders_bulk_router)
router.include_router(sales_orders_router)
router.include_router(sales_customers_router)
router.include_router(sales_allocations_router)
router.include_router(allocation_actions_router)
router.include_router(shipments_bulk_router)
router.include_router(shipments_router)
router.include_router(sales_invoices_router)
router.include_router(credit_notes_router)
router.include_router(sales_returns_router)
router.include_router(writeoffs_router)
router.include_router(reporting_financial_router)
router.include_router(reporting_operational_router)
router.include_router(reporting_dashboard_router)
router.include_router(reporting_exports_router)
router.include_router(query_writer_router)
router.include_router(inspector_router)
router.include_router(creditcontrol_statements_router)
router.include_router(creditcontrol_disputes_router)
router.include_router(creditcontrol_promises_router)
router.include_router(creditcontrol_history_router)
router.include_router(creditcontrol_reminders_router)
router.include_router(assistant_router)
router.include_router(assistant_conversations_router)
router.include_router(assistant_chat_router)
