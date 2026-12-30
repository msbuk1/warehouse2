"""Price-list import definition (feature 31 hierarchy, DL-06).

One flat leaf row per template line: list + optional customer + validity
range + product + minimum quantity, with ``unit_price`` the only mutable
field. Minimum quantity 1 is the base product price; greater quantities
are quantity breaks. Whole-file rules (base-presence per grouped product,
range overlaps in file and database) live in the definition's
``validate_file`` hook and base-before-break execution order in its
``order_operations`` hook, both consulted by the load-session engine. The
legacy batch service calls the handler row by row in file order, where a
break row arriving before its base row fails as a row command error.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.catalog.models import Product
from app.domains.partners.models import Customer
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportFileIssue,
    ImportRow,
    command_error,
    parse_decimal_string,
    parse_iso_date,
)
from app.domains.platform.imports.definitions._common import (
    coerce_date,
    coerce_decimal,
    decide_operation,
    parse_code,
    resolve_product_id,
    run_command,
    values_to_apply,
)
from app.domains.platform.quantity import QUANTITY_QUANTUM
from app.domains.sales.pricing.models import (
    PriceList,
    PriceListBreak,
    PriceListProduct,
    PriceListRange,
)
from app.domains.sales.pricing.service import (
    PriceListBreakSpec,
    PriceListProductSpec,
    PriceListRangeSpec,
    PriceListService,
)


def parse_minimum_quantity(value: str) -> Decimal:
    """Parse a leaf minimum quantity: at least 1, at most 4 decimal places."""

    quantity = parse_decimal_string(value)
    if quantity < 1:
        raise ValueError("minimum_quantity must be at least 1; 1 is the base price")
    if quantity.quantize(QUANTITY_QUANTUM) != quantity:
        raise ValueError("minimum_quantity has more than 4 decimal places")
    return quantity.quantize(QUANTITY_QUANTUM)


def _list_name(value: Any) -> str:
    return str(value or "").strip()


def _customer_code(value: Any) -> str | None:
    cleaned = str(value or "").strip().upper()
    return cleaned or None


def _sku(value: Any) -> str:
    return str(value or "").strip().upper()


def _qty(value: Any) -> Decimal:
    return coerce_decimal(value).quantize(QUANTITY_QUANTUM)


def _leaf_key(parsed: Mapping[str, Any]) -> tuple[Any, ...]:
    return (
        _list_name(parsed.get("list_name")),
        _customer_code(parsed.get("customer_code")),
        coerce_date(parsed.get("valid_from")),
        coerce_date(parsed.get("valid_to")),
        _sku(parsed.get("product_sku")),
        _qty(parsed.get("minimum_quantity"))
        if parsed.get("minimum_quantity") is not None
        else None,
    )


def _key_fields(
    parsed: Mapping[str, Any],
) -> tuple[str, str | None, date | None, date | None, str, Decimal]:
    key = _leaf_key(parsed)
    return (
        str(key[0]),
        key[1] if isinstance(key[1], str) or key[1] is None else str(key[1]),
        key[2] if isinstance(key[2], date) or key[2] is None else coerce_date(key[2]),
        key[3] if isinstance(key[3], date) or key[3] is None else coerce_date(key[3]),
        str(key[4]),
        _qty(key[5]),
    )


def _customer_by_code(session: Session, customer_code: str | None) -> Customer | None:
    if not customer_code:
        return None
    return session.execute(
        select(Customer).where(Customer.code == customer_code)
    ).scalar_one_or_none()


def _list_for(session: Session, list_name: str, customer_code: str | None) -> PriceList | None:
    service = PriceListService(session)
    if customer_code:
        customer = _customer_by_code(session, customer_code)
        if customer is None:
            return None
        price_list = service.get_by_customer(customer.id)
        if price_list is not None and price_list.name != list_name:
            return None
        return price_list
    return service.get_general_by_name(list_name)


def _range_for(
    price_list: PriceList, valid_from: date | None, valid_to: date | None
) -> PriceListRange | None:
    for price_range in price_list.ranges:
        if price_range.valid_from == valid_from and price_range.valid_to == valid_to:
            return price_range
    return None


def _product_by_sku(session: Session, sku: str) -> Product | None:
    if not sku:
        return None
    return session.execute(select(Product).where(Product.sku == sku)).scalar_one_or_none()


def _product_row_for(
    session: Session, price_range: PriceListRange, product_id: Any, *, lock: bool = False
) -> PriceListProduct | None:
    row = session.execute(
        select(PriceListProduct).where(
            PriceListProduct.range_id == price_range.id,
            PriceListProduct.product_id == product_id,
        )
    ).scalar_one_or_none()
    if row is None or not lock:
        return row
    # Lock by id first: PriceListProduct eager-loads its product (joined),
    # and locking that joined query would hit the nullable outer-join side.
    locked_id = session.execute(
        select(PriceListProduct.id)
        .where(PriceListProduct.id == row.id)
        .with_for_update(of=PriceListProduct)
    ).scalar_one_or_none()
    if locked_id is None:
        return None
    return session.get(PriceListProduct, locked_id)


def _break_for(
    session: Session, product_row: PriceListProduct, qty: Decimal
) -> PriceListBreak | None:
    return session.execute(
        select(PriceListBreak).where(
            PriceListBreak.price_list_product_id == product_row.id,
            PriceListBreak.min_qty == qty,
        )
    ).scalar_one_or_none()


def _lock_break(session: Session, break_row: PriceListBreak) -> PriceListBreak | None:
    return session.execute(
        select(PriceListBreak).where(PriceListBreak.id == break_row.id).with_for_update()
    ).scalar_one_or_none()


def _find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    list_name, customer_code, valid_from, valid_to, sku, qty = _key_fields(parsed)
    price_list = _list_for(session, list_name, customer_code)
    if price_list is None:
        return None
    price_range = _range_for(price_list, valid_from, valid_to)
    if price_range is None:
        return None
    product = _product_by_sku(session, sku)
    if product is None:
        return None
    product_row = _product_row_for(session, price_range, product.id, lock=True)
    if product_row is None:
        return None
    if qty == 1:
        return {"unit_price": product_row.unit_price}
    break_row = _break_for(session, product_row, qty)
    if break_row is None:
        return None
    locked = _lock_break(session, break_row)
    return {"unit_price": (locked or break_row).unit_price}


def _base_exists(
    session: Session,
    list_name: str,
    customer_code: str | None,
    valid_from: date | None,
    valid_to: date | None,
    sku: str,
) -> bool:
    price_list = _list_for(session, list_name, customer_code)
    if price_list is None:
        return False
    price_range = _range_for(price_list, valid_from, valid_to)
    if price_range is None:
        return False
    product = _product_by_sku(session, sku)
    if product is None:
        return False
    return _product_row_for(session, price_range, product.id) is not None


def _ranges_overlap(
    first: tuple[date | None, date | None], second: tuple[date | None, date | None]
) -> bool:
    a_from, a_to = first
    b_from, b_to = second
    starts_before_other_ends = a_from is None or b_to is None or a_from <= b_to
    other_starts_before_ends = b_from is None or a_to is None or b_from <= a_to
    return starts_before_other_ends and other_starts_before_ends


def _validate_price_file(
    session: Session, rows: Sequence[ImportRow], mode: str
) -> list[ImportFileIssue]:
    issues: list[ImportFileIssue] = []

    def fields(row: ImportRow) -> tuple[str, str | None, date | None, date | None, str, Decimal]:
        return _key_fields(row.parsed)

    # Validity order per row.
    for row in rows:
        _name, _customer, valid_from, valid_to, _sku_value, _quantity = fields(row)
        if valid_from is not None and valid_to is not None and valid_to < valid_from:
            issues.append(
                ImportFileIssue(
                    kind="INVALID_VALUE",
                    source_row=row.row_number,
                    field="valid_to",
                    message="valid_to must not be before valid_from.",
                )
            )

    # Distinct ranges per (list, customer): overlaps within the file and
    # against database ranges of the same list.
    ranges_by_list: dict[
        tuple[str, str | None], dict[tuple[date | None, date | None], list[ImportRow]]
    ] = {}
    for row in rows:
        list_name, customer_code, valid_from, valid_to, _sku_value, _quantity = fields(row)
        ranges_by_list.setdefault((list_name, customer_code), {}).setdefault(
            (valid_from, valid_to), []
        ).append(row)

    for (list_name, customer_code), distinct in ranges_by_list.items():
        range_keys = sorted(
            distinct.keys(),
            key=lambda item: (
                item[0].isoformat() if item[0] else "",
                item[1].isoformat() if item[1] else "",
            ),
        )
        for index, first in enumerate(range_keys):
            for second in range_keys[index + 1 :]:
                if _ranges_overlap(first, second):
                    for row in distinct[second]:
                        issues.append(
                            ImportFileIssue(
                                kind="INVALID_VALUE",
                                source_row=row.row_number,
                                field="valid_from",
                                message="Price-list ranges must not overlap within this file.",
                            )
                        )
        price_list = _list_for(session, list_name, customer_code)
        if price_list is not None:
            db_ranges = [(existing.valid_from, existing.valid_to) for existing in price_list.ranges]
            for file_range, file_rows in distinct.items():
                for db_range in db_ranges:
                    if db_range != file_range and _ranges_overlap(file_range, db_range):
                        for row in file_rows:
                            issues.append(
                                ImportFileIssue(
                                    kind="INVALID_VALUE",
                                    source_row=row.row_number,
                                    field="valid_from",
                                    message="Price-list range overlaps an existing range.",
                                )
                            )

    # Base/break completeness per (list, customer, range, product) group.
    groups: dict[tuple[str, str | None, date | None, date | None, str], list[ImportRow]] = {}
    for row in rows:
        list_name, customer_code, valid_from, valid_to, sku, _quantity = fields(row)
        groups.setdefault((list_name, customer_code, valid_from, valid_to, sku), []).append(row)

    for (list_name, customer_code, valid_from, valid_to, sku), group_rows in groups.items():
        base_rows = [r for r in group_rows if _qty(r.parsed.get("minimum_quantity")) == 1]
        break_rows = [r for r in group_rows if _qty(r.parsed.get("minimum_quantity")) > 1]
        if mode == "UPDATE":
            continue
        in_db = _base_exists(session, list_name, customer_code, valid_from, valid_to, sku)
        if not in_db and not base_rows:
            for row in break_rows:
                issues.append(
                    ImportFileIssue(
                        kind="BASE_PRICE_REQUIRED",
                        source_row=row.row_number,
                        field="minimum_quantity",
                        message=(
                            "A quantity break needs the base price row "
                            "(minimum_quantity 1) for this product in this range."
                        ),
                    )
                )
        if mode == "CREATE" and in_db:
            for row in base_rows:
                issues.append(
                    ImportFileIssue(
                        kind="PRICE_LEAF_EXISTS",
                        source_row=row.row_number,
                        field="minimum_quantity",
                        message="The base price for this product already exists in this range.",
                    )
                )
    return issues


def _order_price_operations(
    operations: list[dict[str, Any]], parsed_by_source_row: Mapping[int, ImportRow]
) -> list[dict[str, Any]]:
    def sort_key(operation: dict[str, Any]) -> tuple[Any, ...]:
        source_row = int(operation.get("source_row") or 0)
        parsed_row = parsed_by_source_row.get(source_row)
        if parsed_row is None:
            return (1, "", "", "", "", "", Decimal(0), source_row)
        list_name, customer_code, valid_from, valid_to, sku, qty = _key_fields(parsed_row.parsed)
        return (
            0,
            list_name,
            customer_code or "",
            valid_from.isoformat() if valid_from else "",
            valid_to.isoformat() if valid_to else "",
            sku,
            qty,
            source_row,
        )

    return sorted(operations, key=sort_key)


def _parent_references(parsed: dict[str, Any]) -> tuple[tuple[str, tuple[Any, ...]], ...]:
    refs: list[tuple[str, tuple[Any, ...]]] = []
    if parsed.get("product_sku"):
        refs.append(("products", (_sku(parsed["product_sku"]),)))
    customer_code = _customer_code(parsed.get("customer_code"))
    if customer_code:
        refs.append(("customers", (customer_code,)))
    return tuple(refs)


def _locate_leaf(
    session: Session, parsed: Mapping[str, Any]
) -> tuple[PriceList | None, PriceListRange | None, Product | None, PriceListProduct | None]:
    list_name, customer_code, valid_from, valid_to, sku, _quantity = _key_fields(parsed)
    price_list = _list_for(session, list_name, customer_code)
    if price_list is None:
        return None, None, None, None
    price_range = _range_for(price_list, valid_from, valid_to)
    product = _product_by_sku(session, sku)
    product_row = None
    if price_range is not None and product is not None:
        product_row = _product_row_for(session, price_range, product.id, lock=True)
    return price_list, price_range, product, product_row


def _update_leaf_price(
    context: ImportContext,
    parsed: Mapping[str, Any],
    unit_price: Any,
) -> None:
    if unit_price is None:
        raise command_error("Column 'unit_price' is required.", column="unit_price")
    session = context.session
    _list_name_value, _customer, _vf, _vt, _sku_value, qty = _key_fields(parsed)
    price_list, price_range, _product, product_row = _locate_leaf(session, parsed)
    if price_list is None or price_range is None or product_row is None:
        raise command_error("Price-list leaf not found to update.", column="product_sku")
    service = PriceListService(session)
    if qty == 1:
        run_command(
            "unit_price",
            lambda: service.update_product_price(
                actor=context.actor,
                price_list_id=price_list.id,
                range_id=price_range.id,
                product_row_id=product_row.id,
                unit_price=unit_price,
            ),
        )
        return
    break_row = _break_for(session, product_row, qty)
    if break_row is None:
        raise command_error(
            "Price-list quantity break not found to update.", column="minimum_quantity"
        )
    specs = [
        PriceListBreakSpec(min_qty=existing.min_qty, unit_price=existing.unit_price)
        for existing in sorted(product_row.breaks, key=lambda item: item.min_qty)
        if existing.min_qty != qty
    ]
    specs.append(PriceListBreakSpec(min_qty=qty, unit_price=unit_price))
    specs.sort(key=lambda spec: coerce_decimal(spec.min_qty))
    run_command(
        "unit_price",
        lambda: service.update_product_breaks(
            actor=context.actor,
            price_list_id=price_list.id,
            range_id=price_range.id,
            product_row_id=product_row.id,
            breaks=specs,
        ),
    )


def _create_leaf(context: ImportContext, parsed: Mapping[str, Any], unit_price: Any) -> None:
    if unit_price is None:
        raise command_error("Column 'unit_price' is required.", column="unit_price")
    session = context.session
    list_name, customer_code, valid_from, valid_to, sku, qty = _key_fields(parsed)
    product_id = resolve_product_id(session, sku, column="product_sku")
    if product_id is None:
        raise command_error(f"Unknown product SKU {sku!r}.", column="product_sku")
    customer_id = None
    if customer_code:
        customer = _customer_by_code(session, customer_code)
        if customer is None:
            raise command_error(f"Unknown customer code {customer_code!r}.", column="customer_code")
        customer_id = customer.id
    service = PriceListService(session)
    price_list = _list_for(session, list_name, customer_code)
    if customer_id is not None:
        existing_list = service.get_by_customer(customer_id)
        if existing_list is not None and existing_list.name != list_name:
            raise command_error(
                "A price structure already exists for this customer under a different list name.",
                column="list_name",
            )
    if qty == 1:
        product_spec = PriceListProductSpec(product_id=product_id, unit_price=unit_price)
        if price_list is None:
            run_command(
                "unit_price",
                lambda: service.create(
                    actor=context.actor,
                    name=list_name,
                    customer_id=customer_id,
                    ranges=[
                        PriceListRangeSpec(
                            valid_from=valid_from, valid_to=valid_to, products=[product_spec]
                        )
                    ],
                ),
            )
            return
        price_range = _range_for(price_list, valid_from, valid_to)
        if price_range is None:
            price_range = run_command(
                "valid_from",
                lambda: service.add_range(
                    actor=context.actor,
                    price_list_id=price_list.id,
                    valid_from=valid_from,
                    valid_to=valid_to,
                ),
            )
        range_id = price_range.id
        run_command(
            "unit_price",
            lambda: service.add_products(
                actor=context.actor,
                price_list_id=price_list.id,
                range_id=range_id,
                products=[product_spec],
            ),
        )
        return
    # Quantity break create: the base product row must already exist (in the
    # database, or created by an earlier base row in this commit).
    price_range = _range_for(price_list, valid_from, valid_to) if price_list is not None else None
    product_row = (
        _product_row_for(session, price_range, product_id, lock=True)
        if price_range is not None
        else None
    )
    if price_list is None or price_range is None or product_row is None:
        raise command_error(
            "A quantity break needs the base price row (minimum_quantity 1) "
            "for this product in this range.",
            column="minimum_quantity",
        )
    if _break_for(session, product_row, qty) is not None:
        raise command_error(
            "A quantity break with this minimum quantity already exists.",
            column="minimum_quantity",
        )
    specs = [
        PriceListBreakSpec(min_qty=existing.min_qty, unit_price=existing.unit_price)
        for existing in sorted(product_row.breaks, key=lambda item: item.min_qty)
    ]
    specs.append(PriceListBreakSpec(min_qty=qty, unit_price=unit_price))
    specs.sort(key=lambda spec: coerce_decimal(spec.min_qty))
    run_command(
        "unit_price",
        lambda: service.update_product_breaks(
            actor=context.actor,
            price_list_id=price_list.id,
            range_id=price_range.id,
            product_row_id=product_row.id,
            breaks=specs,
        ),
    )


def _price_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    unit_price = values.get("unit_price")
    if context.apply_values is not None:
        _update_leaf_price(context, row.parsed, unit_price)
        return
    if row.parsed.get("minimum_quantity") is None:
        raise command_error("Column 'minimum_quantity' is required.", column="minimum_quantity")
    existing = _find_existing(context.session, dict(row.parsed))
    operation = decide_operation(context, exists=existing is not None)
    if operation == "update":
        _update_leaf_price(context, row.parsed, unit_price)
        return
    if existing is not None:
        qty = _qty(row.parsed.get("minimum_quantity"))
        if qty == 1:
            raise command_error(
                "The base price for this product already exists in this range.",
                column="minimum_quantity",
            )
        raise command_error(
            "A price break with this minimum quantity already exists.",
            column="minimum_quantity",
        )
    _create_leaf(context, row.parsed, unit_price)


def price_lists_definition() -> ImportDefinition:
    return ImportDefinition(
        key="price-lists",
        label="Price lists",
        columns=(
            ImportColumn(
                "list_name",
                description="Price list name (general list), or the customer structure name.",
            ),
            ImportColumn(
                "customer_code",
                required=False,
                parser=parse_code,
                description="Optional customer code; blank means a general list.",
            ),
            ImportColumn(
                "valid_from",
                required=False,
                parser=parse_iso_date,
                description="Optional range start date; blank is unbounded.",
            ),
            ImportColumn(
                "valid_to",
                required=False,
                parser=parse_iso_date,
                description="Optional range end date; blank is unbounded.",
            ),
            ImportColumn("product_sku", parser=parse_code, description="Product SKU."),
            ImportColumn(
                "minimum_quantity",
                parser=parse_minimum_quantity,
                description="1 is the base price; above 1 is a quantity break.",
            ),
            ImportColumn(
                "unit_price",
                parser=parse_decimal_string,
                description="Unit price for this quantity.",
            ),
        ),
        handler=_price_handler,
        dependencies=("products", "customers"),
        version="1",
        natural_key_columns=(
            "list_name",
            "customer_code",
            "valid_from",
            "valid_to",
            "product_sku",
            "minimum_quantity",
        ),
        view_permission="sales:pricing:view",
        create_permission="sales:pricing:edit",
        edit_permission="sales:pricing:edit",
        sample_row={
            "list_name": "General",
            "customer_code": "",
            "valid_from": "2027-01-01",
            "valid_to": "",
            "product_sku": "SKU-001",
            "minimum_quantity": "1",
            "unit_price": "12.5000",
        },
        mutable_fields=("unit_price",),
        key_of=_leaf_key,
        find_existing=_find_existing,
        parent_references_of=_parent_references,
        validate_file=_validate_price_file,
        order_operations=_order_price_operations,
    )
