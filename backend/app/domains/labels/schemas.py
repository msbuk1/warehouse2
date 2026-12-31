"""Request and response models for labels and languages."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.domains.labels.catalogue import LabelGroup
from app.domains.labels.models import LANGUAGE_CODE_PATTERN

LabelState = Literal["all", "changed", "untranslated", "review"]


class LanguageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    code: str
    name: str
    is_active: bool
    version: int


class LanguageCreateRequest(BaseModel):
    code: str = Field(max_length=12, pattern=LANGUAGE_CODE_PATTERN)
    name: str = Field(min_length=1, max_length=100)


class LanguageUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    is_active: bool | None = None


class LabelTextsOut(BaseModel):
    """Text that differs from built-in English, ready to show."""

    language: str
    texts: dict[str, str]


class LabelScreenOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    area: str | None
    """The name of the area it belongs to, or nothing when it is not a real screen."""


class LabelAreaOut(BaseModel):
    code: str
    name: str


class LabelFiltersOut(BaseModel):
    """What the label list can be filtered by."""

    screens: list[LabelScreenOut]
    areas: list[LabelAreaOut]
    kinds: list[str]


class LabelOut(BaseModel):
    key: str
    area: str
    kind: str
    used_in: list[str]
    screens: list[str]
    """The names of the first few screens that show it."""
    screen_count: int
    group: LabelGroup | None
    """Where it is on the screen asked for: the page itself, a panel, or shared."""
    placeholders: list[str]
    max_length: int
    built_in_english: str
    english: str
    """The English users see now: company English, or built-in English."""
    text: str
    """What a user of this language sees now."""
    default_text: str
    """What Reset to default brings back."""
    is_changed: bool
    is_translated: bool
    needs_review: bool
    version: int | None
    updated_at: datetime | None
    updated_by: str | None


class LabelTextRequest(BaseModel):
    text: str = Field(max_length=2000)


TranslationScope = Literal["missing", "all"]

TranslationOutcome = Literal[
    "added",
    "updated",
    "replaced",
    "kept",
    "unchanged",
    "blank",
    "unknown",
    "outdated",
    "invalid",
    "duplicate",
]


class TranslationEntryOut(BaseModel):
    """What the import does with one entry of a translation file."""

    model_config = ConfigDict(from_attributes=True)

    key: str
    english: str
    text: str
    current_text: str | None
    """The company's text before the import, when there is one."""
    outcome: TranslationOutcome
    reason: str | None


class TranslationImportOut(BaseModel):
    language: str
    is_saved: bool
    """False for a check, which saves nothing."""
    counts: dict[TranslationOutcome, int]
    entries: list[TranslationEntryOut]
    """Entries worth reading, problems first. Unchanged and most blank ones are only counted."""
    entries_total: int
