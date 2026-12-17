"""Feature 22 chunk 1 core tests (QRY-01...QRY-05, QRY-08, QRY-09).

Execution tests run through the dedicated read-only reporting role against
the test database; the session fixture re-grants the approved views after
``platform_engine`` has rebuilt the schema (grants are lost when views are
recreated). Skipped only when no reporting DSN is configured at all.
"""

from __future__ import annotations

import re
import uuid

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.domains.identity.models import AppUser, Role, RolePermission
from app.domains.identity.policy import (
    ADMINISTRATOR_CODE,
    BREAK_GLASS_CODE,
    PERMISSION_CATALOGUE,
    QUERY_REPORT_PERMISSIONS,
    REPORTING_CODE,
    ROLE_DEFINITIONS,
    ROLE_PERMISSION_BUNDLES,
)
from app.domains.platform.models import AuditEvent
from app.domains.reporting.models import QueryRun
from app.domains.reporting.querywriter import (
    APPROVED_VIEWS,
    BuilderDefinition,
    QueryBlockedError,
    QueryExecutionError,
    QueryTimeoutError,
    QueryWriterService,
    compile_builder,
    introspect_views,
    validate_raw_sql,
    view_schema,
)


@pytest.fixture(scope="session")
def reporting_role_grants(platform_engine: Engine) -> str | None:
    dsn = get_settings().test_reporting_database_dsn
    if not dsn:
        return None
    username = make_url(dsn).username
    database = make_url(platform_engine.url).database
    if not username or not re.fullmatch(r"[a-z_][a-z0-9_]*", username):
        return None
    if not database or not re.fullmatch(r"[a-z_][a-z0-9_]*", database):
        return None
    views = ", ".join(APPROVED_VIEWS)
    with platform_engine.begin() as connection:
        connection.execute(text(f'GRANT CONNECT ON DATABASE "{database}" TO {username}'))
        connection.execute(text(f"GRANT USAGE ON SCHEMA public TO {username}"))
        connection.execute(text(f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {username}"))
        connection.execute(text(f"GRANT SELECT ON {views} TO {username}"))
    return dsn


def _actor(session: Session) -> tuple[uuid.UUID, str]:
    user = session.execute(select(AppUser).where(AppUser.login == "admin")).scalar_one()
    return user.id, user.login


def _service(session: Session, **overrides: object) -> QueryWriterService:
    settings = get_settings().model_copy(update=overrides or None)
    return QueryWriterService(session, settings)


# --- QRY-01: access is limited to the dedicated reporting role ------------


def test_QRY_01_query_access_requires_reporting_permission() -> None:
    codes = {item.code for item in PERMISSION_CATALOGUE}
    assert codes >= QUERY_REPORT_PERMISSIONS
    assert ROLE_PERMISSION_BUNDLES[REPORTING_CODE] == QUERY_REPORT_PERMISSIONS
    assert not (ROLE_PERMISSION_BUNDLES[ADMINISTRATOR_CODE] & QUERY_REPORT_PERMISSIONS)
    assert not (ROLE_PERMISSION_BUNDLES[BREAK_GLASS_CODE] & QUERY_REPORT_PERMISSIONS)
    definition = next(d for d in ROLE_DEFINITIONS if d["code"] == REPORTING_CODE)
    assert definition["is_system"] is True
    assert definition["requires_mfa"] is True


def test_QRY_01_seeded_reporting_role_holds_only_query_scopes(
    reporting_session: Session,
) -> None:
    role = reporting_session.execute(select(Role).where(Role.code == REPORTING_CODE)).scalar_one()
    linked = {
        rp.permission.code
        for rp in reporting_session.execute(
            select(RolePermission).where(RolePermission.role_id == role.id)
        ).scalars()
    }
    assert linked == set(QUERY_REPORT_PERMISSIONS)


# --- QRY-02: the visual builder is parameterised and view-bound -----------


def test_QRY_02_visual_builder_uses_bound_parameters(reporting_session: Session) -> None:
    views = introspect_views(reporting_session)
    compiled = compile_builder(
        BuilderDefinition(
            view="reporting_journal_lines",
            fields=["account_code", "debit"],
            filters=[
                {"field": "account_code", "operator": "contains", "value": "SALE%_x"},
                {"field": "debit", "operator": "gte", "value": "10.50"},
            ],
            sort=[{"key": "debit", "direction": "desc"}],
        ),
        views,
        effective_limit=25,
    )
    assert "SALE" not in compiled.sql
    assert "10.50" not in compiled.sql
    assert "%(" in compiled.sql
    assert any("SALE\\%\\_x" in str(v) for v in compiled.params.values())
    assert compiled.columns == ["account_code", "debit"]


def test_QRY_02_visual_builder_rejects_unapproved_view(
    reporting_session: Session,
) -> None:
    views = introspect_views(reporting_session)
    with pytest.raises(QueryBlockedError):
        compile_builder(
            BuilderDefinition(view="app_user", fields=["login"]),
            views,
            effective_limit=10,
        )
    with pytest.raises(QueryBlockedError):
        compile_builder(
            BuilderDefinition(view="reporting_journal_lines", fields=["no_such_field"]),
            views,
            effective_limit=10,
        )


def test_QRY_02_visual_builder_grouping_rules(reporting_session: Session) -> None:
    views = introspect_views(reporting_session)
    compiled = compile_builder(
        BuilderDefinition(
            view="reporting_account_daily_balances",
            group_by=["account_code"],
            aggregates=[{"field": "total_debit", "function": "sum"}],
        ),
        views,
        effective_limit=10,
    )
    assert compiled.columns == ["account_code", "sum_total_debit"]
    with pytest.raises(QueryBlockedError):
        compile_builder(
            BuilderDefinition(
                view="reporting_journal_lines",
                group_by=["dimensions"],
                aggregates=[{"field": "debit", "function": "sum"}],
            ),
            views,
            effective_limit=10,
        )
    with pytest.raises(QueryBlockedError):
        compile_builder(
            BuilderDefinition(
                view="reporting_account_daily_balances",
                aggregates=[{"field": "account_code", "function": "sum"}],
            ),
            views,
            effective_limit=10,
        )


def test_QRY_02_builder_runs_through_reporting_role(
    reporting_session: Session, reporting_role_grants: str | None
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    actor_id, label = _actor(reporting_session)
    result = _service(reporting_session).run_builder(
        actor_user_id=actor_id,
        actor_label=label,
        definition=BuilderDefinition(
            view="reporting_account_daily_balances",
            fields=["account_code", "total_debit"],
        ),
    )
    assert result.run.outcome == "SUCCEEDED"
    assert result.columns == ["account_code", "total_debit"]


# --- QRY-03: raw SQL accepts one SELECT/WITH and rejects the rest ---------


def test_QRY_03_raw_sql_allows_select_and_with() -> None:
    assert validate_raw_sql("SELECT account_code FROM reporting_journal_lines").placeholders == []
    validation = validate_raw_sql("WITH s AS (SELECT 1 AS n) SELECT n FROM s WHERE n > :min_n")
    assert validation.placeholders == ["min_n"]
    assert validate_raw_sql("SELECT 'a;b' AS note FROM reporting_stock_balances").statement
    assert validate_raw_sql("SELECT 1 FROM reporting_stock_balances;").statement.endswith(
        "reporting_stock_balances"
    )


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO reporting_stock_balances VALUES (1)",
        "SELECT 1 FROM reporting_stock_balances; DELETE FROM reporting_stock_balances",
        "SELECT 1 FROM reporting_stock_balances -- hide the rest",
        "SELECT * INTO tmp FROM reporting_stock_balances",
        "WITH x AS (DELETE FROM reporting_stock_balances RETURNING 1) SELECT * FROM x",
        "DROP TABLE reporting_stock_balances",
        "SELECT pg_read_file('/etc/passwd') FROM reporting_stock_balances",
    ],
)
def test_QRY_03_raw_sql_rejects_dml_ddl_and_multiple_statements(sql: str) -> None:
    with pytest.raises(QueryBlockedError):
        validate_raw_sql(sql)


# --- QRY-09: schema marks key columns so the builder can hide them --------


def test_QRY_09_query_schema_marks_id_columns_as_keys(reporting_session: Session) -> None:
    views = introspect_views(reporting_session)
    by_view = {name: {col.name: col for col in cols} for name, cols in views.items()}
    assert by_view["reporting_sales_invoice_lines"]["customer_id"].is_key is True
    assert by_view["reporting_sales_invoice_lines"]["product_id"].is_key is True
    assert by_view["reporting_sales_invoice_lines"]["customer_code"].is_key is False
    assert by_view["reporting_sales_invoice_lines"]["product_name"].is_key is False
    assert by_view["reporting_journal_lines"]["account_id"].is_key is True
    assert by_view["reporting_journal_lines"]["dimension_value_ids"].is_key is True
    assert by_view["reporting_journal_lines"]["dimension_value_names"].is_key is False
    assert by_view["reporting_purchase_invoice_lines"]["debit_note_ids"].is_key is True
    assert by_view["reporting_purchase_invoice_lines"]["debit_note_numbers"].is_key is False
    assert by_view["reporting_sales_order_lines"]["sales_order_id"].is_key is True
    assert by_view["reporting_sales_order_lines"]["document_number"].is_key is False
    assert by_view["reporting_purchase_order_lines"]["purchase_order_id"].is_key is True
    assert by_view["reporting_goods_receipt_lines"]["goods_receipt_id"].is_key is True
    assert by_view["reporting_shipment_lines"]["shipment_id"].is_key is True
    assert by_view["reporting_shipment_lines"]["line_number"].is_key is False
    for cols in views.values():
        for col in cols:
            expected = col.data_type == "uuid" or col.name.endswith("_ids")
            assert col.is_key is expected, col

    schema = view_schema(views)
    assert schema
    assert all("is_key" in column for cols in schema.values() for column in cols)
    schema_by_name = {col["name"]: col for col in schema["reporting_sales_invoice_lines"]}
    assert schema_by_name["customer_id"]["is_key"] is True
    assert schema_by_name["customer_code"]["is_key"] is False
    assert schema_by_name["product_name"]["is_key"] is False

    # Builder compile still accepts an explicitly selected key field.
    compiled = compile_builder(
        BuilderDefinition(
            view="reporting_sales_invoice_lines",
            fields=["customer_id", "customer_code"],
        ),
        views,
        effective_limit=10,
    )
    assert compiled.columns == ["customer_id", "customer_code"]
    assert '"customer_id"' in compiled.sql


def test_QRY_09_reporting_role_can_select_all_approved_views(
    reporting_session: Session, reporting_role_grants: str | None
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    actor_id, label = _actor(reporting_session)
    for view in APPROVED_VIEWS:
        result = _service(reporting_session).run_raw(
            actor_user_id=actor_id,
            actor_label=label,
            sql=f"SELECT COUNT(*) AS n FROM {view}",
        )
        assert result.run.outcome == "SUCCEEDED", (view, result.run.error_message)
    assert len(APPROVED_VIEWS) == 11


# --- QRY-08: only approved views are reachable ----------------------------


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT * FROM app_user",
        "SELECT * FROM public.app_user",
        "SELECT * FROM audit_event",
        "SELECT * FROM supplier_bank_details",
        "SELECT * FROM pg_catalog.pg_roles",
        "SELECT * FROM other_schema.reporting_journal_lines",
        "SELECT * FROM reporting_stock_movements JOIN bank_account ON true",
    ],
)
def test_QRY_08_query_can_only_reference_approved_views(sql: str) -> None:
    with pytest.raises(QueryBlockedError):
        validate_raw_sql(sql)


def test_QRY_03_raw_sql_cannot_read_identity_or_bank_tables() -> None:
    with pytest.raises(QueryBlockedError):
        validate_raw_sql("SELECT login FROM app_user")


# --- QRY-04: read-only role, timeout and row cap --------------------------


def test_QRY_04_runs_use_read_only_reporting_role(
    reporting_session: Session, reporting_role_grants: str | None
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    actor_id, label = _actor(reporting_session)
    result = _service(reporting_session).run_raw(
        actor_user_id=actor_id,
        actor_label=label,
        sql="SELECT current_user AS db_user, :who AS who",
        params={"who": "tester"},
    )
    assert result.rows == [{"db_user": "warehouse2_reporting", "who": "tester"}]
    # The run record must carry the bound parameter, never result rows.
    assert result.run.params == {"who": "tester"}


def test_QRY_04_statement_timeout_is_enforced(
    reporting_session: Session, reporting_role_grants: str | None
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    actor_id, label = _actor(reporting_session)
    service = _service(reporting_session, query_timeout_ms=100)
    with pytest.raises(QueryTimeoutError):
        service.run_raw(
            actor_user_id=actor_id, actor_label=label, sql="SELECT pg_sleep(2) AS slept"
        )
    runs = (
        reporting_session.execute(select(QueryRun).where(QueryRun.outcome == "TIMEOUT"))
        .scalars()
        .all()
    )
    assert len(runs) == 1


def test_QRY_04_row_cap_is_enforced(
    reporting_session: Session, reporting_role_grants: str | None
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    actor_id, label = _actor(reporting_session)
    result = _service(reporting_session).run_raw(
        actor_user_id=actor_id,
        actor_label=label,
        sql="WITH s AS (SELECT generate_series(1, 100) AS n) SELECT n FROM s ORDER BY n",
        limit=5,
    )
    assert [row["n"] for row in result.rows] == [1, 2, 3, 4, 5]
    assert result.truncated is True
    assert result.run.row_count == 5


def test_QRY_04_non_read_only_connection_is_refused(
    reporting_session: Session, platform_engine: Engine
) -> None:
    actor_id, label = _actor(reporting_session)
    app_dsn = platform_engine.url.render_as_string(hide_password=False)
    service = QueryWriterService(reporting_session, get_settings(), reporting_dsn=app_dsn)
    with pytest.raises(QueryExecutionError) as excinfo:
        service.run_raw(
            actor_user_id=actor_id,
            actor_label=label,
            sql="SELECT 1 AS one FROM reporting_stock_balances",
        )
    assert excinfo.value.code == "NOT_READ_ONLY"


def test_QRY_08_reporting_role_grants_block_sensitive_tables_and_writes(
    reporting_role_grants: str | None,
) -> None:
    """Deployment check: the role is read-only and cannot read excluded tables."""

    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    import psycopg

    dsn = reporting_role_grants.replace("postgresql+psycopg://", "postgresql://", 1)
    # Autocommit isolates each expected error so the next probe still runs.
    with psycopg.connect(dsn, autocommit=True) as connection, connection.cursor() as cursor:
        cursor.execute("SELECT current_setting('default_transaction_read_only')")
        read_only_row = cursor.fetchone()
        assert read_only_row is not None and read_only_row[0] == "on"
        cursor.execute("SELECT current_setting('statement_timeout')")
        timeout_row = cursor.fetchone()
        assert timeout_row is not None
        assert str(timeout_row[0]) not in ("0", "0s", "0ms")
        cursor.execute("SELECT current_user")
        role_row = cursor.fetchone()
        assert role_row is not None and role_row[0] == "warehouse2_reporting"

        # Sensitive tables are refused by grants, not only by the validator.
        for table in (
            "app_user",
            "user_session",
            "mfa_credential",
            "audit_event",
            "bank_account",
            "supplier_bank_details",
            "customer_bank_details",
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                cursor.execute(f'SELECT * FROM "{table}" LIMIT 1')

        # Writes are refused by the read-only transaction setting (base tables,
        # since some views are not directly updatable).
        for statement in (
            "INSERT INTO app_user (id) VALUES (gen_random_uuid())",
            "UPDATE app_user SET login = login",
            "DELETE FROM app_user",
            "TRUNCATE public.app_user",
            "CREATE TABLE public.reporting_role_probe (id int)",
        ):
            with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
                cursor.execute(statement)


# --- QRY-05: every run is audited, including blocked statements -----------


def test_QRY_05_every_run_is_audited(
    reporting_session: Session, reporting_role_grants: str | None
) -> None:
    if reporting_role_grants is None:
        pytest.skip("no reporting DSN configured")
    actor_id, label = _actor(reporting_session)
    _service(reporting_session).run_raw(
        actor_user_id=actor_id,
        actor_label=label,
        sql="SELECT 1 AS one FROM reporting_stock_balances",
    )
    events = (
        reporting_session.execute(
            select(AuditEvent).where(AuditEvent.action == "query.run_succeeded")
        )
        .scalars()
        .all()
    )
    assert len(events) == 1
    assert events[0].entity_type == "query_run"
    assert events[0].after_values is not None
    assert "rows" not in str(events[0].after_values).lower().replace("row_count", "")


def test_QRY_05_blocked_statement_is_audited(reporting_session: Session) -> None:
    actor_id, label = _actor(reporting_session)
    with pytest.raises(QueryBlockedError):
        _service(reporting_session).run_raw(
            actor_user_id=actor_id,
            actor_label=label,
            sql="DELETE FROM reporting_stock_balances",
        )
    run = reporting_session.execute(select(QueryRun)).scalar_one()
    assert run.outcome == "BLOCKED"
    assert run.error_code == "NOT_A_SELECT"
    events = (
        reporting_session.execute(
            select(AuditEvent).where(AuditEvent.action == "query.run_blocked")
        )
        .scalars()
        .all()
    )
    assert len(events) == 1
    assert events[0].entity_id == str(run.id)


def test_QRY_05_not_configured_is_recorded_blocked(reporting_session: Session) -> None:
    actor_id, label = _actor(reporting_session)
    settings = get_settings().model_copy(
        update={
            "reporting_database_url": None,
            "test_reporting_database_url": None,
            "environment": "local",
        }
    )
    service = QueryWriterService(reporting_session, settings)
    with pytest.raises(QueryBlockedError) as excinfo:
        service.run_raw(
            actor_user_id=actor_id,
            actor_label=label,
            sql="SELECT 1 AS one FROM reporting_stock_balances",
        )
    assert excinfo.value.code == "NOT_CONFIGURED"
