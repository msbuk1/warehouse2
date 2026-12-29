"""Company settings API routes (UI-08)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    PermissionScope,
    etag_headers,
    request_id,
    require_authenticated,
    require_idempotency,
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.domains.platform.company_settings.schemas import (
    CompanySettingsOut,
    CompanySettingsUpdateRequest,
)
from app.domains.platform.company_settings.service import CompanySettingsService

router = APIRouter(prefix="/company-settings", tags=["company settings"])


@router.get("", response_model=CompanySettingsOut, summary="Get company settings")
def get_company_settings(
    response: Response,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> CompanySettingsOut:
    """Every signed-in user reads this, because the help icon is on every screen."""

    row = CompanySettingsService(session).get()
    response.headers.update(etag_headers(row.version))
    return CompanySettingsOut.model_validate(row)


@router.patch(
    "",
    response_model=CompanySettingsOut,
    summary="Update company settings",
    responses={
        409: {"description": "The settings have changed since they were loaded."},
        422: {"description": "The help address is not a full https address."},
    },
)
def update_company_settings(
    payload: CompanySettingsUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[
        PermissionScope, Depends(require_permission("accounting:settings:edit"))
    ],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
) -> CompanySettingsOut:
    service = CompanySettingsService(session)
    require_if_match(request, service.get().version)
    row = service.update(
        actor=actor.login, help_url=payload.help_url, request_id=request_id(request)
    )
    result = CompanySettingsOut.model_validate(row)
    headers = etag_headers(row.version)
    idempotency.complete(status_code=200, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result
