"""Post-mapping cleanliness score (DL-04).

The score uses the original mapped cell values *before* recipes run. Only
mapped columns in structurally valid rows are scored; unmapped columns,
blank parser rows and omitted update targets are excluded by the caller
passing exactly the rows and fields to score. Each scored cell is classified
once, in order: missing/placeholder (weight 1), otherwise
unparseable/unresolvable (weight 2), otherwise noncanonical alias spelling
(weight 1), otherwise canonical (0). With no scored cells the score is
``None`` (displayed as not available, never 100).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.domains.platform.imports.definition import ImportDefinition
from app.domains.platform.imports.loads.aliases import is_placeholder
from app.domains.platform.imports.loads.recipes import LoadRow

AliasSpellingChecker = Callable[[str, str], bool]


def _cell_is_invalid(
    value: Any,
    *,
    column_name: str,
    definition: ImportDefinition,
    alias_checker: AliasSpellingChecker | None,
) -> bool:
    columns = {column.name: column for column in definition.columns}
    column = columns.get(column_name)
    if column is None:
        return False
    text = value if isinstance(value, str) else str(value)
    if column.parser is not None:
        try:
            column.parser(text)
        except (ValueError, TypeError):
            return True
    if column.choices is not None and text not in column.choices:
        # A spelling an alias resolves to an allowed choice is inconsistent
        # (handled by the caller), not unresolvable.
        return not (alias_checker is not None and alias_checker(text, column_name))
    return False


def compute_cleanliness(
    rows: Sequence[LoadRow],
    *,
    definition: ImportDefinition,
    present_fields: frozenset[str] | None = None,
    alias_checker: AliasSpellingChecker | None = None,
) -> dict[str, Any]:
    """Score ``rows`` (original mapped values) for one definition.

    ``present_fields`` limits scoring to columns present in the source file
    (omitted update targets are excluded, DL-04). ``alias_checker`` takes
    ``(value, field)`` and reports noncanonical alias spellings.
    """

    missing = 0
    invalid = 0
    inconsistent = 0
    scored = 0
    fields = present_fields if present_fields is not None else frozenset(definition.column_names)
    for row in rows:
        for name in definition.column_names:
            if name not in fields or name not in row.values:
                continue
            value = row.values.get(name)
            scored += 1
            if is_placeholder(value) or value is None or (isinstance(value, str) and value == ""):
                missing += 1
                continue
            text = value if isinstance(value, str) else str(value)
            if _cell_is_invalid(
                value,
                column_name=name,
                definition=definition,
                alias_checker=alias_checker,
            ):
                invalid += 1
                continue
            if alias_checker is not None and alias_checker(text, name):
                inconsistent += 1
                continue
    if scored == 0:
        score: str | None = None
    else:
        defect_weight = Decimal(missing + inconsistent + 2 * invalid)
        raw = Decimal(100) * (Decimal(1) - defect_weight / Decimal(scored))
        score = str(max(Decimal(0), raw).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))
    return {
        "missing": missing,
        "invalid": invalid,
        "inconsistent": inconsistent,
        "scored_cell_count": scored,
        "score": score,
    }
