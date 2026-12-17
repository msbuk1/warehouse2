"""Shared schemas and per-document runner for bulk sales-chain actions (X-36).

Every selected document runs in its own savepoint through the owning named
command: validation, audit and failure isolation are per document, a failed
row never rolls back or blocks another, and the response preserves the input
ID order with counts matching the result rows.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from app.core.errors import AppError

BULK_MAX_DOCUMENTS = 100
BulkOutcome = Literal["SUCCEEDED", "FAILED", "SKIPPED"]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _ensure_unique(value: list[uuid.UUID]) -> list[uuid.UUID]:
    if len(set(value)) != len(value):
        raise ValueError("Duplicate IDs are not allowed.")
    return value


class SalesOrderBulkRequest(_StrictModel):
    """Selected sales orders for one bulk action (1..100 unique IDs)."""

    sales_order_ids: list[uuid.UUID] = Field(min_length=1, max_length=BULK_MAX_DOCUMENTS)

    @field_validator("sales_order_ids")
    @classmethod
    def _check_unique(cls, value: list[uuid.UUID]) -> list[uuid.UUID]:
        return _ensure_unique(value)


class ShipmentBulkRequest(_StrictModel):
    """Selected shipments for one bulk action (1..100 unique IDs)."""

    shipment_ids: list[uuid.UUID] = Field(min_length=1, max_length=BULK_MAX_DOCUMENTS)

    @field_validator("shipment_ids")
    @classmethod
    def _check_unique(cls, value: list[uuid.UUID]) -> list[uuid.UUID]:
        return _ensure_unique(value)


class ShipmentBulkDispatchRequest(ShipmentBulkRequest):
    """Shared optional dispatch details applied to every selected shipment."""

    dispatch_date: date | None = None
    carrier: str | None = Field(default=None, max_length=100)
    tracking_number: str | None = Field(default=None, max_length=100)


class ShipmentBulkInvoiceRequest(ShipmentBulkRequest):
    """Shared optional document date for every created invoice."""

    document_date: date | None = None


class BulkDocumentResult(_StrictModel):
    """Outcome of one selected document."""

    id: uuid.UUID
    document_number: str | None = None
    outcome: BulkOutcome
    message: str | None = None
    created_document_numbers: list[str] = Field(default_factory=list)


class BulkActionResponse(_StrictModel):
    """Per-document results in input order plus matching outcome counts."""

    results: list[BulkDocumentResult]
    succeeded: int
    failed: int
    skipped: int


@dataclass(frozen=True)
class BulkRowOutcome:
    """Successful/skipped row detail returned by a bulk action callback."""

    outcome: BulkOutcome = "SUCCEEDED"
    message: str | None = None
    created_document_numbers: tuple[str, ...] = field(default_factory=tuple)


def bulk_action_response(results: list[BulkDocumentResult]) -> BulkActionResponse:
    """Build the response with counts derived from the result rows."""

    return BulkActionResponse(
        results=results,
        succeeded=sum(1 for row in results if row.outcome == "SUCCEEDED"),
        failed=sum(1 for row in results if row.outcome == "FAILED"),
        skipped=sum(1 for row in results if row.outcome == "SKIPPED"),
    )


def run_bulk_action(
    session: Session,
    ids: Sequence[uuid.UUID],
    *,
    lookup_document_number: Callable[[uuid.UUID], str | None],
    action: Callable[[uuid.UUID], BulkRowOutcome],
) -> BulkActionResponse:
    """Run one named command per ID in its own savepoint (X-36).

    Domain/HTTP errors fail only the current row: that savepoint is rolled
    back and the error message is recorded, while later rows continue with
    fresh ORM state. Unknown documents fail the row with a null document
    number rather than failing the whole request.
    """

    results: list[BulkDocumentResult] = []
    for document_id in ids:
        document_number: str | None = None
        row: BulkRowOutcome | None = None
        try:
            with session.begin_nested():
                document_number = lookup_document_number(document_id)
                row = action(document_id)
        except AppError as exc:
            session.expire_all()
            results.append(
                BulkDocumentResult(
                    id=document_id,
                    document_number=document_number,
                    outcome="FAILED",
                    message=exc.message,
                    created_document_numbers=[],
                )
            )
            continue
        assert row is not None
        results.append(
            BulkDocumentResult(
                id=document_id,
                document_number=document_number,
                outcome=row.outcome,
                message=row.message,
                created_document_numbers=list(row.created_document_numbers),
            )
        )
    return bulk_action_response(results)
