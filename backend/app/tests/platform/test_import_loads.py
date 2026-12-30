"""Feature 23 data-load engine: sessions, cleansing, plans, reversal (DL-01..DL-06)."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ConflictError
from app.domains.identity.context import ActorContext
from app.domains.identity.dependencies import require_authenticated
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
from app.domains.platform.imports.loads.aliases import AliasResolver, is_placeholder
from app.domains.platform.imports.loads.cleanliness import compute_cleanliness
from app.domains.platform.imports.loads.issues import (
    LoadIssue,
    LoadIssueKind,
    iter_issue_csv,
    severity_for_kind,
    spreadsheet_safe,
)
from app.domains.platform.imports.loads.plans import (
    build_load_spec,
    canonical_json,
    load_spec_checksum,
)
from app.domains.platform.imports.loads.profiling import profile_columns
from app.domains.platform.imports.loads.recipes import (
    LoadRow,
    apply_recipe,
    apply_recipes,
    normalise_date_text,
    normalise_number_text,
)
from app.domains.platform.imports.loads.reversal import (
    BatchNotReversibleError,
    reverse_batch,
)
from app.domains.platform.imports.loads.session_service import (
    LoadLimitExceeded,
    LoadSessionNotFound,
    LoadSessionService,
)
from app.domains.platform.models import AuditEvent, ImportBatch, Job

DUMMY_URL = "postgresql+psycopg://test:test@localhost:5432/warehouse2_test"


def _noop_handler(_row: ImportRow, _context: ImportContext) -> None:
    return None


def _widget_definition(
    *,
    view_permission: str | None = None,
    create_permission: str | None = None,
    edit_permission: str | None = None,
) -> ImportDefinition:
    return ImportDefinition(
        key="test_widget",
        label="Test widget",
        columns=(
            ImportColumn("code"),
            ImportColumn("name", required=False),
            ImportColumn("quantity", required=False, parser=parse_decimal_string),
            ImportColumn("country_code", required=False, choices=("US", "GB")),
        ),
        handler=_noop_handler,
        natural_key_columns=("code",),
        view_permission=view_permission,
        create_permission=create_permission,
        edit_permission=edit_permission,
    )


class _Store:
    """In-memory stand-in for an owning service's records."""

    def __init__(self) -> None:
        self.records: dict[str, dict[str, object]] = {}
        self.calls: list[tuple[str, str]] = []


def _plannable_definition(
    registry: ImportDefinitionRegistry,
    store: _Store,
    *,
    key: str = "test_widget",
    dependencies: tuple[str, ...] = (),
    create_only: bool = False,
    parent_references_of: object = None,
) -> ImportDefinition:
    columns: tuple[ImportColumn, ...] = (
        ImportColumn("code"),
        ImportColumn("name", required=False),
        ImportColumn("quantity", required=False, parser=parse_decimal_string),
        ImportColumn("country_code", required=False, choices=("US", "GB")),
    )
    if parent_references_of is not None:
        columns = (
            ImportColumn("code"),
            ImportColumn("parent_code"),
            ImportColumn("name", required=False),
        )

    def find_existing(_session: Session, parsed: dict[str, object]) -> dict[str, object] | None:
        record = store.records.get(str(parsed.get("code", "")))
        return dict(record) if record is not None else None

    def handler(row: ImportRow, context: ImportContext) -> None:
        code = str(row.parsed.get("code", row.values.get("code", "")))
        store.calls.append((context.mode.value, code))
        context.session.add(Job(job_type=f"import:{key}:{code}"))
        if context.apply_values is not None:
            record = store.records[code]
            for field_name, value in context.apply_values.items():
                record[field_name] = value
            return
        if context.mode is ImportMode.CREATE:
            store.records[code] = {column.name: row.parsed.get(column.name) for column in columns}
            return
        record = store.records[code]
        fields = context.present_fields or frozenset(c.name for c in columns)
        for field_name in fields:
            if field_name != "code" and field_name in row.parsed:
                record[field_name] = row.parsed[field_name]

    definition = ImportDefinition(
        key=key,
        label=key,
        columns=columns,
        handler=handler,
        dependencies=dependencies,
        natural_key_columns=("code",),
        create_only=create_only,
        find_existing=find_existing,
        parent_references_of=parent_references_of,  # type: ignore[arg-type]
    )
    registry.register(definition)
    return definition


def _settings(**overrides: object) -> Settings:
    return Settings(database_url=DUMMY_URL, **overrides)  # type: ignore[arg-type]


def _actor(login: str = "tester-load", *permissions: str) -> ActorContext:
    return ActorContext(
        user_id=uuid.UUID(int=abs(hash(login)) % (2**63) + 1),
        login=login,
        display_name=login,
        permissions=frozenset({"imports:run", *permissions}),
    )


def _service(
    session: Session,
    registry: ImportDefinitionRegistry,
    *,
    actor_ctx: ActorContext | None = None,
    settings: Settings | None = None,
) -> LoadSessionService:
    ctx = actor_ctx or _actor()
    return LoadSessionService(
        session,
        registry=registry,
        actor=ctx.login,
        actor_context=ctx,
        settings=settings or _settings(),
    )


def _add_file(
    service: LoadSessionService,
    session_id: uuid.UUID,
    content: bytes,
    *,
    definition_key: str = "test_widget",
    mode: ImportMode = ImportMode.CREATE,
    file_name: str = "widgets.csv",
) -> Any:
    return service.add_file(
        session_id,
        definition_key=definition_key,
        mode=mode,
        file_name=file_name,
        chunks=[content],
    )


# ---------------------------------------------------------------------------
# Pure engine tests (no database)
# ---------------------------------------------------------------------------


def test_DL_02_issue_severity_comes_from_kind() -> None:
    assert severity_for_kind(LoadIssueKind.MISSING_REQUIRED) == "error"
    assert severity_for_kind("PARENT_MISSING_SKIPPED") == "warning"
    assert severity_for_kind(LoadIssueKind.RECIPE_CHANGED) == "info"
    issue = LoadIssue(kind=LoadIssueKind.DUPLICATE_KEY, source_row=4, field="code")
    assert issue.severity == "error"
    assert issue.as_dict()["severity"] == "error"


def test_DL_02_source_row_survives_recipes_and_mapping() -> None:
    rows = [
        LoadRow(source_row=7, values={"code": " a ", "name": "x"}),
        LoadRow(source_row=9, values={"code": "a", "name": "y"}),
    ]
    result, issues = apply_recipes(
        rows,
        [{"op": "trim"}, {"op": "dedupe", "fields": ["code"]}],
        target_entity="test_widget",
    )
    assert [row.source_row for row in result] == [7]
    removed = [i for i in issues if i.kind is LoadIssueKind.ROW_DEDUPLICATED]
    assert [i.source_row for i in removed] == [9]


def test_DL_03_recipe_reports_each_changed_cell() -> None:
    rows = [LoadRow(source_row=2, values={"code": "ab ", "name": " x"})]
    result, issues = apply_recipes(
        rows,
        [{"op": "trim"}, {"op": "case", "mode": "upper", "fields": ["code"]}],
        target_entity="test_widget",
    )
    assert result[0].values == {"code": "AB", "name": "x"}
    changed = [i for i in issues if i.kind is LoadIssueKind.RECIPE_CHANGED]
    assert {(i.field, i.before, i.after) for i in changed} == {
        ("code", "ab ", "ab"),
        ("name", " x", "x"),
        ("code", "ab", "AB"),
    }
    assert all(i.source_row == 2 for i in changed)


def test_DL_03_explicit_dedupe_reports_removed_source_rows() -> None:
    rows = [
        LoadRow(source_row=2, values={"code": "A"}),
        LoadRow(source_row=3, values={"code": "A"}),
        LoadRow(source_row=4, values={"code": "B"}),
        LoadRow(source_row=5, values={"code": "A"}),
    ]
    result, issues = apply_recipe(rows, {"op": "dedupe", "fields": ["code"]})
    assert [row.source_row for row in result] == [2, 4]
    assert [i.source_row for i in issues] == [3, 5]
    assert all(i.severity == "info" for i in issues)


def test_DL_03_number_and_date_recipes() -> None:
    assert normalise_number_text("(1.234,56)") == "-1234.56"
    assert normalise_number_text("£1,234.56") == "1234.56"
    assert normalise_number_text("12,5") == "12.5"
    assert normalise_number_text("not-a-number") is None
    assert normalise_date_text("31/12/2026") == "2026-12-31"
    assert normalise_date_text("31-12-2026") == "2026-12-31"
    assert normalise_date_text("2026-12-31") == "2026-12-31"


def test_DL_03_placeholders_count_as_missing() -> None:
    assert is_placeholder("N/A")
    assert is_placeholder("-")
    assert is_placeholder("TBD")
    assert is_placeholder("")
    assert not is_placeholder("US")
    definition = _widget_definition()
    rows = [LoadRow(source_row=2, values={"code": "N/A", "name": "x"})]
    result = compute_cleanliness(rows, definition=definition)
    assert result["missing"] == 1


def test_DL_04_pre_mapping_profile_has_no_cleanliness_score() -> None:
    profile = profile_columns(
        ["code", "name"],
        [{"code": "A", "name": " x "}, {"code": "", "name": "y"}],
        raw_rows=[{"code": "A", "name": " x "}, {"code": "", "name": "y"}],
    )
    assert set(profile) == {"code", "name"}
    assert all("score" not in entry for entry in profile.values())
    assert profile["code"]["missing_percent"] == "50.0"
    assert profile["name"]["whitespace_issues"] == 1
    assert profile["code"]["unique_count"] == 1


def test_DL_04_cleanliness_score_weights_defects() -> None:
    definition = _widget_definition()
    # 8 scored cells: code missing (1), quantity invalid (2), country alias
    # spelling inconsistent (1) -> weight 4/8 -> score 50.0.
    rows = [
        LoadRow(
            source_row=2,
            values={"code": "", "name": "x", "quantity": "ten", "country_code": "USA"},
        ),
        LoadRow(
            source_row=3,
            values={"code": "B", "name": "y", "quantity": "2", "country_code": "US"},
        ),
    ]
    resolver = AliasResolver()
    result = compute_cleanliness(
        rows,
        definition=definition,
        alias_checker=lambda value, field: resolver.is_alias_spelling(
            value, domain="test_widget", field=field
        ),
    )
    assert result == {
        "missing": 1,
        "invalid": 1,
        "inconsistent": 1,
        "scored_cell_count": 8,
        "score": "50.0",
    }


def test_DL_04_no_scored_cells_returns_null_not_available() -> None:
    definition = _widget_definition()
    result = compute_cleanliness([], definition=definition)
    assert result["scored_cell_count"] == 0
    assert result["score"] is None


def test_DL_04_recipes_do_not_change_baseline_cleanliness() -> None:
    definition = _widget_definition()
    rows = [LoadRow(source_row=2, values={"code": " a ", "quantity": "1,5"})]
    before = compute_cleanliness(rows, definition=definition)
    apply_recipes(rows, [{"op": "trim"}, {"op": "number_normalise"}], target_entity="t")
    after = compute_cleanliness(rows, definition=definition)
    assert before == after


def test_DL_04_cleanliness_classifies_each_cell_once_property() -> None:
    definition = _widget_definition()
    # Deterministic generated combinations of missing/invalid/alias/canonical.
    codes = ["", "N/A", "A", "B"]
    quantities = ["", "ten", "3", "1.5"]
    countries = ["", "USA", "US", "FR"]
    resolver = AliasResolver()
    checked = 0
    for code in codes:
        for quantity in quantities:
            for country in countries:
                rows = [
                    LoadRow(
                        source_row=2,
                        values={"code": code, "quantity": quantity, "country_code": country},
                    )
                ]
                result = compute_cleanliness(
                    rows,
                    definition=definition,
                    alias_checker=lambda value, field: resolver.is_alias_spelling(
                        value, domain="test_widget", field=field
                    ),
                )
                defect_total = result["missing"] + result["invalid"] + result["inconsistent"]
                assert defect_total <= result["scored_cell_count"] == 3
                weight = Decimal(result["missing"] + result["inconsistent"] + 2 * result["invalid"])
                expected = max(
                    Decimal(0),
                    Decimal(100) * (Decimal(1) - weight / Decimal(3)),
                ).quantize(Decimal("0.1"))
                assert result["score"] == str(expected)
                checked += 1
    assert checked == 64


def test_X_29_load_spec_checksum_is_deterministic_and_sorts_map_keys() -> None:
    definition = _widget_definition()
    spec_one = build_load_spec(
        definition=definition,
        mapping={"b": "name", "a": "code"},
        recipes=[{"op": "trim", "fields": ["code"]}],
        resolved_aliases={},
        options={"mode": "CREATE", "price": Decimal("1.50")},
    )
    spec_two = build_load_spec(
        definition=definition,
        mapping={"a": "code", "b": "name"},
        recipes=[{"op": "trim", "fields": ["code"]}],
        resolved_aliases={},
        options={"price": Decimal("1.50"), "mode": "CREATE"},
    )
    assert load_spec_checksum(spec_one) == load_spec_checksum(spec_two)
    # Recipe order is preserved in the snapshot and changes the checksum.
    spec_reordered = build_load_spec(
        definition=definition,
        mapping={"a": "code", "b": "name"},
        recipes=[{"op": "case", "mode": "upper"}, {"op": "trim", "fields": ["code"]}],
        resolved_aliases={},
        options={"mode": "CREATE"},
    )
    spec_other_order = build_load_spec(
        definition=definition,
        mapping={"a": "code", "b": "name"},
        recipes=[{"op": "trim", "fields": ["code"]}, {"op": "case", "mode": "upper"}],
        resolved_aliases={},
        options={"mode": "CREATE"},
    )
    assert load_spec_checksum(spec_reordered) != load_spec_checksum(spec_other_order)
    # Decimals render as strings and dates in ISO form in canonical JSON.
    from datetime import date

    rendered = canonical_json({"amount": Decimal("2.500"), "when": date(2026, 12, 30)})
    assert rendered == '{"amount":"2.500","when":"2026-12-30"}'


@pytest.mark.parametrize("prefix", ["=", "+", "-", "@"])
@pytest.mark.parametrize("leading", ["", " ", "\t", " \r\n", "\n  "])
def test_DL_02_issue_csv_neutralises_spreadsheet_formulas_property(
    prefix: str, leading: str
) -> None:
    raw = f"{leading}{prefix}2+3"
    assert spreadsheet_safe(raw) == "'" + raw
    assert spreadsheet_safe("plain text") == "plain text"
    assert spreadsheet_safe(4) == 4


def test_DL_02_issue_csv_preserves_genuine_numeric_fields() -> None:
    csv_text = "".join(
        iter_issue_csv(
            [
                LoadIssue(
                    kind=LoadIssueKind.INVALID_VALUE,
                    source_row=12,
                    field="code",
                    before="=bad",
                    message="=formula",
                )
            ]
        )
    )
    rows = list(csv.reader(io.StringIO(csv_text)))
    assert rows[0][0] == "source_row"
    assert rows[1][0] == "12"  # numeric source row stays numeric/unquoted text
    assert rows[1][5] == "'=bad"
    assert rows[1][7] == "'=formula"


# ---------------------------------------------------------------------------
# Database-backed session tests
# ---------------------------------------------------------------------------


def test_DL_01_session_contains_independent_file_children(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    db_session.commit()
    first = _add_file(service, load_session.id, b"code,name,quantity,country_code\nA,x,1,US\n")
    second = _add_file(
        service,
        load_session.id,
        b"code,name,quantity,country_code\nB,y,2,GB\n",
        file_name="second.csv",
    )
    db_session.commit()
    assert first.id != second.id
    assert first.session_id == second.session_id == load_session.id
    assert [f.position for f in service.list_files(load_session.id)] == [0, 1]
    assert first.source_checksum != second.source_checksum

    other = _service(db_session, import_registry, actor_ctx=_actor("someone-else"))
    with pytest.raises(LoadSessionNotFound):
        other.get_session(load_session.id)


def test_DL_01_session_change_invalidates_validation(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, b"code,name,quantity,country_code\nA,x,1,US\n")
    db_session.commit()
    service.validate_file(load_session.id, load_file.id)
    db_session.commit()
    assert load_file.status == "VALIDATED"
    assert load_file.plan_checksum is not None
    revision = load_file.revision

    service.set_mapping(load_session.id, load_file.id, recipes=[{"op": "trim"}])
    db_session.commit()
    assert load_file.revision == revision + 1
    assert load_file.status in {"UPLOADED", "PROFILED"}
    assert load_file.plan_checksum is None
    assert load_file.execution_plan is None


def test_DL_01_profile_endpoint_data_has_no_score(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store())
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, b"code,name\n A , x \nB,y\n")
    db_session.commit()
    profile = service.profile_file(load_session.id, load_file.id)
    assert profile["code"]["unique_count"] == 2
    assert all("score" not in entry for entry in profile.values())


def test_DL_06_update_accepts_subset_columns_and_blank_clears(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    store.records["A"] = {
        "code": "A",
        "name": "Old",
        "quantity": Decimal("5"),
        "country_code": "US",
    }
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    subset = _add_file(service, load_session.id, b"code,quantity\nA,7\n", mode=ImportMode.UPDATE)
    db_session.commit()
    service.validate_file(load_session.id, subset.id)
    db_session.commit()
    assert subset.status == "VALIDATED"
    operations = (subset.execution_plan or {})["operations"]
    assert operations[0]["operation"] == "update"
    assert operations[0]["before"] == {"quantity": "5"}
    assert operations[0]["after"] == {"quantity": "7"}

    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    assert store.records["A"]["quantity"] == Decimal("7")
    assert store.records["A"]["name"] == "Old"  # omitted stayed unchanged

    second_session = service.create_session()
    blank_file = _add_file(service, second_session.id, b"code,name\nA,\n", mode=ImportMode.UPDATE)
    assert blank_file.status == "UPLOADED"
    db_session.commit()
    result = service.commit_session(second_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    assert store.records["A"]["name"] is None  # blank nullable cleared


def test_DL_06_commit_rejects_master_execution_plan_mismatch(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    store.records["A"] = {"code": "A", "name": "Old", "quantity": Decimal("5")}
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, b"code,quantity\nA,7\n", mode=ImportMode.UPDATE)
    db_session.commit()
    service.validate_file(load_session.id, load_file.id)
    db_session.commit()
    assert load_file.status == "VALIDATED"

    store.records["A"]["quantity"] = Decimal("9")  # changed since validation
    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id == load_file.id
    assert result.batches == []
    kinds = [issue.get("kind") for issue in result.issues]
    assert "PLAN_MISMATCH" in kinds
    assert store.records["A"]["quantity"] == Decimal("9")
    assert store.calls == []


def test_X_29_same_file_and_load_spec_replays_original_batch(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    content = b"code,name,quantity,country_code\nA,x,1,US\n"

    first_session = service.create_session()
    first_file = _add_file(service, first_session.id, content)
    assert first_file.status == "UPLOADED"
    db_session.commit()
    first_result = service.commit_session(first_session.id)
    db_session.commit()
    assert first_result.failed_file_id is None
    first_batch = first_result.batches[0]
    assert store.calls == [("CREATE", "A")]

    second_session = service.create_session()
    second_file = _add_file(service, second_session.id, content)
    db_session.commit()
    second_result = service.commit_session(second_session.id)
    db_session.commit()
    assert second_result.failed_file_id is None
    assert second_result.batches[0].id == first_batch.id  # replay, no second writes
    assert store.calls == [("CREATE", "A")]
    assert second_file.status == "COMMITTED"
    assert second_file.import_batch_id == first_batch.id
    assert second_file.raw_content is None


def test_X_29_changed_load_spec_does_not_replay_original_batch(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    store.records["A"] = {"code": "A", "name": "Old", "quantity": Decimal("5")}
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    content = b"code,quantity\nA,7\n"

    first_session = service.create_session()
    _add_file(service, first_session.id, content, mode=ImportMode.UPDATE)
    db_session.commit()
    first_result = service.commit_session(first_session.id)
    db_session.commit()
    first_batch = first_result.batches[0]

    second_session = service.create_session()
    second_file = _add_file(service, second_session.id, content, mode=ImportMode.UPDATE)
    db_session.commit()
    service.set_mapping(second_session.id, second_file.id, recipes=[{"op": "trim"}])
    db_session.commit()
    second_result = service.commit_session(second_session.id)
    db_session.commit()
    assert second_result.failed_file_id is None
    assert second_result.batches[0].id != first_batch.id
    assert second_result.batches[0].load_spec_checksum != first_batch.load_spec_checksum


def test_DL_06_any_create_makes_batch_not_reversible(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    _add_file(service, load_session.id, b"code,name,quantity,country_code\nA,x,1,US\n")
    db_session.commit()
    result = service.commit_session(load_session.id)
    db_session.commit()
    batch = result.batches[0]

    with pytest.raises(BatchNotReversibleError) as excinfo:
        reverse_batch(db_session, batch, registry=import_registry, actor="tester-load")
    assert excinfo.value.code == "BATCH_NOT_REVERSIBLE"
    assert excinfo.value.status_code == 409
    assert "A" in store.records  # created row was not deleted/deactivated


def test_DL_06_update_only_batch_is_reversible(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    store.records["A"] = {"code": "A", "name": "Old", "quantity": Decimal("5")}
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    _add_file(service, load_session.id, b"code,quantity\nA,7\n", mode=ImportMode.UPDATE)
    db_session.commit()
    result = service.commit_session(load_session.id)
    db_session.commit()
    assert store.records["A"]["quantity"] == Decimal("7")

    outcome = reverse_batch(
        db_session, result.batches[0], registry=import_registry, actor="tester-load"
    )
    db_session.commit()
    assert outcome["reversed"] is True
    assert store.records["A"]["quantity"] == Decimal("5")
    assert "reversal" in (result.batches[0].summary or {})


def test_DL_06_reversal_refuses_later_edit_conflict_atomically(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    store.records["A"] = {"code": "A", "name": "Old", "quantity": Decimal("5")}
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    _add_file(service, load_session.id, b"code,quantity\nA,7\n", mode=ImportMode.UPDATE)
    db_session.commit()
    result = service.commit_session(load_session.id)
    db_session.commit()

    store.records["A"]["quantity"] = Decimal("99")  # later edit
    with pytest.raises(ConflictError) as excinfo:
        reverse_batch(db_session, result.batches[0], registry=import_registry, actor="tester-load")
    assert (excinfo.value.details or {}).get("error_code") == "REVERSAL_CONFLICT"
    assert store.records["A"]["quantity"] == Decimal("99")  # nothing reverted


def _parent_references(parsed: dict[str, object]) -> tuple[tuple[str, tuple[object, ...]], ...]:
    return (("test_parent", (parsed.get("parent_code"),)),)


def test_DL_05_missing_parent_is_skipped_warning_and_later_files_commit(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    parent_store = _Store()
    child_store = _Store()
    _plannable_definition(import_registry, parent_store, key="test_parent")
    _plannable_definition(
        import_registry,
        child_store,
        key="test_child",
        dependencies=("test_parent",),
        parent_references_of=_parent_references,
    )
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    _add_file(
        service,
        load_session.id,
        b"code,name,quantity,country_code\nP1,one,1,US\nP2,two,2,US\n",
        definition_key="test_parent",
        file_name="parents.csv",
    )
    child_file = _add_file(
        service,
        load_session.id,
        b"code,parent_code,name\nC1,P1,one\nC2,PX,missing\nC3,P2,three\n",
        definition_key="test_child",
        file_name="children.csv",
    )
    db_session.commit()
    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    assert len(result.batches) == 2
    assert set(child_store.records) == {"C1", "C3"}
    assert child_file.status == "COMMITTED"
    assert child_file.skip_count == 1
    assert child_file.warning_count == 1
    kinds = [issue.get("kind") for issue in child_file.issues]
    assert "PARENT_MISSING_SKIPPED" in kinds


def test_DL_05_child_failure_preserves_parents_and_blocks_later_files(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    parent_store = _Store()
    child_store = _Store()
    _plannable_definition(import_registry, parent_store, key="test_parent")
    _plannable_definition(
        import_registry,
        child_store,
        key="test_child",
        dependencies=("test_parent",),
        parent_references_of=_parent_references,
    )
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    _add_file(
        service,
        load_session.id,
        b"code,name,quantity,country_code\nP1,one,1,US\n",
        definition_key="test_parent",
        file_name="parents.csv",
    )
    bad_child = _add_file(
        service,
        load_session.id,
        b"code,parent_code,name\nC1,P1,one\nC1,P1,duplicate\n",
        definition_key="test_child",
        file_name="bad-children.csv",
    )
    later_child = _add_file(
        service,
        load_session.id,
        b"code,parent_code,name\nC9,P1,later\n",
        definition_key="test_child",
        file_name="later-children.csv",
    )
    db_session.commit()
    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id == bad_child.id
    assert later_child.id in result.blocked_file_ids
    assert len(result.batches) == 1  # committed parent intact
    assert result.batches[0].definition_key == "test_parent"
    assert set(parent_store.records) == {"P1"}
    assert child_store.records == {}
    db_session.refresh(later_child)
    assert later_child.status != "COMMITTED"
    assert later_child.import_batch_id is None


def test_DL_01_raw_upload_clears_on_commit_and_discard(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store())
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    committed = _add_file(service, load_session.id, b"code,name,quantity,country_code\nA,x,1,US\n")
    discarded = _add_file(
        service,
        load_session.id,
        b"code,name,quantity,country_code\nB,y,2,US\n",
        file_name="discard.csv",
    )
    db_session.commit()
    service.discard_file(load_session.id, discarded.id)
    db_session.commit()
    assert discarded.raw_content is None
    assert discarded.status == "DISCARDED"

    result = service.commit_session(load_session.id)
    db_session.commit()
    assert result.failed_file_id is None
    assert committed.raw_content is None
    assert committed.status == "COMMITTED"


def test_DL_01_uncommitted_file_expires_and_committed_files_survive(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store())
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    committed = _add_file(service, load_session.id, b"code,name,quantity,country_code\nA,x,1,US\n")
    db_session.commit()
    service.commit_session(load_session.id)
    db_session.commit()
    assert committed.status == "COMMITTED"

    stale_session = service.create_session()
    stale = _add_file(
        service,
        stale_session.id,
        b"code,name,quantity,country_code\nB,y,2,US\n",
        file_name="stale.csv",
    )
    db_session.commit()
    stale.last_touched_at = datetime.now(UTC) - timedelta(days=8)
    committed.last_touched_at = datetime.now(UTC) - timedelta(days=8)
    db_session.commit()

    purged = service.purge_expired(now=datetime.now(UTC))
    db_session.commit()
    assert purged == 1  # only the uncommitted stale file is purged
    remaining = service.list_files(load_session.id)
    assert [f.id for f in remaining] == [committed.id]  # committed file untouched
    assert service.get_session(stale_session.id).status == "EXPIRED"


def test_DL_01_migration_set_file_cap_and_upload_cap_are_enforced(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store())
    capped = _service(
        db_session,
        import_registry,
        settings=_settings(import_max_files_per_session=1),
    )
    load_session = capped.create_session()
    _add_file(capped, load_session.id, b"code\nA\n")
    db_session.commit()
    with pytest.raises(LoadLimitExceeded):
        _add_file(capped, load_session.id, b"code\nB\n")

    tiny = _service(
        db_session,
        import_registry,
        settings=_settings(import_max_upload_bytes=8),
    )
    other_session = tiny.create_session()
    with pytest.raises(LoadLimitExceeded):
        _add_file(tiny, other_session.id, b"code,name,quantity\nA,x,1\n")
    assert tiny.list_files(other_session.id) == []  # partial upload not persisted


def test_DL_02_issue_cap_fails_validation_without_truncation(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store())
    service = _service(
        db_session,
        import_registry,
        settings=_settings(import_max_issues_per_file=3),
    )
    load_session = service.create_session()
    rows = b"code,name,quantity,country_code\n" + b",x,1,US\n" * 4
    load_file = _add_file(service, load_session.id, rows)
    db_session.commit()
    service.validate_file(load_session.id, load_file.id)
    db_session.commit()
    assert load_file.status == "FAILED"
    assert len(load_file.issues) == 3
    assert load_file.issues[-1]["kind"] == "LIMIT_EXCEEDED"
    assert "without truncating silently" in load_file.issues[-1]["message"]


def test_DL_03_mapping_profiles_are_shared_company_wide_and_audited(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store())
    suffix = uuid.uuid4().hex[:8]
    creator = _service(db_session, import_registry, actor_ctx=_actor("profile-creator"))
    profile = creator.create_mapping_profile(
        definition_key="test_widget",
        source_system=f"Sage-{suffix}",
        name=f"Widgets-{suffix}",
        mapping={"Code": "code"},
        recipes=[{"op": "trim"}],
    )
    db_session.commit()

    other = _service(db_session, import_registry, actor_ctx=_actor("profile-reader"))
    visible = other.list_mapping_profiles("test_widget")
    assert profile.id in {p.id for p in visible}

    load_session = creator.create_session()
    load_file = _add_file(creator, load_session.id, b"code,name,quantity,country_code\nA,x,1,US\n")
    db_session.commit()
    creator.set_mapping(load_session.id, load_file.id, profile_id=profile.id)
    db_session.commit()
    assert load_file.mapping == {"Code": "code"}
    assert load_file.recipes == [{"op": "trim"}]

    creator.update_mapping_profile(profile.id, recipes=[{"op": "case", "mode": "upper"}])
    db_session.commit()
    assert load_file.recipes == [{"op": "trim"}]  # pinned snapshot unchanged

    audits = (
        db_session.execute(
            select(AuditEvent).where(
                AuditEvent.entity_type == "IMPORT_MAPPING_PROFILE",
                AuditEvent.entity_id == str(profile.id),
            )
        )
        .scalars()
        .all()
    )
    assert {a.action for a in audits} >= {
        "import.mapping_profile.created",
        "import.mapping_profile.updated",
    }


def test_DL_03_user_alias_edits_are_audited_and_resolve(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    store = _Store()
    domain = f"test_widget_{uuid.uuid4().hex[:6]}"
    _plannable_definition(import_registry, store)
    service = _service(db_session, import_registry)
    service.upsert_alias(domain=domain, alias="ZZ", canonical="US")
    db_session.commit()
    audit = (
        db_session.execute(select(AuditEvent).where(AuditEvent.action == "import.alias.created"))
        .scalars()
        .all()
    )
    assert any("ZZ" in str(a.after_values) for a in audit)

    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, b"code,name,quantity,country_code\nA,x,1,USA\n")
    db_session.commit()
    service.validate_file(load_session.id, load_file.id)
    db_session.commit()
    assert load_file.status == "VALIDATED"
    kinds = [issue.get("kind") for issue in load_file.issues]
    assert "ALIAS_RESOLVED" in kinds
    operations = (load_file.execution_plan or {})["operations"]
    assert operations[0]["values"]["country_code"] == "US"


def test_DL_06_barcodes_are_create_only(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store(), create_only=True)
    service = _service(db_session, import_registry)
    load_session = service.create_session()
    load_file = _add_file(service, load_session.id, b"code\nA\n", mode=ImportMode.UPDATE)
    db_session.commit()
    service.validate_file(load_session.id, load_file.id)
    db_session.commit()
    assert load_file.status == "FAILED"
    assert "MODE_NOT_ALLOWED" in [i.get("kind") for i in load_file.issues]


def test_X_29_legacy_journal_and_cutover_replay_is_preserved(
    db_session: Session, import_registry: ImportDefinitionRegistry
) -> None:
    _plannable_definition(import_registry, _Store())
    service = ImportBatchService(db_session, registry=import_registry, actor="tester")
    content = b"code,name,quantity,country_code\nA,x,1,US\n"
    first = service.execute(
        definition_key="test_widget",
        mode=ImportMode.CREATE,
        file_name="legacy.csv",
        content=content,
    )
    db_session.commit()
    second = service.execute(
        definition_key="test_widget",
        mode=ImportMode.CREATE,
        file_name="legacy.csv",
        content=content,
    )
    db_session.commit()
    assert first.batch is not None and second.batch is not None
    assert second.replay is True
    assert second.batch.id == first.batch.id
    assert first.batch.load_spec_checksum == ""


def test_DL_01_session_lifecycle_through_api(
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    store = _Store()
    _plannable_definition(import_registry, store)

    created = db_client.post("/api/v1/imports/sessions", headers={"Idempotency-Key": "sess-1"})
    assert created.status_code == 201
    session_id = created.json()["id"]

    added = db_client.post(
        f"/api/v1/imports/sessions/{session_id}/files"
        "?definition=test_widget&mode=CREATE&file_name=widgets.csv",
        content=b"code,name,quantity,country_code\nA,x,1,US\n",
        headers={"Idempotency-Key": "sess-file-1", "Content-Type": "text/csv"},
    )
    assert added.status_code == 201
    file_id = added.json()["id"]

    profiled = db_client.post(
        f"/api/v1/imports/sessions/{session_id}/files/{file_id}/profile",
        headers={"Idempotency-Key": "sess-profile-1"},
    )
    assert profiled.status_code == 200
    assert "score" not in str(profiled.json()["column_profile"])

    validated = db_client.post(
        f"/api/v1/imports/sessions/{session_id}/files/{file_id}/validate",
        headers={"Idempotency-Key": "sess-validate-1"},
    )
    assert validated.status_code == 200
    assert validated.json()["status"] == "VALIDATED"

    committed = db_client.post(
        f"/api/v1/imports/sessions/{session_id}/commit",
        headers={"Idempotency-Key": "sess-commit-1"},
    )
    assert committed.status_code == 200
    payload = committed.json()
    assert payload["failed_file_id"] is None
    assert payload["batches"][0]["status"] == "COMMITTED"
    assert store.records["A"]["code"] == "A"

    fetched = db_client.get(f"/api/v1/imports/sessions/{session_id}")
    assert fetched.status_code == 200
    assert fetched.json()["status"] == "COMMITTED"
    assert "raw_content" not in fetched.json()["files"][0]

    with Session(platform_engine) as check:
        assert check.execute(select(func.count()).select_from(ImportBatch)).scalar_one() == 1


def _limited_actor(*permissions: str) -> ActorContext:
    return ActorContext(
        user_id=uuid.UUID(int=1),
        login="platform-test",
        display_name="Platform test",
        permissions=frozenset(permissions),
    )


def test_X_14_batch_list_filters_rows_and_totals_by_entity_view(
    db_client: TestClient,
    platform_engine: Engine,
    import_registry: ImportDefinitionRegistry,
) -> None:
    import_registry.register(_widget_definition(view_permission="catalog:product:view"))
    with Session(platform_engine, expire_on_commit=False) as seed:
        widget_batch = ImportBatch(
            definition_key="test_widget",
            mode="CREATE",
            file_name="widgets.csv",
            checksum="a" * 64,
            status="COMMITTED",
            actor="tester",
        )
        legacy_batch = ImportBatch(
            definition_key="journal",
            mode="CREATE",
            file_name="journal.csv",
            checksum="b" * 64,
            status="COMMITTED",
            actor="tester",
        )
        seed.add_all([widget_batch, legacy_batch])
        seed.commit()
        widget_id, legacy_id = widget_batch.id, legacy_batch.id

    application = cast(FastAPI, db_client.app)
    try:
        # imports:run but no entity view: widget batch hidden everywhere,
        # the legacy journal batch (no view mapping) stays visible.
        application.dependency_overrides[require_authenticated] = lambda: _limited_actor(
            "imports:run"
        )
        listing = db_client.get("/api/v1/imports")
        assert listing.status_code == 200
        body = listing.json()
        assert body["pagination"]["total"] == 1
        assert [item["id"] for item in body["data"]] == [str(legacy_id)]

        denied = db_client.get(f"/api/v1/imports/{widget_id}")
        assert denied.status_code == 403

        # Without imports:run at all the load centre is closed.
        application.dependency_overrides[require_authenticated] = lambda: _limited_actor(
            "catalog:product:view"
        )
        assert db_client.get("/api/v1/imports").status_code == 403
        assert db_client.get("/api/v1/imports/definitions").status_code == 403
    finally:
        application.dependency_overrides.pop(require_authenticated, None)
