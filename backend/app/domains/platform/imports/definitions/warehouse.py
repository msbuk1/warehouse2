"""Warehouse and location import definitions (feature 04)."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportRow,
    command_error,
    parse_decimal_string,
)
from app.domains.platform.imports.definitions._common import (
    clear_text,
    decide_operation,
    lock_by_code,
    parse_bool,
    parse_code,
    require_create_value,
    resolve_code_id,
    run_command,
    values_to_apply,
)
from app.domains.warehouse.models import LOCATION_TYPES, Location, Warehouse
from app.domains.warehouse.service import LocationService, WarehouseService


def _warehouse_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = lock_by_code(session, Warehouse, parsed.get("code"))
    if row is None:
        return None
    return {
        "name": row.name,
        "address": row.address,
        "goods_in_instructions": row.goods_in_instructions,
        "is_active": row.is_active,
    }


def _warehouse_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    code_value = row.parsed.get("code") or values.get("code")
    existing = lock_by_code(context.session, Warehouse, code_value)
    operation = decide_operation(context, exists=existing is not None)
    service = WarehouseService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error(
                f"Warehouse code {str(code_value).upper()!r} already exists.", column="code"
            )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "code": require_create_value(values, "code"),
            "name": require_create_value(values, "name"),
        }
        if values.get("address") is not None:
            kwargs["address"] = values["address"]
        if values.get("goods_in_instructions") is not None:
            kwargs["goods_in_instructions"] = values["goods_in_instructions"]
        if values.get("is_active") is not None:
            kwargs["is_active"] = values["is_active"]
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error(f"Warehouse code {str(code_value).upper()!r} not found.", column="code")
    kwargs = {}
    if values.get("name") is not None:
        kwargs["name"] = values["name"]
    # The warehouse service clears these when sent ""; None means unchanged.
    if "address" in values:
        kwargs["address"] = clear_text(values["address"])
    if "goods_in_instructions" in values:
        kwargs["goods_in_instructions"] = clear_text(values["goods_in_instructions"])
    if values.get("is_active") is not None:
        kwargs["is_active"] = values["is_active"]
    run_command(
        "code", lambda: service.update(actor=context.actor, warehouse_id=existing.id, **kwargs)
    )


def warehouses_definition() -> ImportDefinition:
    return ImportDefinition(
        key="warehouses",
        label="Warehouses",
        columns=(
            ImportColumn("code", parser=parse_code, description="Unique warehouse code."),
            ImportColumn("name", description="Warehouse name."),
            ImportColumn("address", required=False, description="Optional warehouse address."),
            ImportColumn(
                "goods_in_instructions",
                required=False,
                description="Optional goods-in instructions.",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_warehouse_handler,
        version="1",
        natural_key_columns=("code",),
        view_permission="warehouse:warehouse:view",
        create_permission="warehouse:warehouse:edit",
        edit_permission="warehouse:warehouse:edit",
        sample_row={
            "code": "WH-1",
            "name": "Main warehouse",
            "address": "",
            "goods_in_instructions": "",
            "is_active": "true",
        },
        mutable_fields=("name", "address", "goods_in_instructions", "is_active"),
        find_existing=_warehouse_find_existing,
    )


def _location_row(session: Session, parsed: dict[str, Any]) -> Location | None:
    warehouse_code = parsed.get("warehouse_code")
    location_code = parsed.get("code")
    if not warehouse_code or not location_code:
        return None
    warehouse_id = session.execute(
        select(Warehouse.id).where(Warehouse.code == str(warehouse_code).strip().upper())
    ).scalar_one_or_none()
    if warehouse_id is None:
        return None
    return session.execute(
        select(Location)
        .where(
            Location.warehouse_id == warehouse_id,
            Location.code == str(location_code).strip().upper(),
        )
        .with_for_update()
    ).scalar_one_or_none()


def _location_find_existing(session: Session, parsed: dict[str, Any]) -> dict[str, Any] | None:
    row = _location_row(session, parsed)
    if row is None:
        return None
    return {
        "name": row.name,
        "zone": row.zone,
        "rack": row.rack,
        "shelf": row.shelf,
        "capacity_weight_kg": row.capacity_weight_kg,
        "capacity_volume_m3": row.capacity_volume_m3,
        "location_type": row.location_type,
        "is_virtual": row.is_virtual,
        "is_active": row.is_active,
    }


def _location_handler(row: ImportRow, context: ImportContext) -> None:
    values = values_to_apply(row, context)
    key_parsed = {
        "warehouse_code": row.parsed.get("warehouse_code") or values.get("warehouse_code"),
        "code": row.parsed.get("code") or values.get("code"),
    }
    existing = _location_row(context.session, key_parsed)
    operation = decide_operation(context, exists=existing is not None)
    service = LocationService(context.session)
    if operation == "create":
        if existing is not None:
            raise command_error("Location code already exists in this warehouse.", column="code")
        warehouse_id: uuid.UUID | None = resolve_code_id(
            context.session,
            Warehouse,
            require_create_value(values, "warehouse_code"),
            column="warehouse_code",
            label="warehouse",
        )
        kwargs: dict[str, Any] = {
            "actor": context.actor,
            "warehouse_id": warehouse_id,
            "code": require_create_value(values, "code"),
        }
        for field_name in (
            "capacity_weight_kg",
            "capacity_volume_m3",
            "location_type",
            "is_virtual",
            "is_active",
        ):
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        for field_name in ("name", "zone", "rack", "shelf"):
            if values.get(field_name) is not None:
                kwargs[field_name] = values[field_name]
        run_command("code", lambda: service.create(**kwargs))
        return
    if existing is None:
        raise command_error("Location not found in this warehouse.", column="code")
    kwargs = {}
    # The location service clears text fields sent as "" and derives the
    # virtual flag from location_type when a type is sent.
    for field_name in ("name", "zone", "rack", "shelf"):
        if field_name in values:
            kwargs[field_name] = clear_text(values[field_name])
    for field_name in (
        "capacity_weight_kg",
        "capacity_volume_m3",
        "location_type",
        "is_virtual",
        "is_active",
    ):
        if values.get(field_name) is not None:
            kwargs[field_name] = values[field_name]
    run_command(
        "code", lambda: service.update(actor=context.actor, location_id=existing.id, **kwargs)
    )


def locations_definition() -> ImportDefinition:
    return ImportDefinition(
        key="locations",
        label="Locations",
        columns=(
            ImportColumn("warehouse_code", parser=parse_code, description="Warehouse code."),
            ImportColumn(
                "code", parser=parse_code, description="Location code (unique per warehouse)."
            ),
            ImportColumn("name", required=False, description="Optional location name."),
            ImportColumn("zone", required=False, description="Optional zone."),
            ImportColumn("rack", required=False, description="Optional rack."),
            ImportColumn("shelf", required=False, description="Optional shelf."),
            ImportColumn(
                "capacity_weight_kg",
                required=False,
                parser=parse_decimal_string,
                description="Optional weight capacity in kg.",
            ),
            ImportColumn(
                "capacity_volume_m3",
                required=False,
                parser=parse_decimal_string,
                description="Optional volume capacity in m3.",
            ),
            ImportColumn(
                "location_type",
                required=False,
                choices=LOCATION_TYPES,
                description="Location type.",
            ),
            ImportColumn(
                "is_virtual",
                required=False,
                parser=parse_bool,
                description="True for virtual locations (type wins when both are sent).",
            ),
            ImportColumn(
                "is_active", required=False, parser=parse_bool, description="True if active."
            ),
        ),
        handler=_location_handler,
        dependencies=("warehouses",),
        version="1",
        natural_key_columns=("warehouse_code", "code"),
        view_permission="warehouse:location:view",
        create_permission="warehouse:location:edit",
        edit_permission="warehouse:location:edit",
        sample_row={
            "warehouse_code": "WH-1",
            "code": "A-01",
            "name": "",
            "zone": "",
            "rack": "",
            "shelf": "",
            "capacity_weight_kg": "",
            "capacity_volume_m3": "",
            "location_type": "STANDARD",
            "is_virtual": "false",
            "is_active": "true",
        },
        mutable_fields=(
            "name",
            "zone",
            "rack",
            "shelf",
            "capacity_weight_kg",
            "capacity_volume_m3",
            "location_type",
            "is_virtual",
            "is_active",
        ),
        find_existing=_location_find_existing,
        parent_references_of=lambda parsed: (
            (("warehouses", (parsed["warehouse_code"],)),) if parsed.get("warehouse_code") else ()
        ),
    )
