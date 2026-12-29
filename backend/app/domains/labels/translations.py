"""Export labels to translators and import what they send back (feature 38, stage 3)."""

from __future__ import annotations

import re
from collections import Counter

from sqlalchemy.orm import Session

from app.core.errors import UnprocessableError
from app.domains.labels.catalogue import Label, built_in_labels, built_in_translation
from app.domains.labels.models import DEFAULT_LANGUAGE, LabelLanguage, LabelText
from app.domains.labels.schemas import (
    TranslationEntryOut,
    TranslationImportOut,
    TranslationOutcome,
    TranslationScope,
)
from app.domains.labels.service import LabelService, LanguageService, audit_id
from app.domains.labels.xliff import (
    IncomingUnit,
    OutgoingUnit,
    XliffError,
    XliffFile,
    read_xliff,
    write_xliff,
)
from app.domains.platform.audit import AuditService

MAX_ENTRIES_SHOWN = 500
_NO_TRANSLATION = "No translation in the target line."

_SAVED: tuple[TranslationOutcome, ...] = ("added", "updated", "replaced")
_SHOWN_FIRST: tuple[TranslationOutcome, ...] = (
    "invalid",
    "outdated",
    "duplicate",
    "unknown",
    "kept",
    "replaced",
    "updated",
    "added",
    "blank",
    "unchanged",
)


class TranslationService:
    def __init__(self, session: Session) -> None:
        self._session = session
        self._labels = LabelService(session)
        self._audit = AuditService(session)

    def export(self, *, language: str, scope: TranslationScope) -> bytes:
        self._translatable(language)
        company = self._labels.company_rows(language)
        english = self._labels.company_rows(DEFAULT_LANGUAGE)
        units = []
        for label in built_in_labels().values():
            item = self._labels.present(
                label, language, company.get(label.key), english.get(label.key)
            )
            if scope == "missing" and item.is_translated and not item.needs_review:
                continue
            units.append(
                OutgoingUnit(
                    key=label.key,
                    source=item.english,
                    target=item.text if item.is_translated else "",
                    is_outdated=item.needs_review,
                    max_length=label.max_length,
                    note=_note(label),
                )
            )
        return write_xliff(language, units)

    def check(self, *, language: str, content: bytes) -> TranslationImportOut:
        """Say what an import would do, without saving anything."""

        self._translatable(language)
        entries = self._entries(language, self._read(language, content), replace_existing=False)
        return _result(language, entries, is_saved=False)

    def save(
        self,
        *,
        actor: str,
        language: str,
        content: bytes,
        replace_existing: bool,
        request_id: str | None = None,
    ) -> TranslationImportOut:
        """Save every entry that passes its checks and leave the rest alone."""

        self._translatable(language)
        file = self._read(language, content)
        # Holds off other label changes in this language until the import commits.
        self._session.get(LabelLanguage, language, with_for_update=True)
        entries = self._entries(language, file, replace_existing=replace_existing)
        rows = self._labels.company_rows(language)
        for entry in entries:
            if entry.outcome not in _SAVED:
                continue
            row = rows.get(entry.key)
            if row is None:
                self._session.add(
                    LabelText(
                        key=entry.key,
                        language_code=language,
                        text=entry.text,
                        source_english=entry.english,
                        updated_by=actor,
                    )
                )
            else:
                row.text = entry.text
                row.source_english = entry.english
                row.version += 1
                row.updated_by = actor
            self._audit.record(
                actor=actor,
                action="labels.text_imported",
                entity_type="label_text",
                entity_id=audit_id(language, entry.key),
                before=None
                if entry.current_text is None
                else {"key": entry.key, "text": entry.current_text},
                after={"key": entry.key, "text": entry.text},
                request_id=request_id,
            )
        self._session.flush()
        return _result(language, entries, is_saved=True)

    def _translatable(self, language: str) -> None:
        LanguageService(self._session).get(language)
        if language == DEFAULT_LANGUAGE:
            raise UnprocessableError(
                "English is the language translated from. Choose another language.",
                details={"field": "language"},
            )

    @staticmethod
    def _read(language: str, content: bytes) -> XliffFile:
        try:
            file = read_xliff(content)
        except XliffError as exc:
            raise UnprocessableError(str(exc), details={"field": "file"}) from exc
        if not _same_language(file.target_language, language):
            raise UnprocessableError(
                f"This file is for language {file.target_language}, not {language}.",
                details={"field": "file"},
            )
        return file

    def _entries(
        self, language: str, file: XliffFile, *, replace_existing: bool
    ) -> list[TranslationEntryOut]:
        labels = built_in_labels()
        shipped = built_in_translation(language)
        company = self._labels.company_rows(language)
        english = self._labels.company_rows(DEFAULT_LANGUAGE)
        seen: set[str] = set()
        entries = []
        for unit in file.units:
            label = labels.get(unit.key)
            if label is None:
                entries.append(_entry(unit, "unknown", "This label is no longer used."))
                continue
            if unit.key in seen:
                entries.append(_entry(unit, "duplicate", "The file holds this label twice."))
                continue
            seen.add(unit.key)
            row = company.get(unit.key)
            english_row = english.get(unit.key)
            entries.append(
                _judge(
                    unit,
                    label,
                    english=english_row.text if english_row is not None else label.english,
                    shipped=shipped.get(unit.key),
                    row=row,
                    replace_existing=replace_existing,
                )
            )
        return entries


def _judge(
    unit: IncomingUnit,
    label: Label,
    *,
    english: str,
    shipped: str | None,
    row: LabelText | None,
    replace_existing: bool,
) -> TranslationEntryOut:
    """Decide what to do with one entry that belongs to a known label."""

    current = row.text if row is not None else None

    def outcome(value: TranslationOutcome, reason: str | None = None) -> TranslationEntryOut:
        return TranslationEntryOut(
            key=unit.key,
            english=english,
            text=unit.target,
            current_text=current,
            outcome=value,
            reason=reason,
        )

    source_differs = _spaces_joined(unit.source) != _spaces_joined(english)
    if not unit.target:
        if source_differs:
            # Easily done by hand: the translation typed over the English.
            return outcome(
                "blank",
                f"{_NO_TRANSLATION} The source line does not match the English now, so it may"
                " have been typed over.",
            )
        return outcome("blank", _NO_TRANSLATION)
    if source_differs:
        return outcome("outdated", f"Translated from older English: {unit.source.strip()}")
    try:
        LabelService.validate(label, unit.target)
    except UnprocessableError as exc:
        return outcome("invalid", exc.message)
    if row is None:
        return outcome("unchanged" if unit.target == shipped else "added")
    is_current = row.source_english == english
    if is_current and unit.target == row.text:
        return outcome("unchanged")
    if not is_current:
        return outcome("updated")
    if replace_existing:
        return outcome("replaced")
    return outcome("kept", "Your own text is kept.")


def _entry(unit: IncomingUnit, outcome: TranslationOutcome, reason: str) -> TranslationEntryOut:
    return TranslationEntryOut(
        key=unit.key,
        english=unit.source.strip(),
        text=unit.target,
        current_text=None,
        outcome=outcome,
        reason=reason,
    )


def _result(
    language: str, entries: list[TranslationEntryOut], *, is_saved: bool
) -> TranslationImportOut:
    counts = Counter(entry.outcome for entry in entries)
    # Most blank entries are simply not translated yet. They are listed only when
    # nothing can be saved, or when the source line was changed.
    can_save = any(counts[name] for name in (*_SAVED, "kept"))
    shown = sorted(
        (
            entry
            for entry in entries
            if entry.outcome != "unchanged"
            and not (entry.outcome == "blank" and can_save and entry.reason == _NO_TRANSLATION)
        ),
        key=lambda entry: _SHOWN_FIRST.index(entry.outcome),
    )
    return TranslationImportOut(
        language=language,
        is_saved=is_saved,
        counts={name: counts[name] for name in _SHOWN_FIRST},
        entries=shown[:MAX_ENTRIES_SHOWN],
        entries_total=len(shown),
    )


def _spaces_joined(text: str) -> str:
    """Translation tools may re-wrap the English, which does not change it."""

    return " ".join(text.split())


def _same_language(in_file: str, wanted: str) -> bool:
    """Tools often add a country, so a file for pl-PL can be used for pl."""

    code = in_file.replace("_", "-").casefold()
    return code == wanted.casefold() or code.split("-", 1)[0] == wanted.casefold()


def _screen_name(path: str) -> str:
    name = re.sub(r"\.\w+$", "", path.rpartition("/")[2])
    return re.sub(r"[-.$_]+", " ", name.removesuffix("-page")).strip().capitalize()


def _note(label: Label) -> str:
    """Tell the translator what the text is and where it appears."""

    sentences = [f"{label.kind.capitalize()}."]
    screens = list(dict.fromkeys(_screen_name(path) for path in label.used_in))[:3]
    if screens:
        sentences.append(f"Used on: {', '.join(screens)}.")
    if label.key.endswith(".one"):
        sentences.append("Used when the number is one.")
    elif label.key.endswith(".other"):
        sentences.append("Used for every other number.")
    return " ".join(sentences)
