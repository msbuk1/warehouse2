"""SMTP document emailing: settings singleton, email outbox, message templates.

Revision ID: 20261226_0056
Revises: 20261226_0055
Create Date: 2026-12-26

Creates ``company_email_setting`` (singleton SMTP configuration with the
password encrypted at rest) and ``email_outbox`` (one row per queued document
send), plus the three seeded ``message_template`` rows for sales invoices,
statements and sales acknowledgements. Downgrade removes the seeded rows and
drops both tables.
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "20261226_0056"
down_revision: str | None = "20261226_0055"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TEMPLATES: tuple[tuple[str, str, str], ...] = (
    (
        "email.sales_invoice",
        "Invoice {{document_number}}",
        (
            "Dear {{partner_name}},\n\n"
            "Please find attached invoice {{document_number}} for {{amount_due}}, "
            "due on {{due_date}}.\n\n"
            "Kind regards"
        ),
    ),
    (
        "email.statement",
        "Statement of account {{document_number}}",
        (
            "Dear {{partner_name}},\n\n"
            "Please find attached your statement {{document_number}} with a closing "
            "balance of {{amount_due}} as at {{due_date}}.\n\n"
            "Kind regards"
        ),
    ),
    (
        "email.sales_acknowledgement",
        "Order acknowledgement {{document_number}}",
        (
            "Dear {{partner_name}},\n\n"
            "Please find attached our acknowledgement of order {{document_number}} "
            "for {{amount_due}}, required by {{due_date}}.\n\n"
            "Kind regards"
        ),
    ),
)


def upgrade() -> None:
    op.create_table(
        "company_email_setting",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("host", sa.String(length=255), nullable=False),
        sa.Column("port", sa.Integer(), server_default=sa.text("587"), nullable=False),
        sa.Column(
            "tls_mode",
            sa.String(length=10),
            server_default=sa.text("'STARTTLS'"),
            nullable=False,
        ),
        sa.Column("username", sa.String(length=255), nullable=True),
        sa.Column("password_encrypted", sa.String(length=2048), nullable=True),
        sa.Column("from_address", sa.String(length=255), nullable=False),
        sa.Column(
            "from_name",
            sa.String(length=200),
            server_default=sa.text("''"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "id = 1",
            name=op.f("ck_company_email_setting_singleton_row"),
        ),
        sa.CheckConstraint(
            "port BETWEEN 1 AND 65535",
            name=op.f("ck_company_email_setting_port_range"),
        ),
        sa.CheckConstraint(
            "tls_mode IN ('NONE', 'STARTTLS', 'TLS')",
            name=op.f("ck_company_email_setting_tls_mode_allowed"),
        ),
        sa.CheckConstraint(
            "password_encrypted IS NULL OR password_encrypted LIKE 'enc:v1:%'",
            name=op.f("ck_company_email_setting_password_encrypted"),
        ),
        sa.CheckConstraint(
            "version >= 1",
            name=op.f("ck_company_email_setting_version_positive"),
        ),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name=op.f("ck_company_email_setting_created_by_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name=op.f("ck_company_email_setting_updated_by_present"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_company_email_setting")),
    )

    op.create_table(
        "email_outbox",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("document_type", sa.String(length=30), nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("partner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("to_address", sa.String(length=255), nullable=False),
        sa.Column("subject", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("attachment_sha256", sa.String(length=64), nullable=False),
        sa.Column("attachment_filename", sa.String(length=255), nullable=False),
        sa.Column("attachment_byte_size", sa.BigInteger(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=10),
            server_default=sa.text("'QUEUED'"),
            nullable=False,
        ),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("job_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_by", sa.String(length=100), nullable=False),
        sa.Column("updated_by", sa.String(length=100), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "document_type IN ('SALES_INVOICE', 'STATEMENT', 'SALES_ACKNOWLEDGEMENT')",
            name=op.f("ck_email_outbox_document_type_allowed"),
        ),
        sa.CheckConstraint(
            "status IN ('QUEUED', 'SENT', 'FAILED')",
            name=op.f("ck_email_outbox_status_allowed"),
        ),
        sa.CheckConstraint(
            "attempts >= 0",
            name=op.f("ck_email_outbox_attempts_non_negative"),
        ),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name=op.f("ck_email_outbox_created_by_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name=op.f("ck_email_outbox_updated_by_present"),
        ),
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["job.id"],
            name=op.f("fk_email_outbox_job_id_job"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_email_outbox")),
    )
    op.create_index(
        "ix_email_outbox_status_next_attempt",
        "email_outbox",
        ["status", "next_attempt_at"],
        unique=False,
    )
    op.create_index(
        "ix_email_outbox_document",
        "email_outbox",
        ["document_type", "document_id"],
        unique=False,
    )
    op.create_index(
        "uq_email_outbox_queued_document",
        "email_outbox",
        ["document_type", "document_id"],
        unique=True,
        postgresql_where=sa.text("status = 'QUEUED'"),
    )
    op.create_index("ix_email_outbox_job_id", "email_outbox", ["job_id"], unique=False)

    message_template_table = sa.table(
        "message_template",
        sa.column("id", postgresql.UUID(as_uuid=True)),
        sa.column("code", sa.String),
        sa.column("subject", sa.String),
        sa.column("body", sa.Text),
        sa.column("is_active", sa.Boolean),
        sa.column("version", sa.Integer),
        sa.column("created_by", sa.String),
        sa.column("updated_by", sa.String),
    )
    op.bulk_insert(
        message_template_table,
        [
            {
                "id": uuid.uuid4(),
                "code": code,
                "subject": subject,
                "body": body,
                "is_active": True,
                "version": 1,
                "created_by": "system",
                "updated_by": "system",
            }
            for code, subject, body in _TEMPLATES
        ],
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            "DELETE FROM message_template WHERE code IN "
            "('email.sales_invoice', 'email.statement', 'email.sales_acknowledgement')"
        )
    )
    op.drop_table("email_outbox")
    op.drop_table("company_email_setting")
