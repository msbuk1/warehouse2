"""Use cases for company settings (UI-08).

Routes call this service; nothing else writes the table. It flushes without
committing, so the route commits the change, its audit event and the
idempotency record together.
"""

from __future__ import annotations

from urllib.parse import urlsplit

from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.platform.audit import AuditService
from app.domains.platform.company_settings.models import CompanySetting


def clean_help_url(value: str | None) -> str | None:
    """Return a full https address, or None when the value is blank."""

    address = (value or "").strip()
    if not address:
        return None
    try:
        parts = urlsplit(address)
        _ = parts.port  # raises ValueError when the port is not a number
        valid = (
            parts.scheme == "https"
            and bool(parts.hostname)
            # A sign-in in the address would be shown to every user.
            and parts.username is None
            and address.isprintable()
            and not any(character.isspace() or character == "\\" for character in address)
        )
    except ValueError:
        valid = False
    if not valid:
        raise UnprocessableError(
            "Enter a full web address starting with https://.", details={"field": "help_url"}
        )
    return "https" + address[len("https") :]


class CompanySettingsService:
    def __init__(self, session: Session) -> None:
        self._session = session

    def get(self) -> CompanySetting:
        return self._session.get_one(CompanySetting, 1)

    def update(
        self, *, actor: str, help_url: str | None, request_id: str | None = None
    ) -> CompanySetting:
        row = self.get()
        before = {"help_url": row.help_url}
        row.help_url = clean_help_url(help_url)
        row.version += 1
        row.updated_by = actor
        self._session.flush()
        AuditService(self._session).record(
            actor=actor,
            action="company.settings_changed",
            entity_type="company_setting",
            entity_id=str(row.id),
            before=before,
            after={"help_url": row.help_url},
            request_id=request_id,
        )
        return row
