"""Limit the threshold scope to administrators and clear forged creators.

Revision ID: 20261206_0009
Revises: 20261206_0008
Create Date: 2026-12-06

Migration 0007 removed ``approvals:thresholds:manage`` from the FINANCE role
only. Explicit user grants and custom roles kept the scope, so a non-finance
user could still weaken the approval control. This revision removes it from
every role except ADMINISTRATOR and from every explicit user grant. The seed
and the services enforce the same rule, and only an administrator can hold the
scope.

The same cleanup removes ``inventory:count:approve`` from the OPERATIONS role.
The versioned seed splits that duty onto the SUPERVISOR role; removing it here
means an existing database cannot keep the conflicting bundle until the seed
is run.

Migration 0007 also backfilled ``approval.document_created_by_user_id`` with
the requester's user id. That was wrong for legacy rows: the requester is not
necessarily the document's creator. This revision sets the creator to NULL
where it equals the requester because the true creator is unknown. The
approval service treats an unknown creator as requiring an explicit
segregation override before a decision.

The creator cleanup cannot be undone: the original (incorrect) backfill value
is not worth restoring. The role permission removals are restored to FINANCE
and OPERATIONS on downgrade for symmetry with 0007 and the previous seed;
custom role and direct grants are not restorable.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261206_0009"
down_revision: str | None = "20261206_0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_THRESHOLD_SCOPE = "approvals:thresholds:manage"


def upgrade() -> None:
    op.execute(
        "DELETE FROM role_permission AS rp "
        "USING role AS r "
        "WHERE rp.role_id = r.id "
        "AND r.code <> 'ADMINISTRATOR' "
        f"AND rp.permission_code = '{_THRESHOLD_SCOPE}'"
    )
    op.execute(f"DELETE FROM user_permission WHERE permission_code = '{_THRESHOLD_SCOPE}'")
    op.execute(
        "DELETE FROM role_permission AS rp "
        "USING role AS r "
        "WHERE rp.role_id = r.id "
        "AND r.code = 'OPERATIONS' "
        "AND rp.permission_code = 'inventory:count:approve'"
    )
    op.execute(
        "UPDATE approval AS a "
        "SET document_created_by_user_id = NULL "
        "FROM app_user AS u "
        "WHERE lower(u.login) = lower(a.requested_by) "
        "AND a.document_created_by_user_id = u.id"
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
    op.execute(
        "INSERT INTO role_permission (role_id, permission_code) "
        "SELECT r.id, 'inventory:count:approve' "
        "FROM role AS r "
        "WHERE r.code = 'OPERATIONS' "
        "AND EXISTS ("
        "SELECT 1 FROM permission AS p "
        "WHERE p.code = 'inventory:count:approve'"
        ") "
        "ON CONFLICT DO NOTHING"
    )
