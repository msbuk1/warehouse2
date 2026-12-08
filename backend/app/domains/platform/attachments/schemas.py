"""API schemas for attachments (X-31, X-32)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

AttachmentStatus = Literal["ACTIVE", "SUPERSEDED"]


class AttachmentOut(BaseModel):
    """Attachment metadata; deliberately no URL or storage path (X-32)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    sha256: str
    original_filename: str
    mime_type: str
    byte_size: int
    record_type: str
    record_id: uuid.UUID
    status: AttachmentStatus
    supersedes_id: uuid.UUID | None = None
    supersede_reason: str | None = None
    uploader_id: uuid.UUID
    uploader: str
    created_at: datetime
    updated_at: datetime


class CleanupStatusOut(BaseModel):
    """Most recent completed cleanup run; nulls when it has never run."""

    last_run_at: datetime | None = None
    orphans_removed: int | None = None
    missing_files: int = 0
