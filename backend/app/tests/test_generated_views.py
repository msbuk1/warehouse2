"""Generated reporting views match the field catalogue (INS-07, feature 40).

Top level on purpose, like ``test_field_catalogue``: any backend change runs
these checks, so an Open field cannot be declared without its migration.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import Connection, Engine, text

from app.domains.reporting import view_builder
from app.domains.reporting.field_catalogue import RecordTypeSpec, Sensitivity
from app.domains.reporting.querywriter import APPROVED_VIEWS
from app.domains.reporting.record_types import RECORD_TYPES
from app.domains.reporting.view_builder import (
    ExistingView,
    ViewBuildError,
    migration_source,
    read_view,
    select_sql,
    view_columns,
    view_comment,
    view_name,
)

_BACKEND_DIR = Path(__file__).resolve().parents[2]
_CUSTOMER = RECORD_TYPES["customer"]

every_generated_view = pytest.mark.parametrize(
    "record",
    [record for record in RECORD_TYPES.values() if record.view_name],
    ids=lambda record: record.key,
)


@pytest.fixture()
def connection(platform_engine: Engine) -> Iterator[Connection]:
    with platform_engine.connect() as open_connection:
        yield open_connection
        open_connection.rollback()


def _migration(existing: dict[str, ExistingView]) -> str:
    return migration_source(
        [_CUSTOMER],
        existing,
        revision="20270101_9999",
        down_revision="20270101_9998",
        created=date(2027, 1, 1),
    )


@every_generated_view
def test_INS_07_database_view_matches_declaration(
    record: RecordTypeSpec, connection: Connection
) -> None:
    stored = read_view(connection, view_name(record))

    assert stored is not None, "generate the view: python -m app.domains.reporting.view_builder"
    assert set(stored.columns) == set(view_columns(record)), "generate a migration for this view"
    # Let PostgreSQL normalise the declared SQL, then compare the two definitions.
    connection.execute(
        text(f"CREATE TEMP VIEW declared_view AS {select_sql(record, stored.columns)}")
    )
    declared = connection.scalar(text("SELECT pg_get_viewdef('declared_view'::regclass)"))
    assert stored.definition == str(declared).strip().rstrip(";")
    assert stored.comment == view_comment(record)


@every_generated_view
def test_INS_07_generated_view_holds_only_open_fields(
    record: RecordTypeSpec, connection: Connection
) -> None:
    stored = read_view(connection, view_name(record))
    withheld = {
        key
        for spec in record.fields
        if spec.sensitivity is not Sensitivity.OPEN
        for key in (spec.key, *(spec.link.readable_keys if spec.link else ()))
    }

    assert stored is not None
    assert withheld, "this record type has nothing to withhold, so the check proves nothing"
    assert withheld.isdisjoint(stored.columns)


def test_INS_07_new_columns_go_after_the_existing_ones() -> None:
    names = [*view_columns(_CUSTOMER)]
    existing = [name for name in reversed(names) if name != "credit_limit"]
    lines = select_sql(_CUSTOMER, existing).split("\nFROM ")[0].splitlines()[1:]

    assert [line.rstrip(",").split(" AS ")[1] for line in lines] == [*existing, "credit_limit"]


def test_INS_07_a_column_is_never_dropped_automatically() -> None:
    with pytest.raises(ViewBuildError, match="would lose old_name"):
        select_sql(_CUSTOMER, ["customer_code", "old_name"])


def test_INS_07_a_document_has_no_generated_view() -> None:
    with pytest.raises(ViewBuildError, match="Sales order has no generated view"):
        view_name(RECORD_TYPES["sales_order"])


def test_INS_07_new_view_migration_creates_and_drops_it() -> None:
    upgrade, downgrade = _migration({}).split("def downgrade()")

    assert "CREATE VIEW reporting_customers AS" in upgrade
    assert "DROP VIEW IF EXISTS reporting_customers" in downgrade
    assert "CREATE VIEW" not in downgrade


def test_INS_07_changed_view_migration_runs_and_restores_the_old_view(
    connection: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Drop one column, then let the generated migration add it back and undo it."""

    current = read_view(connection, "reporting_customers")
    assert current is not None
    kept = [name for name in current.columns if name != "credit_limit"]
    connection.execute(text("ALTER VIEW reporting_customers RENAME TO full_customers"))
    connection.execute(
        text(f"CREATE VIEW reporting_customers AS SELECT {', '.join(kept)} FROM full_customers")
    )
    connection.execute(text("COMMENT ON VIEW reporting_customers IS 'Before the supplier''s day'"))
    before = read_view(connection, "reporting_customers")
    assert before is not None

    source = _migration({"reporting_customers": before})
    assert "CREATE OR REPLACE VIEW reporting_customers" in source
    module: dict[str, object] = {}
    exec(compile(source, "generated_migration", "exec"), module)
    monkeypatch.setitem(module, "op", _Operations(connection))

    module["upgrade"]()  # type: ignore[operator]
    after = read_view(connection, "reporting_customers")
    assert after is not None
    assert after.columns == (*kept, "credit_limit")
    assert after.comment == view_comment(_CUSTOMER)

    module["downgrade"]()  # type: ignore[operator]
    assert read_view(connection, "reporting_customers") == before


class _Operations:
    """Run a migration's statements on the test's own connection."""

    def __init__(self, connection: Connection) -> None:
        self._connection = connection

    def execute(self, sql: str) -> None:
        self._connection.execute(text(sql))


def test_INS_07_command_writes_a_migration_file(
    platform_engine: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(view_builder, "VERSIONS_DIR", tmp_path)
    monkeypatch.setattr(view_builder, "get_engine", lambda: platform_engine)
    arguments = ["supplier", "--revision", "20270101_9999", "--down-revision", "20270101_9998"]

    assert view_builder.main(arguments) == 0
    written = (tmp_path / "20270101_9999_generated_reporting_views.py").read_text(encoding="utf-8")
    assert "CREATE OR REPLACE VIEW reporting_suppliers" in written
    with pytest.raises(FileExistsError):
        view_builder.main(arguments)


def test_INS_07_the_application_never_uses_the_view_builder() -> None:
    users = [
        path.name
        for path in (_BACKEND_DIR / "app").rglob("*.py")
        if "tests" not in path.parts
        and path.name != "view_builder.py"
        and "view_builder" in path.read_text(encoding="utf-8")
    ]

    assert users == []


def test_INS_07_role_script_grants_every_approved_view() -> None:
    script = (_BACKEND_DIR.parent / "docs" / "reporting-role.sql").read_text(encoding="utf-8")
    granted = script.split("GRANT SELECT ON", 1)[1].split("TO warehouse2_reporting", 1)[0]

    assert {name.strip() for name in granted.split(",")} == set(APPROVED_VIEWS)
