"""Shared document model: mixin columns and composable table constraints (X-06)."""

from __future__ import annotations

from typing import cast

from sqlalchemy import BigInteger, CheckConstraint, MetaData, String, Table, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.domains.platform.models import DocumentMixin, document_table_args
from app.models.base import NAMING_CONVENTION


class SourceBase(DeclarativeBase):
    """A private metadata so the test model does not pollute ``Base``."""

    metadata = MetaData(naming_convention=NAMING_CONVENTION)


class ConcreteDocument(DocumentMixin, SourceBase):
    """A stand-in concrete document that adds its own table arguments."""

    __tablename__ = "concrete_document"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)

    __table_args__ = document_table_args(
        CheckConstraint("status IN (20, 30, 90)", name="status_allowed"),
        table_name="concrete_document",
    )


def test_X_06_document_mixin_carries_currency() -> None:
    column = ConcreteDocument.__table__.c.currency_code

    assert column.nullable is False
    assert isinstance(column.type, String)
    assert column.type.length == 3
    assert column.default is not None and column.default.arg == "GBP"
    assert column.server_default is not None


def test_document_mixin_keeps_constraints_when_composing_extra() -> None:
    table = cast(Table, ConcreteDocument.__table__)
    constraint_names = {constraint.name for constraint in table.constraints}

    assert "uq_concrete_document_document_type_document_number" in constraint_names
    assert "ck_concrete_document_status_positive" in constraint_names
    assert "ck_concrete_document_version_positive" in constraint_names
    assert "ck_concrete_document_currency_code_format" in constraint_names
    assert "ck_concrete_document_status_allowed" in constraint_names

    unique = [
        constraint
        for constraint in table.constraints
        if isinstance(constraint, UniqueConstraint)
        and constraint.name == "uq_concrete_document_document_type_document_number"
    ]
    assert unique
    assert [column.name for column in unique[0].columns] == [
        "document_type",
        "document_number",
    ]
