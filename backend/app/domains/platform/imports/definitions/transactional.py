"""Transactional import definitions (feature 23 stage 2, DL-07).

Three document definitions ride the shared load engine instead of the
per-row master-data path:

- ``stock-adjustments`` groups rows by warehouse + normalised reason into
  one ``ADJUST`` document per group. ``document_group_column`` names the
  primary source column of the group (``warehouse_code``); the full group
  key is ``"{warehouse_id}:{reason.strip()}"`` (see ``group_key_of``).
- ``sales-orders`` / ``purchase-orders`` group one row per line by the
  required ``import_source_reference`` and create each group as a strict,
  Planned (status 10) order through the owning order service.

Definitions use the stage 2 engine hooks on :class:`ImportDefinition`
(``kind``, ``document_group_column``, ``group_key_of(session, row)``,
``validate_document``, ``plan_document``, ``execute_document``,
``reverse_document``, ``order_source_fields``); ``handler`` stays ``None``
and is never called. Order-source existence is checked against the
canonical ``ImportOrderSource`` model, and reversal refusal raises the
engine's ``DocumentReversalRefused``.

References resolve at runtime against existing master data; a missing
master is a validation error. Transactional definitions therefore declare
no master dependencies (``dependencies=()``): migration sets that create
masters and orders in one session are out of scope for stage 2.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError
from app.domains.catalog.models import Product
from app.domains.inventory.lots.models import InventoryLot, InventoryLotBalance
from app.domains.inventory.lots.services import LotService
from app.domains.inventory.stock.models import InventoryBalance
from app.domains.inventory.stock.services import AdjustmentLine, StockPostingService
from app.domains.partners.models import Customer, PaymentTerm, Supplier
from app.domains.platform.imports.definition import (
    DocumentReversalRefused,
    ImportColumn,
    ImportDefinition,
    ImportFileIssue,
    ImportRow,
    command_error,
    parse_decimal_string,
    parse_iso_date,
)
from app.domains.platform.imports.definitions._common import parse_code
from app.domains.platform.imports.load_models import ImportOrderSource
from app.domains.platform.imports.loads.issues import LoadIssue, LoadIssueKind
from app.domains.purchasing.orders.services import UNSET as PURCHASE_UNSET
from app.domains.purchasing.orders.services import LineInput as PurchaseLineInput
from app.domains.purchasing.orders.services import PurchaseOrderService
from app.domains.sales.fulfilment_methods.models import FulfilmentMethod
from app.domains.sales.orders.services import UNSET as SALES_UNSET
from app.domains.sales.orders.services import LineInput as SalesLineInput
from app.domains.sales.orders.services import SalesOrderService
from app.domains.warehouse.models import Location, Warehouse

__all__ = [
    "DocumentReversalRefused",
    "purchase_orders_definition",
    "sales_orders_definition",
    "stock_adjustments_definition",
]

_SERVICE_ERRORS = (ConflictError, NotFoundError, PermissionDeniedError, UnprocessableError)
_STOCK_VIEW = "inventory:stock:view"
_STOCK_ADJUST = "inventory:stock:adjust"
_SALES_VIEW = "sales:order:view"
_SALES_CREATE = "sales:order:create"
_PURCHASE_VIEW = "purchasing:order:view"
_PURCHASE_CREATE = "purchasing:order:create"
_REVERSAL_REASON = "Import reversal"


# ---------------------------------------------------------------------------
# Small shared helpers
# ---------------------------------------------------------------------------


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _code(value: Any) -> str:
    return _text(value).upper()


def _decimal(value: Any) -> Decimal | None:
    if value is None or value == "":
        return None
    if isinstance(value, Decimal):
        return value
    try:
        return Decimal(str(value))
    except Exception:
        return None


def _date_value(value: Any) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        return None


def _issue(
    kind: str,
    *,
    source_row: int | None,
    field: str,
    message: str,
    before: Any = None,
    target_entity: str = "",
) -> LoadIssue:
    return LoadIssue(
        kind=LoadIssueKind(kind),
        source_row=source_row,
        field=field,
        message=message,
        before=before,
        target_entity=target_entity,
        stage="validation",
    )


def _ctx_value(context: Any, name: str) -> Any:
    if isinstance(context, Mapping):
        return context.get(name)
    return getattr(context, name, None)


def _actor_login(context: Any) -> str:
    actor = _ctx_value(context, "actor")
    if actor is None:
        return "api"
    login = getattr(actor, "login", None)
    return str(login) if login else str(actor)


def _actor(context: Any) -> Any:
    actor = _ctx_value(context, "actor")
    return "api" if actor is None else actor


def _result_value(document_result: Any, *names: str) -> Any:
    for name in names:
        if isinstance(document_result, Mapping):
            value = document_result.get(name)
        else:
            value = getattr(document_result, name, None)
        if value is not None:
            return value
    return None


def _document_id_of(document_result: Any) -> uuid.UUID | None:
    raw = _result_value(
        document_result, "document_id", "domain_document_id", "entity_id", "created_document_id"
    )
    if raw is None or raw == "":
        return None
    return raw if isinstance(raw, uuid.UUID) else uuid.UUID(str(raw))


def _order_source_exists(session: Session, definition_key: str, group_key: str) -> bool:
    found = session.execute(
        select(ImportOrderSource.id).where(
            ImportOrderSource.order_definition_key == definition_key,
            ImportOrderSource.normalised_source_reference == group_key,
        )
    ).scalar_one_or_none()
    return found is not None


def _by_code[T](session: Session, model: type[T], code: str) -> T | None:
    if not code:
        return None
    return session.execute(select(model).where(model.code == code)).scalar_one_or_none()  # type: ignore[attr-defined]


# ---------------------------------------------------------------------------
# Stock adjustments
# ---------------------------------------------------------------------------


def _warehouse_by_code(session: Session, code: str) -> Warehouse | None:
    if not code:
        return None
    return session.execute(select(Warehouse).where(Warehouse.code == code)).scalar_one_or_none()


def _location_by_code(session: Session, warehouse_id: uuid.UUID, code: str) -> Location | None:
    if not code:
        return None
    return session.execute(
        select(Location).where(Location.warehouse_id == warehouse_id, Location.code == code)
    ).scalar_one_or_none()


def _product_by_sku(session: Session, sku: str) -> Product | None:
    if not sku:
        return None
    return session.execute(select(Product).where(Product.sku == sku)).scalar_one_or_none()


def _lot_for_product(
    session: Session, product_id: uuid.UUID, *, lot_number: str | None, serial_number: str | None
) -> InventoryLot | None:
    filters: list[Any] = [InventoryLot.product_id == product_id]
    if lot_number is not None:
        filters.append(InventoryLot.lot_number == lot_number)
    if serial_number is not None:
        filters.append(InventoryLot.serial_number == serial_number)
    if len(filters) < 2:
        return None
    return session.execute(select(InventoryLot).where(*filters)).scalar_one_or_none()


def _lot_for_other_product(
    session: Session, *, lot_number: str | None, serial_number: str | None
) -> bool:
    filters: list[Any] = []
    if lot_number is not None:
        filters.append(InventoryLot.lot_number == lot_number)
    if serial_number is not None:
        filters.append(InventoryLot.serial_number == serial_number)
    if not filters:
        return False
    return session.execute(select(InventoryLot.id).where(*filters)).first() is not None


def _stock_group_key(session: Session, row: ImportRow) -> str | None:
    parsed: Mapping[str, Any] = row.parsed
    reason = _text(
        parsed.get("reason") if parsed.get("reason") is not None else row.values.get("reason")
    )
    if not reason:
        return None
    warehouse_code = _code(parsed.get("warehouse_code") or row.values.get("warehouse_code"))
    warehouse = _warehouse_by_code(session, warehouse_code)
    if warehouse is None:
        return f"bad-warehouse:{warehouse_code}:{reason}"
    return f"{warehouse.id}:{reason}"


def _resolve_stock_row(session: Session, row: ImportRow) -> dict[str, Any]:
    parsed: Mapping[str, Any] = row.parsed
    issues: list[LoadIssue] = []

    def fail(kind: str, field: str, message: str, before: Any = None) -> None:
        issues.append(
            _issue(
                kind,
                source_row=row.row_number,
                field=field,
                message=message,
                before=before,
                target_entity="stock-adjustments",
            )
        )

    warehouse_code = _code(parsed.get("warehouse_code") or row.values.get("warehouse_code"))
    location_code = _code(parsed.get("location_code") or row.values.get("location_code"))
    sku = _code(parsed.get("product_sku") or row.values.get("product_sku"))
    reason = _text(
        parsed.get("reason") if parsed.get("reason") is not None else row.values.get("reason")
    )
    lot_number = _text(parsed.get("lot_number")) or None
    serial_number = _text(parsed.get("serial_number")) or None
    expiry = _date_value(parsed.get("expiry_date"))
    counted_raw = row.values.get("counted_quantity")
    counted = _decimal(parsed.get("counted_quantity"))

    if not warehouse_code:
        fail("MISSING_REQUIRED", "warehouse_code", "warehouse_code is required.", before="")
    if not location_code:
        fail("MISSING_REQUIRED", "location_code", "location_code is required.", before="")
    if not sku:
        fail("MISSING_REQUIRED", "product_sku", "product_sku is required.", before="")
    if not reason:
        fail("MISSING_REQUIRED", "reason", "reason is required.", before=reason)
    if counted is None:
        fail(
            "INVALID_VALUE",
            "counted_quantity",
            "counted_quantity must be a number.",
            before=counted_raw,
        )
    elif counted < 0:
        fail(
            "INVALID_VALUE",
            "counted_quantity",
            "counted_quantity must not be negative.",
            before=str(counted),
        )

    warehouse = _warehouse_by_code(session, warehouse_code) if warehouse_code else None
    if warehouse_code and warehouse is None:
        fail(
            "UNKNOWN_REFERENCE",
            "warehouse_code",
            f"Unknown warehouse code {warehouse_code!r}.",
            before=warehouse_code,
        )
    location = (
        _location_by_code(session, warehouse.id, location_code)
        if warehouse is not None and location_code
        else None
    )
    if warehouse is not None and location_code and location is None:
        fail(
            "UNKNOWN_REFERENCE",
            "location_code",
            f"Unknown location code {location_code!r} in warehouse {warehouse_code!r}.",
            before=location_code,
        )
    product = _product_by_sku(session, sku) if sku else None
    if sku and product is None:
        fail("UNKNOWN_REFERENCE", "product_sku", f"Unknown product SKU {sku!r}.", before=sku)

    lot: InventoryLot | None = None
    lot_for_other = False
    if product is not None:
        lot_tracked = bool(product.lot_tracked)
        serial_tracked = bool(product.serial_tracked)
        if not lot_tracked and not serial_tracked:
            if lot_number is not None:
                fail(
                    "INVALID_VALUE",
                    "lot_number",
                    "Untracked products do not take a lot_number.",
                    before=lot_number,
                )
            if serial_number is not None:
                fail(
                    "INVALID_VALUE",
                    "serial_number",
                    "Untracked products do not take a serial_number.",
                    before=serial_number,
                )
            if expiry is not None:
                fail(
                    "INVALID_VALUE",
                    "expiry_date",
                    "Untracked products do not take an expiry_date.",
                    before=expiry.isoformat(),
                )
        if lot_tracked:
            if serial_number is not None:
                fail(
                    "INVALID_VALUE",
                    "serial_number",
                    "Lot-tracked products take lot_number, not serial_number.",
                    before=serial_number,
                )
            if lot_number is None:
                fail(
                    "MISSING_REQUIRED",
                    "lot_number",
                    "lot_number is required for a lot-tracked product.",
                    before="",
                )
        if serial_tracked:
            if lot_number is not None:
                fail(
                    "INVALID_VALUE",
                    "lot_number",
                    "Serial-tracked products take serial_number, not lot_number.",
                    before=lot_number,
                )
            if serial_number is None:
                fail(
                    "MISSING_REQUIRED",
                    "serial_number",
                    "serial_number is required for a serial-tracked product.",
                    before="",
                )

        if lot_tracked and lot_number is not None:
            lot = _lot_for_product(session, product.id, lot_number=lot_number, serial_number=None)
            if lot is None and _lot_for_other_product(
                session, lot_number=lot_number, serial_number=None
            ):
                lot_for_other = True
                fail(
                    "INVALID_VALUE",
                    "lot_number",
                    f"Lot {lot_number!r} belongs to another product.",
                    before=lot_number,
                )
        if serial_tracked and serial_number is not None:
            lot = _lot_for_product(
                session, product.id, lot_number=None, serial_number=serial_number
            )
            if lot is None and _lot_for_other_product(
                session, lot_number=None, serial_number=serial_number
            ):
                lot_for_other = True
                fail(
                    "INVALID_VALUE",
                    "serial_number",
                    f"Serial {serial_number!r} belongs to another product.",
                    before=serial_number,
                )

        if expiry is not None and lot is not None and lot.expiry_date != expiry:
            fail(
                "INVALID_VALUE",
                "expiry_date",
                "expiry_date differs from the existing lot expiry date.",
                before=expiry.isoformat(),
            )
        if (
            product.expiry_tracked
            and lot is None
            and not lot_for_other
            and lot_tracked
            and lot_number is not None
            and expiry is None
        ):
            fail(
                "MISSING_REQUIRED",
                "expiry_date",
                "expiry_date is required for an expiry-tracked product.",
                before="",
            )

        if serial_tracked and counted is not None:
            if counted not in (Decimal("0"), Decimal("1")):
                fail(
                    "INVALID_VALUE",
                    "counted_quantity",
                    "A serialised unit can only be counted as 0 or 1.",
                    before=str(counted),
                )
            elif lot is None and not lot_for_other and counted != Decimal("1"):
                fail(
                    "INVALID_VALUE",
                    "counted_quantity",
                    "Creating a serial requires a counted quantity of 1.",
                    before=str(counted),
                )
            elif lot is not None and counted == Decimal("1") and location is not None:
                elsewhere = session.execute(
                    select(InventoryLotBalance.id).where(
                        InventoryLotBalance.lot_id == lot.id,
                        InventoryLotBalance.location_id != location.id,
                        InventoryLotBalance.qty > 0,
                    )
                ).first()
                if elsewhere is not None:
                    fail(
                        "INVALID_VALUE",
                        "counted_quantity",
                        "Serial is on hand at another location; use the stock MOVE command.",
                        before=str(counted),
                    )

    resolved: dict[str, Any] = {
        "row": row,
        "warehouse": warehouse,
        "location": location,
        "product": product,
        "lot": lot,
        "lot_for_other": lot_for_other,
        "warehouse_code": warehouse_code,
        "location_code": location_code,
        "product_sku": sku,
        "reason": reason,
        "lot_number": lot_number,
        "serial_number": serial_number,
        "expiry_date": expiry,
        "counted_quantity": counted,
        "issues": issues,
    }
    _stock_zero_count_check(session, resolved, fail)
    return resolved


def _stock_zero_count_check(
    session: Session,
    resolved: dict[str, Any],
    fail: Any,
) -> None:
    counted: Decimal | None = resolved["counted_quantity"]
    product: Product | None = resolved["product"]
    location: Location | None = resolved["location"]
    if counted != Decimal("0") or product is None or location is None:
        return
    if resolved["lot_for_other"]:
        return
    if bool(product.serial_tracked) and resolved["lot"] is None:
        return  # serial creation at 0 is reported as INVALID_VALUE above
    if bool(product.lot_tracked) and resolved["lot_number"] is None:
        return
    if bool(product.serial_tracked) and resolved["serial_number"] is None:
        return
    if product.lot_tracked or product.serial_tracked:
        lot: InventoryLot | None = resolved["lot"]
        if lot is None:
            fail(
                "UNKNOWN_ZERO_COUNT_TARGET",
                "counted_quantity",
                "Zero count for a target that does not exist.",
                before="0",
            )
            return
        balance = session.execute(
            select(InventoryLotBalance.id).where(
                InventoryLotBalance.lot_id == lot.id,
                InventoryLotBalance.location_id == location.id,
            )
        ).scalar_one_or_none()
        if balance is None:
            fail(
                "UNKNOWN_ZERO_COUNT_TARGET",
                "counted_quantity",
                "Zero count for a lot with no balance at this location.",
                before="0",
            )
        return
    balance_id = session.execute(
        select(InventoryBalance.id).where(
            InventoryBalance.product_id == product.id,
            InventoryBalance.location_id == location.id,
        )
    ).scalar_one_or_none()
    if balance_id is None:
        fail(
            "UNKNOWN_ZERO_COUNT_TARGET",
            "counted_quantity",
            "Zero count for a product with no stock balance at this location.",
            before="0",
        )


def _stock_target_key(resolved: dict[str, Any]) -> tuple[Any, ...] | None:
    product: Product | None = resolved["product"]
    location: Location | None = resolved["location"]
    if product is None or location is None or resolved["lot_for_other"]:
        return None
    lot: InventoryLot | None = resolved["lot"]
    if lot is not None:
        lot_key: Any = ("lot", str(lot.id))
    elif resolved["lot_number"] is not None:
        lot_key = ("new", resolved["lot_number"])
    elif resolved["serial_number"] is not None:
        lot_key = ("new", resolved["serial_number"])
    else:
        lot_key = None
    return (product.id, location.id, lot_key)


def _validate_stock_document(session: Session, rows: Sequence[ImportRow]) -> list[LoadIssue]:
    resolved_rows = [_resolve_stock_row(session, row) for row in rows]
    issues: list[LoadIssue] = []
    for resolved in resolved_rows:
        issues.extend(resolved["issues"])
    by_target: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
    for resolved in resolved_rows:
        key = _stock_target_key(resolved)
        if key is not None:
            by_target.setdefault(key, []).append(resolved)
    for group in by_target.values():
        if len(group) < 2:
            continue
        for resolved in group:
            row: ImportRow = resolved["row"]
            counted_text = row.values.get("counted_quantity") or (
                str(resolved["counted_quantity"])
                if resolved["counted_quantity"] is not None
                else ""
            )
            issues.append(
                _issue(
                    "DUPLICATE_ADJUSTMENT_TARGET",
                    source_row=row.row_number,
                    field="counted_quantity",
                    message=(
                        "Duplicate adjustment target in this document; "
                        "remove all but one row or use an explicit dedupe recipe."
                    ),
                    before=counted_text,
                    target_entity="stock-adjustments",
                )
            )
    return issues


def _validate_stock_file(
    session: Session, rows: Sequence[ImportRow], mode: str = "CREATE"
) -> list[ImportFileIssue]:
    del mode  # the file-wide serial rule applies in every mode
    by_serial: dict[tuple[uuid.UUID, str], list[ImportRow]] = {}
    for row in rows:
        product = _product_by_sku(
            session, _code(row.parsed.get("product_sku") or row.values.get("product_sku"))
        )
        serial = _text(row.parsed.get("serial_number") or row.values.get("serial_number"))
        if product is None or not serial:
            continue
        by_serial.setdefault((product.id, serial), []).append(row)
    issues: list[ImportFileIssue] = []
    for (_product_id, serial), group in by_serial.items():
        if len(group) < 2:
            continue
        for row in group:
            issues.append(
                ImportFileIssue(
                    kind="DUPLICATE_SERIAL",
                    source_row=row.row_number,
                    field="serial_number",
                    message="This serial appears on more than one row in the file.",
                    before=serial,
                )
            )
    return issues


def _stock_current_quantity(session: Session, resolved: dict[str, Any]) -> str | None:
    product: Product | None = resolved["product"]
    location: Location | None = resolved["location"]
    if product is None or location is None:
        return None
    if product.lot_tracked or product.serial_tracked:
        lot: InventoryLot | None = resolved["lot"]
        if lot is None:
            return None
        qty = session.execute(
            select(InventoryLotBalance.qty).where(
                InventoryLotBalance.lot_id == lot.id,
                InventoryLotBalance.location_id == location.id,
            )
        ).scalar_one_or_none()
        return str(qty) if qty is not None else None
    on_hand = session.execute(
        select(InventoryBalance.on_hand).where(
            InventoryBalance.product_id == product.id,
            InventoryBalance.location_id == location.id,
        )
    ).scalar_one_or_none()
    return str(on_hand) if on_hand is not None else None


def _plan_stock_document(session: Session, rows: Sequence[ImportRow]) -> list[dict[str, Any]]:
    operations: list[dict[str, Any]] = []
    for row in rows:
        resolved = _resolve_stock_row(session, row)
        product: Product | None = resolved["product"]
        location: Location | None = resolved["location"]
        warehouse: Warehouse | None = resolved["warehouse"]
        lot: InventoryLot | None = resolved["lot"]
        operations.append(
            {
                "source_row": row.row_number,
                "operation": "POST_ADJUSTMENT",
                "warehouse_id": str(warehouse.id) if warehouse is not None else None,
                "location_id": str(location.id) if location is not None else None,
                "product_id": str(product.id) if product is not None else None,
                "lot_id": str(lot.id) if lot is not None else None,
                "lot_number": resolved["lot_number"],
                "serial_number": resolved["serial_number"],
                "expiry_date": resolved["expiry_date"].isoformat()
                if resolved["expiry_date"]
                else None,
                "counted_quantity": str(resolved["counted_quantity"])
                if resolved["counted_quantity"] is not None
                else None,
                "current_quantity": _stock_current_quantity(session, resolved),
                "reason": resolved["reason"],
                "references": {
                    "warehouse_code": resolved["warehouse_code"],
                    "location_code": resolved["location_code"],
                    "product_sku": resolved["product_sku"],
                },
            }
        )
    return operations


def _execute_stock_document(
    session: Session, rows: Sequence[ImportRow], context: Any
) -> tuple[str, uuid.UUID | None, str | None]:
    resolved_rows = [_resolve_stock_row(session, row) for row in rows]
    first = resolved_rows[0]
    warehouse: Warehouse | None = first["warehouse"]
    if warehouse is None:
        raise command_error(
            "Unknown warehouse for this stock adjustment document.", column="warehouse_code"
        )
    actor = _actor(context)
    lot_service = LotService(session)
    lines: list[AdjustmentLine] = []
    for resolved in resolved_rows:
        product: Product | None = resolved["product"]
        location: Location | None = resolved["location"]
        if product is None or location is None:
            raise command_error(
                "Unresolved product or location in stock adjustment.", column="product_sku"
            )
        counted: Decimal = resolved["counted_quantity"] or Decimal("0")
        lot: InventoryLot | None = resolved["lot"]
        lot_id = lot.id if lot is not None else None
        if lot is None and counted > 0 and (product.lot_tracked or product.serial_tracked):
            created = lot_service.create_lot(
                _actor_login(context),
                product_id=product.id,
                lot_number=resolved["lot_number"] if product.lot_tracked else None,
                serial_number=resolved["serial_number"] if product.serial_tracked else None,
                expiry_date=resolved["expiry_date"],
            )
            lot_id = created.id
        lines.append(
            AdjustmentLine(
                product_id=product.id,
                location_id=location.id,
                counted_quantity=counted,
                lot_id=lot_id,
            )
        )
    batch_id = _ctx_value(context, "batch_id") or _ctx_value(context, "import_batch_id")
    if batch_id:
        source_id = str(batch_id)[:100]
    else:
        group_key = (
            _stock_group_key(session, first["row"])
            or f"stock-adjustment:{warehouse.id}:{first['reason']}"
        )
        source_id = group_key[:100]
    document = StockPostingService(session).post_adjust(
        actor,
        warehouse_id=warehouse.id,
        lines=lines,
        reason=first["reason"],
        source_type="IMPORT",
        source_id=source_id,
    )
    return ("STOCK_ADJUSTMENT", document.id, document.document_number)


def _reverse_stock_document(session: Session, document_result: Any, context: Any) -> dict[str, Any]:
    document_id = _document_id_of(document_result)
    if document_id is None:
        raise DocumentReversalRefused(
            "This document result has no persisted stock document to reverse."
        )
    try:
        reversal = StockPostingService(session).reverse(
            _actor(context),
            document_id,
            request_id=_ctx_value(context, "request_id"),
        )
    except _SERVICE_ERRORS as exc:
        raise DocumentReversalRefused(str(exc)) from exc
    return {
        "document_type": "STOCK_ADJUSTMENT",
        "document_id": str(document_id),
        "document_number": reversal.document_number,
        "status": reversal.status,
        "reversed": True,
    }


def _stock_order_source_fields(document_type: str, document_id: uuid.UUID | None) -> Any:
    del document_type, document_id
    return None


# ---------------------------------------------------------------------------
# Orders (shared)
# ---------------------------------------------------------------------------


def _order_group_key(session: Session, row: ImportRow) -> str | None:
    del session
    parsed: Mapping[str, Any] = row.parsed
    reference = _text(
        parsed.get("import_source_reference") or row.values.get("import_source_reference")
    )
    return reference or None


def _cleansed_header(field: str, value: Any) -> Any:
    if field in {"order_date", "required_date"}:
        return _date_value(value)
    if field == "reference":
        return _text(value) or None
    return _code(value) or None


def _render_header(value: Any) -> str | None:
    if value is None:
        return None
    return value.isoformat() if isinstance(value, date) else str(value)


def _validate_order_header_agreement(
    rows: Sequence[ImportRow], header_fields: Sequence[str], definition_key: str
) -> list[LoadIssue]:
    issues: list[LoadIssue] = []
    for field in header_fields:
        distinct = {_cleansed_header(field, row.parsed.get(field)) for row in rows}
        if len(distinct) < 2:
            continue
        for row in rows:
            issues.append(
                _issue(
                    "HEADER_MISMATCH",
                    source_row=row.row_number,
                    field=field,
                    message=f"Header field {field!r} must agree within the document group.",
                    before=_render_header(_cleansed_header(field, row.parsed.get(field))),
                    target_entity=definition_key,
                )
            )
    return issues


def _resolve_order_row(
    session: Session,
    row: ImportRow,
    *,
    partner_field: str,
    partner_model: type[Any],
    definition_key: str,
    has_fulfilment: bool,
) -> dict[str, Any]:
    parsed: Mapping[str, Any] = row.parsed
    issues: list[LoadIssue] = []

    def fail(kind: str, field: str, message: str, before: Any = None) -> None:
        issues.append(
            _issue(
                kind,
                source_row=row.row_number,
                field=field,
                message=message,
                before=before,
                target_entity=definition_key,
            )
        )

    source_reference = _text(
        parsed.get("import_source_reference") or row.values.get("import_source_reference")
    )
    if not source_reference:
        fail(
            "MISSING_REQUIRED",
            "import_source_reference",
            "import_source_reference is required.",
            before="",
        )
    partner_code = _code(parsed.get(partner_field) or row.values.get(partner_field))
    warehouse_code = _code(parsed.get("warehouse_code") or row.values.get("warehouse_code"))
    sku = _code(parsed.get("product_sku") or row.values.get("product_sku"))
    payment_code = _code(parsed.get("payment_term_code"))
    fulfilment_code = _code(parsed.get("fulfilment_method_code")) if has_fulfilment else ""
    quantity = _decimal(parsed.get("quantity"))
    unit_price = _decimal(parsed.get("unit_price"))

    partner = _by_code(session, partner_model, partner_code) if partner_code else None
    if not partner_code:
        fail("MISSING_REQUIRED", partner_field, f"{partner_field} is required.", before="")
    elif partner is None:
        fail(
            "UNKNOWN_REFERENCE",
            partner_field,
            f"Unknown code {partner_code!r}.",
            before=partner_code,
        )
    warehouse = _warehouse_by_code(session, warehouse_code) if warehouse_code else None
    if not warehouse_code:
        fail("MISSING_REQUIRED", "warehouse_code", "warehouse_code is required.", before="")
    elif warehouse is None:
        fail(
            "UNKNOWN_REFERENCE",
            "warehouse_code",
            f"Unknown warehouse code {warehouse_code!r}.",
            before=warehouse_code,
        )
    payment_term = _by_code(session, PaymentTerm, payment_code) if payment_code else None
    if payment_code and payment_term is None:
        fail(
            "UNKNOWN_REFERENCE",
            "payment_term_code",
            f"Unknown payment term code {payment_code!r}.",
            before=payment_code,
        )
    fulfilment = _by_code(session, FulfilmentMethod, fulfilment_code) if fulfilment_code else None
    if fulfilment_code and fulfilment is None:
        fail(
            "UNKNOWN_REFERENCE",
            "fulfilment_method_code",
            f"Unknown fulfilment method code {fulfilment_code!r}.",
            before=fulfilment_code,
        )
    product = _product_by_sku(session, sku) if sku else None
    if not sku:
        fail("MISSING_REQUIRED", "product_sku", "product_sku is required.", before="")
    elif product is None:
        fail("UNKNOWN_REFERENCE", "product_sku", f"Unknown product SKU {sku!r}.", before=sku)
    if quantity is None:
        fail(
            "INVALID_VALUE",
            "quantity",
            "quantity must be a number.",
            before=row.values.get("quantity"),
        )
    elif quantity <= 0:
        fail("INVALID_VALUE", "quantity", "quantity must be positive.", before=str(quantity))
    if unit_price is not None and unit_price < 0:
        fail(
            "INVALID_VALUE",
            "unit_price",
            "unit_price must not be negative.",
            before=str(unit_price),
        )

    return {
        "row": row,
        "issues": issues,
        "import_source_reference": source_reference,
        "partner_code": partner_code,
        "partner": partner,
        "warehouse": warehouse,
        "warehouse_code": warehouse_code,
        "payment_term": payment_term,
        "payment_term_code": payment_code or None,
        "fulfilment_method": fulfilment,
        "fulfilment_method_code": fulfilment_code or None,
        "product": product,
        "product_sku": sku,
        "quantity": quantity,
        "unit_price": unit_price,
        "order_date": _date_value(parsed.get("order_date")),
        "required_date": _date_value(parsed.get("required_date")),
        "expected_date": _date_value(parsed.get("expected_date")),
        "reference": _text(parsed.get("reference")) or None,
    }


def _validate_order_document(
    session: Session,
    rows: Sequence[ImportRow],
    *,
    partner_field: str,
    partner_model: type[Any],
    definition_key: str,
    header_fields: Sequence[str],
    has_fulfilment: bool,
) -> list[LoadIssue]:
    issues: list[LoadIssue] = []
    for row in rows:
        resolved = _resolve_order_row(
            session,
            row,
            partner_field=partner_field,
            partner_model=partner_model,
            definition_key=definition_key,
            has_fulfilment=has_fulfilment,
        )
        issues.extend(resolved["issues"])
    issues.extend(_validate_order_header_agreement(rows, header_fields, definition_key))
    group_key = _order_group_key(session, rows[0]) if rows else None
    if group_key and _order_source_exists(session, definition_key, group_key):
        for row in rows:
            issues.append(
                _issue(
                    "ORDER_SOURCE_EXISTS",
                    source_row=row.row_number,
                    field="import_source_reference",
                    message=(
                        "This import source reference has already been used for this order type."
                    ),
                    before=group_key,
                    target_entity=definition_key,
                )
            )
    return issues


def _plan_order_document(
    session: Session,
    rows: Sequence[ImportRow],
    *,
    partner_field: str,
    partner_model: type[Any],
    definition_key: str,
    operation: str,
    has_fulfilment: bool,
) -> list[dict[str, Any]]:
    operations: list[dict[str, Any]] = []
    for row in rows:
        resolved = _resolve_order_row(
            session,
            row,
            partner_field=partner_field,
            partner_model=partner_model,
            definition_key=definition_key,
            has_fulfilment=has_fulfilment,
        )
        partner = resolved["partner"]
        warehouse = resolved["warehouse"]
        payment_term = resolved["payment_term"]
        fulfilment = resolved["fulfilment_method"]
        product = resolved["product"]
        entry: dict[str, Any] = {
            "source_row": row.row_number,
            "operation": operation,
            "import_source_reference": resolved["import_source_reference"],
            "warehouse_code": resolved["warehouse_code"],
            "warehouse_id": str(warehouse.id) if warehouse is not None else None,
            "order_date": resolved["order_date"].isoformat() if resolved["order_date"] else None,
            "reference": resolved["reference"],
            "payment_term_code": resolved["payment_term_code"],
            "payment_term_id": str(payment_term.id) if payment_term is not None else None,
            "product_sku": resolved["product_sku"],
            "product_id": str(product.id) if product is not None else None,
            "quantity": str(resolved["quantity"]) if resolved["quantity"] is not None else None,
            "unit_price": str(resolved["unit_price"])
            if resolved["unit_price"] is not None
            else None,
            partner_field: resolved["partner_code"],
            "references": {
                partner_field: resolved["partner_code"],
                "warehouse_code": resolved["warehouse_code"],
                "product_sku": resolved["product_sku"],
                "payment_term_code": resolved["payment_term_code"],
                "fulfilment_method_code": resolved["fulfilment_method_code"],
            },
        }
        if partner is not None:
            entry[f"{partner_field[:-5]}_id"] = str(partner.id)
        if has_fulfilment:
            entry["required_date"] = (
                resolved["required_date"].isoformat() if resolved["required_date"] else None
            )
            entry["fulfilment_method_code"] = resolved["fulfilment_method_code"]
            entry["fulfilment_method_id"] = str(fulfilment.id) if fulfilment is not None else None
        else:
            entry["expected_date"] = (
                resolved["expected_date"].isoformat() if resolved["expected_date"] else None
            )
        operations.append(entry)
    return operations


def _resolve_order_rows_or_raise(
    session: Session,
    rows: Sequence[ImportRow],
    *,
    partner_field: str,
    partner_model: type[Any],
    definition_key: str,
    has_fulfilment: bool,
) -> list[dict[str, Any]]:
    resolved_rows = [
        _resolve_order_row(
            session,
            row,
            partner_field=partner_field,
            partner_model=partner_model,
            definition_key=definition_key,
            has_fulfilment=has_fulfilment,
        )
        for row in rows
    ]
    for resolved in resolved_rows:
        if resolved["issues"]:
            first: LoadIssue = resolved["issues"][0]
            raise command_error(first.message or "Unresolved order reference.", column=first.field)
    return resolved_rows


def _reverse_order_document(
    session: Session,
    document_result: Any,
    context: Any,
    *,
    service: Any,
    document_type: str,
) -> dict[str, Any]:
    document_id = _document_id_of(document_result)
    if document_id is None:
        raise DocumentReversalRefused("This document result has no persisted order to reverse.")
    try:
        order = service.get(document_id)
    except _SERVICE_ERRORS as exc:
        raise DocumentReversalRefused(str(exc)) from exc
    if int(order.status) != 10:
        raise DocumentReversalRefused(
            "This document has progressed beyond Planned and cannot be reversed by cancellation."
        )
    try:
        cancelled = service.cancel(
            _actor(context),
            document_id,
            reason=_REVERSAL_REASON,
            request_id=_ctx_value(context, "request_id"),
        )
    except _SERVICE_ERRORS as exc:
        raise DocumentReversalRefused(str(exc)) from exc
    return {
        "document_type": document_type,
        "document_id": str(document_id),
        "document_number": cancelled.document_number,
        "status": int(cancelled.status),
        "reversed": True,
    }


# -- sales orders ------------------------------------------------------------


def _validate_sales_document(session: Session, rows: Sequence[ImportRow]) -> list[LoadIssue]:
    return _validate_order_document(
        session,
        rows,
        partner_field="customer_code",
        partner_model=Customer,
        definition_key="sales-orders",
        header_fields=(
            "customer_code",
            "warehouse_code",
            "order_date",
            "required_date",
            "reference",
            "payment_term_code",
            "fulfilment_method_code",
        ),
        has_fulfilment=True,
    )


def _plan_sales_document(session: Session, rows: Sequence[ImportRow]) -> list[dict[str, Any]]:
    return _plan_order_document(
        session,
        rows,
        partner_field="customer_code",
        partner_model=Customer,
        definition_key="sales-orders",
        operation="CREATE_SALES_ORDER",
        has_fulfilment=True,
    )


def _execute_sales_document(
    session: Session, rows: Sequence[ImportRow], context: Any
) -> tuple[str, uuid.UUID | None, str | None]:
    resolved_rows = _resolve_order_rows_or_raise(
        session,
        rows,
        partner_field="customer_code",
        partner_model=Customer,
        definition_key="sales-orders",
        has_fulfilment=True,
    )
    first = resolved_rows[0]
    customer = first["partner"]
    warehouse = first["warehouse"]
    if customer is None or warehouse is None:
        raise command_error("Unresolved sales order header.", column="customer_code")
    lines = [
        SalesLineInput(
            product_id=resolved["product"].id,
            quantity=resolved["quantity"],
            unit_price=resolved["unit_price"],
        )
        for resolved in resolved_rows
    ]
    kwargs: dict[str, Any] = {
        "actor": _actor(context),
        "customer_id": customer.id,
        "warehouse_id": warehouse.id,
        "initial_status": 10,
        "validation": "STRICT",
        "lines": lines,
    }
    if first["order_date"] is not None:
        kwargs["order_date"] = first["order_date"]
    if first["required_date"] is not None:
        kwargs["required_date"] = first["required_date"]
    if first["reference"] is not None:
        kwargs["reference"] = first["reference"]
    kwargs["payment_term_id"] = (
        first["payment_term"].id if first["payment_term"] is not None else SALES_UNSET
    )
    kwargs["fulfilment_method_id"] = (
        first["fulfilment_method"].id if first["fulfilment_method"] is not None else SALES_UNSET
    )
    order = SalesOrderService(session).create(**kwargs)
    return ("SALES_ORDER", order.id, order.document_number)


def _reverse_sales_document(session: Session, document_result: Any, context: Any) -> dict[str, Any]:
    return _reverse_order_document(
        session,
        document_result,
        context,
        service=SalesOrderService(session),
        document_type="SALES_ORDER",
    )


def _sales_order_source_fields(
    document_type: str, document_id: uuid.UUID | None
) -> tuple[uuid.UUID, None] | None:
    del document_type
    return (document_id, None) if document_id is not None else None


# -- purchase orders ---------------------------------------------------------


def _validate_purchase_document(session: Session, rows: Sequence[ImportRow]) -> list[LoadIssue]:
    return _validate_order_document(
        session,
        rows,
        partner_field="supplier_code",
        partner_model=Supplier,
        definition_key="purchase-orders",
        header_fields=(
            "supplier_code",
            "warehouse_code",
            "order_date",
            "reference",
            "payment_term_code",
        ),
        has_fulfilment=False,
    )


def _plan_purchase_document(session: Session, rows: Sequence[ImportRow]) -> list[dict[str, Any]]:
    return _plan_order_document(
        session,
        rows,
        partner_field="supplier_code",
        partner_model=Supplier,
        definition_key="purchase-orders",
        operation="CREATE_PURCHASE_ORDER",
        has_fulfilment=False,
    )


def _execute_purchase_document(
    session: Session, rows: Sequence[ImportRow], context: Any
) -> tuple[str, uuid.UUID | None, str | None]:
    resolved_rows = _resolve_order_rows_or_raise(
        session,
        rows,
        partner_field="supplier_code",
        partner_model=Supplier,
        definition_key="purchase-orders",
        has_fulfilment=False,
    )
    first = resolved_rows[0]
    supplier = first["partner"]
    warehouse = first["warehouse"]
    if supplier is None or warehouse is None:
        raise command_error("Unresolved purchase order header.", column="supplier_code")
    # The purchase ``LineInput`` prices a line as ``unit_cost``.
    lines = [
        PurchaseLineInput(
            product_id=resolved["product"].id,
            quantity=resolved["quantity"],
            unit_cost=resolved["unit_price"],
            expected_date=resolved["expected_date"],
        )
        for resolved in resolved_rows
    ]
    kwargs: dict[str, Any] = {
        "actor": _actor(context),
        "supplier_id": supplier.id,
        "warehouse_id": warehouse.id,
        "initial_status": 10,
        "validation": "STRICT",
        "lines": lines,
    }
    if first["order_date"] is not None:
        kwargs["order_date"] = first["order_date"]
    if first["reference"] is not None:
        kwargs["reference"] = first["reference"]
    kwargs["payment_term_id"] = (
        first["payment_term"].id if first["payment_term"] is not None else PURCHASE_UNSET
    )
    order = PurchaseOrderService(session).create(**kwargs)
    return ("PURCHASE_ORDER", order.id, order.document_number)


def _reverse_purchase_document(
    session: Session, document_result: Any, context: Any
) -> dict[str, Any]:
    return _reverse_order_document(
        session,
        document_result,
        context,
        service=PurchaseOrderService(session),
        document_type="PURCHASE_ORDER",
    )


def _purchase_order_source_fields(
    document_type: str, document_id: uuid.UUID | None
) -> tuple[None, uuid.UUID] | None:
    del document_type
    return (None, document_id) if document_id is not None else None


# ---------------------------------------------------------------------------
# Definitions
# ---------------------------------------------------------------------------


def _source_reference_column(description: str) -> ImportColumn:
    return ImportColumn(
        "import_source_reference",
        parser=lambda value: value.strip(),
        description=description,
    )


def stock_adjustments_definition() -> ImportDefinition:
    return ImportDefinition(
        key="stock-adjustments",
        label="Stock adjustments",
        columns=(
            ImportColumn(
                "warehouse_code",
                parser=parse_code,
                description="Warehouse code (groups the document with reason).",
            ),
            ImportColumn(
                "location_code",
                parser=parse_code,
                description="Location code within the warehouse.",
            ),
            ImportColumn("product_sku", parser=parse_code, description="Product SKU."),
            ImportColumn(
                "counted_quantity",
                parser=parse_decimal_string,
                description="Absolute counted quantity.",
            ),
            ImportColumn(
                "reason",
                description="Mandatory adjustment reason (groups the document with warehouse).",
            ),
            ImportColumn(
                "lot_number", required=False, description="Lot number for lot-tracked products."
            ),
            ImportColumn(
                "serial_number",
                required=False,
                description="Serial number for serial-tracked products.",
            ),
            ImportColumn(
                "expiry_date",
                required=False,
                parser=parse_iso_date,
                description="Lot expiry date (YYYY-MM-DD).",
            ),
        ),
        dependencies=(),
        version="1",
        view_permission=_STOCK_VIEW,
        create_permission=_STOCK_ADJUST,
        edit_permission=_STOCK_ADJUST,
        sample_row={
            "warehouse_code": "WH-1",
            "location_code": "A-01",
            "product_sku": "SKU-001",
            "counted_quantity": "10",
            "reason": "Stocktake",
            "lot_number": "",
            "serial_number": "",
            "expiry_date": "",
        },
        kind="TRANSACTIONAL",
        document_group_column="warehouse_code",
        group_key_of=_stock_group_key,
        validate_document=_validate_stock_document,
        validate_file=_validate_stock_file,
        plan_document=_plan_stock_document,
        execute_document=_execute_stock_document,
        reverse_document=_reverse_stock_document,
        order_source_fields=_stock_order_source_fields,
    )


def sales_orders_definition() -> ImportDefinition:
    return ImportDefinition(
        key="sales-orders",
        label="Sales orders",
        columns=(
            _source_reference_column("Required import source reference (groups the order)."),
            ImportColumn("customer_code", parser=parse_code, description="Customer code."),
            ImportColumn("warehouse_code", parser=parse_code, description="Warehouse code."),
            ImportColumn(
                "order_date",
                required=False,
                parser=parse_iso_date,
                description="Order date (YYYY-MM-DD).",
            ),
            ImportColumn(
                "required_date",
                required=False,
                parser=parse_iso_date,
                description="Required date (YYYY-MM-DD).",
            ),
            ImportColumn("reference", required=False, description="Business order reference."),
            ImportColumn(
                "payment_term_code",
                required=False,
                parser=parse_code,
                description="Payment term code.",
            ),
            ImportColumn(
                "fulfilment_method_code",
                required=False,
                parser=parse_code,
                description="Fulfilment method code.",
            ),
            ImportColumn("product_sku", parser=parse_code, description="Line product SKU."),
            ImportColumn("quantity", parser=parse_decimal_string, description="Line quantity."),
            ImportColumn(
                "unit_price",
                required=False,
                parser=parse_decimal_string,
                description="Line unit price; blank resolves from pricing.",
            ),
        ),
        dependencies=(),
        version="1",
        view_permission=_SALES_VIEW,
        create_permission=_SALES_CREATE,
        edit_permission=_SALES_CREATE,
        sample_row={
            "import_source_reference": "SRC-001",
            "customer_code": "CUS-001",
            "warehouse_code": "WH-1",
            "order_date": "2027-01-15",
            "required_date": "2027-01-22",
            "reference": "",
            "payment_term_code": "",
            "fulfilment_method_code": "",
            "product_sku": "SKU-001",
            "quantity": "2",
            "unit_price": "10.0000",
        },
        kind="TRANSACTIONAL",
        document_group_column="import_source_reference",
        group_key_of=_order_group_key,
        validate_document=_validate_sales_document,
        plan_document=_plan_sales_document,
        execute_document=_execute_sales_document,
        reverse_document=_reverse_sales_document,
        order_source_fields=_sales_order_source_fields,
    )


def purchase_orders_definition() -> ImportDefinition:
    return ImportDefinition(
        key="purchase-orders",
        label="Purchase orders",
        columns=(
            _source_reference_column("Required import source reference (groups the order)."),
            ImportColumn("supplier_code", parser=parse_code, description="Supplier code."),
            ImportColumn("warehouse_code", parser=parse_code, description="Warehouse code."),
            ImportColumn(
                "order_date",
                required=False,
                parser=parse_iso_date,
                description="Order date (YYYY-MM-DD).",
            ),
            ImportColumn("reference", required=False, description="Business order reference."),
            ImportColumn(
                "payment_term_code",
                required=False,
                parser=parse_code,
                description="Payment term code.",
            ),
            ImportColumn("product_sku", parser=parse_code, description="Line product SKU."),
            ImportColumn("quantity", parser=parse_decimal_string, description="Line quantity."),
            ImportColumn(
                "unit_price",
                required=False,
                parser=parse_decimal_string,
                description="Line unit cost; blank resolves from the supplier.",
            ),
            ImportColumn(
                "expected_date",
                required=False,
                parser=parse_iso_date,
                description=(
                    "Line expected date (YYYY-MM-DD); blank derives from the "
                    "supplier/product lead time."
                ),
            ),
        ),
        dependencies=(),
        version="1",
        view_permission=_PURCHASE_VIEW,
        create_permission=_PURCHASE_CREATE,
        edit_permission=_PURCHASE_CREATE,
        sample_row={
            "import_source_reference": "PSRC-001",
            "supplier_code": "SUP-001",
            "warehouse_code": "WH-1",
            "order_date": "2027-01-15",
            "reference": "",
            "payment_term_code": "",
            "product_sku": "SKU-001",
            "quantity": "5",
            "unit_price": "4.0000",
            "expected_date": "2027-01-20",
        },
        kind="TRANSACTIONAL",
        document_group_column="import_source_reference",
        group_key_of=_order_group_key,
        validate_document=_validate_purchase_document,
        plan_document=_plan_purchase_document,
        execute_document=_execute_purchase_document,
        reverse_document=_reverse_purchase_document,
        order_source_fields=_purchase_order_source_fields,
    )
