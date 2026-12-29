"""ORM package exports.

The platform models are exported lazily: importing ``app.models.base`` must not
eagerly import the platform package, because the platform models themselves
import the declarative base. Alembic imports the platform module explicitly in
``alembic/env.py`` so every table is registered with ``Base.metadata``. The
canonical ``document_chain`` view is a derived read model and is not mapped
here.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from app.domains.assistant.models import (
        AssistantConversation,
        AssistantMessage,
        AssistantUsageCounter,
    )
    from app.domains.catalog.models import (
        ItemSupplier,
        Product,
        ProductBarcode,
        ProductCategory,
        ProductType,
        Uom,
    )
    from app.domains.charges.models import ChargeDefinition, DocumentChargeMixin
    from app.domains.documents.models import (
        CompanyDocumentProfile,
        DocumentLogo,
        DocumentTemplate,
    )
    from app.domains.finance.dimensions.models import (
        Dimension,
        DimensionDefault,
        DimensionedLineMixin,
        DimensionValue,
        JournalLineDimension,
    )
    from app.domains.finance.ledger.models import (
        Account,
        AccountDeterminationRule,
        AccountingPeriod,
        CompanyAccountingSetting,
        FiscalYear,
        JournalEntry,
        JournalLine,
        JournalTemplate,
        JournalTemplateLine,
        RecurringJournal,
        RecurringJournalLine,
        RecurringJournalRun,
        RecurringJournalRunLine,
        ScheduledReversal,
        VatCode,
        VatRate,
    )
    from app.domains.identity.models import (
        Approval,
        ApprovalThreshold,
        AppUser,
        MfaCredential,
        Permission,
        Role,
        RolePermission,
        UserPermission,
        UserRole,
        UserSession,
    )
    from app.domains.partners.models import (
        Customer,
        CustomerBankDetails,
        CustomerGroup,
        Incoterm,
        PaymentMethod,
        PaymentTerm,
        Supplier,
        SupplierBankDetails,
    )
    from app.domains.platform.models import (
        AuditEvent,
        DocumentMixin,
        DocumentSequence,
        IdempotencyKey,
        ImportBatch,
        Job,
        OutboxMessage,
        document_table_args,
    )
    from app.domains.purchasing.orders.models import (
        PurchaseOrder,
        PurchaseOrderCharge,
        PurchaseOrderLine,
    )
    from app.domains.purchasing.receiving.models import (
        GoodsReceipt,
        GoodsReceiptCharge,
        GoodsReceiptLine,
        ReceivingDiscrepancy,
    )
    from app.domains.sales.fulfilment.models import (
        SalesOrderAllocation,
        Shipment,
        ShipmentCharge,
        ShipmentLine,
        ShipmentPackage,
    )
    from app.domains.sales.orders.models import (
        SalesOrder,
        SalesOrderCharge,
        SalesOrderLine,
    )
    from app.domains.sales.pricing.models import (
        Discount,
        PriceList,
        PriceListBreak,
        PriceListProduct,
        PriceListRange,
    )
    from app.domains.warehouse.models import Location, ProductWarehouse, Warehouse
    from app.models.base import Base, MasterDataMixin, TimestampMixin

__all__ = [
    "Account",
    "AccountDeterminationRule",
    "AccountingPeriod",
    "AppUser",
    "Approval",
    "ApprovalThreshold",
    "AssistantConversation",
    "AssistantMessage",
    "AssistantUsageCounter",
    "AuditEvent",
    "Base",
    "ChargeDefinition",
    "CompanyAccountingSetting",
    "CompanyDocumentProfile",
    "Customer",
    "CustomerBankDetails",
    "CustomerGroup",
    "Dimension",
    "DimensionDefault",
    "DimensionValue",
    "DimensionedLineMixin",
    "Discount",
    "DocumentChargeMixin",
    "DocumentLogo",
    "DocumentMixin",
    "DocumentSequence",
    "DocumentTemplate",
    "FiscalYear",
    "GoodsReceipt",
    "GoodsReceiptCharge",
    "GoodsReceiptLine",
    "IdempotencyKey",
    "ImportBatch",
    "Incoterm",
    "ItemSupplier",
    "Job",
    "JournalEntry",
    "JournalLine",
    "JournalLineDimension",
    "JournalTemplate",
    "JournalTemplateLine",
    "Location",
    "MasterDataMixin",
    "MfaCredential",
    "OutboxMessage",
    "PaymentMethod",
    "PaymentTerm",
    "Permission",
    "PriceList",
    "PriceListBreak",
    "PriceListProduct",
    "PriceListRange",
    "Product",
    "ProductBarcode",
    "ProductCategory",
    "ProductType",
    "ProductWarehouse",
    "PurchaseOrder",
    "PurchaseOrderCharge",
    "PurchaseOrderLine",
    "ReceivingDiscrepancy",
    "RecurringJournal",
    "RecurringJournalLine",
    "RecurringJournalRun",
    "RecurringJournalRunLine",
    "Role",
    "RolePermission",
    "SalesOrder",
    "SalesOrderAllocation",
    "SalesOrderCharge",
    "SalesOrderLine",
    "ScheduledReversal",
    "Shipment",
    "ShipmentCharge",
    "ShipmentLine",
    "ShipmentPackage",
    "Supplier",
    "SupplierBankDetails",
    "TimestampMixin",
    "Uom",
    "UserPermission",
    "UserRole",
    "UserSession",
    "VatCode",
    "VatRate",
    "Warehouse",
    "document_table_args",
]

_IDENTITY_EXPORTS = frozenset(
    {
        "AppUser",
        "Approval",
        "ApprovalThreshold",
        "MfaCredential",
        "Permission",
        "Role",
        "RolePermission",
        "UserPermission",
        "UserRole",
        "UserSession",
    }
)

_ASSISTANT_EXPORTS = frozenset(
    {"AssistantConversation", "AssistantMessage", "AssistantUsageCounter"}
)

_CATALOG_EXPORTS = frozenset(
    {"ItemSupplier", "Product", "ProductBarcode", "ProductCategory", "ProductType", "Uom"}
)

_WAREHOUSE_EXPORTS = frozenset({"Location", "ProductWarehouse", "Warehouse"})

_PRICING_EXPORTS = frozenset(
    {"Discount", "PriceList", "PriceListBreak", "PriceListProduct", "PriceListRange"}
)

_SALES_ORDER_EXPORTS = frozenset({"SalesOrder", "SalesOrderCharge", "SalesOrderLine"})

_FULFILMENT_EXPORTS = frozenset(
    {
        "SalesOrderAllocation",
        "Shipment",
        "ShipmentCharge",
        "ShipmentLine",
        "ShipmentPackage",
    }
)

_PURCHASING_EXPORTS = frozenset({"PurchaseOrder", "PurchaseOrderCharge", "PurchaseOrderLine"})

_RECEIVING_EXPORTS = frozenset(
    {"GoodsReceipt", "GoodsReceiptCharge", "GoodsReceiptLine", "ReceivingDiscrepancy"}
)

_PARTNER_EXPORTS = frozenset(
    {
        "Customer",
        "CustomerBankDetails",
        "CustomerGroup",
        "Incoterm",
        "PaymentMethod",
        "PaymentTerm",
        "Supplier",
        "SupplierBankDetails",
    }
)

_CHARGES_EXPORTS = frozenset({"ChargeDefinition", "DocumentChargeMixin"})

_DIMENSION_EXPORTS = frozenset(
    {
        "Dimension",
        "DimensionDefault",
        "DimensionValue",
        "DimensionedLineMixin",
        "JournalLineDimension",
    }
)

_LEDGER_EXPORTS = frozenset(
    {
        "Account",
        "AccountDeterminationRule",
        "AccountingPeriod",
        "CompanyAccountingSetting",
        "FiscalYear",
        "JournalEntry",
        "JournalLine",
        "JournalTemplate",
        "JournalTemplateLine",
        "RecurringJournal",
        "RecurringJournalLine",
        "RecurringJournalRun",
        "RecurringJournalRunLine",
        "ScheduledReversal",
        "VatCode",
        "VatRate",
    }
)

_DOCUMENTS_EXPORTS = frozenset({"CompanyDocumentProfile", "DocumentLogo", "DocumentTemplate"})

_PLATFORM_EXPORTS = frozenset(
    {
        "AuditEvent",
        "DocumentMixin",
        "DocumentSequence",
        "IdempotencyKey",
        "ImportBatch",
        "Job",
        "OutboxMessage",
        "document_table_args",
    }
)


def __getattr__(name: str) -> Any:
    if name in {"Base", "MasterDataMixin", "TimestampMixin"}:
        from app.models import base

        return getattr(base, name)
    if name in _ASSISTANT_EXPORTS:
        from app.domains.assistant import models as assistant_models

        return getattr(assistant_models, name)
    if name in _DOCUMENTS_EXPORTS:
        from app.domains.documents import models as documents_models

        return getattr(documents_models, name)
    if name in _PLATFORM_EXPORTS:
        from app.domains.platform import models as platform_models

        return getattr(platform_models, name)
    if name in _IDENTITY_EXPORTS:
        from app.domains.identity import models as identity_models

        return getattr(identity_models, name)
    if name in _CATALOG_EXPORTS:
        from app.domains.catalog import models as catalog_models

        return getattr(catalog_models, name)
    if name in _WAREHOUSE_EXPORTS:
        from app.domains.warehouse import models as warehouse_models

        return getattr(warehouse_models, name)
    if name in _PARTNER_EXPORTS:
        from app.domains.partners import models as partner_models

        return getattr(partner_models, name)
    if name in _RECEIVING_EXPORTS:
        from app.domains.purchasing.receiving import models as receiving_models

        return getattr(receiving_models, name)
    if name in _PURCHASING_EXPORTS:
        from app.domains.purchasing.orders import models as purchasing_models

        return getattr(purchasing_models, name)
    if name in _CHARGES_EXPORTS:
        from app.domains.charges import models as charges_models

        return getattr(charges_models, name)
    if name in _PRICING_EXPORTS:
        from app.domains.sales.pricing import models as pricing_models

        return getattr(pricing_models, name)
    if name in _SALES_ORDER_EXPORTS:
        from app.domains.sales.orders import models as sales_orders_models

        return getattr(sales_orders_models, name)
    if name in _FULFILMENT_EXPORTS:
        from app.domains.sales.fulfilment import models as fulfilment_models

        return getattr(fulfilment_models, name)
    if name in _DIMENSION_EXPORTS:
        from app.domains.finance.dimensions import models as dimension_models

        return getattr(dimension_models, name)
    if name in _LEDGER_EXPORTS:
        from app.domains.finance.ledger import models as ledger_models

        return getattr(ledger_models, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
