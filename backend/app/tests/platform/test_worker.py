"""Queued import jobs (202 + Location) and the worker (X-23, X-29)."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportDefinitionRegistry,
    ImportRow,
)
from app.domains.platform.imports.errors import ImportCommandError
from app.domains.platform.models import ImportBatch, Job, OutboxMessage
from app.domains.platform.outbox import OutboxService
from app.worker import process_once


def _register_definition(
    registry: ImportDefinitionRegistry,
    calls: list[str],
    *,
    fail_on: str | None = None,
) -> None:
    def handler(row: ImportRow, context: ImportContext) -> None:
        code = row.values["code"]
        calls.append(code)
        context.session.add(Job(job_type=f"import:{code}"))
        if code == fail_on:
            raise ImportCommandError("Row rejected by the entity command.", column="code")

    registry.register(
        ImportDefinition(
            key="test_entity",
            label="Test entity",
            columns=(ImportColumn("code"),),
            handler=handler,
        )
    )


def _queue_import(
    app: FastAPI,
    client: TestClient,
    *,
    key: str,
    content: bytes = b"code\nA\nB\n",
    dry_run: bool = False,
) -> dict[str, Any]:
    app.state.settings.import_sync_row_limit = 1
    suffix = "&dry_run=true" if dry_run else ""
    response = client.post(
        f"/api/v1/imports?definition=test_entity&file_name=large.csv{suffix}",
        content=content,
        headers={"Idempotency-Key": key},
    )
    assert response.status_code == 202, response.text
    body: dict[str, Any] = response.json()
    assert response.headers["Location"] == f"/api/v1/jobs/{body['id']}"
    return body


def _job(session: Session, job_id: str) -> Job:
    job = session.get(Job, uuid.UUID(job_id))
    assert job is not None
    return job


def _batch_for(session: Session, job_id: uuid.UUID) -> ImportBatch:
    batch = session.execute(select(ImportBatch).where(ImportBatch.job_id == job_id)).scalar_one()
    return batch


def _factory(platform_engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=platform_engine, expire_on_commit=False)


def test_X_23_over_limit_import_returns_202_with_a_queued_job(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)

    body = _queue_import(app, db_client, key="queue-key")

    assert body["job_type"] == "import.batch"
    assert body["status"] == "QUEUED"
    assert calls == []
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "QUEUED"
        assert batch.status == "QUEUED"
        assert batch.content == b"code\nA\nB\n"


def test_worker_processes_a_queued_import_to_completion(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="worker-key")
    factory = _factory(platform_engine)
    published: list[OutboxMessage] = []

    run = process_once(
        session_factory=factory,
        publish=published.append,
        settings=app.state.settings,
        registry=import_registry,
    )

    assert run.jobs_processed == 1
    assert calls == ["A", "B"]
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "SUCCEEDED"
        assert job.progress == 100
        assert job.result is not None
        assert job.result["import_batch_id"] == str(batch.id)
        assert batch.status == "COMMITTED"
        assert batch.content is None

    # The import wrote its outbox row in the same transaction; the next pass
    # dispatches it through the configured batch size.
    second = process_once(
        session_factory=factory,
        publish=published.append,
        settings=app.state.settings,
        registry=import_registry,
    )
    assert second.jobs_processed == 0
    assert second.outbox_dispatched == 1
    assert [message.event_type for message in published] == ["import.batch.committed"]


def test_worker_records_a_failed_import_job(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls, fail_on="B")
    body = _queue_import(app, db_client, key="failed-key")
    factory = _factory(platform_engine)

    run = process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    assert run.jobs_processed == 1
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "FAILED"
        assert job.error is not None and "1 error" in job.error
        assert batch.status == "FAILED"
        assert batch.error_count == 1


def test_worker_runs_a_queued_dry_run_without_writing(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="dry-worker-key", dry_run=True)
    factory = _factory(platform_engine)

    run = process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    assert run.jobs_processed == 1
    assert calls == ["A", "B"]
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "SUCCEEDED"
        assert batch.status == "VALIDATED"
        assert batch.dry_run is True
        assert batch.content is None
        handler_writes = session.execute(
            select(func.count()).select_from(Job).where(Job.job_type == "import:A")
        ).scalar_one()
        assert handler_writes == 0


def test_worker_uses_the_configured_outbox_batch_size(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
) -> None:
    with Session(platform_engine) as session:
        outbox = OutboxService(session)
        outbox.add(
            event_type="sales_order.confirmed",
            aggregate_type="SALES_ORDER",
            aggregate_id="1",
        )
        outbox.add(
            event_type="sales_order.confirmed",
            aggregate_type="SALES_ORDER",
            aggregate_id="2",
        )
        session.commit()

    app.state.settings.outbox_batch_size = 1
    factory = _factory(platform_engine)
    published: list[OutboxMessage] = []

    first = process_once(
        session_factory=factory,
        publish=published.append,
        settings=app.state.settings,
    )
    second = process_once(
        session_factory=factory,
        publish=published.append,
        settings=app.state.settings,
    )

    assert first.outbox_dispatched == 1
    assert second.outbox_dispatched == 1
    assert len(published) == 2
