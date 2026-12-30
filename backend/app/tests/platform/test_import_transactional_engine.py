"""Feature 23 stage 2 engine: transactional loads (DL-07).

Exercises document grouping, document-atomic partial/all-or-nothing
commits, persisted document/row results, order-source insertion, replay
safety and transactional reversal against a small synthetic TRANSACTIONAL
definition. The real stock/order definitions land in a parallel track.
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.domains.identity.context import ActorContext
from app.domains.platform.imports.batch_service import ImportBatchService
from app.domains.platform.imports.definition import (
    DocumentResultLike,
    DocumentReversalRefused,
    ImportColumn,
    ImportContext,
    ImportDefinition,
    ImportDefinitionError,
    ImportDefinitionRegistry,
    ImportMode,
    ImportRow,
    parse_decimal_string,
)
from app.domains.platform.imports.load_models import (
    ImportDocumentResult,
    ImportOrderSource,
    ImportRowResult,
)
from app.domains.platform.imports.loads.issues import LoadIssue, LoadIssueKind
from app.domains.platform.imports.loads.reversal import reverse_batch
from app.domains.platform.imports.loads.session_service import LoadSessionService
from app.domains.platform.models import Job
from app.domains.sales.orders.models import SalesOrder

DUMMY_URL = "postgresql+psycopg://test:test@localhost:5432/warehouse2_test"
PERMISSIONS = ("catalog:product:view", "catalog:product:edit")


class _TxStore:
    """In-memory stand-in for the owning transactional service."""

    def __init__(self) -> None:
        self.executed_groups: list[str] = []
        self.reverse_calls: list[str] = []
        self.flags: dict[str, str] = {}


def _group_ref(row: ImportRow) -> str | None:
    reference = str(row.parsed.get("source_ref") or "").strip()
    return reference or None


def _tx_definition(
    registry: ImportDefinitionRegistry,
    store: _TxStore,
    *,
    key: str = "test_doc",
    with_order_hook: bool = False,
) -> ImportDefinition:
    def group_key_of(_session: Session, row: ImportRow) -> str | None:
        return _group_ref(row)

    def validate_document(_session: Session, rows: Any) -> list[LoadIssue]:
        issues: list[LoadIssue] = []
        for row in rows:
            if str(row.parsed.get("line_code")) == "BAD":
                issues.append(
                    LoadIssue(
                        kind=LoadIssueKind.INVALID_VALUE,
                        source_row=row.row_number,
                        field="line_code",
                        message="Bad line.",
                        target_entity=key,
                        stage="validation",
                    )
                )
        return issues

    def plan_document(_session: Session, rows: Any) -> list[dict[str, Any]]:
        operations: list[dict[str, Any]] = []
        for row in rows:
            reference = _group_ref(row) or ""
            operations.append(
                {
                    "source_row": row.row_number,
                    "operation": "create_document_line",
                    "natural_key": [reference, str(row.parsed.get("line_code"))],
                    "values": {
                        "line_code": str(row.parsed.get("line_code")),
                        "quantity": str(row.parsed.get("quantity")),
                    },
                    "group_flag": store.flags.get(reference, "initial"),
                }
            )
        return operations

    def execute_document(
        session: Session, rows: Any, _context: ImportContext
    ) -> tuple[str, uuid.UUID | None, str | None]:
        reference = _group_ref(rows[0]) or ""
        store.executed_groups.append(reference)
        # Sentinel domain write: rolled back with its document on failure.
        session.add(Job(job_type=f"txdoc:{reference}"))
        session.flush()
        if any(str(row.parsed.get("line_code")) == "BOOM" for row in rows):
            raise RuntimeError("mid-document failure")
        if reference.startswith("ORD"):
            # Real sales order row so the order-source FK is satisfied.
            order = SalesOrder(
                document_type="SALES_ORDER",
                document_number=f"SO-{reference}",
                status=10,
                order_date=date(2026, 1, 1),
                created_by="tester-tx",
                updated_by="tester-tx",
            )
            session.add(order)
            session.flush()
            return ("TEST_DOC", order.id, f"DOC-{reference}")
        document_id = uuid.uuid5(uuid.NAMESPACE_URL, f"test-doc:{reference}")
        return ("TEST_DOC", document_id, f"DOC-{reference}")

    def reverse_document(
        _session: Session, document_result: DocumentResultLike, _context: ImportContext
    ) -> dict[str, Any]:
        store.reverse_calls.append(document_result.document_group_key)
        if document_result.document_group_key == "DOC-REFUSED":
            raise DocumentReversalRefused("document has progressed")
        return {
            "reversed_group": document_result.document_group_key,
            "document_id": str(document_result.document_id),
        }

    def order_source_fields(
        document_type: str, document_id: uuid.UUID | None
    ) -> tuple[uuid.UUID | None, uuid.UUID | None] | None:
        if document_type != "TEST_DOC":
            return None
        return (document_id, None)

    definition = ImportDefinition(
        key=key,
        label=key,
        columns=(
            ImportColumn("source_ref", required=False),
            ImportColumn("line_code"),
            ImportColumn("quantity", required=False, parser=parse_decimal_string),
        ),
        handler=None,
        kind="TRANSACTIONAL",
        document_group_column="source_ref",
        view_permission="catalog:product:view",
        create_permission="catalog:product:edit",
        group_key_of=group_key_of,
        validate_document=validate_document,
        plan_document=plan_document,
        execute_document=execute_document,
        reverse_document=reverse_document,
        order_source_fields=order_source_fields if with_order_hook else None,
    )
    registry.register(definition)
    return definition


def _settings() -> Settings:
    return Settings(database_url=DUMMY_URL)


def _actor(login: str = "tester-tx", *permissions: str) -> ActorContext:
    return ActorContext(
        user_id=uuid.UUID(int=abs(hash(login)) % (2**63) + 1),
        login=login,
        display_name=login,
        permissions=frozenset({"imports:run", *PERMISSIONS, *permissions}),
    )


def _service(
    session: Session,
    registry: ImportDefinitionRegistry,
    *,
    actor_ctx: ActorContext | None = None,
) -> LoadSessionService:
    ctx = actor_ctx or _actor()
    return LoadSessionService(
        session, registry=registry, actor=ctx.login, actor_context=ctx, settings=_settings()
    )


def _add_file(
    service: LoadSessionService,
    session_id: uuid.UUID,
    content: bytes,
    *,
    all_or_nothing: bool = False,
) -> Any:
    return service.add_file(
        session_id,
        definition_key="test_doc",
        mode=ImportMode.CREATE,
        file_name="docs.csv",
        chunks=[content],
        all_or_nothing=all_or_nothing,
    )


def _doc_results(session: Session, batch_id: uuid.UUID) -> list[ImportDocumentResult]:
    return list(
        session.execute(
            select(ImportDocumentResult)
            .where(ImportDocumentResult.batch_id == batch_id)
            .order_by(ImportDocumentResult.document_group_key)
        )
        .scalars()
        .all()
    )


THREE_DOCS = b"source_ref,line_code,quantity\nDOC1,A,1\nDOC1,B,2\nDOC2,BAD,1\nDOC3,C,3\n"


def test_DL_07_partial_commit_skips_only_invalid_document(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, THREE_DOCS)
    db_session.commit()

    service.validate_file(load_session.id, load_file.id)
    db_session.commit()
    # Document-scoped errors do not block validation completing.
    assert load_file.status == "VALIDATED"
    plan = load_file.execution_plan or {}
    assert [doc["group_key"] for doc in plan.get("documents") or []] == [
        "DOC1",
        "DOC2",
        "DOC3",
    ]

    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    assert store.executed_groups == ["DOC1", "DOC3"]
    batch = result.batches[0]
    assert batch.status == "COMMITTED"
    summary = batch.summary or {}
    assert summary["documents_committed"] == 2
    assert summary["documents_skipped"] == 1
    assert [entry["group_key"] for entry in summary["documents"]] == [
        "DOC1",
        "DOC2",
        "DOC3",
    ]
    docs = {doc.document_group_key: doc for doc in _doc_results(db_session, batch.id)}
    assert docs["DOC1"].outcome == "COMMITTED"
    assert docs["DOC1"].document_number == "DOC-DOC1"
    assert docs["DOC2"].outcome == "SKIPPED"
    assert docs["DOC2"].issues and docs["DOC2"].issues[0]["kind"] == "INVALID_VALUE"
    assert docs["DOC3"].outcome == "COMMITTED"
    assert load_file.raw_content is None


def test_DL_07_all_or_nothing_rejects_whole_file(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    _add_file(service, load_session.id, THREE_DOCS, all_or_nothing=True)
    db_session.commit()

    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is not None
    assert result.batches == []
    assert store.executed_groups == []
    assert (
        db_session.execute(select(func.count()).select_from(ImportDocumentResult)).scalar_one() == 0
    )
    assert db_session.execute(select(func.count()).select_from(ImportOrderSource)).scalar_one() == 0
    assert db_session.execute(select(func.count()).select_from(Job)).scalar_one() == 0


def test_DL_07_transactional_document_is_atomic(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    content = b"source_ref,line_code,quantity\nDOC1,A,1\nDOC2,BOOM,1\nDOC3,C,3\n"
    _add_file(service, load_session.id, content)
    db_session.commit()

    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    batch = result.batches[0]
    docs = {doc.document_group_key: doc for doc in _doc_results(db_session, batch.id)}
    assert docs["DOC1"].outcome == "COMMITTED"
    assert docs["DOC2"].outcome == "SKIPPED"
    assert docs["DOC3"].outcome == "COMMITTED"
    sentinels = {job.job_type for job in db_session.execute(select(Job)).scalars().all()}
    assert "txdoc:DOC2" not in sentinels  # rolled back with its document
    assert {"txdoc:DOC1", "txdoc:DOC3"} <= sentinels


def test_DL_07_replay_and_retry_never_reexecute_documents(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)

    first_session = service.create_session()
    _add_file(service, first_session.id, THREE_DOCS)
    db_session.commit()
    first = service.commit_session(first_session.id)
    db_session.commit()
    assert first.failed_file_id is None
    first_batch = first.batches[0]
    assert store.executed_groups == ["DOC1", "DOC3"]

    # Same session file committed again: already COMMITTED, no re-execution.
    again = service.commit_session(first_session.id)
    db_session.commit()
    assert again.batches[0].id == first_batch.id
    assert store.executed_groups == ["DOC1", "DOC3"]

    # New session, same file and load spec: replays the original batch.
    second_session = service.create_session()
    second_file = _add_file(service, second_session.id, THREE_DOCS)
    db_session.commit()
    second = service.commit_session(second_session.id)
    db_session.commit()
    assert second.failed_file_id is None
    assert second.batches[0].id == first_batch.id
    assert second_file.import_batch_id == first_batch.id
    assert store.executed_groups == ["DOC1", "DOC3"]
    assert len(_doc_results(db_session, first_batch.id)) == 3


def test_DL_07_partial_commit_rejects_only_changed_documents(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, THREE_DOCS.replace(b"BAD", b"OK"))
    db_session.commit()
    service.validate_file(load_session.id, load_file.id)
    db_session.commit()
    assert load_file.status == "VALIDATED"

    store.flags["DOC2"] = "changed"  # DB state changed since validation
    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    assert store.executed_groups == ["DOC1", "DOC3"]
    batch = result.batches[0]
    docs = {doc.document_group_key: doc for doc in _doc_results(db_session, batch.id)}
    assert docs["DOC1"].outcome == "COMMITTED"
    assert docs["DOC2"].outcome == "SKIPPED"
    assert any(issue.get("kind") == "PLAN_MISMATCH" for issue in docs["DOC2"].issues or [])
    assert docs["DOC3"].outcome == "COMMITTED"


def test_DL_07_document_and_row_result_keys_are_unique_and_linked(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    content = b"source_ref,line_code,quantity\n,ORPHAN,9\nDOC1,A,1\nDOC1,B,2\n"
    _add_file(service, load_session.id, content)
    db_session.commit()

    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    batch = result.batches[0]
    docs = _doc_results(db_session, batch.id)
    assert [doc.document_group_key for doc in docs] == ["DOC1"]
    row_results = list(
        db_session.execute(
            select(ImportRowResult)
            .where(ImportRowResult.batch_id == batch.id)
            .order_by(ImportRowResult.source_row)
        )
        .scalars()
        .all()
    )
    assert [row.source_row for row in row_results] == [2, 3, 4]
    assert len({row.source_row for row in row_results}) == 3
    orphan, first, second = row_results
    assert orphan.document_result_id is None
    assert orphan.document_group_key is None
    assert orphan.outcome == "SKIPPED"
    assert first.document_result_id == docs[0].id == second.document_result_id


def test_DL_07_order_source_written_in_same_transaction(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store, with_order_hook=True)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    content = b"source_ref,line_code,quantity\nORD1,A,1\nORD2,BOOM,1\nORD3,C,3\n"
    _add_file(service, load_session.id, content)
    db_session.commit()
    result = service.commit_session(load_session.id)
    db_session.commit()
    batch = result.batches[0]

    sources = list(db_session.execute(select(ImportOrderSource)).scalars().all())
    by_reference = {row.normalised_source_reference: row for row in sources}
    assert set(by_reference) == {"ORD1", "ORD3"}  # failed ORD2 wrote none
    docs = {doc.document_group_key: doc for doc in _doc_results(db_session, batch.id)}
    assert docs["ORD2"].outcome == "SKIPPED"
    assert by_reference["ORD1"].sales_order_id == docs["ORD1"].document_id
    assert by_reference["ORD1"].purchase_order_id is None
    assert by_reference["ORD1"].order_definition_key == "test_doc"
    assert by_reference["ORD1"].import_batch_id == batch.id

    # Platform-table truncation does not clear sales orders; remove ours.
    for source in sources:
        db_session.delete(source)
    db_session.flush()
    for order in db_session.execute(select(SalesOrder)).scalars().all():
        db_session.delete(order)
    db_session.commit()


def test_DL_07_batch_reversal_uses_persisted_document_results(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    content = b"source_ref,line_code,quantity\nDOC-A,A,1\nDOC-REFUSED,B,1\nDOC-B,C,1\n"
    _add_file(service, load_session.id, content)
    db_session.commit()
    result = service.commit_session(load_session.id)
    db_session.commit()
    batch = result.batches[0]

    outcome = reverse_batch(db_session, batch, registry=import_registry, actor="tester-tx")
    db_session.commit()
    assert outcome["reversed_documents"] == 2
    assert outcome["refused_documents"] == 1
    assert store.reverse_calls == ["DOC-A", "DOC-B", "DOC-REFUSED"] or set(store.reverse_calls) == {
        "DOC-A",
        "DOC-B",
        "DOC-REFUSED",
    }
    docs = {doc.document_group_key: doc for doc in _doc_results(db_session, batch.id)}
    assert docs["DOC-A"].outcome == "REVERSED"
    assert docs["DOC-A"].reversal_outcome is not None
    assert docs["DOC-REFUSED"].outcome == "REVERSAL_REFUSED"
    assert any(
        issue.get("kind") == "REVERSAL_REFUSED" for issue in docs["DOC-REFUSED"].issues or []
    )
    assert docs["DOC-B"].outcome == "REVERSED"
    summary_reversal = (batch.summary or {}).get("reversal") or {}
    assert summary_reversal["reversed_documents"] == 2
    assert len(summary_reversal["documents"]) == 3

    # Retry safety: completed/refused documents are never re-run.
    calls_after_first = list(store.reverse_calls)
    second = reverse_batch(db_session, batch, registry=import_registry, actor="tester-tx")
    db_session.commit()
    assert second["reversed_documents"] == 2
    assert store.reverse_calls == calls_after_first


def test_DL_07_worker_validation_handles_transactional_files(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, THREE_DOCS)
    job = Job(job_type="import.validate", requested_by="tester-tx", status="RUNNING")
    db_session.add(job)
    db_session.flush()
    load_file.job_id = job.id
    db_session.commit()

    outcome = service.process_validation_job(job)
    db_session.commit()
    assert outcome["discarded"] is False
    assert load_file.status == "VALIDATED"
    plan = load_file.execution_plan or {}
    assert [doc["group_key"] for doc in plan.get("documents") or []] == [
        "DOC1",
        "DOC2",
        "DOC3",
    ]
    assert store.executed_groups == []  # validation never executes documents


def test_DL_07_legacy_path_rejects_transactional_definition(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _tx_definition(import_registry, _TxStore())
    legacy = ImportBatchService(db_session, registry=import_registry, actor="tester-tx")
    with pytest.raises(ImportDefinitionError, match="must use load sessions"):
        legacy.execute(
            definition_key="test_doc",
            mode=ImportMode.CREATE,
            file_name="docs.csv",
            content=b"source_ref,line_code,quantity\nDOC1,A,1\n",
        )
    db_session.rollback()


def test_DL_07_transactional_definition_requires_document_hooks() -> None:
    with pytest.raises(ImportDefinitionError, match="document hooks"):
        ImportDefinition(
            key="broken_tx",
            label="broken",
            columns=(ImportColumn("code"),),
            handler=None,
            kind="TRANSACTIONAL",
        )


def test_DL_07_documents_endpoint_and_definition_kind(
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    store = _TxStore()
    _tx_definition(import_registry, store)

    definitions = db_client.get("/api/v1/imports/definitions")
    assert definitions.status_code == 200
    entry = next(item for item in definitions.json() if item["key"] == "test_doc")
    assert entry["kind"] == "TRANSACTIONAL"
    assert entry["document_group_column"] == "source_ref"

    created = db_client.post("/api/v1/imports/sessions", headers={"Idempotency-Key": "tx-sess-1"})
    assert created.status_code == 201
    session_id = created.json()["id"]
    added = db_client.post(
        f"/api/v1/imports/sessions/{session_id}/files"
        "?definition=test_doc&mode=CREATE&file_name=docs.csv&all_or_nothing=false",
        content=THREE_DOCS,
        headers={"Idempotency-Key": "tx-file-1", "Content-Type": "text/csv"},
    )
    assert added.status_code == 201
    assert added.json()["load_spec"]["options"]["all_or_nothing"] is False
    file_id = added.json()["id"]

    validated = db_client.post(
        f"/api/v1/imports/sessions/{session_id}/files/{file_id}/validate",
        headers={"Idempotency-Key": "tx-validate-1"},
    )
    assert validated.status_code == 200
    assert validated.json()["status"] == "VALIDATED"

    committed = db_client.post(
        f"/api/v1/imports/sessions/{session_id}/commit",
        headers={"Idempotency-Key": "tx-commit-1"},
    )
    assert committed.status_code == 200
    batch_id = committed.json()["batches"][0]["id"]

    documents = db_client.get(f"/api/v1/imports/{batch_id}/documents")
    assert documents.status_code == 200
    payload = documents.json()
    assert [doc["document_group_key"] for doc in payload] == ["DOC1", "DOC2", "DOC3"]
    assert [doc["outcome"] for doc in payload] == ["COMMITTED", "SKIPPED", "COMMITTED"]
    assert payload[0]["document_number"] == "DOC-DOC1"
    assert [row["source_row"] for row in payload[0]["rows"]] == [2, 3]
    assert store.executed_groups == ["DOC1", "DOC3"]
