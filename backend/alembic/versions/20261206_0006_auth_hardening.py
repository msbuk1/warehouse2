"""Harden authentication: lockout counters, TOTP replay and encrypted secrets.

Revision ID: 20261206_0006
Revises: 20261206_0005
Create Date: 2026-12-06

Adds per-user failed-factor counters and a lockout window, the last accepted
TOTP time step (replay protection), and widens ``mfa_credential.secret`` for an
authenticated ciphertext. Existing plaintext secrets are encrypted in place
with the configured field-encryption key.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261206_0006"
down_revision: str | None = "20261206_0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _cipher() -> object:
    from app.core.config import get_settings
    from app.core.field_crypto import FieldCipher

    return FieldCipher.from_settings(get_settings())


def _encrypt_existing_secrets() -> None:
    cipher = _cipher()
    bind = op.get_bind()
    rows = bind.execute(sa.text("SELECT id, secret FROM mfa_credential")).mappings().all()
    for row in rows:
        secret = str(row["secret"])
        if cipher.is_encrypted(secret):  # type: ignore[attr-defined]
            continue
        bind.execute(
            sa.text("UPDATE mfa_credential SET secret = :secret WHERE id = :id"),
            {"secret": cipher.encrypt(secret), "id": row["id"]},  # type: ignore[attr-defined]
        )


def _decrypt_existing_secrets() -> None:
    cipher = _cipher()
    bind = op.get_bind()
    rows = bind.execute(sa.text("SELECT id, secret FROM mfa_credential")).mappings().all()
    for row in rows:
        secret = str(row["secret"])
        if not cipher.is_encrypted(secret):  # type: ignore[attr-defined]
            continue
        bind.execute(
            sa.text("UPDATE mfa_credential SET secret = :secret WHERE id = :id"),
            {"secret": cipher.decrypt(secret), "id": row["id"]},  # type: ignore[attr-defined]
        )


def upgrade() -> None:
    op.add_column(
        "app_user",
        sa.Column(
            "failed_password_attempts",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.add_column(
        "app_user",
        sa.Column(
            "failed_totp_attempts",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.add_column(
        "app_user",
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "mfa_credential",
        sa.Column("last_used_counter", sa.BigInteger(), nullable=True),
    )
    op.alter_column(
        "mfa_credential",
        "secret",
        existing_type=sa.String(length=64),
        type_=sa.String(length=255),
        existing_nullable=False,
    )
    op.drop_constraint(
        "ck_mfa_credential_secret_length",
        "mfa_credential",
        type_="check",
    )
    _encrypt_existing_secrets()
    op.create_check_constraint(
        "ck_mfa_credential_secret_length",
        "mfa_credential",
        "length(secret) BETWEEN 16 AND 255",
    )


def downgrade() -> None:
    _decrypt_existing_secrets()
    op.drop_constraint(
        "ck_mfa_credential_secret_length",
        "mfa_credential",
        type_="check",
    )
    op.alter_column(
        "mfa_credential",
        "secret",
        existing_type=sa.String(length=255),
        type_=sa.String(length=64),
        existing_nullable=False,
    )
    op.create_check_constraint(
        "ck_mfa_credential_secret_length",
        "mfa_credential",
        "length(secret) BETWEEN 16 AND 64",
    )
    op.drop_column("mfa_credential", "last_used_counter")
    op.drop_column("app_user", "locked_until")
    op.drop_column("app_user", "failed_totp_attempts")
    op.drop_column("app_user", "failed_password_attempts")
