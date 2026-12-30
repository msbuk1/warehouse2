"""Fulfilment method and charge definition import definitions (features 47/06C)."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.domains.charges.models import (
    CHARGE_ACCOUNT_ROLES,
    CHARGE_APPLIES_PER,
    CHARGE_BASES,
    CHARGE_SIDES,
    ChargeDefinition,
)
from app.domains.charges.service import ChargeDefinitionService
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportRow,
    command_error,
    parse_decimal_string,
    parse_iso_date,
)
from app.domains.platform.imports.definitions._common import (
    code_for_id,
    decide_operation,
    lock_by_code,
    parse_bool,
    parse_code,
    require_create_value,
    resolve_code_id,
    run_command,
    values_to_apply,
)
from app.domains.sales.fulfilment_methods.models import (
    ALLOCATION_MODES,
    INVOICE_TIMINGS,
    NON_STOCK_INVOICING_MODES,
    DespatchMethod,
    FulfilmentMethod,
)
from app.domains.sales.fulfilment_methods.service import FulfilmentMethodService
from app.domains.warehouse.models import Warehouse


def _bool_or(value: Any, default: bool) -> bool:
    return value if isinstance(value, bool) else default


# ---------------------------------------------------------------------------
# Fulfilment methods
# ---------------------------------------------------------------------------


def _fulfilment_find(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, FulfilmentMethod, parsed.get("code"))
    if row is None:
        return None
    return {
        "name": row.name,
        "allocation_mode": row.allocation_mode,
        "ship_complete": row.ship_complete,
        "non_stock_invoicing": row.non_stock_invoicing,
        "invoice_timing": row.invoice_timing,
        "despatch_method_code": code_for_id(session, DespatchMethod, row.despatch_method_id),
        "default_warehouse_code": code_for_id(session, Warehouse, row.default_warehouse_id),
        "is_active": row.is_active,
    }


def _fulfilment_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, FulfilmentMethod, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = FulfilmentMethodService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Fulfilment method code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "name": require_create_value(values, "name"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        for field_name in (
            "allocation_mode",
            "ship_complete",
            "non_stock_invoicing",
            "invoice_timing",
        ):
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        if values.get("despatch_method_code") is not None:
            kwargs["despatch_method_id"] = resolve_code_id(
                context.session,
                DespatchMethod,
                values["despatch_method_code"],
                column="despatch_method_code",
                label="despatch method",
            )
        if values.get("default_warehouse_code") is not None:
            kwargs["default_warehouse_id"] = resolve_code_id(
                context.session,
                Warehouse,
                values["default_warehouse_code"],
                column="default_warehouse_code",
                label="default warehouse",
            )
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error(
            f"Fulfilment method code {str(code_value).upper()!r} not found.", column="code"
        )
    kwargs = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    for field_name in ("allocation_mode", "ship_complete", "non_stock_invoicing", "invoice_timing"):
        if values.get(field_name) is not None:
            kwargs[field_name] = values[field_name]
    # Both references are UNSET-aware in the service: an explicit None
    # clears, omitting the kwarg leaves the stored reference unchanged.
    if "despatch_method_code" in values:
        kwargs["despatch_method_id"] = resolve_code_id(
            context.session,
            DespatchMethod,
            values["despatch_method_code"],
            column="despatch_method_code",
            label="despatch method",
        )
    if "default_warehouse_code" in values:
        kwargs["default_warehouse_id"] = resolve_code_id(
            context.session,
            Warehouse,
            values["default_warehouse_code"],
            column="default_warehouse_code",
            label="default warehouse",
        )
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command(
        "code", lambda: service.update(actor=context.actor, method_id=existing.id, **kwargs)
    )


def fulfilment_methods_definition() -> ImportDefinition:
    return ImportDefinition(
        key="fulfilment-methods",
        label="Fulfilment methods",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique fulfilment method code."),
            ImportColumn("name", description="Fulfilment method name."),
            ImportColumn(
                "allocation_mode",
                required=False,
                choices=ALLOCATION_MODES,
                description="Allocation mode.",
            ),
            ImportColumn(
                "ship_complete",
                required=False,
                parser=parse_bool,
                description="True to ship complete only.",
            ),
            ImportColumn(
                "non_stock_invoicing",
                required=False,
                choices=NON_STOCK_INVOICING_MODES,
                description="How non-stock lines are invoiced.",
            ),
            ImportColumn(
                "invoice_timing",
                required=False,
                choices=INVOICE_TIMINGS,
                description="When invoices are issued.",
            ),
            ImportColumn(
                "despatch_method_code",
                required=False,
                parser=parse_code,
                description="Optional despatch method code.",
            ),
            ImportColumn(
                "default_warehouse_code",
                required=False,
                parser=parse_code,
                description="Optional default warehouse code.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_fulfilment_handler,
        dependencies=("warehouses",),
        version="1",
        natural_key_columns=("code",),
        view_permission="sales:fulfilment-method:view",
        create_permission="sales:fulfilment-method:edit",
        edit_permission="sales:fulfilment-method:edit",
        sample_row={
            "code": "DELIVERY",
            "name": "Delivery",
            "allocation_mode": "AUTOMATIC",
            "ship_complete": "false",
            "non_stock_invoicing": "WITH_GOODS",
            "invoice_timing": "ON_DESPATCH",
            "despatch_method_code": "",
            "default_warehouse_code": "",
            "is_active": "true",
        },
        mutable_fields=(
            "name",
            "allocation_mode",
            "ship_complete",
            "non_stock_invoicing",
            "invoice_timing",
            "despatch_method_code",
            "default_warehouse_code",
            "is_active",
        ),
        find_existing=_fulfilment_find,
        parent_references_of=lambda parsed: (
            (("warehouses", (parsed["default_warehouse_code"],)),)
            if parsed.get("default_warehouse_code")
            else ()
        ),
    )


# ---------------------------------------------------------------------------
# Charge definitions (vat_code_id is a UUID FK set on screen; excluded)
# ---------------------------------------------------------------------------


def _charge_find(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, ChargeDefinition, parsed.get("code"))
    if row is None:
        return None
    return {
        "description": row.description,
        "side": row.side,
        "basis": row.basis,
        "applies_per": row.applies_per,
        "rate": row.rate,
        "account_role": row.account_role,
        "valid_from": row.valid_from,
        "valid_to": row.valid_to,
        "is_active": row.is_active,
    }


def _charge_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, ChargeDefinition, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = ChargeDefinitionService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Charge definition code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "side": require_create_value(values, "side"),
            "basis": require_create_value(values, "basis"),
            "applies_per": require_create_value(values, "applies_per"),
            "rate": require_create_value(values, "rate"),
            "account_role": require_create_value(values, "account_role"),
            "is_active": _bool_or(values.get("is_active"), True),
        }
        if values.get("description") is not None:
            kwargs["description"] = values["description"]
        if values.get("valid_from") is not None:
            kwargs["valid_from"] = values["valid_from"]
        if values.get("valid_to") is not None:
            kwargs["valid_to"] = values["valid_to"]
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error(
            f"Charge definition code {str(code_value).upper()!r} not found.", column="code"
        )
    kwargs = {}
    for field_name in (
        "description",
        "side",
        "basis",
        "applies_per",
        "rate",
        "account_role",
        "valid_from",
        "valid_to",
    ):
        # description/validity are UNSET-aware in the service: a present
        # field reaches the command even when blank (None clears); an
        # omitted field is left out of kwargs entirely.
        if field_name in values:
            kwargs[field_name] = values[field_name]
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command(
        "code", lambda: service.update(actor=context.actor, definition_id=existing.id, **kwargs)
    )


def charge_definitions_definition() -> ImportDefinition:
    return ImportDefinition(
        key="charge-definitions",
        label="Charge definitions",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique charge definition code."),
            ImportColumn("description", required=False, description="Optional description."),
            ImportColumn("side", choices=CHARGE_SIDES, description="Charge side."),
            ImportColumn("basis", choices=CHARGE_BASES, description="Charge basis."),
            ImportColumn(
                "applies_per",
                choices=CHARGE_APPLIES_PER,
                description="Applies per order, shipment or receipt.",
            ),
            ImportColumn(
                "rate", parser=parse_decimal_string, description="Charge rate (not negative)."
            ),
            ImportColumn(
                "account_role",
                choices=CHARGE_ACCOUNT_ROLES,
                description="Account role for the charge side.",
            ),
            ImportColumn(
                "valid_from",
                required=False,
                parser=parse_iso_date,
                description="Optional first valid date.",
            ),
            ImportColumn(
                "valid_to",
                required=False,
                parser=parse_iso_date,
                description="Optional last valid date.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_charge_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission="charges:definition:view",
        create_permission="charges:definition:edit",
        edit_permission="charges:definition:edit",
        sample_row={
            "code": "CARRIAGE",
            "description": "Standard carriage",
            "side": "SALES",
            "basis": "FLAT",
            "applies_per": "ORDER",
            "rate": "5.0000",
            "account_role": "SALES_REVENUE",
            "valid_from": "",
            "valid_to": "",
            "is_active": "true",
        },
        mutable_fields=(
            "description",
            "side",
            "basis",
            "applies_per",
            "rate",
            "account_role",
            "valid_from",
            "valid_to",
            "is_active",
        ),
        find_existing=_charge_find,
    )
