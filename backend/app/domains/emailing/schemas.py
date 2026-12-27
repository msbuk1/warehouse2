"""Emailing API schemas: SMTP settings and the document email outbox."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# RFC-ish address shape for the API only (the design says validation is at
# the API, not in the database).
EMAIL_ADDRESS_PATTERN = r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$"


class EmailSettingsOut(BaseModel):
    """The company SMTP settings; the password is never returned."""

    model_config = ConfigDict(from_attributes=True)

    host: str
    port: int
    tls_mode: str
    username: str | None
    from_address: str
    from_name: str
    password_set: bool
    version: int


class EmailSettingsUpdateRequest(BaseModel):
    """Partial SMTP settings update.

    Every field is optional and interpreted through ``model_fields_set``:
    absent leaves the stored value, an explicit ``null`` clears the nullable
    columns (``username`` and write-only ``password``) and is rejected for a
    required column. ``password`` is write-only: present encrypts and stores,
    absent leaves it unchanged, explicitly ``null`` clears it.
    """

    model_config = ConfigDict(extra="forbid")

    host: str | None = Field(default=None, min_length=1, max_length=255)
    port: int | None = Field(default=None, ge=1, le=65535)
    tls_mode: Literal["NONE", "STARTTLS", "TLS"] | None = None
    username: str | None = Field(default=None, max_length=255)
    password: str | None = Field(default=None, min_length=1, max_length=512)
    from_address: str | None = Field(default=None, min_length=3, max_length=255)
    from_name: str | None = Field(default=None, max_length=200)


class EmailTestConnectionOut(BaseModel):
    """A successful SMTP handshake."""

    ok: bool
    tls_mode: str | None = None


class EmailTestConnectionErrorOut(BaseModel):
    """A failed SMTP handshake: a fixed error code, never server text."""

    ok: bool
    error: Literal[
        "connection_refused",
        "auth_failed",
        "timeout",
        "tls_failed",
        "not_configured",
    ]


class EmailOutboxCreateRequest(BaseModel):
    """Queue one document for email; the worker sends it later."""

    model_config = ConfigDict(extra="forbid")

    document_type: str = Field(min_length=1, max_length=30)
    document_id: uuid.UUID
    to: str | None = Field(default=None, max_length=255)


class EmailOutboxOut(BaseModel):
    """One email-outbox row (never the attachment bytes)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_type: str
    document_id: uuid.UUID
    partner_id: uuid.UUID
    to_address: str
    subject: str
    body: str
    attachment_sha256: str
    attachment_filename: str
    attachment_byte_size: int
    status: str
    attempts: int
    next_attempt_at: datetime
    last_error: str | None
    sent_at: datetime | None
    job_id: uuid.UUID
    created_by: str
    updated_by: str
    created_at: datetime
    updated_at: datetime


__all__ = [
    "EMAIL_ADDRESS_PATTERN",
    "EmailOutboxCreateRequest",
    "EmailOutboxOut",
    "EmailSettingsOut",
    "EmailSettingsUpdateRequest",
    "EmailTestConnectionErrorOut",
    "EmailTestConnectionOut",
]
