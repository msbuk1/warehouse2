"""Field catalogue drift checks (INS-05, feature 40).

This module sits at the top level on purpose: the affected-tests script always
runs top-level tests, so a pull request that only adds a column to a declared
model still runs these checks. They need no database.
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import Boolean, ColumnElement, Date, DateTime, Integer, Numeric, String
from sqlalchemy.dialects.postgresql import UUID

import app.api.v1.router  # noqa: F401  (registers every model, so links resolve)
from app.domains.identity.policy import PERMISSION_CATALOGUE
from app.domains.platform.money import Money
from app.domains.platform.quantity import Measurement, Quantity
from app.domains.reporting.field_catalogue import (
    FieldKind,
    FieldSpec,
    RecordLink,
    RecordTypeSpec,
    RelationSpec,
    Sensitivity,
    restricted,
)
from app.domains.reporting.record_types import RECORD_TYPES
from app.models.base import Base

_COLUMN_TYPES: dict[FieldKind, type | tuple[type, ...]] = {
    FieldKind.ID: UUID,
    FieldKind.TEXT: String,
    FieldKind.INTEGER: Integer,
    FieldKind.MONEY: Money,
    FieldKind.QUANTITY: Quantity,
    FieldKind.MEASUREMENT: Measurement,
    FieldKind.RATE: Numeric,
    FieldKind.BOOLEAN: Boolean,
    FieldKind.DATE: Date,
    FieldKind.TIMESTAMP: DateTime,
    FieldKind.STATUS: (Integer, String),
}


def _linked_tables(column: ColumnElement[Any]) -> set[str]:
    """Tables this column points to alone.

    A key of several columns, such as a delivery term's code and version, is
    already readable, so it needs no link to a record.
    """

    return {
        key.column.table.name
        for key in column.foreign_keys
        if key.constraint is not None and len(key.constraint.elements) == 1
    }


_PERMISSIONS = {definition.code for definition in PERMISSION_CATALOGUE}

every_record_type = pytest.mark.parametrize(
    "record", RECORD_TYPES.values(), ids=lambda record: record.key
)


@every_record_type
def test_INS_05_every_column_is_declared(record: RecordTypeSpec) -> None:
    columns = set(record.model.__table__.columns.keys())
    declared = {spec.key for spec in record.fields}

    assert columns - declared == set(), "declare these columns and choose their sensitivity"
    assert declared - columns == set(), "these fields are declared but no longer stored"


@every_record_type
def test_INS_05_every_api_field_is_declared(record: RecordTypeSpec) -> None:
    returned = set(record.api_schema.model_fields)
    declared = {spec.key for spec in record.fields}
    linked = {key for spec in record.fields if spec.link for key in spec.link.readable_keys}

    assert returned - declared - linked - set(record.api_only) == set()
    assert set(record.api_only) - returned == set(), "these API-only fields no longer exist"
    assert set(record.api_only) & declared == set(), "a stored field cannot be API-only"


@every_record_type
def test_INS_05_declared_kinds_match_the_columns(record: RecordTypeSpec) -> None:
    for spec in record.fields:
        column = record.model.__table__.columns[spec.key]
        assert isinstance(column.type, _COLUMN_TYPES[spec.kind]), spec.key


@every_record_type
def test_INS_05_links_match_the_foreign_keys(record: RecordTypeSpec) -> None:
    for spec in record.fields:
        column = record.model.__table__.columns[spec.key]
        assert _linked_tables(column) == ({spec.link.table} if spec.link else set()), spec.key
        if spec.link:
            names = {spec.link.name_column, spec.link.code_column} - {None}
            assert names <= set(Base.metadata.tables[spec.link.table].columns.keys()), spec.key


@every_record_type
def test_INS_05_named_permissions_exist(record: RecordTypeSpec) -> None:
    fields = [*record.fields, *(spec for item in record.relations for spec in item.fields)]
    named = {spec.permission for spec in fields if spec.permission}
    links = [spec.link for spec in fields if spec.link]
    named |= {link.view_permission for link in links if link.view_permission}
    named |= {relation.view_permission for relation in record.relations}

    assert named | {record.view_permission} <= _PERMISSIONS


@every_record_type
def test_INS_03_related_records_match_the_tables(record: RecordTypeSpec) -> None:
    assert len({relation.key for relation in record.relations}) == len(record.relations)
    for relation in record.relations:
        columns = Base.metadata.tables[relation.table].columns
        parents = {key.column.table.name for key in columns[relation.parent_column].foreign_keys}
        assert parents == {record.model.__tablename__}, relation.key
        needed = {"id", "created_at", *(relation.only or ())[:1]}
        assert needed | ({relation.order_by} - {None}) <= set(columns.keys())
        for spec in relation.fields:
            column = columns[spec.key]
            assert isinstance(column.type, _COLUMN_TYPES[spec.kind]), (relation.key, spec.key)
            targets = {key.column.table.name for key in column.foreign_keys}
            assert targets == ({spec.link.table} if spec.link else set()), (relation.key, spec.key)


def test_INS_05_related_lists_show_open_fields_only() -> None:
    with pytest.raises(ValueError, match="Open fields only"):
        RelationSpec(
            "contacts",
            "Contacts",
            "customer_contact",
            "customer_id",
            "partners:customer:view",
            (restricted("email", "Email", "partners:customer:view"),),
        )


@pytest.mark.parametrize("key", ["customer", "supplier"])
def test_INS_05_contact_details_are_restricted(key: str) -> None:
    fields = {spec.key for spec in RECORD_TYPES[key].fields_with(Sensitivity.RESTRICTED)}

    assert {"email", "phone", "address_line1", "address_line2"} <= fields


@every_record_type
def test_INS_05_login_names_are_restricted(record: RecordTypeSpec) -> None:
    fields = {spec.key for spec in record.fields_with(Sensitivity.RESTRICTED)}
    logins = {spec.key for spec in record.fields if spec.key.endswith(("_by", "_by_user_id"))}

    assert {"created_by", "updated_by"} <= logins <= fields


@every_record_type
def test_INS_05_street_addresses_are_restricted(record: RecordTypeSpec) -> None:
    street_lines = {spec.key for spec in record.fields if "address_line" in spec.key}

    assert street_lines <= {spec.key for spec in record.fields_with(Sensitivity.RESTRICTED)}


def test_INS_05_restricted_field_must_name_a_permission() -> None:
    with pytest.raises(ValueError, match="names a permission"):
        FieldSpec("email", "Email", sensitivity=Sensitivity.RESTRICTED)
    with pytest.raises(ValueError, match="names a permission"):
        FieldSpec("email", "Email", permission="partners:customer:view")


def test_INS_07_restricted_field_cannot_be_given_a_view_column() -> None:
    with pytest.raises(ValueError, match="only an Open field"):
        FieldSpec(
            "email",
            "Email",
            sensitivity=Sensitivity.RESTRICTED,
            permission="partners:customer:view",
            view_column="customer_email",
        )


def test_INS_05_only_id_fields_can_link() -> None:
    with pytest.raises(ValueError, match="only an ID field"):
        FieldSpec(
            "currency",
            "Currency",
            link=RecordLink("currency", "currency", view_permission="accounting:currency:view"),
        )


def test_INS_05_a_field_is_declared_once() -> None:
    customer = RECORD_TYPES["customer"]
    with pytest.raises(ValueError, match="declared more than once: email"):
        RecordTypeSpec(
            key="customer",
            label="Customer",
            view_name="reporting_customers",
            model=customer.model,
            api_schema=customer.api_schema,
            view_permission=customer.view_permission,
            fields=(
                restricted("email", "Email", "partners:customer:view"),
                FieldSpec("email", "Email"),
            ),
        )
