"""Shared CSV import engine: whole-file validation, dry run, idempotency, audit."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.domains.platform.imports.batch_service import ImportBatchService
from app.domains.platform.imports.definition import (
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
    parse_decimal_string,
)
from app.domains.platform.imports.errors import ImportCommandError, ImportRowError
from app.domains.platform.models import AuditEvent, ImportBatch, Job, OutboxMessage


def _register_definition(
    registry: ImportDefinitionRegistry,
    calls: list[str],
    *,
    with_quantity: bool = False,
) -> ImportDefinition:
    columns = [ImportColumn("code")]
    if with_quantity:
        columns.append(ImportColumn("quantity", parser=parse_decimal_string))

    def handler(row: ImportRow, context: ImportContext) -> None:
        code = row.values["code"]
        calls.append(code)
        context.session.add(Job(job_type=f"import:{code}"))

    definition = ImportDefinition(
        key="test_entity",
        label="Test entity",
        columns=tuple(columns),
        handler=handler,
    )
    registry.register(definition)
    return definition


def _count(session: Session, model: Any) -> int:
    return session.execute(select(func.count()).select_from(model)).scalar_one()


def test_X_29_import_validates_whole_file_before_writing(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls, with_quantity=True)
    service = ImportBatchService(db_session, registry=import_registry, actor="tester")

    outcome = service.execute(
        definition_key="test_entity",
        mode=ImportMode.CREATE,
        file_name="bad.csv",
        content=b"code,quantity\nA,1\nB,not-a-number\n",
    )

    assert outcome.success is False
    assert outcome.batch is not None
    assert outcome.batch.status == "FAILED"
    assert outcome.error_count == 1
    assert [(error.row, error.column) for error in outcome.errors] == [(3, "quantity")]
    assert calls == []
    assert _count(db_session, Job) == 0
    assert _count(db_session, ImportBatch) == 1


def test_X_29_import_dry_run_writes_nothing(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    service = ImportBatchService(db_session, registry=import_registry, actor="tester")

    outcome = service.execute(
        definition_key="test_entity",
        mode=ImportMode.CREATE,
        file_name="dry.csv",
        content=b"code\nA\nB\n",
        dry_run=True,
    )

    assert outcome.success is True
    assert outcome.batch is None
    assert calls == ["A", "B"]
    assert _count(db_session, ImportBatch) == 0
    assert _count(db_session, Job) == 0
    assert _count(db_session, AuditEvent) == 0
    assert _count(db_session, OutboxMessage) == 0


def test_X_29_import_is_idempotent_by_checksum(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    service = ImportBatchService(db_session, registry=import_registry, actor="tester")
    content = b"code\nA\nB\n"

    first = service.execute(
        definition_key="test_entity",
        mode=ImportMode.CREATE,
        file_name="same.csv",
        content=content,
    )
    db_session.commit()
    assert first.batch is not None

    second = service.execute(
        definition_key="test_entity",
        mode=ImportMode.CREATE,
        file_name="same.csv",
        content=content,
    )

    assert second.replay is True
    assert second.batch is not None
    assert second.batch.id == first.batch.id
    assert calls == ["A", "B"]
    assert _count(db_session, ImportBatch) == 1
    assert _count(db_session, Job) == 2


def test_X_29_import_returns_row_and_field_errors(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls, with_quantity=True)
    service = ImportBatchService(db_session, registry=import_registry, actor="tester")

    outcome = service.execute(
        definition_key="test_entity",
        mode=ImportMode.CREATE,
        file_name="errors.csv",
        content=b"code,quantity\nA,ten\n,2\n",
    )

    assert outcome.success is False
    assert outcome.errors == [
        ImportRowError(
            row=2,
            column="quantity",
            message="must be a plain decimal number without symbols or separators",
            value="ten",
        ),
        ImportRowError(row=3, column="code", message="is required"),
    ]
    assert calls == []
    assert outcome.batch is not None
    assert outcome.batch.error_count == 2


def test_X_29_import_batch_is_audited(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    service = ImportBatchService(db_session, registry=import_registry, actor="tester")

    outcome = service.execute(
        definition_key="test_entity",
        mode=ImportMode.CREATE,
        file_name="audit.csv",
        content=b"code\nA\n",
    )
    db_session.commit()

    assert outcome.batch is not None
    audit = db_session.execute(
        select(AuditEvent).where(AuditEvent.action == "import.batch.committed")
    ).scalar_one()
    assert audit.actor == "tester"
    assert audit.entity_type == "IMPORT_BATCH"
    assert audit.entity_id == str(outcome.batch.id)
    assert audit.after_values == {"status": "COMMITTED", "imported_rows": 1}

    outbox = db_session.execute(
        select(OutboxMessage).where(OutboxMessage.event_type == "import.batch.committed")
    ).scalar_one()
    assert outbox.aggregate_id == str(outcome.batch.id)


def test_X_30_import_definitions_run_in_dependency_order() -> None:
    def noop(_row: ImportRow, _context: ImportContext) -> None:
        return None

    uom = ImportDefinition(key="uom", label="UoM", columns=(ImportColumn("code"),), handler=noop)
    product = ImportDefinition(
        key="product",
        label="Product",
        columns=(ImportColumn("code"),),
        handler=noop,
        dependencies=("uom",),
    )
    registry = ImportDefinitionRegistry([product, uom])

    assert [definition.key for definition in registry.order()] == ["uom", "product"]


def test_import_error_csv_can_be_downloaded(
    db_client: TestClient, import_registry: ImportDefinitionRegistry
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)

    response = db_client.post(
        "/api/v1/imports?definition=test_entity&file_name=errors.csv",
        content=b"code,code\nA,B\n",
        headers={"Idempotency-Key": "errors-key"},
    )

    assert response.status_code == 422
    details = response.json()["error"]["details"]
    batch_id = details["import_batch_id"]
    csv_response = db_client.get(f"/api/v1/imports/{batch_id}/errors.csv")

    assert csv_response.status_code == 200
    assert csv_response.headers["content-type"].startswith("text/csv")
    assert "row,column,message,value" in csv_response.text
    assert "Duplicate header" in csv_response.text


def test_import_endpoint_dry_run_writes_no_batch(
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)

    response = db_client.post(
        "/api/v1/imports?definition=test_entity&dry_run=true",
        content=b"code\nA\n",
        headers={"Idempotency-Key": "dry-key"},
    )

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["batch"] is None
    with Session(platform_engine) as session:
        assert session.execute(select(func.count()).select_from(ImportBatch)).scalar_one() == 0
        assert session.execute(select(func.count()).select_from(Job)).scalar_one() == 0


def test_jobs_endpoint_returns_long_running_job(
    db_client: TestClient, platform_engine: Engine
) -> None:
    with Session(platform_engine, expire_on_commit=False) as session:
        job = Job(job_type="nightly_export", status="RUNNING", progress=40)
        session.add(job)
        session.commit()
        job_id = job.id

    response = db_client.get(f"/api/v1/jobs/{job_id}")

    assert response.status_code == 200
    assert response.json()["id"] == str(job_id)
    assert response.json()["job_type"] == "nightly_export"
    assert response.json()["status"] == "RUNNING"
    assert response.json()["progress"] == 40


def test_openapi_includes_platform_routes(client: TestClient) -> None:
    from typing import cast

    from fastapi import FastAPI

    application = cast(FastAPI, client.app)
    paths = application.openapi()["paths"]

    assert "/api/v1/jobs/{job_id}" in paths
    assert "/api/v1/imports" in paths
    assert "/api/v1/imports/{import_id}/errors.csv" in paths
    assert "/api/v1/documents/{document_type}/{document_id}/related" in paths
    assert "text/csv" in paths["/api/v1/imports"]["post"]["requestBody"]["content"]


def test_import_post_declares_real_response_models(client: TestClient) -> None:
    from typing import cast

    from fastapi import FastAPI

    application = cast(FastAPI, client.app)
    responses = application.openapi()["paths"]["/api/v1/imports"]["post"]["responses"]

    def schema_name(response: dict[str, Any]) -> str:
        reference = response["content"]["application/json"]["schema"]["$ref"]
        return str(reference).rsplit("/", 1)[-1]

    assert schema_name(responses["200"]) == "ImportOutcomeResponse"
    assert schema_name(responses["201"]) == "ImportOutcomeResponse"
    assert schema_name(responses["202"]) == "JobResponse"
    assert schema_name(responses["422"]) == "ErrorResponse"
    assert "Location" in responses["202"]["headers"]


def test_X_29_later_failing_row_rolls_back_earlier_handler_writes(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    calls: list[str] = []

    def handler(row: ImportRow, context: ImportContext) -> None:
        code = row.values["code"]
        calls.append(code)
        context.session.add(Job(job_type=f"import:{code}"))
        if code == "B":
            raise ImportCommandError("Row B is rejected.", column="code")

    import_registry.register(
        ImportDefinition(
            key="test_entity",
            label="Test entity",
            columns=(ImportColumn("code"),),
            handler=handler,
        )
    )
    service = ImportBatchService(db_session, registry=import_registry, actor="tester")

    outcome = service.execute(
        definition_key="test_entity",
        mode=ImportMode.CREATE,
        file_name="atomic.csv",
        content=b"code\nA\nB\n",
    )

    assert outcome.success is False
    assert outcome.batch is not None
    assert outcome.batch.status == "FAILED"
    assert calls == ["A", "B"]
    assert _count(db_session, Job) == 0
    assert _count(db_session, ImportBatch) == 1


def test_X_29_import_replays_by_checksum_through_the_api(
    db_client: TestClient,
    import_registry: ImportDefinitionRegistry,
) -> None:
    calls: list[str] = []
    _register_definition(import_registry, calls)
    content = b"code\nA\n"

    first = db_client.post(
        "/api/v1/imports?definition=test_entity&file_name=same.csv",
        content=content,
        headers={"Idempotency-Key": "checksum-key-1"},
    )
    replay = db_client.post(
        "/api/v1/imports?definition=test_entity&file_name=same.csv",
        content=content,
        headers={"Idempotency-Key": "checksum-key-2"},
    )

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json()["batch"]["id"] == first.json()["batch"]["id"]
    assert replay.json()["replay"] is True
    assert calls == ["A"]


def _seed_import_batches(platform_engine: Engine) -> None:
    with Session(platform_engine) as session:
        session.add_all(
            [
                ImportBatch(
                    definition_key="alpha",
                    mode="CREATE",
                    file_name="alpha.csv",
                    checksum="a" * 64,
                    status="COMMITTED",
                    actor="tester",
                ),
                ImportBatch(
                    definition_key="beta",
                    mode="CREATE",
                    file_name="beta.csv",
                    checksum="b" * 64,
                    status="FAILED",
                    actor="tester",
                ),
            ]
        )
        session.commit()


def test_import_list_supports_an_allowlisted_filter(
    db_client: TestClient, platform_engine: Engine
) -> None:
    _seed_import_batches(platform_engine)

    committed = db_client.get("/api/v1/imports?filter=status:COMMITTED")
    definition = db_client.get("/api/v1/imports?filter=definition:beta")
    unknown = db_client.get("/api/v1/imports?filter=actor:tester")

    assert committed.status_code == 200
    assert [item["definition_key"] for item in committed.json()["data"]] == ["alpha"]
    assert definition.status_code == 200
    assert [item["definition_key"] for item in definition.json()["data"]] == ["beta"]
    assert unknown.status_code == 422


def test_import_list_supports_an_allowlisted_sort(
    db_client: TestClient, platform_engine: Engine
) -> None:
    _seed_import_batches(platform_engine)

    ascending = db_client.get("/api/v1/imports?sort=definition")
    descending = db_client.get("/api/v1/imports?sort=-definition")
    unknown = db_client.get("/api/v1/imports?sort=checksum")

    assert ascending.status_code == 200
    assert [item["definition_key"] for item in ascending.json()["data"]] == ["alpha", "beta"]
    assert descending.status_code == 200
    assert [item["definition_key"] for item in descending.json()["data"]] == ["beta", "alpha"]
    assert unknown.status_code == 422
