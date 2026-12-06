"""Expire pending MFA rotations and keep approval duties out of break-glass.

Revision ID: 20261206_0011
Revises: 20261206_0010
Create Date: 2026-12-06

A staged TOTP rotation now carries ``pending_expires_at``. The old factor stays
confirmed until the new one is verified; an expired staging window is rejected
and cleared instead of waiting forever (X-17).

The BREAK_GLASS bundle also loses one side of every create/approve pair. An
emergency session may operate the business but must not be able to satisfy
segregation of duties by itself (X-15, X-18). The seed and the role service
enforce the same withheld set.

Operations creates each document type that has an approval gate, so it gains
the generic ``approvals:request`` scope that the approval service now requires.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261206_0011"
down_revision: str | None = "20261206_0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_APPROVAL_DUTIES = (
    "purchasing:order:approve",
    "sales:order:approve",
    "purchasing:planned_po:release",
    "inventory:count:approve",
)


def _codes() -> str:
    return ", ".join(f"'{code}'" for code in _APPROVAL_DUTIES)


def upgrade() -> None:
    op.add_column(
        "mfa_credential",
        sa.Column("pending_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    # Give a rotation that was staged before this revision a short grace window
    # rather than leaving it unbounded.
    op.execute(
        "UPDATE mfa_credential "
        "SET pending_expires_at = now() + interval '15 minutes' "
        "WHERE pending_secret IS NOT NULL AND pending_expires_at IS NULL"
    )
    op.execute(
        "DELETE FROM role_permission AS rp "
        "USING role AS r "
        "WHERE rp.role_id = r.id "
        "AND r.code = 'BREAK_GLASS' "
        f"AND rp.permission_code IN ({_codes()})"
    )
    op.execute(
        "INSERT INTO role_permission (role_id, permission_code) "
        "SELECT r.id, 'approvals:request' "
        "FROM role AS r "
        "WHERE r.code = 'OPERATIONS' "
        "ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM role_permission AS rp "
        "USING role AS r "
        "WHERE rp.role_id = r.id "
        "AND r.code = 'OPERATIONS' "
        "AND rp.permission_code = 'approvals:request'"
    )
    op.execute(
        "INSERT INTO role_permission (role_id, permission_code) "
        "SELECT r.id, p.code "
        "FROM role AS r "
        "CROSS JOIN permission AS p "
        "WHERE r.code = 'BREAK_GLASS' "
        f"AND p.code IN ({_codes()}) "
        "ON CONFLICT DO NOTHING"
    )
    op.drop_column("mfa_credential", "pending_expires_at")
