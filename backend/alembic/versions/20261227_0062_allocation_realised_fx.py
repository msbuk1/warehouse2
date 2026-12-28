"""Feature 32 slice 4a: allocation realised FX columns (32C).

Revision ID: 20261227_0062
Revises: 20261227_0061
Create Date: 2026-12-27

Adds the payment header rate columns (32C D-C1), the base-currency twins
that slice 4 measures allocations against, and ``party_credit.currency_code``
— twelve columns across five tables, no new tables, so
``MASTER_DATA_TABLES`` is unchanged:

- ``payment``: ``exchange_rate`` / ``rate_source`` / ``forward_contract_ref``
  (the document rate pattern, D-B3 checks included) and ``amount_base``;
- ``payment_allocation``: ``amount_base`` (booked base released from the
  target invoice) and ``funding_base`` (base consumed from the funding
  source) — the two sides whose difference *is* the realised FX (D-C2);
- ``party_credit``: ``currency_code``, the frozen origin ``exchange_rate``
  and ``amount_base`` (D-C7);
- ``sales_invoice`` (credit-note rows): ``applied_amount_base`` /
  ``unapplied_amount_base`` (D-C8);
- ``write_off_allocation``: ``amount_base`` (D-C10).

Every existing row is GBP at rate 1, so each twin is backfilled from its
document-currency value before it is made NOT NULL (32B section 11
mechanics); the two credit-note twins keep their ``0`` server default for
rows written after this migration. The downgrade drops the twelve columns
and the three payment checks in reverse — no table, seed or account is
touched (5180 / 5185 stay with migration 0060).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261227_0062"
down_revision: str | None = "20261227_0061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# table -> document-currency columns that gain a ``_base`` twin.
_TWIN_TABLES: dict[str, tuple[str, ...]] = {
    "payment": ("amount",),
    "payment_allocation": ("amount",),
    "party_credit": ("amount",),
    "sales_invoice": ("applied_amount", "unapplied_amount"),
    "write_off_allocation": ("amount",),
}

# The three rate checks on the payment header, named as on every other
# document table (32B D-B3).
_RATE_CHECKS = (
    ("exchange_rate_positive", "exchange_rate IS NULL OR exchange_rate > 0"),
    (
        "rate_source_allowed",
        "rate_source IS NULL OR rate_source IN ('FEED', 'MANUAL', 'FORWARD')",
    ),
    ("forward_ref_consistent", "forward_contract_ref IS NULL OR rate_source = 'FORWARD'"),
)


def upgrade() -> None:
    bind = op.get_bind()

    # 1. Payment header rate fields (32C D-C1): the document rate pattern,
    #    resolved at the payment's resolved cash/accounting date.
    op.add_column("payment", sa.Column("exchange_rate", sa.Numeric(28, 12), nullable=True))
    op.add_column("payment", sa.Column("rate_source", sa.String(10), nullable=True))
    op.add_column("payment", sa.Column("forward_contract_ref", sa.String(50), nullable=True))
    for name, expression in _RATE_CHECKS:
        op.create_check_constraint(name, "payment", expression)

    # 2. Party credit: the origin currency and its frozen rate (32C D-C7).
    op.add_column(
        "party_credit",
        sa.Column(
            "currency_code",
            sa.String(3),
            nullable=False,
            server_default=sa.text("'GBP'"),
        ),
    )
    op.create_check_constraint(
        "currency_code_format", "party_credit", "currency_code ~ '^[A-Z]{3}$'"
    )
    op.add_column("party_credit", sa.Column("exchange_rate", sa.Numeric(28, 12), nullable=True))

    # 3. Base-currency twins: add, backfill from the document-currency value
    #    (valid because every existing row is GBP at rate 1), then NOT NULL.
    #    The two credit-note twins keep their ``0`` server default for rows
    #    written after this migration (32C D-C8 fills them at issue).
    for table, fields in _TWIN_TABLES.items():
        for field in fields:
            twin = f"{field}_base"
            if table == "sales_invoice":
                op.add_column(
                    table,
                    sa.Column(
                        twin,
                        sa.Numeric(18, 4),
                        nullable=False,
                        server_default=sa.text("0"),
                    ),
                )
            else:
                op.add_column(table, sa.Column(twin, sa.Numeric(18, 4), nullable=True))
            bind.execute(sa.text(f"UPDATE {table} SET {twin} = {field}"))
            if table != "sales_invoice":
                op.alter_column(table, twin, nullable=False)

    # 4. ``payment_allocation.funding_base`` has no document-currency
    #    counterpart: it is the base consumed from the funding source, so it
    #    is added on its own and backfilled from ``amount`` like the rest.
    op.add_column(
        "payment_allocation", sa.Column("funding_base", sa.Numeric(18, 4), nullable=True)
    )
    bind.execute(sa.text("UPDATE payment_allocation SET funding_base = amount"))
    op.alter_column("payment_allocation", "funding_base", nullable=False)


def downgrade() -> None:
    # Reverse of the upgrade: the funding base first, then the twins, then
    # the party-credit rate fields and the payment header rate fields.
    op.drop_column("payment_allocation", "funding_base")

    for table, fields in _TWIN_TABLES.items():
        for field in fields:
            op.drop_column(table, f"{field}_base")

    op.drop_column("party_credit", "exchange_rate")
    op.drop_constraint("currency_code_format", "party_credit", type_="check")
    op.drop_column("party_credit", "currency_code")

    for name, _expression in _RATE_CHECKS:
        op.drop_constraint(name, "payment", type_="check")
    op.drop_column("payment", "forward_contract_ref")
    op.drop_column("payment", "rate_source")
    op.drop_column("payment", "exchange_rate")
