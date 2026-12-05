"""Platform baseline.

Revision ID: 20261205_0001
Revises:
Create Date: 2026-12-05

Platform baseline only; no domain tables until the canonical model's open
decisions are signed off.
"""

from collections.abc import Sequence

# revision identifiers, used by Alembic.
revision: str = "20261205_0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Platform baseline only: intentionally no-op."""


def downgrade() -> None:
    """Platform baseline only: intentionally no-op."""
