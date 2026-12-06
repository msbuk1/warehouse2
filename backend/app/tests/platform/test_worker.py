"""Queued import jobs (202 + Location) and the worker (X-23, X-29)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta, tzinfo
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app import worker as worker_module
from app.domains.platform.imports.batch_service import ImportBatchService
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
)
from app.domains.platform.imports.errors import ImportCommandError
from app.domains.platform.models import AuditEvent, ImportBatch, Job, OutboxMessage
from app.domains.platform.outbox import OutboxService
from app.worker import (
    JobClaim,
    _claim_import_job,
    _process_import_job,
    _record_job_failure,
    process_once,
)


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
        assert job.result is not None
        assert job.result["import_batch_id"] == str(batch.id)
        assert job.result["success"] is False
        assert job.result["errors"][0]["row"] == 3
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


def test_worker_reclaims_a_stale_running_import_job(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="stale-key")
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        job.status = "RUNNING"
        job.progress = 40
        job.started_at = datetime.now(UTC) - timedelta(minutes=30)
        session.commit()

    run = process_once(
        session_factory=_factory(platform_engine),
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
        assert job.progress == 100
        assert batch.status == "COMMITTED"


def test_worker_leaves_a_fresh_running_import_job_alone(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="fresh-running-key")
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        job.status = "RUNNING"
        job.progress = 20
        job.started_at = datetime.now(UTC)
        session.commit()

    run = process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    assert run.jobs_processed == 0
    assert calls == []
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "RUNNING"
        assert batch.status == "QUEUED"
        assert batch.content == b"code\nA\nB\n"


def test_worker_records_failure_diagnostics(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="crash-key")

    def explode(_self: ImportBatchService, _batch: ImportBatch) -> None:
        raise RuntimeError("worker exploded")

    monkeypatch.setattr(ImportBatchService, "process_queued", explode)

    run = process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    assert run.jobs_processed == 1
    job_id = uuid.UUID(body["id"])
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job_id)
        batch_id = batch.id
        assert job.status == "FAILED"
        assert job.error == "worker exploded"
        assert job.result is not None
        assert job.result["import_batch_id"] == str(batch_id)
        assert job.result["success"] is False
        assert job.result["errors"][0]["message"] == "RuntimeError: worker exploded"
        assert batch.status == "FAILED"
        assert batch.error_count == 1
        assert batch.errors[0]["message"] == "RuntimeError: worker exploded"
        assert batch.content is None
        audit = session.execute(
            select(AuditEvent).where(AuditEvent.action == "import.batch.failed")
        ).scalar_one()
        assert audit.reason == "worker exploded"
        outbox = session.execute(
            select(OutboxMessage).where(OutboxMessage.event_type == "import.batch.failed")
        ).scalar_one()
        assert outbox.aggregate_id == str(batch_id)

    response = db_client.get(f"/api/v1/imports?job_id={job_id}")
    assert response.status_code == 200
    assert [item["id"] for item in response.json()["data"]] == [str(batch_id)]


def test_queued_dry_run_and_real_import_both_succeed(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    content = b"code\nA\nB\n"
    dry = _queue_import(app, db_client, key="dry-coexist-key", dry_run=True)
    factory = _factory(platform_engine)

    first = process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )
    assert first.jobs_processed == 1

    real = db_client.post(
        "/api/v1/imports?definition=test_entity&file_name=large.csv",
        content=content,
        headers={"Idempotency-Key": "real-coexist-key"},
    )
    assert real.status_code == 202, real.text
    real_job_id = uuid.UUID(real.json()["id"])

    second = process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )
    assert second.jobs_processed == 1
    assert calls == ["A", "B", "A", "B"]

    with Session(platform_engine) as session:
        batches = (
            session.execute(select(ImportBatch).where(ImportBatch.definition_key == "test_entity"))
            .scalars()
            .all()
        )
        assert len(batches) == 2
        assert {batch.dry_run for batch in batches} == {False, True}
        real_batch = session.execute(
            select(ImportBatch).where(ImportBatch.job_id == real_job_id)
        ).scalar_one()
        dry_batch = session.execute(
            select(ImportBatch).where(ImportBatch.job_id == uuid.UUID(dry["id"]))
        ).scalar_one()
        assert real_batch.status == "COMMITTED"
        assert dry_batch.status == "VALIDATED"

        service = ImportBatchService(session, registry=import_registry, actor="tester")
        real_replay = service.find_replay(
            definition_key="test_entity",
            mode=ImportMode.CREATE,
            content=content,
            dry_run=False,
        )
        dry_replay = service.find_replay(
            definition_key="test_entity",
            mode=ImportMode.CREATE,
            content=content,
            dry_run=True,
        )
        assert real_replay is not None
        assert real_replay.replay is True
        assert real_replay.success is True
        assert real_replay.dry_run is False
        assert dry_replay is not None
        assert dry_replay.replay is True
        assert dry_replay.success is True
        assert dry_replay.dry_run is True


def test_idempotent_retry_of_queued_import_returns_the_same_location(
    app: FastAPI,
    db_client: TestClient,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="location-key")

    retry = db_client.post(
        "/api/v1/imports?definition=test_entity&file_name=large.csv",
        content=b"code\nA\nB\n",
        headers={"Idempotency-Key": "location-key"},
    )

    assert retry.status_code == 202
    assert retry.json()["id"] == body["id"]
    assert retry.headers["Location"] == f"/api/v1/jobs/{body['id']}"


def test_worker_claim_uses_the_database_clock(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A skewed worker clock must not move the lease start."""

    _register_definition(import_registry, [])
    body = _queue_import(app, db_client, key="db-clock-key")

    class SkewedClock:
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> datetime:
            return datetime.now(tz) + timedelta(days=30)

    monkeypatch.setattr(worker_module, "datetime", SkewedClock)

    claim = _claim_import_job(
        _factory(platform_engine),
        lease_minutes=app.state.settings.worker_lease_minutes,
    )

    assert claim is not None
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        db_now = session.execute(select(func.now())).scalar_one()
        assert job.started_at is not None
        assert abs((db_now - job.started_at).total_seconds()) < 60
        assert job.claim_token == claim.token


def test_worker_rejects_a_stale_claim_token(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="stale-token-key")
    factory = _factory(platform_engine)
    claim = _claim_import_job(factory, lease_minutes=app.state.settings.worker_lease_minutes)
    assert claim is not None
    assert claim.job_id == uuid.UUID(body["id"])

    rotated = uuid.uuid4()
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        job.status = "RUNNING"
        job.claim_token = rotated
        job.started_at = datetime.now(UTC)
        job.progress = 5
        session.commit()

    # The first worker still holds the old token and must roll back its work.
    _process_import_job(factory, claim, registry=import_registry)

    assert calls == ["A", "B"]
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "RUNNING"
        assert job.claim_token == rotated
        assert job.progress == 5
        assert batch.status == "QUEUED"
        assert batch.content == b"code\nA\nB\n"
        handler_writes = session.execute(
            select(func.count()).select_from(Job).where(Job.job_type == "import:A")
        ).scalar_one()
        assert handler_writes == 0
        # The losing worker's batch audit and event must roll back with its
        # domain rows.
        assert session.execute(select(func.count()).select_from(AuditEvent)).scalar_one() == 0
        assert session.execute(select(func.count()).select_from(OutboxMessage)).scalar_one() == 0

    # The reclaiming worker holds the current token and completes the job.
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        job.started_at = datetime.now(UTC) - timedelta(minutes=30)
        session.commit()

    run = process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    assert run.jobs_processed == 1
    assert calls == ["A", "B", "A", "B"]
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "SUCCEEDED"
        assert batch.status == "COMMITTED"


@pytest.mark.parametrize(
    ("terminal_status", "expected_job_status"),
    [("COMMITTED", "SUCCEEDED"), ("FAILED", "FAILED")],
)
def test_worker_treats_a_terminal_batch_as_a_replay(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
    terminal_status: str,
    expected_job_status: str,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key=f"terminal-batch-{terminal_status.lower()}-key")
    stored_errors = []
    if terminal_status == "FAILED":
        stored_errors = [{"row": 2, "column": "code", "message": "is required", "value": None}]
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        batch.status = terminal_status
        batch.error_count = len(stored_errors)
        batch.errors = stored_errors
        session.commit()

    run = process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    assert run.jobs_processed == 1
    assert calls == []
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == expected_job_status
        assert job.result is not None
        assert job.result["import_batch_id"] == str(batch.id)
        assert job.result["errors"] == stored_errors
        assert batch.status == terminal_status
        assert batch.errors == stored_errors
        assert session.execute(select(func.count()).select_from(AuditEvent)).scalar_one() == 0
        assert session.execute(select(func.count()).select_from(OutboxMessage)).scalar_one() == 0


def test_worker_failure_does_not_rewrite_a_terminal_batch(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls, fail_on="B")
    body = _queue_import(app, db_client, key="terminal-failure-key")
    factory = _factory(platform_engine)

    process_once(
        session_factory=factory,
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.claim_token is not None
        claim = JobClaim(job_id=job.id, token=job.claim_token)
        batch_id = batch.id
        original_errors = list(batch.errors)
        assert job.status == "FAILED"
        assert batch.status == "FAILED"

    # A terminal job is returned immediately.
    _record_job_failure(factory, claim, RuntimeError("second worker"))

    # Even with the same live claim, a terminal batch is replayed, not rewritten.
    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        job.status = "RUNNING"
        session.commit()
    _record_job_failure(factory, claim, RuntimeError("late replay"))

    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "FAILED"
        assert job.error == "Import failed with 1 error(s)."
        assert job.result is not None
        assert job.result["import_batch_id"] == str(batch_id)
        assert job.result["errors"] == original_errors
        assert batch.errors == original_errors
        assert batch.error_count == 1
        audits = session.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.action == "import.batch.failed")
        ).scalar_one()
        assert audits == 1
        outbox = session.execute(
            select(func.count())
            .select_from(OutboxMessage)
            .where(OutboxMessage.event_type == "import.batch.failed")
        ).scalar_one()
        assert outbox == 1


def test_queued_dry_run_is_audited_without_an_outbox_event(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    body = _queue_import(app, db_client, key="dry-audit-key", dry_run=True)

    process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "SUCCEEDED"
        assert batch.status == "VALIDATED"
        audit = session.execute(
            select(AuditEvent).where(AuditEvent.action == "import.batch.validated")
        ).scalar_one()
        assert audit.actor == batch.actor
        assert audit.entity_id == str(batch.id)
        assert audit.after_values == {
            "status": "VALIDATED",
            "error_count": 0,
            "dry_run": True,
        }
        assert session.execute(select(func.count()).select_from(OutboxMessage)).scalar_one() == 0


def test_queued_dry_run_failure_is_audited_without_an_outbox_event(
    app: FastAPI,
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls, fail_on="B")
    body = _queue_import(app, db_client, key="dry-failure-audit-key", dry_run=True)

    process_once(
        session_factory=_factory(platform_engine),
        publish=lambda _message: None,
        settings=app.state.settings,
        registry=import_registry,
    )

    with Session(platform_engine) as session:
        job = _job(session, body["id"])
        batch = _batch_for(session, job.id)
        assert job.status == "FAILED"
        assert batch.status == "FAILED"
        audit = session.execute(
            select(AuditEvent).where(AuditEvent.action == "import.batch.failed")
        ).scalar_one()
        assert audit.actor == batch.actor
        assert audit.entity_id == str(batch.id)
        assert audit.after_values == {
            "status": "FAILED",
            "error_count": 1,
            "dry_run": True,
        }
        assert audit.reason == "Dry run validation failed."
        assert session.execute(select(func.count()).select_from(OutboxMessage)).scalar_one() == 0
