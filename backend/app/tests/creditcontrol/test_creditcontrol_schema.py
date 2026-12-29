"""Credit-control schema tests (feature 25, chunk 1).

Covers the catalogue .13 permission grants, the migration-0043 seed shape
exactly one active policy with 1/7/14-day steps on the default template
(the fixture mirror reseeds after truncate; the round-trip test below
verifies the real migration seed), the single-active partial unique index,
and the base->head migration round trip.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.domains.finance.creditcontrol.models import (
    MessageTemplate,
    ReminderPolicy,
    ReminderPolicyStep,
)
from app.domains.identity.policy import (
    FINANCE_CODE,
    OPERATIONS_CODE,
    PERMISSION_CATALOGUE_VERSION,
    ROLE_PERMISSION_BUNDLES,
    SUPERVISOR_CODE,
    VIEWER_CODE,
)
from app.tests.creditcontrol.conftest import DEFAULT_POLICY_NAME, DEFAULT_TEMPLATE_CODE

ALL_SIX = {
    "sales:statements:view",
    "sales:statements:run",
    "sales:creditcontrol:view",
    "sales:creditcontrol:manage",
    "sales:reminder:suggest",
    "sales:reminder:release",
}


def test_creditcontrol_permission_catalogue_13_grants() -> None:
    assert PERMISSION_CATALOGUE_VERSION == "2026-12-29.21"
    assert ROLE_PERMISSION_BUNDLES[FINANCE_CODE] >= ALL_SIX
    operations = ROLE_PERMISSION_BUNDLES[OPERATIONS_CODE]
    assert {
        "sales:statements:view",
        "sales:statements:run",
        "sales:creditcontrol:view",
        "sales:reminder:suggest",
    } <= operations
    assert "sales:creditcontrol:manage" not in operations
    assert "sales:reminder:release" not in operations
    supervisor = ROLE_PERMISSION_BUNDLES[SUPERVISOR_CODE]
    assert {
        "sales:statements:view",
        "sales:creditcontrol:view",
        "sales:creditcontrol:manage",
    } <= supervisor
    assert "sales:statements:run" not in supervisor
    assert ALL_SIX.isdisjoint(ROLE_PERMISSION_BUNDLES[VIEWER_CODE])


def test_seeded_single_active_policy_steps_and_template(
    creditcontrol_session: Session,
) -> None:
    session = creditcontrol_session
    active_policies = list(
        session.execute(select(ReminderPolicy).where(ReminderPolicy.is_active.is_(True)))
        .scalars()
        .all()
    )
    assert len(active_policies) == 1
    policy = active_policies[0]
    assert policy.name == DEFAULT_POLICY_NAME

    steps = list(
        session.execute(
            select(ReminderPolicyStep)
            .where(ReminderPolicyStep.policy_id == policy.id)
            .order_by(ReminderPolicyStep.days_overdue)
        )
        .scalars()
        .all()
    )
    assert [step.days_overdue for step in steps] == [1, 7, 14]
    assert [step.interval_days for step in steps] == [7, 7, 7]
    assert all(step.is_active for step in steps)

    template = session.get(MessageTemplate, steps[0].template_id)
    assert template is not None
    assert template.code == DEFAULT_TEMPLATE_CODE
    assert template.is_active is True
    for merge_field in (
        "{{customer_name}}",
        "{{closing_balance}}",
        "{{overdue_amount}}",
        "{{oldest_due_date}}",
        "{{statement_period}}",
    ):
        assert merge_field in template.body
    assert all(step.template_id == template.id for step in steps)


def test_second_active_policy_violates_partial_unique(
    creditcontrol_session: Session,
) -> None:
    session = creditcontrol_session
    session.add(
        ReminderPolicy(
            name="Second Active",
            is_active=True,
            version=1,
            created_by="system",
            updated_by="system",
        )
    )
    with pytest.raises(IntegrityError):
        session.flush()
    session.rollback()


def test_migration_0043_round_trip_seeds(test_database_url: str, platform_engine: Engine) -> None:
    """Downgrade to 0042 drops the tables; upgrade to head restores seeds."""
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine

    _ = platform_engine  # fixtures have migrated base->head for this session
    backend_dir = Path(__file__).resolve().parents[3]
    config = Config(str(backend_dir / "alembic.ini"))
    config.set_main_option("script_location", str(backend_dir / "alembic"))
    dummy_url = os.environ["WAREHOUSE2_DATABASE_URL"]
    os.environ["WAREHOUSE2_DATABASE_URL"] = test_database_url
    from app.core.config import get_settings

    get_settings.cache_clear()
    engine = create_engine(test_database_url)
    try:
        command.downgrade(config, "20261215_0042")
        with engine.connect() as connection:
            remaining = connection.execute(
                text(
                    "SELECT COUNT(*) FROM information_schema.tables "
                    "WHERE table_name = 'reminder_policy'"
                )
            ).scalar_one()
        assert remaining == 0

        command.upgrade(config, "head")
        with engine.connect() as connection:
            active_count = connection.execute(
                text("SELECT COUNT(*) FROM reminder_policy WHERE is_active")
            ).scalar_one()
            policy_name = connection.execute(
                text("SELECT name FROM reminder_policy WHERE is_active")
            ).scalar_one()
            days = [
                row[0]
                for row in connection.execute(
                    text("SELECT days_overdue FROM reminder_policy_step ORDER BY days_overdue")
                ).all()
            ]
            # Scoped to the 0044 seed: migration 20261226_0056 adds three more
            # message_template rows (email.sales_invoice / statement /
            # sales_acknowledgement), so the table is no longer a singleton.
            template_code = connection.execute(
                text("SELECT code FROM message_template WHERE code = :code"),
                {"code": DEFAULT_TEMPLATE_CODE},
            ).scalar_one()
            total_policies = connection.execute(
                text("SELECT COUNT(*) FROM reminder_policy")
            ).scalar_one()
        assert active_count == 1
        assert policy_name == DEFAULT_POLICY_NAME
        assert total_policies == 1
        assert days == [1, 7, 14]
        assert template_code == DEFAULT_TEMPLATE_CODE
    finally:
        try:
            command.downgrade(config, "base")
            command.upgrade(config, "head")
        finally:
            engine.dispose()
            os.environ["WAREHOUSE2_DATABASE_URL"] = dummy_url
            get_settings.cache_clear()
