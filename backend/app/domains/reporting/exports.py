"""Report export registry and CSV formatting (feature 21, chunk 4).

``REPORT_REGISTRY`` maps every exportable ``report_key`` to its title,
permission group (``financial`` / ``operational``), frozen column list and
a generator that reuses the chunk 1-3 report services unpaginated — no
calculation is duplicated here; parameter validation and defaults mirror
the screen routes (dates default to today / the current fiscal period,
dimension selection passes straight through to the GL services).

CSV cell formatting (pinned): money columns render as plain 2dp strings
(no currency symbol, no thousands separators); quantity, rate, percent
and WAC columns render as trimmed plain decimals via
``format(value.normalize(), "f")`` — the same idiom as
``documents.fields.format_value`` for ``quantity``/``trimmed``; dates and
datetimes render ISO; booleans render ``true``/``false``; ``None`` is
empty; lists join with ``;``. Row dicts are keyed by column ``key``.

VAT return export shape (pinned, columns ``box, section, description,
amount_gbp``): three META rows first (``box=""``, ``section="META"``,
descriptions ``PERIOD_FROM`` / ``PERIOD_TO`` / ``FILING_DUE_DATE`` with
the ISO date in ``amount_gbp``), then BOX1..BOX9 rows (``section="BOX"``,
standard HMRC descriptions, Decimal amounts), then six BREAKDOWN rows
(``box=""``, ``section="BREAKDOWN"``) for the figures behind the boxes:
sales output VAT, credit-note output VAT, purchase input VAT, debit-note
input VAT, Box 6 net raw and Box 7 net raw.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import UnprocessableError
from app.domains.finance.ledger.service import FiscalCalendarService
from app.domains.reporting.aged import AgedReportService
from app.domains.reporting.budget_variance import BudgetVarianceService
from app.domains.reporting.gl_reports import GlFinancialReportService
from app.domains.reporting.operational import OperationalReportService
from app.domains.reporting.vat import compute_vat_return

REPORT_EXPORT_JOB_TYPE = "report.export"

GROUP_VIEW_PERMISSIONS: dict[str, str] = {
    "financial": "reports:financial:view",
    "operational": "reports:operational:view",
}

# Page size / single-call limit used to drain the paginated chunk-3
# services without changing their behaviour (dormant stock materialises
# every row before slicing, so it is drained with one wide call).
_BATCH_SIZE = 500
_UNPAGINATED_LIMIT = 2_147_483_647


@dataclass(frozen=True)
class ReportColumn:
    """One frozen export column (``kind`` drives CSV cell formatting)."""

    key: str
    label: str
    kind: str = "text"  # text | money | quantity | decimal | date | datetime | int | bool


@dataclass(frozen=True)
class ReportDefinition:
    """One exportable report: group, columns and row generator."""

    key: str
    title: str
    group: str  # financial | operational
    columns: tuple[ReportColumn, ...]
    generate: Callable[[Session, dict[str, Any]], Iterable[dict[str, Any]]]
    # Needed as well as the group's scope, for a report over a second area.
    extra_permission: str | None = None

    @property
    def view_permissions(self) -> tuple[str, ...]:
        group = GROUP_VIEW_PERMISSIONS[self.group]
        return (group, self.extra_permission) if self.extra_permission else (group,)

    def columns_snapshot(self) -> list[dict[str, str]]:
        """The key+label list frozen onto the ``ReportExport`` row."""
        return [{"key": column.key, "label": column.label} for column in self.columns]

    def column_kinds(self) -> dict[str, str]:
        return {column.key: column.kind for column in self.columns}


def format_cell(value: Any, kind: str = "text") -> str:
    """Render one CSV cell (see module docstring for the pinned rules)."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, Decimal):
        if kind == "money":
            return format(value.quantize(Decimal("0.01")), ".2f")
        return format(value.normalize(), "f")
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (list, tuple)):
        return ";".join(str(item) for item in value)
    return str(value)


# ---------------------------------------------------------------------------
# Parameter parsing (params arrive as a JSON object from the create body)
# ---------------------------------------------------------------------------


def _param(params: dict[str, Any], *names: str) -> tuple[str | None, Any]:
    for name in names:
        if name in params and params[name] is not None:
            return name, params[name]
    return None, None


def _date_param(params: dict[str, Any], *names: str, default: date | None = None) -> date | None:
    name, value = _param(params, *names)
    if value is None:
        return default
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        raise UnprocessableError(
            f"Parameter '{name}' must be an ISO date (YYYY-MM-DD).",
            details={"field": name},
        ) from None


def _uuid_param(params: dict[str, Any], *names: str) -> uuid.UUID | None:
    name, value = _param(params, *names)
    if value is None:
        return None
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(str(value))
    except (ValueError, AttributeError, TypeError):
        raise UnprocessableError(
            f"Parameter '{name}' must be a UUID.",
            details={"field": name},
        ) from None


def _bool_param(params: dict[str, Any], name: str, *, default: bool = False) -> bool:
    value = params.get(name)
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in {"true", "1", "yes"}:
        return True
    if isinstance(value, str) and value.strip().lower() in {"false", "0", "no"}:
        return False
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    raise UnprocessableError(
        f"Parameter '{name}' must be a boolean.",
        details={"field": name},
    )


def _int_param(params: dict[str, Any], *names: str, default: int | None = None) -> int | None:
    name, value = _param(params, *names)
    if value is None:
        return default
    if isinstance(value, bool):
        raise UnprocessableError(
            f"Parameter '{name}' must be an integer.",
            details={"field": name},
        )
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    try:
        return int(str(value).strip())
    except (ValueError, TypeError):
        raise UnprocessableError(
            f"Parameter '{name}' must be an integer.",
            details={"field": name},
        ) from None


def _str_param(params: dict[str, Any], *names: str, default: str | None = None) -> str | None:
    _name, value = _param(params, *names)
    if value is None:
        return default
    return str(value)


def _resolve_window(
    session: Session,
    params: dict[str, Any],
    *,
    default_current_period: bool,
) -> tuple[date | None, date | None]:
    """From/to dates, mirroring the screen routes' current-period default."""
    from_date = _date_param(params, "from_date", "from")
    to_date = _date_param(params, "to_date", "to")
    if (from_date is None or to_date is None) and default_current_period:
        period = FiscalCalendarService(session).period_containing(date.today())
        if period is None:
            raise UnprocessableError(
                "There is no current fiscal period for today; "
                "supply from_date and to_date explicitly.",
                details={"field": "from_date"},
            )
        from_date = from_date if from_date is not None else period.start_date
        to_date = to_date if to_date is not None else period.end_date
    return from_date, to_date


def _dimension_params(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "dimension_id": _uuid_param(params, "dimension_id"),
        "dimension_mode": _str_param(params, "dimension_mode"),
        "dimension_value_id": _uuid_param(params, "dimension_value_id"),
    }


# ---------------------------------------------------------------------------
# Generators (each reuses a chunk 1-3 service, unpaginated)
# ---------------------------------------------------------------------------


def _gl_identity(row: Any) -> dict[str, Any]:
    return {
        "account_code": row.account_code,
        "account_name": row.account_name,
        "account_type": row.account_type,
        "row_kind": row.row_kind,
        "section": row.section,
        "depth": row.depth,
        "dimension_value_code": row.dimension_value_code,
        "dimension_bucket_label": row.dimension_bucket_label,
    }


def _generate_trial_balance(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
    result = GlFinancialReportService(session).trial_balance(
        as_at=_date_param(params, "as_at", "as_of", default=date.today()) or date.today(),
        include_closing=_bool_param(params, "include_closing"),
        show_zeros=_bool_param(params, "show_zeros"),
        **_dimension_params(params),
    )
    for row in result.rows:
        yield {**_gl_identity(row), "debit": row.debit, "credit": row.credit}


def _generate_profit_loss(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
    from_date, to_date = _resolve_window(session, params, default_current_period=True)
    assert from_date is not None and to_date is not None  # resolved or 422 above
    result = GlFinancialReportService(session).profit_loss(
        from_date=from_date,
        to_date=to_date,
        show_comparatives=_bool_param(params, "show_comparatives"),
        show_zeros=_bool_param(params, "show_zeros"),
        **_dimension_params(params),
    )
    for row in result.rows:
        yield {
            **_gl_identity(row),
            "amount": row.amount,
            "comparative_amount": row.comparative_amount,
        }


def _generate_budget_vs_actual(
    session: Session, params: dict[str, Any]
) -> Iterator[dict[str, Any]]:
    result = BudgetVarianceService(session).variance(
        fiscal_year_id=_uuid_param(params, "fiscal_year_id"),
        budget_id=_uuid_param(params, "budget_id"),
        period_from=_int_param(params, "period_from"),
        period_to=_int_param(params, "period_to"),
        show_zeros=_bool_param(params, "show_zeros"),
        **_dimension_params(params),
    )
    for row in result.rows:
        yield {
            **_gl_identity(row),
            **{
                f"{prefix}_{name}": getattr(figures, name)
                for prefix, figures in (("period", row.period), ("ytd", row.year_to_date))
                for name in ("actual", "budget", "variance", "variance_percentage", "outcome")
            },
        }


def _generate_balance_sheet(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
    result = GlFinancialReportService(session).balance_sheet(
        as_at=_date_param(params, "as_at", "as_of", default=date.today()) or date.today(),
        show_comparatives=_bool_param(params, "show_comparatives"),
        show_zeros=_bool_param(params, "show_zeros"),
        **_dimension_params(params),
    )
    for row in result.rows:
        yield {
            **_gl_identity(row),
            "amount": row.amount,
            "comparative_amount": row.comparative_amount,
        }


def _aged_generator(
    receivables: bool,
) -> Callable[[Session, dict[str, Any]], Iterator[dict[str, Any]]]:
    def generate(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
        as_of = _date_param(params, "as_of", "as_at", default=date.today()) or date.today()
        service = AgedReportService(session)
        result = (
            service.aged_receivables(as_of=as_of)
            if receivables
            else service.aged_payables(as_of=as_of)
        )
        for row in result.rows:
            yield {
                "control_account_code": row.control_account_code,
                "control_account_name": row.control_account_name,
                "party_code": row.party_code,
                "party_name": row.party_name,
                "nearest_due_date": row.nearest_due_date,
                "invoice_count": row.invoice_count,
                "current": row.current,
                "days_1_30": row.days_1_30,
                "days_31_60": row.days_31_60,
                "days_61_90": row.days_61_90,
                "days_91_120": row.days_91_120,
                "over_120": row.over_120,
                "total": row.total,
            }

    return generate


_VAT_BOX_DESCRIPTIONS: tuple[tuple[str, str], ...] = (
    ("BOX1", "Output VAT on sales"),
    ("BOX2", "VAT on EC acquisitions"),
    ("BOX3", "Total VAT due"),
    ("BOX4", "Input VAT on purchases"),
    ("BOX5", "Net VAT payable"),
    ("BOX6", "Net sales value (whole pounds)"),
    ("BOX7", "Net purchases value (whole pounds)"),
    ("BOX8", "Total value of supplies to EC member states"),
    ("BOX9", "Total value of acquisitions from EC member states"),
)


def _generate_vat_return(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
    from_date, to_date = _resolve_window(session, params, default_current_period=True)
    assert from_date is not None and to_date is not None  # resolved or 422 above
    result = compute_vat_return(session, from_date, to_date)
    yield {
        "box": "",
        "section": "META",
        "description": "PERIOD_FROM",
        "amount_gbp": result.from_date.isoformat(),
    }
    yield {
        "box": "",
        "section": "META",
        "description": "PERIOD_TO",
        "amount_gbp": result.to_date.isoformat(),
    }
    yield {
        "box": "",
        "section": "META",
        "description": "FILING_DUE_DATE",
        "amount_gbp": result.due_date.isoformat(),
    }
    box_amounts = {
        "BOX1": result.box1,
        "BOX2": result.box2,
        "BOX3": result.box3,
        "BOX4": result.box4,
        "BOX5": result.box5,
        "BOX6": result.box6,
        "BOX7": result.box7,
        "BOX8": result.box8,
        "BOX9": result.box9,
    }
    for box, description in _VAT_BOX_DESCRIPTIONS:
        yield {
            "box": box,
            "section": "BOX",
            "description": description,
            "amount_gbp": box_amounts[box],
        }
    breakdown = (
        ("Sales output VAT", result.sales_output_vat),
        ("Credit note output VAT", result.credit_note_output_vat),
        ("Purchase input VAT", result.purchase_input_vat),
        ("Debit note input VAT", result.debit_note_input_vat),
        ("Box 6 net (raw)", result.box6_net_raw),
        ("Box 7 net (raw)", result.box7_net_raw),
    )
    for description, amount in breakdown:
        yield {
            "box": "",
            "section": "BREAKDOWN",
            "description": description,
            "amount_gbp": amount,
        }


def _generate_inventory_valuation(
    session: Session, params: dict[str, Any]
) -> Iterator[dict[str, Any]]:
    result = OperationalReportService(session).inventory_valuation(
        warehouse_id=_uuid_param(params, "warehouse_id"),
        category_code=_str_param(params, "category_code"),
    )
    for row in result.rows:
        yield {
            "product_code": row.product_code,
            "product_name": row.product_name,
            "category_name": row.category_name,
            "warehouse_code": row.warehouse_code,
            "location_code": row.location_code,
            "location_type": row.location_type,
            "qty_on_hand": row.qty_on_hand,
            "wac": row.wac,
            "value": row.value,
            "is_negative": row.is_negative,
        }


def _generate_stock_position(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
    service = OperationalReportService(session)
    warehouse_id = _uuid_param(params, "warehouse_id")
    product_id = _uuid_param(params, "product_id")
    below_rop = _bool_param(params, "below_rop")

    def _rows(page: Any) -> Iterator[dict[str, Any]]:
        for row in page.rows:
            yield {
                "product_code": row.product_code,
                "product_name": row.product_name,
                "warehouse_code": row.warehouse_code,
                "warehouse_name": row.warehouse_name,
                "sellable_on_hand": row.sellable_on_hand,
                "allocated": row.allocated,
                "available": row.available,
                "backordered": row.backordered,
                "committed": row.committed,
                "on_order": row.on_order,
                "inventory_position": row.inventory_position,
                "projected": row.projected,
                "effective_reorder_point": row.effective_reorder_point,
                "rop_flags": row.rop_flags,
                "below_rop": row.below_rop,
            }

    if below_rop:
        # The service evaluates the flag over the whole population anyway.
        yield from _rows(
            service.stock_position(
                warehouse_id=warehouse_id,
                product_id=product_id,
                below_rop_only=True,
                offset=0,
                limit=_UNPAGINATED_LIMIT,
            )
        )
        return
    offset = 0
    while True:
        page = service.stock_position(
            warehouse_id=warehouse_id,
            product_id=product_id,
            below_rop_only=False,
            offset=offset,
            limit=_BATCH_SIZE,
        )
        yield from _rows(page)
        offset += len(page.rows)
        if not page.rows or offset >= page.total:
            return


def _generate_dormant_stock(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
    days = _param(params, "days")[1]
    if days is None:
        days = get_settings().dormant_default_days
    resolved_days = _int_param({"days": days}, "days")
    if resolved_days is None or resolved_days < 1:
        raise UnprocessableError(
            "Parameter 'days' must be a positive integer.",
            details={"field": "days"},
        )
    result = OperationalReportService(session).dormant_stock(
        days=resolved_days,
        warehouse_id=_uuid_param(params, "warehouse_id"),
        offset=0,
        limit=_UNPAGINATED_LIMIT,
    )
    for row in result.rows:
        yield {
            "product_code": row.product_code,
            "product_name": row.product_name,
            "warehouse_code": row.warehouse_code,
            "location_code": row.location_code,
            "location_type": row.location_type,
            "qty_on_hand": row.qty_on_hand,
            "wac": row.wac,
            "value": row.value,
            "last_movement_at": row.last_movement_at,
        }


def _generate_purchase_order_status(
    session: Session, params: dict[str, Any]
) -> Iterator[dict[str, Any]]:
    service = OperationalReportService(session)
    status = _int_param(params, "status")
    supplier_id = _uuid_param(params, "supplier_id")
    warehouse_id = _uuid_param(params, "warehouse_id")
    offset = 0
    while True:
        page = service.purchase_order_status(
            status=status,
            supplier_id=supplier_id,
            warehouse_id=warehouse_id,
            offset=offset,
            limit=_BATCH_SIZE,
        )
        for row in page.rows:
            yield {
                "document_number": row.document_number,
                "supplier_code": row.supplier_code,
                "supplier_name": row.supplier_name,
                "warehouse_code": row.warehouse_code,
                "order_date": row.order_date,
                "status": row.status,
                "status_label": row.status_label,
                "total": row.total,
                "received_pct": row.received_pct,
                "open_quantity_total": row.open_quantity_total,
                "line_count": row.line_count,
            }
        offset += len(page.rows)
        if not page.rows or offset >= page.total:
            return


def _generate_sales_order_fulfilment(
    session: Session, params: dict[str, Any]
) -> Iterator[dict[str, Any]]:
    service = OperationalReportService(session)
    status = _int_param(params, "status")
    customer_id = _uuid_param(params, "customer_id")
    warehouse_id = _uuid_param(params, "warehouse_id")
    offset = 0
    while True:
        page = service.sales_order_fulfilment(
            status=status,
            customer_id=customer_id,
            warehouse_id=warehouse_id,
            offset=offset,
            limit=_BATCH_SIZE,
        )
        for row in page.rows:
            yield {
                "document_number": row.document_number,
                "customer_code": row.customer_code,
                "customer_name": row.customer_name,
                "warehouse_code": row.warehouse_code,
                "status": row.status,
                "status_label": row.status_label,
                "line_count": row.line_count,
                "qty_ordered": row.qty_ordered,
                "qty_allocated": row.qty_allocated,
                "qty_fulfilled": row.qty_fulfilled,
                "qty_open": row.qty_open,
                "backordered_qty": row.backordered_qty,
            }
        offset += len(page.rows)
        if not page.rows or offset >= page.total:
            return


def _generate_supplier_performance(
    session: Session, params: dict[str, Any]
) -> Iterator[dict[str, Any]]:
    from_date, to_date = _resolve_window(session, params, default_current_period=False)
    result = OperationalReportService(session).supplier_performance(
        from_date=from_date, to_date=to_date
    )
    for row in result.rows:
        yield {
            "supplier_code": row.supplier_code,
            "supplier_name": row.supplier_name,
            "fill_rate": row.fill_rate,
            "ordered_quantity": row.ordered_quantity,
            "received_quantity": row.received_quantity,
            "on_time_rate": row.on_time_rate,
            "on_time_receipt_lines": row.on_time_receipt_lines,
            "receipt_lines_with_expected_date": row.receipt_lines_with_expected_date,
            "price_variance_total": row.price_variance_total,
            "variance_line_count": row.variance_line_count,
            "return_rate": row.return_rate,
            "returned_quantity": row.returned_quantity,
        }


def _analysis_group_by(params: dict[str, Any], *, allowed: tuple[str, ...], default: str) -> str:
    group_by = (_str_param(params, "group_by", default=default) or default).strip().lower()
    if group_by not in allowed:
        raise UnprocessableError(
            f"group_by must be one of: {', '.join(allowed)}.",
            details={"field": "group_by"},
        )
    return group_by


def _generate_sales_analysis(session: Session, params: dict[str, Any]) -> Iterator[dict[str, Any]]:
    from_date, to_date = _resolve_window(session, params, default_current_period=False)
    group_by = _analysis_group_by(params, allowed=("customer", "product"), default="customer")
    result = OperationalReportService(session).sales_analysis(
        from_date=from_date, to_date=to_date, group_by=group_by
    )
    for row in result.rows:
        yield {
            "party_code": row.party_code,
            "party_name": row.party_name,
            "product_code": row.product_code,
            "product_name": row.product_name,
            "category_name": row.category_name,
            "net_revenue": row.net_amount,
            "vat_amount": row.vat_amount,
            "document_count": row.document_count,
        }


def _generate_purchase_analysis(
    session: Session, params: dict[str, Any]
) -> Iterator[dict[str, Any]]:
    from_date, to_date = _resolve_window(session, params, default_current_period=False)
    group_by = _analysis_group_by(params, allowed=("supplier", "product"), default="supplier")
    result = OperationalReportService(session).purchase_analysis(
        from_date=from_date, to_date=to_date, group_by=group_by
    )
    for row in result.rows:
        yield {
            "party_code": row.party_code,
            "party_name": row.party_name,
            "product_code": row.product_code,
            "product_name": row.product_name,
            "category_name": row.category_name,
            "net_amount": row.net_amount,
            "vat_amount": row.vat_amount,
            "document_count": row.document_count,
        }


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------


def _col(key: str, label: str, kind: str = "text") -> ReportColumn:
    return ReportColumn(key=key, label=label, kind=kind)


_GL_HEAD: tuple[ReportColumn, ...] = (
    _col("account_code", "Account code"),
    _col("account_name", "Account name"),
    _col("account_type", "Account type"),
    _col("row_kind", "Row kind"),
    _col("section", "Section"),
    _col("depth", "Depth", "int"),
)
_GL_DIMENSION_TAIL: tuple[ReportColumn, ...] = (
    _col("dimension_value_code", "Dimension value code"),
    _col("dimension_bucket_label", "Dimension bucket"),
)
_GL_AMOUNT_TAIL: tuple[ReportColumn, ...] = (
    _col("amount", "Amount", "money"),
    _col("comparative_amount", "Comparative amount", "money"),
)
_VARIANCE_COLUMNS: tuple[ReportColumn, ...] = tuple(
    column
    for prefix, label in (("period", "Period"), ("ytd", "Year to date"))
    for column in (
        _col(f"{prefix}_actual", f"{label} actual", "money"),
        _col(f"{prefix}_budget", f"{label} budget", "money"),
        _col(f"{prefix}_variance", f"{label} variance", "money"),
        _col(f"{prefix}_variance_percentage", f"{label} variance %", "decimal"),
        _col(f"{prefix}_outcome", f"{label} favourable or adverse"),
    )
)
_AGED_COLUMNS: tuple[ReportColumn, ...] = (
    _col("control_account_code", "Control account code"),
    _col("control_account_name", "Control account name"),
    _col("party_code", "Party code"),
    _col("party_name", "Party name"),
    _col("nearest_due_date", "Nearest due date", "date"),
    _col("invoice_count", "Invoice count", "int"),
    _col("current", "Current", "money"),
    _col("days_1_30", "1-30 days", "money"),
    _col("days_31_60", "31-60 days", "money"),
    _col("days_61_90", "61-90 days", "money"),
    _col("days_91_120", "91-120 days", "money"),
    _col("over_120", "Over 120 days", "money"),
    _col("total", "Total", "money"),
)
_ANALYSIS_PARTY_PRODUCT: tuple[ReportColumn, ...] = (
    _col("party_code", "Party code"),
    _col("party_name", "Party name"),
    _col("product_code", "Product code"),
    _col("product_name", "Product name"),
    _col("category_name", "Category name"),
)

REPORT_REGISTRY: dict[str, ReportDefinition] = {
    "trial_balance": ReportDefinition(
        key="trial_balance",
        title="Trial balance",
        group="financial",
        columns=(
            *_GL_HEAD,
            _col("debit", "Debit", "money"),
            _col("credit", "Credit", "money"),
            *_GL_DIMENSION_TAIL,
        ),
        generate=_generate_trial_balance,
    ),
    "profit_loss": ReportDefinition(
        key="profit_loss",
        title="Profit and loss",
        group="financial",
        columns=_GL_HEAD + _GL_AMOUNT_TAIL + _GL_DIMENSION_TAIL,
        generate=_generate_profit_loss,
    ),
    "balance_sheet": ReportDefinition(
        key="balance_sheet",
        title="Balance sheet",
        group="financial",
        columns=_GL_HEAD + _GL_AMOUNT_TAIL + _GL_DIMENSION_TAIL,
        generate=_generate_balance_sheet,
    ),
    "budget_vs_actual": ReportDefinition(
        key="budget_vs_actual",
        title="Budget vs actual",
        group="financial",
        columns=_GL_HEAD + _VARIANCE_COLUMNS + _GL_DIMENSION_TAIL,
        generate=_generate_budget_vs_actual,
        extra_permission="accounting:budget:view",
    ),
    "aged_receivables": ReportDefinition(
        key="aged_receivables",
        title="Aged receivables",
        group="financial",
        columns=_AGED_COLUMNS,
        generate=_aged_generator(receivables=True),
    ),
    "aged_payables": ReportDefinition(
        key="aged_payables",
        title="Aged payables",
        group="financial",
        columns=_AGED_COLUMNS,
        generate=_aged_generator(receivables=False),
    ),
    "vat_return": ReportDefinition(
        key="vat_return",
        title="VAT return",
        group="financial",
        columns=(
            _col("box", "Box"),
            _col("section", "Section"),
            _col("description", "Description"),
            _col("amount_gbp", "Amount (GBP)", "money"),
        ),
        generate=_generate_vat_return,
    ),
    "inventory_valuation": ReportDefinition(
        key="inventory_valuation",
        title="Inventory valuation",
        group="operational",
        columns=(
            _col("product_code", "Product code"),
            _col("product_name", "Product name"),
            _col("category_name", "Category name"),
            _col("warehouse_code", "Warehouse code"),
            _col("location_code", "Location code"),
            _col("location_type", "Location type"),
            _col("qty_on_hand", "Quantity on hand", "quantity"),
            _col("wac", "WAC", "decimal"),
            _col("value", "Value", "money"),
            _col("is_negative", "Negative quantity", "bool"),
        ),
        generate=_generate_inventory_valuation,
    ),
    "stock_position": ReportDefinition(
        key="stock_position",
        title="Stock position",
        group="operational",
        columns=(
            _col("product_code", "Product code"),
            _col("product_name", "Product name"),
            _col("warehouse_code", "Warehouse code"),
            _col("warehouse_name", "Warehouse name"),
            _col("sellable_on_hand", "Sellable on hand", "quantity"),
            _col("allocated", "Allocated", "quantity"),
            _col("available", "Available", "quantity"),
            _col("backordered", "Backordered", "quantity"),
            _col("committed", "Committed", "quantity"),
            _col("on_order", "On order", "quantity"),
            _col("inventory_position", "Inventory position", "quantity"),
            _col("projected", "Projected", "quantity"),
            _col("effective_reorder_point", "Effective reorder point", "quantity"),
            _col("rop_flags", "Reorder point flags"),
            _col("below_rop", "Below reorder point", "bool"),
        ),
        generate=_generate_stock_position,
    ),
    "dormant_stock": ReportDefinition(
        key="dormant_stock",
        title="Dormant stock",
        group="operational",
        columns=(
            _col("product_code", "Product code"),
            _col("product_name", "Product name"),
            _col("warehouse_code", "Warehouse code"),
            _col("location_code", "Location code"),
            _col("location_type", "Location type"),
            _col("qty_on_hand", "Quantity on hand", "quantity"),
            _col("wac", "WAC", "decimal"),
            _col("value", "Value", "money"),
            _col("last_movement_at", "Last movement at", "datetime"),
        ),
        generate=_generate_dormant_stock,
    ),
    "purchase_order_status": ReportDefinition(
        key="purchase_order_status",
        title="Purchase order status",
        group="operational",
        columns=(
            _col("document_number", "Document number"),
            _col("supplier_code", "Supplier code"),
            _col("supplier_name", "Supplier name"),
            _col("warehouse_code", "Warehouse code"),
            _col("order_date", "Order date", "date"),
            _col("status", "Status", "int"),
            _col("status_label", "Status label"),
            _col("total", "Total", "money"),
            _col("received_pct", "Received %", "decimal"),
            _col("open_quantity_total", "Open quantity", "quantity"),
            _col("line_count", "Line count", "int"),
        ),
        generate=_generate_purchase_order_status,
    ),
    "sales_order_fulfilment": ReportDefinition(
        key="sales_order_fulfilment",
        title="Sales order fulfilment",
        group="operational",
        columns=(
            _col("document_number", "Document number"),
            _col("customer_code", "Customer code"),
            _col("customer_name", "Customer name"),
            _col("warehouse_code", "Warehouse code"),
            _col("status", "Status", "int"),
            _col("status_label", "Status label"),
            _col("line_count", "Line count", "int"),
            _col("qty_ordered", "Quantity ordered", "quantity"),
            _col("qty_allocated", "Quantity allocated", "quantity"),
            _col("qty_fulfilled", "Quantity fulfilled", "quantity"),
            _col("qty_open", "Quantity open", "quantity"),
            _col("backordered_qty", "Backordered quantity", "quantity"),
        ),
        generate=_generate_sales_order_fulfilment,
    ),
    "supplier_performance": ReportDefinition(
        key="supplier_performance",
        title="Supplier performance",
        group="operational",
        columns=(
            _col("supplier_code", "Supplier code"),
            _col("supplier_name", "Supplier name"),
            _col("fill_rate", "Fill rate", "decimal"),
            _col("ordered_quantity", "Ordered quantity", "quantity"),
            _col("received_quantity", "Received quantity", "quantity"),
            _col("on_time_rate", "On-time rate", "decimal"),
            _col("on_time_receipt_lines", "On-time receipt lines", "int"),
            _col("receipt_lines_with_expected_date", "Receipt lines with expected date", "int"),
            _col("price_variance_total", "Price variance total", "money"),
            _col("variance_line_count", "Variance line count", "int"),
            _col("return_rate", "Return rate", "decimal"),
            _col("returned_quantity", "Returned quantity", "quantity"),
        ),
        generate=_generate_supplier_performance,
    ),
    "sales_analysis": ReportDefinition(
        key="sales_analysis",
        title="Sales analysis",
        group="operational",
        columns=(
            *_ANALYSIS_PARTY_PRODUCT,
            _col("net_revenue", "Net revenue", "money"),
            _col("vat_amount", "VAT amount", "money"),
            _col("document_count", "Document count", "int"),
        ),
        generate=_generate_sales_analysis,
    ),
    "purchase_analysis": ReportDefinition(
        key="purchase_analysis",
        title="Purchase analysis",
        group="operational",
        columns=(
            *_ANALYSIS_PARTY_PRODUCT,
            _col("net_amount", "Net amount", "money"),
            _col("vat_amount", "VAT amount", "money"),
            _col("document_count", "Document count", "int"),
        ),
        generate=_generate_purchase_analysis,
    ),
}


def get_report_definition(report_key: str) -> ReportDefinition:
    """Return the registry entry or raise the 422 for an unknown key."""
    definition = REPORT_REGISTRY.get(report_key)
    if definition is None:
        raise UnprocessableError(
            f"Unknown report_key {report_key!r}.",
            details={"field": "report_key"},
        )
    return definition


def report_view_permissions(report_key: str) -> tuple[str, ...] | None:
    """The view scopes for a stored key (``None`` when unknown)."""
    definition = REPORT_REGISTRY.get(report_key)
    return definition.view_permissions if definition is not None else None


__all__ = [
    "GROUP_VIEW_PERMISSIONS",
    "REPORT_EXPORT_JOB_TYPE",
    "REPORT_REGISTRY",
    "ReportColumn",
    "ReportDefinition",
    "format_cell",
    "get_report_definition",
    "report_view_permissions",
]
