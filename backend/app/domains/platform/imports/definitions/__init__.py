"""Feature 23 stage 1 master-data import definitions (DL-06, X-30).

``register_import_definitions`` is called lazily by
``batch_service.get_import_registry()``. Definitions register in the
spec dependency order; each declares its parent definitions so the
registry order and migration-set ordering agree.
"""

from __future__ import annotations

from app.domains.platform.imports.definition import ImportDefinitionRegistry
from app.domains.platform.imports.definitions.catalog import (
    item_supplier_definition,
    product_barcodes_definition,
    product_categories_definition,
    product_types_definition,
    products_definition,
    units_of_measure_definition,
)
from app.domains.platform.imports.definitions.partners import (
    customer_groups_definition,
    customers_definition,
    payment_methods_definition,
    payment_terms_definition,
    suppliers_definition,
)
from app.domains.platform.imports.definitions.price_lists import price_lists_definition
from app.domains.platform.imports.definitions.sales_finance import (
    charge_definitions_definition,
    fulfilment_methods_definition,
)
from app.domains.platform.imports.definitions.transactional import (
    purchase_orders_definition,
    sales_orders_definition,
    stock_adjustments_definition,
)
from app.domains.platform.imports.definitions.warehouse import (
    locations_definition,
    warehouses_definition,
)


def register_import_definitions(registry: ImportDefinitionRegistry) -> None:
    """Register all master-data definitions in dependency order."""

    for definition in (
        units_of_measure_definition(),
        product_categories_definition(),
        product_types_definition(),
        products_definition(),
        product_barcodes_definition(),
        warehouses_definition(),
        locations_definition(),
        payment_terms_definition(),
        payment_methods_definition(),
        customer_groups_definition(),
        fulfilment_methods_definition(),
        suppliers_definition(),
        item_supplier_definition(),
        customers_definition(),
        price_lists_definition(),
        charge_definitions_definition(),
        stock_adjustments_definition(),
        sales_orders_definition(),
        purchase_orders_definition(),
    ):
        registry.register(definition)


__all__ = ["register_import_definitions"]
