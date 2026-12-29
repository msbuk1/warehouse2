"""The built-in labels: every key, its English text and any shipped translation.

``catalogue.json`` is generated from the frontend by ``npm run labels``; do not
edit it by hand. A translation shipped with the application is a file named
``translations/<language>.json`` holding ``{"key": "text"}``.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

_FOLDER = Path(__file__).parent
_PLACEHOLDER = re.compile(r"\{(\w+)\}")
_MINIMUM_LIMIT = 200


def placeholders_in(text: str) -> frozenset[str]:
    return frozenset(_PLACEHOLDER.findall(text))


@dataclass(frozen=True)
class Label:
    key: str
    english: str
    kind: str
    used_in: tuple[str, ...]

    @property
    def area(self) -> str:
        return self.key.split(".", 1)[0]

    @property
    def placeholders(self) -> frozenset[str]:
        return placeholders_in(self.english)

    @property
    def max_length(self) -> int:
        """Room for a longer language without letting a label break its screen."""

        return max(_MINIMUM_LIMIT, 2 * len(self.english))


@lru_cache(maxsize=1)
def built_in_labels() -> dict[str, Label]:
    content = json.loads((_FOLDER / "catalogue.json").read_text(encoding="utf-8"))
    return {
        item["key"]: Label(
            key=item["key"],
            english=item["english"],
            kind=item["kind"],
            used_in=tuple(item["used_in"]),
        )
        for item in content["labels"]
    }


@lru_cache(maxsize=32)
def built_in_translation(language: str) -> dict[str, str]:
    """Text shipped for a language, or nothing when none is shipped."""

    path = _FOLDER / "translations" / f"{language}.json"
    if not path.is_file():
        return {}
    texts: dict[str, str] = json.loads(path.read_text(encoding="utf-8"))
    return texts
