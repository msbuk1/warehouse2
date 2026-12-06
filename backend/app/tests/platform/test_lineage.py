"""Lineage contract and derived document-chain read model (X-27)."""

from __future__ import annotations

from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.domains.platform.documents import (
    DocumentChainService,
    LineageError,
    LineageRelationship,
    SourceLineReference,
    ensure_link_is_immutable,
    rollup_parent_counter,
    validate_child_line_header,
    validate_generated_line,
)
from app.models.base import Base


def test_X_27_generated_line_references_source_line() -> None:
    reference = SourceLineReference(
        document_type="SALES_ORDER",
        document_id="SO-1",
        line_id="SO-1-1",
        relationship=LineageRelationship.FULFILS,
        quantity=Decimal("2"),
    )

    assert validate_generated_line(reference) is reference
    with pytest.raises(LineageError):
        validate_generated_line(None)
    with pytest.raises(LineageError):
        SourceLineReference(
            document_type="SALES_ORDER",
            document_id="SO-1",
            line_id=" ",
            relationship=LineageRelationship.FULFILS,
        )


def test_X_27_child_line_must_belong_to_source_header() -> None:
    validate_child_line_header(source_header_id="SO-1", source_line_header_id="SO-1")
    with pytest.raises(LineageError):
        validate_child_line_header(source_header_id="SO-1", source_line_header_id="SO-2")


def test_X_27_posted_link_is_immutable() -> None:
    ensure_link_is_immutable(posted=False)
    with pytest.raises(LineageError):
        ensure_link_is_immutable(posted=True)


def test_X_27_parent_counter_matches_child_lines() -> None:
    counter = rollup_parent_counter(
        [Decimal("1.5"), Decimal("2.25"), Decimal("0.25")], uom_code="KG"
    )
    assert counter == Decimal("4.000")

    with pytest.raises(LineageError):
        rollup_parent_counter([Decimal("-1")], uom_code="KG")


def test_X_27_rollup_requires_an_explicit_uom_code() -> None:
    with pytest.raises(TypeError):
        rollup_parent_counter([Decimal("1")])  # type: ignore[call-arg]


def test_X_27_document_chain_traverses_upstream_and_downstream(
    chain_session: Session,
) -> None:
    links = [
        ("SALES_ORDER", "SO-1", "1", "DELIVERY", "D-1", "1", "FULFILS", "2"),
        ("DELIVERY", "D-1", "1", "SALES_INVOICE", "INV-1", "1", "BILLS", "2"),
        ("SALES_INVOICE", "INV-1", "1", "CREDIT_NOTE", "CN-1", "1", "CORRECTS", "1"),
        ("PURCHASE_ORDER", "PO-1", "1", "GOODS_RECEIPT", "GRN-1", "1", "RECEIVES", "5"),
        ("GOODS_RECEIPT", "GRN-1", "1", "PURCHASE_INVOICE", "PINV-1", "1", "BILLS", "5"),
        ("PURCHASE_INVOICE", "PINV-1", "1", "DEBIT_NOTE", "DN-1", "1", "CORRECTS", "1"),
    ]
    for link in links:
        chain_session.execute(
            text(
                """
                INSERT INTO platform_test_chain_link (
                    upstream_document_type, upstream_document_id, upstream_line_id,
                    downstream_document_type, downstream_document_id, downstream_line_id,
                    relationship, quantity
                ) VALUES (
                    :upstream_type, :upstream_id, :upstream_line,
                    :downstream_type, :downstream_id, :downstream_line,
                    :relationship, :quantity
                )
                """
            ),
            {
                "upstream_type": link[0],
                "upstream_id": link[1],
                "upstream_line": link[2],
                "downstream_type": link[3],
                "downstream_id": link[4],
                "downstream_line": link[5],
                "relationship": link[6],
                "quantity": link[7],
            },
        )

    service = DocumentChainService(chain_session, view_name="platform_test_document_chain")

    sales_downstream = service.traverse("SALES_ORDER", "SO-1", direction="downstream")
    assert {
        (link.downstream_document_type, link.downstream_document_id) for link in sales_downstream
    } == {
        ("DELIVERY", "D-1"),
        ("SALES_INVOICE", "INV-1"),
        ("CREDIT_NOTE", "CN-1"),
    }

    sales_upstream = service.traverse("CREDIT_NOTE", "CN-1", direction="upstream")
    assert {
        (link.upstream_document_type, link.upstream_document_id) for link in sales_upstream
    } == {
        ("SALES_ORDER", "SO-1"),
        ("DELIVERY", "D-1"),
        ("SALES_INVOICE", "INV-1"),
    }

    purchase_downstream = service.traverse("PURCHASE_ORDER", "PO-1", direction="downstream")
    assert {
        (link.downstream_document_type, link.downstream_document_id) for link in purchase_downstream
    } == {
        ("GOODS_RECEIPT", "GRN-1"),
        ("PURCHASE_INVOICE", "PINV-1"),
        ("DEBIT_NOTE", "DN-1"),
    }

    both = service.traverse("SALES_INVOICE", "INV-1", direction="both")
    assert {(link.upstream_document_type, link.upstream_document_id) for link in both} == {
        ("SALES_ORDER", "SO-1"),
        ("DELIVERY", "D-1"),
        ("SALES_INVOICE", "INV-1"),
    }
    assert {(link.downstream_document_type, link.downstream_document_id) for link in both} == {
        ("DELIVERY", "D-1"),
        ("SALES_INVOICE", "INV-1"),
        ("CREDIT_NOTE", "CN-1"),
    }

    related = service.related_documents("SALES_ORDER", "SO-1", direction="downstream")
    assert {
        (document.document_type, document.document_id, document.direction) for document in related
    } == {
        ("DELIVERY", "D-1", "downstream"),
        ("SALES_INVOICE", "INV-1", "downstream"),
        ("CREDIT_NOTE", "CN-1", "downstream"),
    }


def test_X_27_chain_view_is_derived_not_written(db_session: Session) -> None:
    assert "document_chain" not in Base.metadata.tables

    row_count = db_session.execute(text("SELECT count(*) FROM document_chain")).scalar_one()
    assert row_count == 0

    with pytest.raises(SQLAlchemyError):
        db_session.execute(
            text(
                """
                INSERT INTO document_chain (
                    upstream_document_type, upstream_document_id, upstream_line_id,
                    downstream_document_type, downstream_document_id, downstream_line_id,
                    relationship, quantity
                ) VALUES ('A', '1', '1', 'B', '2', '2', 'FULFILS', 1)
                """
            )
        )
    db_session.rollback()
