"""The built-in labels: every key, its English text and any shipped translation.

``catalogue.json`` and ``screens.json`` are generated from the frontend by
``npm run labels``; do not edit them by hand. A translation shipped with the
application is a file named ``translations/<language>.json`` holding
``{"key": "text"}``.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Literal

_FOLDER = Path(__file__).parent
_PLACEHOLDER = re.compile(r"\{(\w+)\}")
_MINIMUM_LIMIT = 200

LabelGroup = Literal["page", "panels", "shared"]
GROUPS: tuple[LabelGroup, ...] = ("page", "panels", "shared")
STATUS_WORDS = "status-words"
NO_SCREEN = "no-screen"
_OTHER_PAGES = "page"
_AREA_NAMES = {
    "code": "Status words",
    "common": "Shared labels",
    "layout": "Menu and top bar",
    _OTHER_PAGES: "Other pages",
}


def _area_code(area: str) -> str:
    """Pages outside a feature have an area each, so they are offered as one."""

    return _OTHER_PAGES if area.startswith("page-") else area


def area_name(area: str) -> str:
    code = _area_code(area)
    return _AREA_NAMES.get(code, code.replace("-", " ").capitalize())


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
    def kinds(self) -> frozenset[str]:
        """A label used as both a heading and a button is found under either."""

        return frozenset(self.kind.split(", "))

    @property
    def placeholders(self) -> frozenset[str]:
        return placeholders_in(self.english)

    @property
    def max_length(self) -> int:
        """Room for a longer language without letting a label break its screen."""

        return max(_MINIMUM_LIMIT, 2 * len(self.english))


@dataclass(frozen=True)
class Screen:
    """One screen and the labels on it, each in one group."""

    id: str
    name: str
    area: str | None
    groups: dict[str, LabelGroup | None]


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


@lru_cache(maxsize=1)
def built_in_screens() -> dict[str, Screen]:
    """Every screen, then the labels that cannot be tied to one."""

    content = json.loads((_FOLDER / "screens.json").read_text(encoding="utf-8"))
    screens = [
        Screen(
            id=item["id"],
            name=item["name"],
            area=area_name(item["area"]),
            groups={key: group for group in GROUPS for key in item[group]},
        )
        for item in content["screens"]
    ]
    screens.sort(key=lambda screen: (screen.area or "", screen.name))
    placed = {key for screen in screens for key in screen.groups}
    labels = built_in_labels().values()
    status = {label.key for label in labels if label.area == "code"}
    loose = {label.key for label in labels} - placed - status
    screens.append(Screen(STATUS_WORDS, "Status words", None, dict.fromkeys(status)))
    if loose:
        screens.append(Screen(NO_SCREEN, "Not tied to a screen", None, dict.fromkeys(loose)))
    return {screen.id: screen for screen in screens}


@lru_cache(maxsize=1)
def screens_by_label() -> dict[str, tuple[str, ...]]:
    """The names of the screens that show each label."""

    names: dict[str, list[str]] = {}
    for screen in built_in_screens().values():
        if screen.area is not None:
            for key in screen.groups:
                names.setdefault(key, []).append(screen.name)
    return {key: tuple(found) for key, found in names.items()}


@lru_cache(maxsize=1)
def label_areas() -> dict[str, str]:
    """The name of every area, by code."""

    names = {_area_code(label.area): area_name(label.area) for label in built_in_labels().values()}
    return dict(sorted(names.items(), key=lambda item: item[1]))


@lru_cache(maxsize=1)
def label_kinds() -> tuple[str, ...]:
    return tuple(sorted({kind for label in built_in_labels().values() for kind in label.kinds}))


def in_area(label: Label, area: str) -> bool:
    return area in (label.area, _area_code(label.area))


@lru_cache(maxsize=32)
def built_in_translation(language: str) -> dict[str, str]:
    """Text shipped for a language, or nothing when none is shipped."""

    path = _FOLDER / "translations" / f"{language}.json"
    if not path.is_file():
        return {}
    texts: dict[str, str] = json.loads(path.read_text(encoding="utf-8"))
    return texts
