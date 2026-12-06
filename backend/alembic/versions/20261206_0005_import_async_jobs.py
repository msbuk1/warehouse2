"""Queue over-limit imports as jobs with their CSV content.

Revision ID: 20261206_0005
Revises: 20261206_0004
Create Date: 2026-12-06

A batch over the synchronous row limit is stored with status ``QUEUED`` and a
linked job. ``content`` holds the raw CSV until the worker processes the batch
and clears it. ``dry_run`` keeps a queued dry run from committing domain rows.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0005"
down_revision: str | None = "20261206_0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_STATUSES_WITH_QUEUED = "status IN ('QUEUED', 'VALIDATING', 'VALIDATED', 'COMMITTED', 'FAILED')"
_STATUSES_WITHOUT_QUEUED = "status IN ('VALIDATING', 'VALIDATED', 'COMMITTED', 'FAILED')"


def upgrade() -> None:
    op.add_column(
        "import_batch",
        sa.Column(
            "dry_run",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.add_column(
        "import_batch",
        sa.Column("content", sa.LargeBinary(), nullable=True),
    )
    op.add_column(
        "import_batch",
        sa.Column("job_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_import_batch_job_id_job",
        "import_batch",
        "job",
        ["job_id"],
        ["id"],
    )
    op.create_unique_constraint(
        "uq_import_batch_job_id",
        "import_batch",
        ["job_id"],
    )
    op.drop_constraint(
        "ck_import_batch_status_allowed",
        "import_batch",
        type_="check",
    )
    op.create_check_constraint(
        "ck_import_batch_status_allowed",
        "import_batch",
        _STATUSES_WITH_QUEUED,
    )


def downgrade() -> None:
    # A batch cannot stay QUEUED once the status is removed from the allowed
    # set; mark it failed rather than deleting the record.
    op.execute("UPDATE import_batch SET status = 'FAILED' WHERE status = 'QUEUED'")
    op.drop_constraint(
        "ck_import_batch_status_allowed",
        "import_batch",
        type_="check",
    )
    op.create_check_constraint(
        "ck_import_batch_status_allowed",
        "import_batch",
        _STATUSES_WITHOUT_QUEUED,
    )
    op.drop_constraint("uq_import_batch_job_id", "import_batch", type_="unique")
    op.drop_constraint(
        "fk_import_batch_job_id_job",
        "import_batch",
        type_="foreignkey",
    )
    op.drop_column("import_batch", "job_id")
    op.drop_column("import_batch", "content")
    op.drop_column("import_batch", "dry_run")
