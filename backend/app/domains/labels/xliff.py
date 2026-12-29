"""Read and write XLIFF 1.2, the file format translation agencies use.

This module knows the format only. Which labels go out and what happens to the
ones that come back is decided in ``translations.py``.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from xml.etree import ElementTree
from xml.sax.saxutils import escape, quoteattr

MEDIA_TYPE = "application/x-xliff+xml"
MAX_FILE_BYTES = 20 * 1024 * 1024

_NAMESPACE = "urn:oasis:names:tc:xliff:document:1.2"
_SOURCE_LANGUAGE = "en-GB"
_CHUNK = 64 * 1024
_PLACEHOLDER = re.compile(r"\{(\w+)\}")


class XliffError(ValueError):
    """The file cannot be used. The message is shown to the user."""


@dataclass(frozen=True)
class OutgoingUnit:
    key: str
    source: str
    target: str
    is_outdated: bool
    max_length: int
    note: str


@dataclass(frozen=True)
class IncomingUnit:
    key: str
    source: str
    target: str


@dataclass(frozen=True)
class XliffFile:
    target_language: str
    units: tuple[IncomingUnit, ...]


def write_xliff(language: str, units: Iterable[OutgoingUnit]) -> bytes:
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<xliff version="1.2" xmlns="{_NAMESPACE}">',
        f'  <file original="warehouse2-labels" source-language="{_SOURCE_LANGUAGE}"'
        f' target-language={quoteattr(language)} datatype="plaintext">',
        "    <body>",
        *(line for unit in units for line in _unit_lines(unit)),
        "    </body>",
        "  </file>",
        "</xliff>",
        "",
    ]
    return "\n".join(lines).encode("utf-8")


def _unit_lines(unit: OutgoingUnit) -> Iterator[str]:
    state = "needs-translation"
    if unit.target:
        state = "needs-review-translation" if unit.is_outdated else "translated"
    yield (
        f'      <trans-unit id={quoteattr(unit.key)} maxwidth="{unit.max_length}"'
        ' size-unit="char" xml:space="preserve">'
    )
    yield f"        <source>{_protected(unit.source)}</source>"
    yield f'        <target state="{state}">{_protected(unit.target)}</target>'
    yield f'        <note from="developer">{escape(unit.note)}</note>'
    yield "      </trans-unit>"


def _protected(text: str) -> str:
    """Put each {placeholder} in a tag, so translation tools lock it."""

    seen: Counter[str] = Counter()
    parts = []
    for index, part in enumerate(_PLACEHOLDER.split(text)):
        if index % 2 == 0:
            parts.append(escape(part))
            continue
        seen[part] += 1
        tag_id = part if seen[part] == 1 else f"{part}-{seen[part]}"
        parts.append(f'<ph id="{tag_id}" ctype="x-variable">{{{part}}}</ph>')
    return "".join(parts)


class _SafeTreeBuilder(ElementTree.TreeBuilder):
    """Refuses a DOCTYPE, which is how XML files carry entity attacks."""

    def doctype(self, name: str, pubid: str | None, system: str | None) -> None:
        raise XliffError("This file holds a DOCTYPE, which is not allowed.")


def read_xliff(content: bytes) -> XliffFile:
    if not content:
        raise XliffError("The file is empty.")
    if len(content) > MAX_FILE_BYTES:
        raise XliffError(f"The file is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB.")
    parser = ElementTree.XMLParser(target=_SafeTreeBuilder())
    try:
        # In pieces, so a refused file stops early.
        for start in range(0, len(content), _CHUNK):
            parser.feed(content[start : start + _CHUNK])
        root: ElementTree.Element = parser.close()
    except (ElementTree.ParseError, LookupError) as exc:
        raise XliffError("This is not a readable XLIFF file.") from exc

    if _name(root) != "xliff":
        raise XliffError("This is not an XLIFF file.")
    if not root.get("version", "").startswith("1."):
        raise XliffError("Save the file as XLIFF 1.2. Other versions cannot be read.")

    files = [element for element in root if _name(element) == "file"]
    languages = {element.get("target-language", "").strip() for element in files}
    if len(languages) != 1 or "" in languages:
        raise XliffError("The file must name one target language.")
    return XliffFile(
        target_language=languages.pop(),
        units=tuple(
            _read_unit(element)
            for file in files
            for element in file.iter()
            if _name(element) == "trans-unit"
        ),
    )


def _read_unit(unit: ElementTree.Element) -> IncomingUnit:
    children = {_name(child): child for child in reversed(unit)}
    source = children.get("source")
    target = children.get("target")
    source_text = _text(source) if source is not None else ""
    target_text = _text(target).strip() if target is not None else ""
    # Some tools fill an untranslated target with a copy of the English.
    if (
        target is not None
        and target.get("state") == "needs-translation"
        and target_text == source_text.strip()
    ):
        target_text = ""
    return IncomingUnit(key=unit.get("id", ""), source=source_text, target=target_text)


def _text(element: ElementTree.Element) -> str:
    """The plain text, with tags for placeholders turned back into {placeholder}."""

    parts = [element.text or ""]
    for child in element:
        if _name(child) in ("ph", "x"):
            inner = "".join(child.itertext()).strip()
            name = re.sub(r"-\d+$", "", child.get("id", ""))
            parts.append(inner if _PLACEHOLDER.fullmatch(inner) else f"{{{name}}}")
        else:
            parts.append(_text(child))
        parts.append(child.tail or "")
    return "".join(parts)


def _name(element: ElementTree.Element) -> str:
    return str(element.tag).rpartition("}")[2]
