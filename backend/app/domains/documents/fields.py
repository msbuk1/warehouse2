"""Field catalogue, value formatter, layout validation and seed layouts (DOC-03, DOC-05).

The catalogue is the single allowlist of fields a template may reference, per
document type. Every entry names the data scope the resolver looks it up in
(header fields on the document, ``lines``/``charges`` rows inside tables,
``totals`` keys in totals blocks, and the ``page`` pseudo-fields).
``format_value`` is the one formatter shared by the browser designer (via
``resolve``) and the ReportLab renderer.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.domains.documents.schemas import TemplateLayout

SECTION_NAMES = (
    "page_header",
    "document_header",
    "pre_grid",
    "grid",
    "post_grid",
    "document_footer",
    "page_footer",
)
PAGE_SECTIONS = ("page_header", "page_footer")

FORMATS_BY_KIND: dict[str, tuple[str, ...]] = {
    "text": ("plain",),
    "money": ("gbp_2dp", "plain_2dp", "plain_0dp"),
    "quantity": ("trimmed", "fixed_0", "fixed_1", "fixed_2", "fixed_3"),
    "date": ("uk_short", "uk_long", "iso"),
    "percent": ("pct_1dp", "pct_2dp", "pct_trimmed"),
}
DEFAULT_FORMAT_BY_KIND: dict[str, str] = {
    "text": "plain",
    "money": "gbp_2dp",
    "quantity": "trimmed",
    "date": "uk_short",
    "percent": "pct_1dp",
}


@dataclass(frozen=True)
class FieldDef:
    key: str
    label: str
    kind: str
    group: str
    scope: str  # header | lines | charges | vat_summary | totals | page
    barcode_capable: bool = False
    # Totals only: a clearer name when the document also shows charge totals.
    label_with_charges: str | None = None


PAGE_NUMBER_FIELD = FieldDef("page_number", "Page", "text", "page", "page", barcode_capable=False)
PAGE_NUMBER_MARKER = "Page — of —"
# Tables that print nothing, not bare headings, when they have no rows.
OPTIONAL_TABLES = ("charges", "vat_summary")
# Left out of a totals block when the document has no charges.
CHARGE_TOTALS = ("charge_net_total", "charge_vat_total")
# Rows that only say something new when there are charges.
TOTALS_WITH_CHARGES = (*CHARGE_TOTALS, "total_net")


def _f(
    key: str,
    label: str,
    kind: str = "text",
    *,
    group: str = "document",
    scope: str = "header",
    barcode: bool = False,
    with_charges: str | None = None,
) -> FieldDef:
    return FieldDef(
        key=key,
        label=label,
        kind=kind,
        group=group,
        scope=scope,
        barcode_capable=barcode,
        label_with_charges=with_charges,
    )


def _company_fields() -> tuple[FieldDef, ...]:
    return (
        _f("company_name", "Company name", group="company"),
        _f("company_address_line1", "Company address line 1", group="company"),
        _f("company_address_line2", "Company address line 2", group="company"),
        _f("company_city", "Company city", group="company"),
        _f("company_county", "Company county", group="company"),
        _f("company_postcode", "Company postcode", group="company"),
        _f("company_country_code", "Company country", group="company"),
        _f("company_vat_registration_number", "Company VAT number", group="company"),
        _f("company_phone", "Company phone", group="company"),
        _f("company_email", "Company email", group="company"),
        _f("company_address", "Company address", group="company"),
        _f("company_registration_number", "Company registration number", group="company"),
        _f("company_registered_office", "Registered office", group="company"),
        _f("company_registration_line", "Company registration details", group="company"),
        _f("company_office_line", "Company office line", group="company"),
    )


def _warehouse_fields() -> tuple[FieldDef, ...]:
    return (
        _f("warehouse_code", "Warehouse code", group="warehouse"),
        _f("warehouse_name", "Warehouse name", group="warehouse"),
    )


def _customer_and_delivery_fields() -> tuple[FieldDef, ...]:
    return (
        _f("customer_code", "Customer code", group="customer"),
        _f("customer_name", "Customer name", group="customer"),
        _f("customer_address", "Customer address", group="customer"),
        _f("customer_address_line1", "Customer address line 1", group="customer"),
        _f("customer_address_line2", "Customer address line 2", group="customer"),
        _f("customer_city", "Customer city", group="customer"),
        _f("customer_county", "Customer county", group="customer"),
        _f("customer_postcode", "Customer postcode", group="customer"),
        _f("customer_country_code", "Customer country", group="customer"),
        _f("delivery_address", "Delivery address", group="delivery"),
        _f("delivery_address_line1", "Delivery address line 1", group="delivery"),
        _f("delivery_address_line2", "Delivery address line 2", group="delivery"),
        _f("delivery_city", "Delivery city", group="delivery"),
        _f("delivery_county", "Delivery county", group="delivery"),
        _f("delivery_postcode", "Delivery postcode", group="delivery"),
        _f("delivery_country_code", "Delivery country", group="delivery"),
    )


def _charge_fields() -> tuple[FieldDef, ...]:
    return (
        _f("definition_code", "Charge code", group="charges", scope="charges"),
        _f("definition_name", "Charge", group="charges", scope="charges"),
        _f("basis_quantity", "Basis qty", "quantity", group="charges", scope="charges"),
        _f("rate", "Rate", "money", group="charges", scope="charges"),
        _f("amount", "Amount", "money", group="charges", scope="charges"),
        _f("effective_amount", "Effective amount", "money", group="charges", scope="charges"),
        _f("vat_rate_pct", "VAT %", "percent", group="charges", scope="charges"),
        _f("vat_amount", "VAT", "money", group="charges", scope="charges"),
        _f("gross_amount", "Gross", "money", group="charges", scope="charges"),
    )


def _total_fields(net_key: str, vat_key: str) -> tuple[FieldDef, ...]:
    """One wording for the totals of every order document."""
    names = (
        (net_key, "Net total", "Goods net"),
        (vat_key, "VAT", "VAT on goods"),
        ("charge_net_total", "Carriage and charges net", None),
        ("charge_vat_total", "VAT on carriage and charges", None),
        ("total_net", "Total net", None),
        ("total_vat", "VAT", "Total VAT"),
        ("grand_total", "Grand total", None),
    )
    return tuple(
        _f(key, label, "money", group="totals", scope="totals", with_charges=with_charges)
        for key, label, with_charges in names
    )


def _vat_summary_fields() -> tuple[FieldDef, ...]:
    return (
        _f("vat_rate_label", "VAT rate", group="vat_summary", scope="vat_summary"),
        _f("net_amount", "Net", "money", group="vat_summary", scope="vat_summary"),
        _f("vat_amount", "VAT", "money", group="vat_summary", scope="vat_summary"),
    )


_PO_LINES = (
    _f("line_number", "Line", "quantity", group="lines", scope="lines"),
    _f("product_sku", "SKU", group="lines", scope="lines"),
    _f("product_description", "Description", group="lines", scope="lines"),
    _f("quantity", "Qty", "quantity", group="lines", scope="lines"),
    _f("uom_code", "UoM", group="lines", scope="lines"),
    _f("unit_cost", "Unit cost", "money", group="lines", scope="lines"),
    _f("discount_percent", "Discount %", "percent", group="lines", scope="lines"),
    _f("net_amount", "Net", "money", group="lines", scope="lines"),
    _f("vat_amount", "VAT", "money", group="lines", scope="lines"),
    _f("gross_amount", "Gross", "money", group="lines", scope="lines"),
    _f("expected_date", "Expected", "date", group="lines", scope="lines"),
    _f("vat_rate_pct", "VAT %", "percent", group="lines", scope="lines"),
)

_PO_FIELDS: tuple[FieldDef, ...] = (
    *_company_fields(),
    _f("document_number", "Document number"),
    _f("order_date", "Order date", "date"),
    _f("reference", "Reference"),
    _f("currency_code", "Currency"),
    _f("payment_term_code", "Payment term"),
    _f("confirmed_by", "Confirmed by"),
    _f("confirmed_at", "Confirmed at", "date"),
    _f("status_label", "Status"),
    _f("supplier_code", "Supplier code", group="supplier"),
    _f("supplier_name", "Supplier name", group="supplier"),
    _f("supplier_address_line1", "Supplier address line 1", group="supplier"),
    _f("supplier_address_line2", "Supplier address line 2", group="supplier"),
    _f("supplier_city", "Supplier city", group="supplier"),
    _f("supplier_county", "Supplier county", group="supplier"),
    _f("supplier_postcode", "Supplier postcode", group="supplier"),
    _f("supplier_country_code", "Supplier country", group="supplier"),
    *_warehouse_fields(),
    *_PO_LINES,
    *_charge_fields(),
    _f("line_net_total", "Line net total", "money", group="totals", scope="totals"),
    _f("line_vat_total", "Line VAT total", "money", group="totals", scope="totals"),
    _f("charge_net_total", "Charges net total", "money", group="totals", scope="totals"),
    _f("charge_vat_total", "Charges VAT total", "money", group="totals", scope="totals"),
    _f("grand_total", "Grand total", "money", group="totals", scope="totals"),
    PAGE_NUMBER_FIELD,
)

_SO_LINES = (
    _f("line_number", "Line", "quantity", group="lines", scope="lines"),
    _f("product_sku", "SKU", group="lines", scope="lines"),
    _f("product_description", "Description", group="lines", scope="lines"),
    _f("quantity", "Qty", "quantity", group="lines", scope="lines"),
    _f("uom_code", "UoM", group="lines", scope="lines"),
    _f("unit_price", "Unit price", "money", group="lines", scope="lines"),
    _f("discount_percent", "Discount %", "percent", group="lines", scope="lines"),
    _f("vat_rate_pct", "VAT %", "percent", group="lines", scope="lines"),
    _f("net_amount", "Net", "money", group="lines", scope="lines"),
    _f("vat_amount", "VAT", "money", group="lines", scope="lines"),
    _f("gross_amount", "Gross", "money", group="lines", scope="lines"),
)

_SO_FIELDS: tuple[FieldDef, ...] = (
    *_company_fields(),
    _f("document_number", "Sales order number"),
    _f("order_date", "Order date", "date"),
    _f("required_date", "Required date", "date"),
    _f("reference", "Reference"),
    _f("currency_code", "Currency"),
    _f("status_label", "Status"),
    _f("payment_term_code", "Payment terms"),
    _f("acknowledged_by", "Acknowledged by"),
    _f("acknowledged_at", "Acknowledged at", "date"),
    *_customer_and_delivery_fields(),
    _f("next_steps_heading", "Next steps heading", group="wording"),
    _f("next_steps", "Next steps", group="wording"),
    _f("contact_line", "Contact for questions", group="wording"),
    *_warehouse_fields(),
    *_SO_LINES,
    *_charge_fields(),
    *_vat_summary_fields(),
    *_total_fields("net_total", "vat_total"),
    PAGE_NUMBER_FIELD,
)

_SI_LINES = (
    _f("line_number", "Line", "quantity", group="lines", scope="lines"),
    _f("product_sku", "SKU", group="lines", scope="lines"),
    _f("product_description", "Description", group="lines", scope="lines"),
    _f("quantity", "Qty", "quantity", group="lines", scope="lines"),
    _f("uom_code", "UoM", group="lines", scope="lines"),
    _f("unit_price", "Unit price", "money", group="lines", scope="lines"),
    _f("discount_percent", "Discount %", "percent", group="lines", scope="lines"),
    _f("net_amount", "Net", "money", group="lines", scope="lines"),
    _f("vat_rate_pct", "VAT %", "percent", group="lines", scope="lines"),
    _f("vat_amount", "VAT", "money", group="lines", scope="lines"),
    _f("gross_amount", "Gross", "money", group="lines", scope="lines"),
)

_SI_FIELDS: tuple[FieldDef, ...] = (
    *_company_fields(),
    _f("document_number", "Document number"),
    _f("document_date", "Document date", "date"),
    _f("due_date", "Due date", "date"),
    _f("accounting_date", "Accounting date", "date"),
    _f("currency_code", "Currency"),
    _f("payment_term_code", "Payment term"),
    _f("status_label", "Status"),
    _f("invoice_type_label", "Document type"),
    _f("customer_code", "Customer code", group="customer"),
    _f("customer_name", "Customer name", group="customer"),
    _f("customer_address_line1", "Customer address line 1", group="customer"),
    _f("customer_address_line2", "Customer address line 2", group="customer"),
    _f("customer_city", "Customer city", group="customer"),
    _f("customer_county", "Customer county", group="customer"),
    _f("customer_postcode", "Customer postcode", group="customer"),
    _f("customer_country_code", "Customer country", group="customer"),
    _f("sales_order_number", "Sales order", group="document"),
    *_warehouse_fields(),
    _f("vat_by_rate_summary", "VAT by rate summary", group="totals"),
    _f("bank_details", "Bank details", group="payment"),
    *_SI_LINES,
    *_charge_fields(),
    _f("line_net_total", "Line net total", "money", group="totals", scope="totals"),
    _f("line_vat_total", "Line VAT total", "money", group="totals", scope="totals"),
    _f("charge_net_total", "Charges net total", "money", group="totals", scope="totals"),
    _f("charge_vat_total", "Charges VAT total", "money", group="totals", scope="totals"),
    _f("grand_total", "Grand total", "money", group="totals", scope="totals"),
    PAGE_NUMBER_FIELD,
)

_PUTAWAY_FIELDS: tuple[FieldDef, ...] = (
    *_company_fields(),
    _f("location_code", "Location code", barcode=True),
    _f("location_name", "Location name"),
    _f("warehouse_code", "Warehouse code", group="warehouse"),
    _f("warehouse_name", "Warehouse name", group="warehouse"),
    _f("location_type_code", "Location type code"),
    _f("location_type_name", "Location type"),
    PAGE_NUMBER_FIELD,
)

_PACKAGE_FIELDS: tuple[FieldDef, ...] = (
    *_company_fields(),
    _f("shipment_number", "Shipment number", group="shipment"),
    _f("carrier_name", "Carrier name", group="shipment"),
    _f("tracking_number", "Tracking number", group="shipment", barcode=True),
    _f("package_number", "Package number", group="package"),
    _f("delivery_customer_name", "Deliver to", group="delivery"),
    _f("delivery_address", "Delivery address", group="delivery"),
    _f("delivery_address_line1", "Delivery address line 1", group="delivery"),
    _f("delivery_address_line2", "Delivery address line 2", group="delivery"),
    _f("delivery_city", "Delivery city", group="delivery"),
    _f("delivery_county", "Delivery county", group="delivery"),
    _f("delivery_postcode", "Delivery postcode", group="delivery"),
    _f("delivery_country_code", "Delivery country", group="delivery"),
    _f("warehouse_code", "Warehouse code", group="warehouse"),
    _f("warehouse_name", "Warehouse name", group="warehouse"),
    _f("weight_kg", "Weight (kg)", "quantity", group="package"),
    _f("dimensions_text", "Dimensions", group="package"),
    _f("number_of_packages", "Packages", "quantity", group="package"),
    PAGE_NUMBER_FIELD,
)

CATALOGUES: dict[str, tuple[FieldDef, ...]] = {
    "purchase_order": _PO_FIELDS,
    "sales_order_acknowledgement": _SO_FIELDS,
    "sales_invoice": _SI_FIELDS,
    "putaway_label": _PUTAWAY_FIELDS,
    "package_label": _PACKAGE_FIELDS,
}

ALLOWED_TABLE_SOURCES: dict[str, tuple[str, ...]] = {
    "purchase_order": ("lines", "charges"),
    "sales_order_acknowledgement": ("lines", "charges", "vat_summary"),
    "sales_invoice": ("lines", "charges"),
    "putaway_label": (),
    "package_label": (),
}

ORDER_DOCUMENT_TYPES = ("purchase_order", "sales_order_acknowledgement", "sales_invoice")


def field_map(document_type: str) -> dict[str, FieldDef]:
    """Catalogue entries keyed by field key for header/page/totals lookups.

    Keys may repeat across the lines and charges scopes (``vat_amount``,
    ``gross_amount``), so table-column validation and resolution must use
    :func:`scoped_field`; this flat map covers the unique-scope fields only.
    """
    return {
        field.key: field
        for field in CATALOGUES[document_type]
        if field.scope in ("header", "page", "totals")
    }


def scoped_field(document_type: str, scope: str, key: str) -> FieldDef | None:
    """The catalogue entry for ``key`` within one scope, if any."""
    for field in CATALOGUES[document_type]:
        if field.scope == scope and field.key == key:
            return field
    return None


def totals_for(document_type: str) -> list[FieldDef]:
    """Catalogue total keys selectable in a totals block."""
    return [field for field in CATALOGUES[document_type] if field.scope == "totals"]


def formats_for_kind(kind: str) -> tuple[str, ...]:
    return FORMATS_BY_KIND[kind]


def default_format(kind: str) -> str:
    return DEFAULT_FORMAT_BY_KIND[kind]


# -- the one formatter ---------------------------------------------------------

_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _decimal(value: Any) -> Decimal:
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def _quantize(value: Decimal, places: int) -> Decimal:
    return value.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)


def format_value(kind: str, format_key: str | None, value: Any, *, currency: str = "GBP") -> str:
    """Format one catalogue value; ``None`` renders as empty text.

    An amount in another currency carries its code rather than a pound sign.

    This is the ONLY formatter: ``resolve`` uses it for the browser designer
    and the PDF renderer consumes already-formatted strings.
    """
    if value is None:
        return ""
    fmt = format_key or DEFAULT_FORMAT_BY_KIND[kind]
    if kind == "text":
        return str(value)
    if kind == "date":
        moment = value.date() if isinstance(value, datetime) else value
        if not isinstance(moment, date):  # defensive: string dates pass through
            return str(moment)
        if fmt == "uk_long":
            return f"{moment.day} {_MONTHS[moment.month - 1]} {moment.year}"
        if fmt == "iso":
            return moment.isoformat()
        return f"{moment.day:02d}/{moment.month:02d}/{moment.year}"
    number = _decimal(value)
    if kind == "money":
        if fmt == "plain_0dp":
            return f"{_quantize(number, 0):,.0f}"
        if fmt == "plain_2dp":
            return f"{_quantize(number, 2):,.2f}"
        quantized = _quantize(number, 2)
        sign = "-" if quantized < 0 else ""
        symbol = "£" if currency == "GBP" else f"{currency}\u00a0"
        return f"{sign}{symbol}{abs(quantized):,.2f}"
    if kind == "quantity":
        if fmt == "trimmed":
            return format(number.normalize(), "f")
        places = int(fmt.rsplit("_", 1)[1])
        return f"{_quantize(number, places):.{places}f}"
    if kind == "percent":
        if fmt == "pct_trimmed":
            return f"{format(number.normalize(), 'f')}%"
        places = 2 if fmt == "pct_2dp" else 1
        return f"{_quantize(number, places):.{places}f}%"
    return str(value)


# -- layout validation ----------------------------------------------------------


def validate_layout(document_type: str, layout: dict[str, Any]) -> list[dict[str, str]]:
    """Semantic catalogue checks over a dumped layout dict.

    Returns ``[{path, message}]`` with dotted paths such as
    ``sections.grid[0].columns[1].field``; an empty list means valid.
    Structural checks (extra keys, ranges) already ran in Pydantic.
    ``position`` needs no semantic check here: Pydantic allows it only on
    logo/text/field/table/totals/barcode blocks and forbids it elsewhere.
    """
    errors: list[dict[str, str]] = []

    def err(path: str, message: str) -> None:
        errors.append({"path": path, "message": message})

    catalogue = field_map(document_type)
    totals_keys = {field.key for field in totals_for(document_type)}
    allowed_sources = ALLOWED_TABLE_SOURCES[document_type]
    sections = layout.get("sections", {})

    def check_format(path: str, field_def: FieldDef, fmt: Any) -> None:
        if fmt is not None and fmt not in FORMATS_BY_KIND[field_def.kind]:
            allowed = ", ".join(FORMATS_BY_KIND[field_def.kind])
            err(
                path,
                f"format {fmt!r} is not valid for {field_def.kind} field "
                f"{field_def.key!r} (allowed: {allowed})",
            )

    def check_visible_when(base: str, block: dict[str, Any]) -> None:
        """DOC-25: the pick-list rule must name a header/page catalogue field.

        Structural shape (op literal, value length) is Pydantic's job; only the
        catalogue scope and the op/value pairing are semantic, so they are
        reported with the dotted layout path like every other check here.
        """
        rule = block.get("visible_when")
        if not isinstance(rule, dict):
            return
        key = rule.get("field")
        field_def = catalogue.get(str(key))
        if field_def is None:
            err(f"{base}.visible_when.field", f"unknown field {key!r} for {document_type}")
        elif field_def.scope not in ("header", "page"):
            err(
                f"{base}.visible_when.field",
                f"field {key!r} is a {field_def.scope} field and cannot drive visibility "
                "(header/page fields only)",
            )
        op = rule.get("op")
        value = rule.get("value")
        if op in ("equals", "not_equals") and (value is None or value == ""):
            err(f"{base}.visible_when.value", f"value is required for op {op!r}")

    def check_block(section: str, block: dict[str, Any], base: str, *, inside_column: bool) -> None:
        block_type = block.get("type")
        if inside_column and block_type in ("column", "page_break"):
            err(base, f"{block_type} blocks are not allowed inside a column")
            return
        if section in PAGE_SECTIONS and block_type in ("table", "totals", "page_break"):
            err(base, f"{block_type} blocks are not allowed in {section} (simple blocks only)")
        check_visible_when(base, block)
        if block_type == "column":
            for inner_index, inner in enumerate(block.get("blocks", []) or []):
                if isinstance(inner, dict):
                    check_block(section, inner, f"{base}.blocks[{inner_index}]", inside_column=True)
            return
        if block_type == "field":
            key = block.get("field")
            field_def = catalogue.get(str(key))
            if field_def is None:
                err(f"{base}.field", f"unknown field {key!r} for {document_type}")
            elif field_def.scope not in ("header", "page"):
                err(
                    f"{base}.field",
                    f"field {key!r} is a {field_def.scope} field and cannot be used "
                    "as a field block",
                )
            else:
                check_format(f"{base}.format", field_def, block.get("format"))
        elif block_type in ("barcode", "qr"):
            key = block.get("field")
            field_def = catalogue.get(str(key))
            what = "barcode" if block_type == "barcode" else "QR code"
            if field_def is None:
                err(f"{base}.field", f"unknown field {key!r} for {document_type}")
            elif field_def.kind != "text" or not field_def.barcode_capable:
                err(
                    f"{base}.field",
                    f"field {key!r} cannot be used as a {what} (text, barcode-capable fields only)",
                )
        elif block_type == "table":
            source = block.get("source")
            if source not in allowed_sources:
                allowed = ", ".join(allowed_sources) or "(none for labels)"
                err(
                    f"{base}.source",
                    f"table source {source!r} is not allowed for {document_type} "
                    f"(allowed: {allowed})",
                )
            else:
                for col_index, column in enumerate(block.get("columns", [])):
                    col_base = f"{base}.columns[{col_index}]"
                    key = column.get("field")
                    field_def = scoped_field(document_type, str(source), str(key))
                    if field_def is None:
                        anywhere = catalogue.get(str(key))
                        if anywhere is not None:
                            err(
                                f"{col_base}.field",
                                f"field {key!r} is a {anywhere.scope} field and cannot be used "
                                f"in a {source} table",
                            )
                        else:
                            err(
                                f"{col_base}.field",
                                f"unknown field {key!r} for {document_type}",
                            )
                    else:
                        check_format(f"{col_base}.format", field_def, column.get("format"))
        elif block_type == "totals":
            for row_index, key in enumerate(block.get("rows", [])):
                if key not in totals_keys:
                    allowed = ", ".join(sorted(totals_keys)) or "(none for this type)"
                    err(
                        f"{base}.rows[{row_index}]",
                        f"unknown totals key {key!r} for {document_type} (allowed: {allowed})",
                    )

    for section in SECTION_NAMES:
        for index, block in enumerate(sections.get(section, [])):
            if isinstance(block, dict):
                check_block(section, block, f"sections.{section}[{index}]", inside_column=False)

    if document_type in ORDER_DOCUMENT_TYPES:
        grid_tables = [b for b in sections.get("grid", []) if b.get("type") == "table"]
        if len(grid_tables) != 1:
            err("sections.grid", "order documents must contain exactly one table block in grid")
        elif grid_tables[0].get("source") != "lines":
            err("sections.grid", "the grid table must use source 'lines'")
    return errors


def empty_layout() -> dict[str, Any]:
    """A layout with all seven sections present and empty."""
    return {"sections": {name: [] for name in SECTION_NAMES}}


# -- seeded default templates ---------------------------------------------------

_SEED_NAMESPACE = uuid.UUID("12345678-1234-5678-1234-567812345678")


def seed_template_id(document_type: str, name: str) -> uuid.UUID:
    """Deterministic UUID for a seeded template (uuid5)."""
    return uuid.uuid5(_SEED_NAMESPACE, f"warehouse2.document-template:{document_type}:{name}")


def _fld(field: str, width: int = 100, **extra: Any) -> dict[str, Any]:
    return {"type": "field", "field": field, "width_pct": width, **extra}


def _txt(text: str, width: int = 100, **extra: Any) -> dict[str, Any]:
    return {"type": "text", "text": text, "width_pct": width, **extra}


def _col(field: str, width: int, **extra: Any) -> dict[str, Any]:
    return {"field": field, "width_pct": width, **extra}


def _space(height_mm: int) -> dict[str, Any]:
    return {"type": "spacer", "height_mm": height_mm, "width_pct": 100}


def _column(blocks: list[dict[str, Any]], width: int = 50) -> dict[str, Any]:
    return {"type": "column", "width_pct": width, "blocks": blocks}


def _normalise(raw: dict[str, Any]) -> dict[str, Any]:
    return TemplateLayout.model_validate(raw).model_dump(mode="json")


def _po_layout() -> dict[str, Any]:
    return _normalise(
        {
            "sections": {
                "page_header": [
                    {"type": "logo", "width_pct": 25, "align": "left"},
                    _fld("company_name", 75, show_label=False, bold=True, size_pt=14),
                ],
                "document_header": [
                    _txt("Purchase Order", bold=True, size_pt=16, font_family="serif"),
                    _fld("document_number", 50, show_label=False, bold=True, size_pt=12),
                    _fld("order_date", 50, format="uk_long"),
                ],
                "pre_grid": [
                    _column(
                        [
                            _fld("supplier_name", 100, bold=True),
                            _fld("supplier_address_line1", 100),
                            _fld("supplier_city", 100),
                            _fld("supplier_postcode", 100),
                        ]
                    ),
                    _column(
                        [
                            _fld("warehouse_name", 100),
                            _fld("reference", 100),
                            _fld("payment_term_code", 100),
                            _fld("status_label", 100),
                        ]
                    ),
                ],
                "grid": [
                    {
                        "type": "table",
                        "source": "lines",
                        "width_pct": 100,
                        "columns": [
                            _col("product_sku", 12),
                            _col("product_description", 28),
                            _col("quantity", 8, align="right"),
                            _col("uom_code", 7),
                            _col("unit_cost", 10, align="right"),
                            _col("net_amount", 10, align="right"),
                            _col("vat_amount", 8, align="right"),
                            _col("gross_amount", 10, align="right"),
                            _col("expected_date", 7, format="uk_long"),
                        ],
                    }
                ],
                "post_grid": [
                    {
                        "type": "table",
                        "source": "charges",
                        "width_pct": 100,
                        "columns": [
                            _col("definition_name", 35),
                            _col("basis_quantity", 15, align="right"),
                            _col("rate", 15, align="right"),
                            _col("effective_amount", 15, align="right"),
                            _col("vat_rate_pct", 10, align="right"),
                            _col("vat_amount", 10, align="right"),
                        ],
                    },
                    {"type": "spacer", "height_mm": 4, "width_pct": 100},
                    {
                        "type": "totals",
                        "rows": [
                            "line_net_total",
                            "charge_net_total",
                            "line_vat_total",
                            "charge_vat_total",
                            "grand_total",
                        ],
                        "width_pct": 50,
                        "bold": True,
                        # Position (row placement) is right; align (content
                        # inside the block) stays at its "right" default.
                        "position": "right",
                    },
                ],
                "document_footer": [
                    _txt(
                        "Please quote the purchase order number on all correspondence.",
                        italic=True,
                        size_pt=8,
                    )
                ],
                "page_footer": [
                    _fld("document_number", 50, show_label=False, size_pt=8),
                    _fld("page_number", 50, show_label=False, align="right", size_pt=8),
                ],
            }
        }
    )


# The order documents are one family: these parts are shared by every default, so
# a change to the header, tables, totals or footer reaches all of them.


def _line_col(field: str, width: int, **extra: Any) -> dict[str, Any]:
    return _col(field, width, size_pt=9, **extra)


def _amount_col(field: str, width: int, **extra: Any) -> dict[str, Any]:
    return _line_col(field, width, align="right", **extra)


def _address_column(
    heading: str, name: str, address: str, *extra: dict[str, Any]
) -> dict[str, Any]:
    return _column(
        [
            _txt(heading, bold=True),
            _fld(name, show_label=False),
            _fld(address, show_label=False),
            *extra,
        ],
        32,
    )


def _table(source: str, columns: list[dict[str, Any]], width: int = 100) -> dict[str, Any]:
    return {"type": "table", "source": source, "width_pct": width, "columns": columns}


def _family_layout(
    *,
    title: str,
    date_field: str,
    pre_grid: list[dict[str, Any]],
    line_columns: list[dict[str, Any]],
    net_total: str,
    footer: list[dict[str, Any]],
) -> dict[str, Any]:
    """The shared design: only the title, parties, columns and closing text vary."""
    return _normalise(
        {
            "sections": {
                "page_header": [
                    {"type": "logo", "width_pct": 25, "align": "left"},
                    _fld("company_name", 75, show_label=False, bold=True, size_pt=14),
                    _space(6),
                ],
                "document_header": [
                    _txt(title, bold=True, size_pt=16),
                    _space(2),
                    _fld("document_number", 50, show_label=False, bold=True, size_pt=12),
                    _fld(date_field, 50, format="uk_long"),
                    _space(5),
                ],
                "pre_grid": [*pre_grid, _space(6)],
                "grid": [_table("lines", line_columns)],
                "post_grid": [
                    _space(5),
                    _table(
                        "charges",
                        [
                            _line_col("definition_name", 38, label="Carriage and charges"),
                            _amount_col("basis_quantity", 9, label="Qty"),
                            _amount_col("rate", 11),
                            _amount_col("effective_amount", 12, label="Net"),
                            _amount_col("vat_rate_pct", 8, format="pct_trimmed"),
                            _amount_col("vat_amount", 10),
                            _amount_col("gross_amount", 12),
                        ],
                    ),
                    _space(4),
                    {
                        "type": "totals",
                        "rows": [
                            net_total,
                            "charge_net_total",
                            "total_net",
                            "total_vat",
                            "grand_total",
                        ],
                        "width_pct": 50,
                        # Position (row placement) is right; align (content
                        # inside the block) stays at its "right" default.
                        "position": "right",
                    },
                    _space(4),
                    {
                        **_table(
                            "vat_summary",
                            [
                                _line_col("vat_rate_label", 30),
                                _amount_col("net_amount", 35),
                                _amount_col("vat_amount", 35),
                            ],
                            50,
                        ),
                        "position": "right",
                    },
                ],
                "document_footer": [_space(8), *footer],
                "page_footer": [
                    _fld(
                        "company_registration_line",
                        show_label=False,
                        align="center",
                        size_pt=7,
                    ),
                    _fld("company_office_line", show_label=False, align="center", size_pt=7),
                    _fld("document_number", 50, show_label=False, size_pt=8),
                    _fld("page_number", 50, show_label=False, align="right", size_pt=8),
                ],
            }
        }
    )


def _sales_line_columns() -> list[dict[str, Any]]:
    return [
        _line_col("product_sku", 12),
        _line_col("product_description", 24),
        _amount_col("quantity", 7),
        _line_col("uom_code", 7),
        _amount_col("unit_price", 11),
        _amount_col("discount_percent", 9, label="Disc %", format="pct_trimmed"),
        _amount_col("net_amount", 11),
        _amount_col("vat_rate_pct", 8, format="pct_trimmed"),
        _amount_col("vat_amount", 10),
        _amount_col("gross_amount", 12),
    ]


def _so_layout() -> dict[str, Any]:
    return _family_layout(
        title="Sales Order Acknowledgement",
        date_field="order_date",
        pre_grid=[
            _address_column("Bill to", "customer_name", "customer_address"),
            _address_column("Deliver to", "customer_name", "delivery_address"),
            _column(
                [
                    _fld("reference", label="Your reference"),
                    _fld("required_date", format="uk_long"),
                    _fld("payment_term_code"),
                    _fld("currency_code"),
                    _fld("status_label"),
                    _fld("warehouse_name", label="Warehouse"),
                ],
                36,
            ),
        ],
        line_columns=_sales_line_columns(),
        net_total="net_total",
        footer=[
            _fld("next_steps_heading", show_label=False, bold=True),
            _fld("next_steps", show_label=False),
            _space(2),
            _fld("contact_line", show_label=False),
        ],
    )


def _si_layout() -> dict[str, Any]:
    return _normalise(
        {
            "sections": {
                "page_header": [
                    {"type": "logo", "width_pct": 25, "align": "left"},
                    _fld("company_name", 75, show_label=False, bold=True, size_pt=14),
                ],
                "document_header": [
                    _fld(
                        "invoice_type_label",
                        100,
                        show_label=False,
                        bold=True,
                        size_pt=16,
                        font_family="serif",
                    ),
                    _fld("document_number", 50, show_label=False, bold=True, size_pt=12),
                    _fld("document_date", 50, format="uk_long"),
                    _fld("due_date", 50, format="uk_long"),
                    _fld("payment_term_code", 50),
                ],
                "pre_grid": [
                    _column(
                        [
                            _fld("customer_name", 100, bold=True),
                            _fld("customer_address_line1", 100),
                            _fld("customer_address_line2", 100),
                            _fld("customer_city", 100),
                            _fld("customer_postcode", 100),
                        ]
                    ),
                    _column(
                        [
                            _fld("sales_order_number", 100),
                            _fld("warehouse_name", 100),
                            _fld("accounting_date", 100, format="uk_long"),
                            _fld("status_label", 100),
                        ]
                    ),
                ],
                "grid": [
                    {
                        "type": "table",
                        "source": "lines",
                        "width_pct": 100,
                        "columns": [
                            _col("product_sku", 12),
                            _col("product_description", 26),
                            _col("quantity", 8, align="right"),
                            _col("uom_code", 6),
                            _col("unit_price", 10, align="right"),
                            _col("discount_percent", 8, align="right"),
                            _col("net_amount", 9, align="right"),
                            _col("vat_rate_pct", 6, align="right"),
                            _col("vat_amount", 7, align="right"),
                            _col("gross_amount", 8, align="right"),
                        ],
                    }
                ],
                "post_grid": [
                    {
                        "type": "table",
                        "source": "charges",
                        "width_pct": 100,
                        "columns": [
                            _col("definition_name", 35),
                            _col("basis_quantity", 15, align="right"),
                            _col("rate", 15, align="right"),
                            _col("effective_amount", 15, align="right"),
                            _col("vat_rate_pct", 10, align="right"),
                            _col("vat_amount", 10, align="right"),
                        ],
                    },
                    {"type": "spacer", "height_mm": 4, "width_pct": 100},
                    {
                        "type": "totals",
                        "rows": [
                            "line_net_total",
                            "charge_net_total",
                            "line_vat_total",
                            "charge_vat_total",
                            "grand_total",
                        ],
                        "width_pct": 50,
                        "bold": True,
                        # Position (row placement) is right; align (content
                        # inside the block) stays at its "right" default.
                        "position": "right",
                    },
                    _fld("vat_by_rate_summary", 100, show_label=False, size_pt=9),
                ],
                "document_footer": [
                    _fld("bank_details", 100, show_label=False, size_pt=9),
                    _txt(
                        "Please quote the invoice number on all correspondence.",
                        italic=True,
                        size_pt=8,
                    ),
                ],
                "page_footer": [
                    _fld("document_number", 50, show_label=False, size_pt=8),
                    _fld("page_number", 50, show_label=False, align="right", size_pt=8),
                ],
            }
        }
    )


def _putaway_layout() -> dict[str, Any]:
    return _normalise(
        {
            "sections": {
                "page_header": [],
                "document_header": [
                    _fld("warehouse_name", show_label=False, bold=True, size_pt=11, align="center")
                ],
                "pre_grid": [
                    _fld("location_name", show_label=False, align="center", size_pt=10),
                    _fld("location_type_name", show_label=False, align="center", size_pt=9),
                ],
                "grid": [],
                "post_grid": [],
                "document_footer": [
                    {
                        "type": "barcode",
                        "field": "location_code",
                        "human_readable": True,
                        "width_pct": 100,
                        "size_pt": 10,
                        "align": "center",
                    },
                    _fld("location_code", show_label=False, bold=True, size_pt=12, align="center"),
                    _fld("warehouse_code", show_label=False, align="center", size_pt=9),
                ],
                "page_footer": [],
            }
        }
    )


def _package_layout() -> dict[str, Any]:
    return _normalise(
        {
            "sections": {
                "page_header": [
                    _fld("carrier_name", show_label=False, bold=True, size_pt=14, align="center")
                ],
                "document_header": [
                    _fld("shipment_number", 50, show_label=True),
                    _fld("package_number", 50),
                ],
                "pre_grid": [
                    {
                        "type": "barcode",
                        "field": "tracking_number",
                        "human_readable": True,
                        "width_pct": 100,
                        "size_pt": 10,
                        "align": "center",
                    },
                    _fld("tracking_number", show_label=False, bold=True, align="center"),
                    _fld("number_of_packages", 50),
                    _fld("weight_kg", 50),
                ],
                "grid": [],
                "post_grid": [
                    _fld("delivery_customer_name", show_label=False, bold=True, size_pt=12),
                    _fld("delivery_address", show_label=False),
                    _fld("dimensions_text", 50),
                    _fld("warehouse_name", 50),
                ],
                "document_footer": [
                    _txt(
                        "Please quote the tracking number on all correspondence.",
                        italic=True,
                        size_pt=8,
                    )
                ],
                "page_footer": [_fld("page_number", show_label=False, align="center", size_pt=8)],
            }
        }
    )


@dataclass(frozen=True)
class SeedTemplate:
    id: uuid.UUID
    document_type: str
    name: str
    page_width_mm: Decimal
    page_height_mm: Decimal
    margin_mm: Decimal
    layout: dict[str, Any]


SEED_TEMPLATES: tuple[SeedTemplate, ...] = (
    SeedTemplate(
        id=seed_template_id("purchase_order", "Default purchase order"),
        document_type="purchase_order",
        name="Default purchase order",
        page_width_mm=Decimal("210"),
        page_height_mm=Decimal("297"),
        margin_mm=Decimal("10"),
        layout=_po_layout(),
    ),
    SeedTemplate(
        id=seed_template_id("sales_order_acknowledgement", "Default sales order acknowledgement"),
        document_type="sales_order_acknowledgement",
        name="Default sales order acknowledgement",
        page_width_mm=Decimal("210"),
        page_height_mm=Decimal("297"),
        margin_mm=Decimal("10"),
        layout=_so_layout(),
    ),
    SeedTemplate(
        id=seed_template_id("sales_invoice", "Default sales invoice"),
        document_type="sales_invoice",
        name="Default sales invoice",
        page_width_mm=Decimal("210"),
        page_height_mm=Decimal("297"),
        margin_mm=Decimal("10"),
        layout=_si_layout(),
    ),
    SeedTemplate(
        id=seed_template_id("putaway_label", "Default putaway label"),
        document_type="putaway_label",
        name="Default putaway label",
        page_width_mm=Decimal("50"),
        page_height_mm=Decimal("30"),
        margin_mm=Decimal("3"),
        layout=_putaway_layout(),
    ),
    SeedTemplate(
        id=seed_template_id("package_label", "Default package label"),
        document_type="package_label",
        name="Default package label",
        page_width_mm=Decimal("102"),
        page_height_mm=Decimal("152"),
        margin_mm=Decimal("10"),
        layout=_package_layout(),
    ),
)


__all__ = [
    "ALLOWED_TABLE_SOURCES",
    "CATALOGUES",
    "DEFAULT_FORMAT_BY_KIND",
    "FORMATS_BY_KIND",
    "ORDER_DOCUMENT_TYPES",
    "PAGE_NUMBER_FIELD",
    "PAGE_NUMBER_MARKER",
    "PAGE_SECTIONS",
    "SECTION_NAMES",
    "SEED_TEMPLATES",
    "FieldDef",
    "SeedTemplate",
    "default_format",
    "empty_layout",
    "field_map",
    "format_value",
    "formats_for_kind",
    "scoped_field",
    "seed_template_id",
    "totals_for",
    "validate_layout",
]
