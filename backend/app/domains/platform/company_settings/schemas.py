"""Request and response models for company settings."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from app.domains.platform.company_settings.models import MAX_HELP_URL_LENGTH


class CompanySettingsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    help_url: str | None
    version: int


class CompanySettingsUpdateRequest(BaseModel):
    """Null or blank text removes the help address."""

    model_config = ConfigDict(extra="forbid")

    help_url: str | None = Field(max_length=MAX_HELP_URL_LENGTH)
