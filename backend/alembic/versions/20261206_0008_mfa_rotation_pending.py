"""Stage MFA rotations until the new factor is verified.

Revision ID: 20261206_0008
Revises: 20261206_0007
Create Date: 2026-12-06

A rotation writes the replacement secret to ``pending_secret`` and keeps the
confirmed ``secret`` and replay counter active. Verifying the new factor swaps
them in one conditional update. Abandoning a rotation therefore leaves the old
factor required instead of locking the user out or dropping MFA early (X-17).

The upgrade also removes the permanent-access permissions from the BREAK_GLASS
role so an active emergency session cannot mint lasting access (X-18). The
identity routes and services guard the same actions independently.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261206_0008"
down_revision: str | None = "20261206_0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_WITHHELD_FROM_BREAK_GLASS = (
    "identity:users:manage",
    "identity:roles:manage",
    "identity:grants:manage",
    "identity:mfa:reset",
    "identity:sessions:manage",
    "identity:break_glass:request",
    "system:admin",
)


def upgrade() -> None:
    op.add_column(
        "mfa_credential",
        sa.Column("pending_secret", sa.String(length=255), nullable=True),
    )
    op.create_check_constraint(
        "ck_mfa_credential_pending_secret_length",
        "mfa_credential",
        "pending_secret IS NULL OR length(pending_secret) BETWEEN 16 AND 255",
    )
    codes = ", ".join(f"'{code}'" for code in _WITHHELD_FROM_BREAK_GLASS)
    op.execute(
        "DELETE FROM role_permission AS rp "
        "USING role AS r "
        "WHERE rp.role_id = r.id "
        "AND r.code = 'BREAK_GLASS' "
        f"AND rp.permission_code IN ({codes})"
    )


def downgrade() -> None:
    codes = ", ".join(f"'{code}'" for code in _WITHHELD_FROM_BREAK_GLASS)
    op.execute(
        "INSERT INTO role_permission (role_id, permission_code) "
        "SELECT r.id, p.code "
        "FROM role AS r "
        "CROSS JOIN permission AS p "
        "WHERE r.code = 'BREAK_GLASS' "
        f"AND p.code IN ({codes}) "
        "ON CONFLICT DO NOTHING"
    )
    op.drop_constraint(
        "ck_mfa_credential_pending_secret_length",
        "mfa_credential",
        type_="check",
    )
    op.drop_column("mfa_credential", "pending_secret")
