"""Pre-mapping column profile (DL-04).

The profile contains only missing percentages, unique counts, whitespace
issue counts and sample values per source column. It deliberately has no
cleanliness score: that is calculated after mapping, before recipes.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.domains.platform.imports.loads.aliases import is_placeholder
from app.domains.platform.imports.reader import CsvDocument, CsvRow

_MAX_SAMPLES = 5


def profile_columns(
    headers: Sequence[str],
    rows: Sequence[Mapping[str, Any]],
    *,
    raw_rows: Sequence[Mapping[str, Any]] | None = None,
) -> dict[str, dict[str, Any]]:
    """Profile source columns from parsed rows (values may be strings)."""

    profile: dict[str, dict[str, Any]] = {}
    total = len(rows)
    for header in headers:
        missing = 0
        whitespace_issues = 0
        unique: set[str] = set()
        samples: list[str] = []
        for index, row in enumerate(rows):
            value = row.get(header, "")
            text = "" if value is None else str(value)
            if is_placeholder(text):
                missing += 1
            else:
                unique.add(text)
                if text not in samples and len(samples) < _MAX_SAMPLES:
                    samples.append(text)
            raw_source = raw_rows[index] if raw_rows is not None else row
            raw_value = raw_source.get(header, text)
            if isinstance(raw_value, str) and raw_value != raw_value.strip():
                whitespace_issues += 1
        if total == 0:
            missing_percent = "0.0"
        else:
            percent = (Decimal(missing) * Decimal(100) / Decimal(total)).quantize(
                Decimal("0.1"), rounding=ROUND_HALF_UP
            )
            missing_percent = str(percent)
        profile[header] = {
            "missing_percent": missing_percent,
            "unique_count": len(unique),
            "whitespace_issues": whitespace_issues,
            "samples": samples,
        }
    return profile


def profile_document(document: CsvDocument) -> dict[str, dict[str, Any]]:
    """Profile a parsed CSV document using raw cells for whitespace counts."""

    raw_rows: list[dict[str, Any]] = [
        dict(row.raw_values) if row.raw_values is not None else dict(row.values)
        for row in document.rows
    ]
    return profile_columns(
        document.headers,
        [row.values for row in document.rows],
        raw_rows=raw_rows,
    )


def profile_csv_rows(headers: Sequence[str], rows: Sequence[CsvRow]) -> dict[str, dict[str, Any]]:
    """Profile already-parsed reader rows (raw cells when available)."""

    raw_rows: list[dict[str, Any]] = [
        dict(row.raw_values) if row.raw_values is not None else dict(row.values) for row in rows
    ]
    return profile_columns(
        headers,
        [row.values for row in rows],
        raw_rows=raw_rows,
    )
