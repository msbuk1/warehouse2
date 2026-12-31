"""Label and language API routes (feature 38, stage 2)."""

from __future__ import annotations

import hashlib
import json
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.api.deps import (
    ActorContext,
    IdempotencyContext,
    Page,
    PageMeta,
    PaginationParams,
    PermissionScope,
    etag_headers,
    pagination,
    request_id,
    require_authenticated,
    require_idempotency,
    require_if_match,
    require_permission,
)
from app.core.db import get_db
from app.core.errors import ConflictError
from app.domains.labels.catalogue import built_in_screens, label_areas, label_kinds
from app.domains.labels.models import MAX_KEY_LENGTH
from app.domains.labels.schemas import (
    LabelAreaOut,
    LabelFiltersOut,
    LabelOut,
    LabelScreenOut,
    LabelState,
    LabelTextRequest,
    LabelTextsOut,
    LanguageCreateRequest,
    LanguageOut,
    LanguageUpdateRequest,
    TranslationImportOut,
    TranslationScope,
)
from app.domains.labels.service import LabelService, LanguageService
from app.domains.labels.translations import TranslationService
from app.domains.labels.xliff import MEDIA_TYPE
from app.domains.platform.documents import normalise_etag_tag

router = APIRouter(prefix="/labels", tags=["labels"])

_MANAGE = "labels:manage"

LanguageCode = Annotated[str, Path(max_length=12)]
LabelKey = Annotated[str, Path(max_length=MAX_KEY_LENGTH)]


def _expected_version(request: Request) -> int | None:
    """The version in ``If-Match``, or None when the label has no company text."""

    header = request.headers.get("If-Match")
    if header is None:
        return None
    try:
        return int(normalise_etag_tag(header))
    except ValueError as exc:
        raise ConflictError("If-Match must hold the label's version.") from exc


@router.get(
    "/text/{language}",
    response_model=LabelTextsOut,
    summary="Get on-screen text for a language",
    responses={304: {"description": "The browser's copy is up to date."}},
)
def get_label_texts(
    language: LanguageCode,
    request: Request,
    response: Response,
    session: Annotated[Session, Depends(get_db)],
) -> LabelTextsOut | Response:
    """Public, because the sign-in page needs it. It holds on-screen text only."""

    resolved, texts = LabelService(session).texts_for(language)
    digest = hashlib.sha256(json.dumps([resolved, texts]).encode()).hexdigest()[:32]
    headers = {"ETag": f'"{digest}"', "Cache-Control": "no-cache"}
    if normalise_etag_tag(request.headers.get("If-None-Match", "")) == digest:
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return LabelTextsOut(language=resolved, texts=texts)


@router.get("/languages", response_model=list[LanguageOut], summary="List languages")
def list_languages(
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission("identity:self"))],
) -> list[LanguageOut]:
    return [LanguageOut.model_validate(row) for row in LanguageService(session).all()]


@router.post(
    "/languages",
    response_model=LanguageOut,
    status_code=201,
    summary="Add a language",
    responses={409: {"description": "The language has already been added."}},
)
def create_language(
    payload: LanguageCreateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> LanguageOut:
    language = LanguageService(session).create(
        actor=actor.login, code=payload.code, name=payload.name, request_id=request_id(request)
    )
    result = LanguageOut.model_validate(language)
    headers = etag_headers(language.version)
    idempotency.complete(status_code=201, body=result.model_dump(mode="json"), headers=headers)
    session.commit()
    response.headers.update(headers)
    return result


@router.patch(
    "/languages/{language}",
    response_model=LanguageOut,
    summary="Rename a language or switch it on or off",
    responses={404: {"description": "Language not found."}},
)
def update_language(
    language: LanguageCode,
    payload: LanguageUpdateRequest,
    response: Response,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> LanguageOut:
    service = LanguageService(session)
    require_if_match(request, service.get(language).version)
    row = service.update(
        actor=actor.login,
        code=language,
        name=payload.name,
        is_active=payload.is_active,
        request_id=request_id(request),
    )
    session.commit()
    response.headers.update(etag_headers(row.version))
    return LanguageOut.model_validate(row)


_XLIFF_BODY = {
    "requestBody": {
        "required": True,
        "description": "An XLIFF 1.2 file.",
        "content": {MEDIA_TYPE: {"schema": {"type": "string", "format": "binary"}}},
    }
}


@router.get(
    "/translations/{language}",
    summary="Download a translation file (XLIFF 1.2)",
    response_class=Response,
    responses={200: {"content": {MEDIA_TYPE: {}}}, 404: {"description": "Language not found."}},
)
def export_translations(
    language: LanguageCode,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    scope: Annotated[TranslationScope, Query()] = "missing",
) -> Response:
    """``missing`` holds labels with no translation or whose English has changed since."""

    return Response(
        content=TranslationService(session).export(language=language, scope=scope),
        media_type=MEDIA_TYPE,
        headers={"Content-Disposition": f'attachment; filename="warehouse2-labels-{language}.xlf"'},
    )


@router.post(
    "/translations/{language}/check",
    response_model=TranslationImportOut,
    summary="Check a translation file without saving it",
    openapi_extra=_XLIFF_BODY,
    responses={422: {"description": "The file cannot be read or is for another language."}},
)
async def check_translations(
    language: LanguageCode,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> TranslationImportOut:
    content = await request.body()
    return await run_in_threadpool(
        TranslationService(session).check, language=language, content=content
    )


@router.post(
    "/translations/{language}",
    response_model=TranslationImportOut,
    summary="Save the translations in a file",
    openapi_extra=_XLIFF_BODY,
    responses={422: {"description": "The file cannot be read or is for another language."}},
)
async def import_translations(
    language: LanguageCode,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    idempotency: Annotated[IdempotencyContext, Depends(require_idempotency)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    replace_existing: Annotated[bool, Query()] = False,
) -> TranslationImportOut:
    """Every entry is checked again here, so nothing relies on an earlier check."""

    content = await request.body()

    def save() -> TranslationImportOut:
        result = TranslationService(session).save(
            actor=actor.login,
            language=language,
            content=content,
            replace_existing=replace_existing,
            request_id=request_id(request),
        )
        idempotency.complete(status_code=200, body=result.model_dump(mode="json"))
        session.commit()
        return result

    return await run_in_threadpool(save)


@router.get("/filters", response_model=LabelFiltersOut, summary="List label filters")
def list_label_filters(
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> LabelFiltersOut:
    return LabelFiltersOut(
        screens=[LabelScreenOut.model_validate(item) for item in built_in_screens().values()],
        areas=[LabelAreaOut(code=code, name=name) for code, name in label_areas().items()],
        kinds=list(label_kinds()),
    )


@router.get(
    "",
    response_model=Page[LabelOut],
    summary="List labels in one language",
    responses={404: {"description": "Language or screen not found."}},
)
def list_labels(
    session: Annotated[Session, Depends(get_db)],
    paging: Annotated[PaginationParams, Depends(pagination)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
    language: Annotated[str, Query(max_length=12)] = "en",
    search: Annotated[str | None, Query(max_length=200)] = None,
    area: Annotated[str | None, Query(max_length=50)] = None,
    screen: Annotated[str | None, Query(max_length=200)] = None,
    kind: Annotated[str | None, Query(max_length=50)] = None,
    state: Annotated[LabelState, Query()] = "all",
) -> Page[LabelOut]:
    labels, total = LabelService(session).find(
        language=language,
        offset=paging.offset,
        limit=paging.limit,
        search=search,
        area=area,
        screen=screen,
        kind=kind,
        state=state,
    )
    return Page[LabelOut](
        data=labels,
        pagination=PageMeta(page=paging.page, page_size=paging.page_size, total=total),
    )


@router.put(
    "/{key}/texts/{language}",
    response_model=LabelOut,
    summary="Set the company's text for a label",
    responses={
        404: {"description": "Label or language not found."},
        409: {"description": "Someone else has changed the label."},
        422: {"description": "The text is blank, too long or missing a placeholder."},
    },
)
def set_label_text(
    key: LabelKey,
    language: LanguageCode,
    payload: LabelTextRequest,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> LabelOut:
    result = LabelService(session).set_text(
        actor=actor.login,
        key=key,
        language=language,
        text=payload.text,
        expected_version=_expected_version(request),
        request_id=request_id(request),
    )
    session.commit()
    return result


@router.delete(
    "/{key}/texts/{language}",
    response_model=LabelOut,
    summary="Reset a label to its default text",
    responses={409: {"description": "Someone else has changed the label."}},
)
def reset_label_text(
    key: LabelKey,
    language: LanguageCode,
    request: Request,
    session: Annotated[Session, Depends(get_db)],
    actor: Annotated[ActorContext, Depends(require_authenticated)],
    _permission: Annotated[PermissionScope, Depends(require_permission(_MANAGE))],
) -> LabelOut:
    """Remove the company's text for this language only (UI-05)."""

    result = LabelService(session).reset_text(
        actor=actor.login,
        key=key,
        language=language,
        expected_version=_expected_version(request),
        request_id=request_id(request),
    )
    session.commit()
    return result
