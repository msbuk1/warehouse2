"""Declarative base and timestamp mixin tests."""

from __future__ import annotations

from sqlalchemy import MetaData
from sqlalchemy.orm import MappedColumn

from app.models.base import Base, TimestampMixin


def test_naming_convention_covers_constraint_kinds() -> None:
    convention = Base.metadata.naming_convention

    assert convention["pk"] == "pk_%(table_name)s"
    assert convention["fk"] == "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s"
    assert convention["uq"] == "uq_%(table_name)s_%(column_0_name)s"
    assert convention["ck"] == "ck_%(table_name)s_%(constraint_name)s"
    assert convention["ix"] == "ix_%(column_0_label)s"


def test_metadata_exists_and_has_no_domain_tables() -> None:
    assert isinstance(Base.metadata, MetaData)
    assert len(Base.metadata.tables) == 0


def test_timestamp_mixin_defines_timestamp_columns() -> None:
    attributes = vars(TimestampMixin)

    assert isinstance(attributes["created_at"], MappedColumn)
    assert isinstance(attributes["updated_at"], MappedColumn)
