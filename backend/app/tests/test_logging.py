"""Logging configuration and request context tests."""

from __future__ import annotations

import logging

import pytest

from app.core.logging import (
    RequestIdFilter,
    configure_logging,
    get_request_id,
    reset_request_id,
    set_request_id,
)


def _record() -> logging.LogRecord:
    return logging.LogRecord(
        name="app.tests",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="hello",
        args=(),
        exc_info=None,
    )


def test_configure_logging_rejects_unknown_level() -> None:
    with pytest.raises(ValueError, match="Unknown log level"):
        configure_logging("NOPE")


def test_request_id_filter_defaults_to_dash() -> None:
    record = _record()

    assert RequestIdFilter().filter(record) is True
    assert record.__dict__["request_id"] == "-"


def test_request_id_filter_reads_request_context() -> None:
    token = set_request_id("abc12345")
    try:
        record = _record()
        assert RequestIdFilter().filter(record) is True
        assert record.__dict__["request_id"] == "abc12345"
    finally:
        reset_request_id(token)

    assert get_request_id() is None


def test_set_and_reset_request_id_round_trip() -> None:
    assert get_request_id() is None

    token = set_request_id("req-12345678")
    assert get_request_id() == "req-12345678"

    reset_request_id(token)
    assert get_request_id() is None
