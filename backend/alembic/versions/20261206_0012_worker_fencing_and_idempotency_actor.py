"""Fence worker claims and scope idempotency keys to the authenticated actor.

Revision ID: 20261206_0012
Revises: 20261206_0011
Create Date: 2026-12-06

Two corrections:

* ``job.claim_token`` is rotated every time a worker claims (or reclaims) a
  job. The finalizing transaction locks the job and verifies the token and
  ``RUNNING`` status before committing, so a worker that lost its lease cannot
  commit the batch or its domain rows.
* ``idempotency_key.actor_id`` records the user that reserved the key. A replay
  is scoped to that actor and a different actor presenting the key conflicts.
  Rows written before this revision have no actor; they cannot be replayed
  because ownership cannot be verified, so a client should use a new key.

``actor_id`` references ``app_user`` so ownership is real. The column is new
and entirely NULL, so the foreign key is added ``NOT VALID`` and validated in
the same revision without scanning existing rows; validating in a second
revision would only add ceremony. The supporting index is created concurrently
outside the migration transaction so it does not block writes. ``ON DELETE SET
NULL`` keeps the key record if a user is ever removed; the row then has no
owner and cannot be replayed.

Both columns are nullable so the migration is reversible without inventing an
owner or a claim for existing rows.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261206_0012"
down_revision: str | None = "20261206_0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FK_NAME = "fk_idempotency_key_actor_id_app_user"
_INDEX_NAME = "ix_idempotency_key_actor_id"


def upgrade() -> None:
    op.add_column(
        "idempotency_key",
        sa.Column("actor_id", postgresql.UUID(as_uuid=True), nullable=True),
        if_not_exists=True,
    )
    op.add_column(
        "job",
        sa.Column("claim_token", postgresql.UUID(as_uuid=True), nullable=True),
        if_not_exists=True,
    )

    op.execute(f"ALTER TABLE idempotency_key DROP CONSTRAINT IF EXISTS {_FK_NAME}")
    op.execute(
        f"""
        ALTER TABLE idempotency_key
        ADD CONSTRAINT {_FK_NAME}
        FOREIGN KEY (actor_id) REFERENCES app_user (id)
        ON DELETE SET NULL
        NOT VALID
        """
    )
    op.execute(f"ALTER TABLE idempotency_key VALIDATE CONSTRAINT {_FK_NAME}")

    with op.get_context().autocommit_block():
        op.create_index(
            _INDEX_NAME,
            "idempotency_key",
            ["actor_id"],
            postgresql_concurrently=True,
            if_not_exists=True,
        )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.drop_index(
            _INDEX_NAME,
            table_name="idempotency_key",
            postgresql_concurrently=True,
            if_exists=True,
        )
    op.drop_constraint(_FK_NAME, "idempotency_key", type_="foreignkey", if_exists=True)
    op.execute("ALTER TABLE job DROP COLUMN IF EXISTS claim_token")
    op.execute("ALTER TABLE idempotency_key DROP COLUMN IF EXISTS actor_id")
