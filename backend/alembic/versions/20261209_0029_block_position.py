"""Block position for document templates (feature 28 enhancement).

Revision ID: 20261209_0029
Revises: 20261209_0028
Create Date: 2026-12-11

Data-only update: set ``position = "right"`` on every totals block in the
stored layout JSON of the four seeded ``document_template`` rows created by
20261209_0028 (deterministic uuid5 ids, identical to
``documents/fields.py``). Totals content alignment (``align``) is unchanged;
``position`` only places the block within its row. No DDL.

Downgrade removes the ``position`` key from totals blocks in those rows,
restoring the exact 0028 shape (the pre-0029 schema rejects unknown keys,
so leaving ``"left"`` behind would not be reversible to 0028 behaviour).
Layouts without ``position`` remain valid and render as left.
"""

from __future__ import annotations

import copy
import uuid
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261209_0029"
down_revision: str | None = "20261209_0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Deterministic ids of the four seeded templates in 20261209_0028
# (uuid5 of "warehouse2.document-template:<type>:<name>", see fields.py).
SEEDED_TEMPLATE_IDS = (
    uuid.UUID("fdea46c5-2e89-54fe-bff1-8d3ed580fae3"),  # Default purchase order
    uuid.UUID("fae879bc-5fc7-5f2a-b81c-5f1d034ef4dd"),  # Default sales order acknowledgement
    uuid.UUID("7d33e390-86ca-5c4a-94dd-5ecfdef568ea"),  # Default putaway label
    uuid.UUID("0be0e250-d51a-5181-b5f5-7555de2c70aa"),  # Default package label
)

_document_template = sa.table(
    "document_template",
    sa.column("id", postgresql.UUID(as_uuid=True)),
    sa.column("layout", postgresql.JSONB),
)


def _set_totals_position(layout: Any, mode: str) -> Any:
    """Return a copy of ``layout`` with totals blocks updated per ``mode``."""
    updated = copy.deepcopy(layout)
    if not isinstance(updated, dict):
        return updated
    sections = updated.get("sections")
    if not isinstance(sections, dict):
        return updated
    for blocks in sections.values():
        if not isinstance(blocks, list):
            continue
        for block in blocks:
            if isinstance(block, dict) and block.get("type") == "totals":
                if mode == "right":
                    block["position"] = "right"
                else:
                    block.pop("position", None)
    return updated


def _apply(mode: str) -> None:
    bind = op.get_bind()
    for template_id in SEEDED_TEMPLATE_IDS:
        row = bind.execute(
            sa.select(_document_template.c.layout).where(_document_template.c.id == template_id)
        ).first()
        if row is None:
            continue
        new_layout = _set_totals_position(row[0], mode)
        if new_layout != row[0]:
            bind.execute(
                sa.update(_document_template)
                .where(_document_template.c.id == template_id)
                .values(layout=new_layout)
            )


def upgrade() -> None:
    _apply("right")


def downgrade() -> None:
    _apply("remove")
