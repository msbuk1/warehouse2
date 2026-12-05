"""Logging setup and request-scoped logging context."""

from __future__ import annotations

import logging
from contextvars import ContextVar, Token

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

_LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s [%(request_id)s] %(message)s"
_DATE_FORMAT = "%Y-%m-%dT%H:%M:%S%z"


def get_request_id() -> str | None:
    """Return the request id bound to the current context, if any."""

    return request_id_var.get()


def set_request_id(request_id: str) -> Token[str | None]:
    """Bind a request id to the current context and return its token."""

    return request_id_var.set(request_id)


def reset_request_id(token: Token[str | None]) -> None:
    """Restore the previous request id context."""

    request_id_var.reset(token)


class RequestIdFilter(logging.Filter):
    """Add ``request_id`` to every log record, defaulting to ``-``."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.__dict__["request_id"] = get_request_id() or "-"
        return True


def configure_logging(level: str) -> None:
    """Configure root logging once, safely callable multiple times."""

    level_name = level.strip().upper()
    resolved_level = logging.getLevelNamesMapping().get(level_name)
    if resolved_level is None:
        raise ValueError(f"Unknown log level: {level!r}")

    root = logging.getLogger()
    root.setLevel(resolved_level)

    if not root.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter(_LOG_FORMAT, datefmt=_DATE_FORMAT))
        root.addHandler(handler)

    for existing_handler in root.handlers:
        if not any(
            isinstance(existing_filter, RequestIdFilter)
            for existing_filter in existing_handler.filters
        ):
            existing_handler.addFilter(RequestIdFilter())
