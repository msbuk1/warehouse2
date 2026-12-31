"""Use cases for custom labels and languages (feature 38, UI-04 to UI-07).

Routes call this service; nothing else writes the label tables. It flushes
without committing, so the route commits the change, its audit event and any
idempotency record together.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.domains.labels.catalogue import (
    GROUPS,
    Label,
    built_in_labels,
    built_in_screens,
    built_in_translation,
    in_area,
    placeholders_in,
    screens_by_label,
)
from app.domains.labels.models import DEFAULT_LANGUAGE, LabelLanguage, LabelText
from app.domains.labels.schemas import LabelOut, LabelState
from app.domains.platform.audit import AuditService


def _language_snapshot(language: LabelLanguage) -> dict[str, object]:
    return {"code": language.code, "name": language.name, "is_active": language.is_active}


_SCREENS_NAMED = 3


def audit_id(language: str, key: str) -> str:
    """The audit log's reference is short, so the event's values hold the full key."""

    return f"{language}:{key}"[:64]


class LanguageService:
    """The languages users can choose from."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def all(self) -> list[LabelLanguage]:
        rows = self._session.scalars(select(LabelLanguage).order_by(LabelLanguage.name)).all()
        return sorted(rows, key=lambda row: row.code != DEFAULT_LANGUAGE)

    def get(self, code: str) -> LabelLanguage:
        language = self._session.get(LabelLanguage, code)
        if language is None:
            raise NotFoundError("Language not found.", details={"code": code})
        return language

    def create(
        self, *, actor: str, code: str, name: str, request_id: str | None = None
    ) -> LabelLanguage:
        if self._session.get(LabelLanguage, code) is not None:
            raise ConflictError("This language has already been added.", details={"code": code})
        if not name.strip():
            raise UnprocessableError("Enter a name for the language.", details={"field": "name"})
        language = LabelLanguage(
            code=code, name=name.strip(), is_active=True, created_by=actor, updated_by=actor
        )
        self._session.add(language)
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="labels.language_added",
            entity_type="label_language",
            entity_id=code,
            after=_language_snapshot(language),
            request_id=request_id,
        )
        return language

    def update(
        self,
        *,
        actor: str,
        code: str,
        name: str | None,
        is_active: bool | None,
        request_id: str | None = None,
    ) -> LabelLanguage:
        language = self.get(code)
        before = _language_snapshot(language)
        if name is not None:
            if not name.strip():
                raise UnprocessableError(
                    "Enter a name for the language.", details={"field": "name"}
                )
            language.name = name.strip()
        if is_active is not None:
            if code == DEFAULT_LANGUAGE and not is_active:
                raise ConflictError("English is always available and cannot be switched off.")
            language.is_active = is_active
        language.version += 1
        language.updated_by = actor
        self._session.flush()
        self._audit.record(
            actor=actor,
            action="labels.language_changed",
            entity_type="label_language",
            entity_id=code,
            before=before,
            after=_language_snapshot(language),
            request_id=request_id,
        )
        return language


class LabelService:
    """Built-in labels with the company's own text placed over them."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._audit = AuditService(session)

    def company_rows(self, language: str) -> dict[str, LabelText]:
        rows = self._session.scalars(select(LabelText).where(LabelText.language_code == language))
        return {row.key: row for row in rows}

    def texts_for(self, wanted: str) -> tuple[str, dict[str, str]]:
        """Resolve every label for a language, in the UI-04 order.

        Only text that differs from built-in English is returned. A language
        that is unknown or switched off gives English.
        """

        row = self._session.get(LabelLanguage, wanted)
        language = wanted if row is not None and row.is_active else DEFAULT_LANGUAGE
        layers: list[dict[str, str]] = [
            {key: row.text for key, row in self.company_rows(DEFAULT_LANGUAGE).items()}
        ]
        if language != DEFAULT_LANGUAGE:
            layers.append(built_in_translation(language))
            layers.append({key: row.text for key, row in self.company_rows(language).items()})
        labels = built_in_labels()
        texts: dict[str, str] = {}
        for layer in layers:
            texts.update({key: text for key, text in layer.items() if key in labels})
        return language, {
            key: text for key, text in sorted(texts.items()) if text != labels[key].english
        }

    def find(
        self,
        *,
        language: str,
        offset: int,
        limit: int,
        search: str | None = None,
        area: str | None = None,
        screen: str | None = None,
        kind: str | None = None,
        state: LabelState = "all",
    ) -> tuple[list[LabelOut], int]:
        LanguageService(self._session).get(language)
        on_screen = built_in_screens().get(screen) if screen is not None else None
        if screen is not None and on_screen is None:
            raise NotFoundError("Screen not found.", details={"screen": screen})
        company = self.company_rows(language)
        english = company if language == DEFAULT_LANGUAGE else self.company_rows(DEFAULT_LANGUAGE)
        needle = (search or "").strip().casefold()
        found: list[LabelOut] = []
        for label in built_in_labels().values():
            if on_screen is not None and label.key not in on_screen.groups:
                continue
            if area is not None and not in_area(label, area):
                continue
            if kind is not None and kind not in label.kinds:
                continue
            item = self.present(label, language, company.get(label.key), english.get(label.key))
            if state == "changed" and not item.is_changed:
                continue
            if state == "untranslated" and item.is_translated:
                continue
            if state == "review" and not item.needs_review:
                continue
            if needle and not any(
                needle in value.casefold() for value in (item.key, item.english, item.text)
            ):
                continue
            if on_screen is not None:
                item.group = on_screen.groups[label.key]
            found.append(item)
        if on_screen is not None:
            # The page's own labels come first. Sorting keeps the order within a group.
            found.sort(key=lambda item: GROUPS.index(item.group) if item.group else 0)
        return found[offset : offset + limit], len(found)

    def get(self, *, key: str, language: str) -> LabelOut:
        LanguageService(self._session).get(language)
        label = self._label(key)
        return self.present(
            label,
            language,
            self._session.get(LabelText, (language, key)),
            self._session.get(LabelText, (DEFAULT_LANGUAGE, key)),
        )

    def set_text(
        self,
        *,
        actor: str,
        key: str,
        language: str,
        text: str,
        expected_version: int | None,
        request_id: str | None = None,
    ) -> LabelOut:
        """Save the company's text for one label in one language."""

        LanguageService(self._session).get(language)
        label = self._label(key)
        cleaned = text.strip()
        self.validate(label, cleaned)
        row = self._session.get(LabelText, (language, key), with_for_update=True)
        self._check_version(row, expected_version)
        before = {"key": key, "text": row.text} if row is not None else None
        source = self._current_english(label) if language != DEFAULT_LANGUAGE else label.english
        if row is None:
            row = LabelText(
                key=key,
                language_code=language,
                text=cleaned,
                source_english=source,
                updated_by=actor,
            )
            self._session.add(row)
        else:
            row.text = cleaned
            row.source_english = source
            row.version += 1
            row.updated_by = actor
        self._session.flush()
        self._session.refresh(row)
        self._audit.record(
            actor=actor,
            action="labels.text_changed",
            entity_type="label_text",
            entity_id=audit_id(language, key),
            before=before,
            after={"key": key, "text": cleaned},
            request_id=request_id,
        )
        return self.get(key=key, language=language)

    def reset_text(
        self,
        *,
        actor: str,
        key: str,
        language: str,
        expected_version: int | None,
        request_id: str | None = None,
    ) -> LabelOut:
        """Remove the company's text for one language only (UI-05)."""

        row = self._session.get(LabelText, (language, key), with_for_update=True)
        if row is not None:
            self._check_version(row, expected_version)
            self._session.delete(row)
            self._session.flush()
            self._audit.record(
                actor=actor,
                action="labels.text_reset",
                entity_type="label_text",
                entity_id=audit_id(language, key),
                before={"key": key, "text": row.text},
                request_id=request_id,
            )
        return self.get(key=key, language=language)

    @staticmethod
    def _label(key: str) -> Label:
        label = built_in_labels().get(key)
        if label is None:
            raise NotFoundError("Label not found.", details={"key": key})
        return label

    @staticmethod
    def _check_version(row: LabelText | None, expected: int | None) -> None:
        current = row.version if row is not None else None
        if expected != current:
            raise ConflictError(
                "Someone else has changed this label. Reload it and try again.",
                details={"current_version": current},
            )

    @staticmethod
    def validate(label: Label, text: str) -> None:
        if not text:
            raise UnprocessableError(
                "Enter some text, or use Reset to default.", details={"field": "text"}
            )
        if len(text) > label.max_length:
            raise UnprocessableError(
                f"This label can have at most {label.max_length} characters.",
                details={"field": "text", "max_length": label.max_length},
            )
        if any(ord(character) < 32 for character in text):
            raise UnprocessableError(
                "Labels are a single line of plain text.", details={"field": "text"}
            )
        used = placeholders_in(text)
        missing = sorted(label.placeholders - used)
        unknown = sorted(used - label.placeholders)
        if missing or unknown:
            parts = []
            if missing:
                parts.append("Keep " + ", ".join(f"{{{name}}}" for name in missing) + ".")
            if unknown:
                parts.append("Remove " + ", ".join(f"{{{name}}}" for name in unknown) + ".")
            raise UnprocessableError(
                " ".join(parts),
                details={"field": "text", "missing": missing, "unknown": unknown},
            )

    def _current_english(self, label: Label) -> str:
        row = self._session.get(LabelText, (DEFAULT_LANGUAGE, label.key))
        return row.text if row is not None else label.english

    @staticmethod
    def present(
        label: Label, language: str, row: LabelText | None, english_row: LabelText | None
    ) -> LabelOut:
        is_english = language == DEFAULT_LANGUAGE
        english = english_row.text if english_row is not None else label.english
        shipped = None if is_english else built_in_translation(language).get(label.key)
        default = label.english if is_english else shipped or english
        source = label.english if is_english else english
        screens = screens_by_label().get(label.key, ())
        return LabelOut(
            key=label.key,
            area=label.area,
            kind=label.kind,
            used_in=list(label.used_in),
            screens=list(screens[:_SCREENS_NAMED]),
            screen_count=len(screens),
            group=None,
            placeholders=sorted(label.placeholders),
            max_length=label.max_length,
            built_in_english=label.english,
            english=english,
            text=row.text if row is not None else default,
            default_text=default,
            is_changed=row is not None,
            is_translated=is_english or row is not None or shipped is not None,
            needs_review=row is not None and row.source_english != source,
            version=row.version if row is not None else None,
            updated_at=row.updated_at if row is not None else None,
            updated_by=row.updated_by if row is not None else None,
        )
