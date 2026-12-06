"""Make ``audit_event`` append-only at the database boundary.

Revision ID: 20261206_0004
Revises: 20261206_0003
Create Date: 2026-12-06

The ORM listeners in ``app.domains.platform.audit`` reject updates and deletes
through SQLAlchemy, but core SQL bypasses them. The trigger enforces the same
rule for every connection. Only ``UPDATE`` and ``DELETE`` are guarded;
``TRUNCATE`` is left available for test and maintenance fixtures, and inserts
are the only supported write.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261206_0004"
down_revision: str | None = "20261206_0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION prevent_audit_event_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            RAISE EXCEPTION 'audit_event is append-only: % is not allowed', TG_OP
                USING ERRCODE = 'integrity_constraint_violation';
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER audit_event_append_only
        BEFORE UPDATE OR DELETE ON audit_event
        FOR EACH ROW EXECUTE FUNCTION prevent_audit_event_mutation()
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS audit_event_append_only ON audit_event")
    op.execute("DROP FUNCTION IF EXISTS prevent_audit_event_mutation()")
