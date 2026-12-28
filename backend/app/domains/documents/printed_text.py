"""Sentences the application prints on documents, by key (feature 28).

The text sits in ``printed_text.json`` rather than in a template, so one
wording serves every template. Values replace ``{placeholders}``.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def built_in_text() -> dict[str, str]:
    content = (Path(__file__).parent / "printed_text.json").read_text(encoding="utf-8")
    texts: dict[str, str] = json.loads(content)
    return texts
