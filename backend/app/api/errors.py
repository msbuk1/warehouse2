"""Exception handlers that render the standard API error envelope."""

from __future__ import annotations

import logging
from http import HTTPStatus
from typing import cast

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import JSONResponse

from app.core.config import Settings
from app.core.errors import AppError, ErrorBody, ErrorResponse
from app.core.middleware import security_header_values
from app.domains.platform.idempotency import IdempotencyReplay

logger = logging.getLogger(__name__)

_STATUS_CODE_NAMES: dict[int, str] = {
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    422: "unprocessable",
    503: "service_unavailable",
}


def _get_request_id(request: Request) -> str | None:
    value = getattr(request.state, "request_id", None)
    return value if isinstance(value, str) else None


def _request_id_header(request: Request) -> str:
    settings = getattr(request.app.state, "settings", None)
    return settings.request_id_header if isinstance(settings, Settings) else "X-Request-ID"


def _security_environment(request: Request) -> str:
    settings = getattr(request.app.state, "settings", None)
    return settings.environment if isinstance(settings, Settings) else "production"


def _render(
    request: Request,
    *,
    status_code: int,
    code: str,
    message: str,
    details: dict[str, object] | None = None,
) -> JSONResponse:
    body = ErrorResponse(
        error=ErrorBody(
            code=code,
            message=message,
            details=details,
            request_id=_get_request_id(request),
        )
    )
    response = JSONResponse(status_code=status_code, content=body.model_dump(mode="json"))
    # Stamp security headers here too: the unhandled-exception response is
    # rendered by Starlette outside user middleware, so the middleware
    # never sees it. Set-if-absent mirrors SecurityHeadersMiddleware.
    for name, value in security_header_values(_security_environment(request)).items():
        if name not in response.headers:
            response.headers[name] = value
    request_id = _get_request_id(request)
    if request_id is not None:
        response.headers[_request_id_header(request)] = request_id
    return response


def _handle_app_error(request: Request, exc: Exception) -> JSONResponse:
    error = cast(AppError, exc)
    return _render(
        request,
        status_code=error.status_code,
        code=error.code,
        message=error.message,
        details=error.details,
    )


def _status_message(status_code: int) -> str:
    try:
        return HTTPStatus(status_code).phrase
    except ValueError:
        return "HTTP error"


def _handle_http_exception(request: Request, exc: Exception) -> JSONResponse:
    error = cast(StarletteHTTPException, exc)
    message = error.detail if isinstance(error.detail, str) else _status_message(error.status_code)
    return _render(
        request,
        status_code=error.status_code,
        code=_STATUS_CODE_NAMES.get(error.status_code, "http_error"),
        message=message,
    )


def _handle_validation_error(request: Request, exc: Exception) -> JSONResponse:
    error = cast(RequestValidationError, exc)
    return _render(
        request,
        status_code=422,
        code="validation_error",
        message="Request validation failed.",
        details={"errors": jsonable_encoder(error.errors())},
    )


def _handle_idempotent_replay(request: Request, exc: Exception) -> JSONResponse:
    replay = cast(IdempotencyReplay, exc)
    response = JSONResponse(status_code=replay.status_code, content=replay.body)
    if replay.headers:
        response.headers.update(replay.headers)
    request_id = _get_request_id(request)
    if request_id is not None:
        response.headers[_request_id_header(request)] = request_id
    return response


def _handle_unhandled_exception(request: Request, exc: Exception) -> JSONResponse:
    logger.exception(
        "unhandled_exception method=%s path=%s",
        request.method,
        request.url.path,
        exc_info=(type(exc), exc, exc.__traceback__),
    )
    return _render(
        request,
        status_code=500,
        code="internal_error",
        message="An unexpected error occurred.",
    )


def register_exception_handlers(app: FastAPI) -> None:
    """Attach the API error envelope handlers to ``app``."""

    app.add_exception_handler(AppError, _handle_app_error)
    app.add_exception_handler(IdempotencyReplay, _handle_idempotent_replay)
    app.add_exception_handler(StarletteHTTPException, _handle_http_exception)
    app.add_exception_handler(RequestValidationError, _handle_validation_error)
    app.add_exception_handler(Exception, _handle_unhandled_exception)
