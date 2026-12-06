"""Separate dry-run imports, persist replay headers and block audit TRUNCATE.

Revision ID: 20261206_0010
Revises: 20261206_0009
Create Date: 2026-12-06

Three corrections:

* ``import_batch`` uniqueness now includes ``dry_run``. A queued dry run is a
  validation report and must not block the real import of the same file.
* ``idempotency_key`` stores the response headers (for example ``Location``) so
  a replay reproduces the original 202/201 response exactly.
* ``audit_event`` gains a ``BEFORE TRUNCATE`` statement trigger. The row
  trigger from revision 0004 already rejects ``UPDATE`` and ``DELETE``; this
  closes the remaining ``TRUNCATE`` bypass. Test fixtures disable the statement
  trigger explicitly while they reset the platform tables.

Downgrade removes the duplicate dry-run rows that a real batch already owns
because the old unique key cannot hold both. Dry-run batches are validation
reports, not domain data, so this is the only data loss and it is intentional.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0010"
down_revision: str | None = "20261206_0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_UNIQUE = "uq_import_batch_definition_key_mode_checksum"
_NEW_UNIQUE = "uq_import_batch_definition_key_mode_checksum_dry_run"
_TRUNCATE_TRIGGER = "audit_event_no_truncate"


def upgrade() -> None:
    op.drop_constraint(_OLD_UNIQUE, "import_batch", type_="unique")
    op.create_unique_constraint(
        _NEW_UNIQUE,
        "import_batch",
        ["definition_key", "mode", "checksum", "dry_run"],
    )

    op.add_column(
        "idempotency_key",
        sa.Column(
            "response_headers",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )

    op.execute(
        f"""
        CREATE TRIGGER {_TRUNCATE_TRIGGER}
        BEFORE TRUNCATE ON audit_event
        FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_event_mutation()
        """
    )


def downgrade() -> None:
    op.execute(f"DROP TRIGGER IF EXISTS {_TRUNCATE_TRIGGER} ON audit_event")

    op.drop_column("idempotency_key", "response_headers")

    # The old unique key cannot hold a dry run and a real import of the same
    # file together; keep the real batch and drop its dry-run report.
    op.execute(
        """
        DELETE FROM import_batch AS dry
        USING import_batch AS real
        WHERE dry.dry_run
          AND NOT real.dry_run
          AND dry.definition_key = real.definition_key
          AND dry.mode = real.mode
          AND dry.checksum = real.checksum
        """
    )
    op.drop_constraint(_NEW_UNIQUE, "import_batch", type_="unique")
    op.create_unique_constraint(
        _OLD_UNIQUE,
        "import_batch",
        ["definition_key", "mode", "checksum"],
    )
