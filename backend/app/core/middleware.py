"""HTTP middleware for request correlation, access logging and security headers."""

from __future__ import annotations

import logging
import re
import time
from typing import Literal
from uuid import uuid4

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

from app.core.logging import reset_request_id, set_request_id

logger = logging.getLogger(__name__)

_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{8,64}$")


def security_header_values(environment: str) -> dict[str, str]:
    """Return the baseline security headers for ``environment``.

    The Content-Security-Policy is omitted in the ``local`` environment
    because the docs/OpenAPI UI served there relies on inline scripts.
    HSTS is intentionally not set: no TLS termination is configured here,
    so that decision belongs to the deployment layer.
    """

    headers: dict[str, str] = {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
    }
    if environment != "local":
        headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
    return headers


class RequestIdMiddleware(BaseHTTPMiddleware):
    """Accept or generate a request id, expose it and log the request."""

    def __init__(self, app: ASGIApp, header_name: str = "X-Request-ID") -> None:
        super().__init__(app)
        self.header_name = header_name

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        supplied = request.headers.get(self.header_name)
        request_id = (
            supplied
            if supplied is not None and _REQUEST_ID_PATTERN.fullmatch(supplied)
            else uuid4().hex
        )

        token = set_request_id(request_id)
        request.state.request_id = request_id
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            duration_ms = (time.perf_counter() - started) * 1000
            logger.exception(
                "http_request_failed method=%s path=%s status=%s duration_ms=%.2f request_id=%s",
                request.method,
                request.url.path,
                500,
                duration_ms,
                request_id,
            )
            raise
        else:
            duration_ms = (time.perf_counter() - started) * 1000
            logger.info(
                "http_request method=%s path=%s status=%s duration_ms=%.2f request_id=%s",
                request.method,
                request.url.path,
                response.status_code,
                duration_ms,
                request_id,
            )
            response.headers[self.header_name] = request_id
            return response
        finally:
            reset_request_id(token)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Stamp baseline security headers on every response."""

    def __init__(
        self,
        app: ASGIApp,
        environment: Literal["local", "test", "staging", "production"] = "production",
    ) -> None:
        super().__init__(app)
        self.headers: dict[str, str] = security_header_values(environment)

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        response = await call_next(request)
        for name, value in self.headers.items():
            if name not in response.headers:
                response.headers[name] = value
        return response
