"""Related-documents endpoint contract backed by the document chain view (X-27)."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.deps import PermissionScope, current_actor, request_id, require_permission
from app.core.db import get_db
from app.core.errors import ErrorResponse
from app.domains.platform.documents import DocumentChainService

router = APIRouter(tags=["documents"])

ChainDirection = Literal["upstream", "downstream", "both"]


class RelatedDocumentLink(BaseModel):
    """One document reached through the derived chain."""

    document_type: str
    document_id: str
    direction: Literal["upstream", "downstream"]
    line_id: str
    relationship: str
    quantity: Decimal


class RelatedDocumentsResponse(BaseModel):
    """Related-documents rail payload for one document."""

    document_type: str
    document_id: str
    direction: ChainDirection
    links: list[RelatedDocumentLink]


@router.get(
    "/documents/{document_type}/{document_id}/related",
    response_model=RelatedDocumentsResponse,
    summary="Get related documents from the document chain",
    responses={422: {"model": ErrorResponse, "description": "Invalid chain query."}},
)
def related_documents(
    document_type: Annotated[str, Path(min_length=1, max_length=40)],
    document_id: Annotated[str, Path(min_length=1, max_length=64)],
    session: Annotated[Session, Depends(get_db)],
    _actor: Annotated[str, Depends(current_actor)],
    _request_id: Annotated[str | None, Depends(request_id)],
    _permission: Annotated[PermissionScope, Depends(require_permission("documents:view"))],
    direction: Annotated[ChainDirection, Query()] = "both",
    depth: Annotated[int, Query(ge=1, le=32)] = 8,
) -> RelatedDocumentsResponse:
    """Return upstream and downstream documents from the derived chain view.

    The view is empty until document slices add their branches in their own
    migrations; features 10, 11, 12, 16, 17 and 19 populate it.
    """

    service = DocumentChainService(session)
    related = service.related_documents(
        document_type, document_id, direction=direction, max_depth=depth
    )
    return RelatedDocumentsResponse(
        document_type=document_type,
        document_id=document_id,
        direction=direction,
        links=[
            RelatedDocumentLink(
                document_type=link.document_type,
                document_id=link.document_id,
                direction=link.direction,
                line_id=link.line_id,
                relationship=link.relationship,
                quantity=link.quantity,
            )
            for link in related
        ],
    )
