"""Record the document creator on approval requests.

Revision ID: 20261206_0007
Revises: 20261206_0006
Create Date: 2026-12-06

Segregation of duties compares the deciding actor with the user who actually
created the document, not with a self-declared requester. Existing rows are
backfilled from the requester's login where that login still exists.

The column is nullable so the upgrade can run against an existing database;
new approval requests always supply it and the service rejects a request
without a known creator.

The upgrade also removes ``approvals:thresholds:manage`` from the FINANCE
role. The versioned seed owns the catalogue, but applying the migration alone
must not leave a finance user able to weaken their own approval control.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0007"
down_revision: str | None = "20261206_0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "approval",
        sa.Column(
            "document_created_by_user_id",
            postgresql.UUID(as_uuid=True),
            nullable=True,
        ),
    )
    op.create_foreign_key(
        "fk_approval_document_created_by_user_id_app_user",
        "approval",
        "app_user",
        ["document_created_by_user_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_approval_document_created_by",
        "approval",
        ["document_created_by_user_id"],
    )
    op.execute(
        "UPDATE approval AS a "
        "SET document_created_by_user_id = u.id "
        "FROM app_user AS u "
        "WHERE lower(u.login) = lower(a.requested_by)"
    )
    op.execute(
        "DELETE FROM role_permission AS rp "
        "USING role AS r "
        "WHERE rp.role_id = r.id "
        "AND r.code = 'FINANCE' "
        "AND rp.permission_code = 'approvals:thresholds:manage'"
    )


def downgrade() -> None:
    op.execute(
        "INSERT INTO role_permission (role_id, permission_code) "
        "SELECT r.id, 'approvals:thresholds:manage' "
        "FROM role AS r "
        "WHERE r.code = 'FINANCE' "
        "AND EXISTS ("
        "SELECT 1 FROM permission AS p "
        "WHERE p.code = 'approvals:thresholds:manage'"
        ") "
        "ON CONFLICT DO NOTHING"
    )
    op.drop_index("ix_approval_document_created_by", table_name="approval")
    op.drop_constraint(
        "fk_approval_document_created_by_user_id_app_user",
        "approval",
        type_="foreignkey",
    )
    op.drop_column("approval", "document_created_by_user_id")
