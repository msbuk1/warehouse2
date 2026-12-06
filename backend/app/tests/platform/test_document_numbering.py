"""Document numbering: unique per type/day, consumed, never reused."""

from __future__ import annotations

import threading
from datetime import date

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.domains.platform.documents import (
    DocumentNumberError,
    DocumentNumberService,
    document_prefix,
    format_document_number,
    register_document_prefix,
)

register_document_prefix("TEST_DOC", "TST")


def test_X_09_document_number_is_unique_and_not_reused(db_session: Session) -> None:
    service = DocumentNumberService(db_session)
    document_date = date(2026, 12, 6)

    first = service.next_number("TEST_DOC", document_date)
    second = service.next_number("TEST_DOC", document_date)
    third = service.next_number("TEST_DOC", document_date)

    assert first == "TST-20261206-001"
    assert second == "TST-20261206-002"
    assert third == "TST-20261206-003"
    assert len({first, second, third}) == 3

    # A different day starts a new sequence, but the consumed numbers on the
    # original day are never released.
    other_day = service.next_number("TEST_DOC", date(2026, 12, 7))
    assert other_day == "TST-20261207-001"
    assert service.next_number("TEST_DOC", document_date) == "TST-20261206-004"

    assert format_document_number("TST", document_date, 7) == "TST-20261206-007"


def test_concurrent_number_sequence_is_unique(
    platform_engine: Engine, clean_platform_tables: None
) -> None:
    del clean_platform_tables
    thread_count = 8
    barrier = threading.Barrier(thread_count)
    numbers: list[str] = []
    errors: list[BaseException] = []
    lock = threading.Lock()

    def worker() -> None:
        try:
            with Session(platform_engine) as session:
                barrier.wait(timeout=10)
                number = DocumentNumberService(session).next_number("TEST_DOC", date(2026, 12, 6))
                session.commit()
            with lock:
                numbers.append(number)
        except BaseException as exc:  # pragma: no cover - surfaced below
            with lock:
                errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(thread_count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert not errors
    assert len(numbers) == thread_count
    assert len(set(numbers)) == thread_count
    suffixes = sorted(int(number.rsplit("-", 1)[1]) for number in numbers)
    assert suffixes == list(range(1, thread_count + 1))


def test_number_prefix_must_be_registered() -> None:
    with pytest.raises(DocumentNumberError):
        document_prefix("NOT_REGISTERED")
