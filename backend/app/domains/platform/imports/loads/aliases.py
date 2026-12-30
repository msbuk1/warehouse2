"""Code aliases and placeholder words (DL-03).

A starter set of built-in aliases ships as code constants; company aliases
stored in ``ImportCodeAlias`` rows extend it. Resolution is
case-insensitive on the alias spelling and reports each noncanonical
spelling with an ``ALIAS_RESOLVED`` info issue carrying the canonical
meaning. Placeholder words (``N/A``, ``-``, ``TBD`` ...) count as missing
everywhere in the load engine.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from app.domains.platform.imports.loads.issues import LoadIssue, LoadIssueKind

PLACEHOLDER_WORDS: frozenset[str] = frozenset(
    {"n/a", "na", "n.a.", "-", "--", "tbd", "not applicable"}
)

# (domain, alias) -> canonical. Domains are entity definition keys, field
# names such as "country", or "global" for spellings that mean the same in
# every file. Lookup tries the requested domain, then the field name, then
# "global".
BUILTIN_ALIASES: dict[tuple[str, str], str] = {
    ("country", "USA"): "US",
    ("country", "U.S.A."): "US",
    ("country", "UNITED STATES"): "US",
    ("country", "U.S."): "US",
    ("country", "UK"): "GB",
    ("country", "U.K."): "GB",
    ("country", "UNITED KINGDOM"): "GB",
    ("country", "ENGLAND"): "GB",
    ("payment_terms", "NET 7"): "NET7",
    ("payment_terms", "NET 14"): "NET14",
    ("payment_terms", "NET 30"): "NET30",
    ("payment_terms", "NET 60"): "NET60",
    ("payment_terms", "NET 90"): "NET90",
    ("global", "YES"): "Y",
    ("global", "NO"): "N",
}


def is_placeholder(value: Any) -> bool:
    """Return true when a cell counts as missing (blank or placeholder)."""

    if value is None:
        return True
    if not isinstance(value, str):
        return False
    candidate = value.strip().lower()
    return candidate == "" or candidate in PLACEHOLDER_WORDS


class AliasResolver:
    """Resolve alias spellings to canonical codes for one load file."""

    def __init__(
        self,
        db_aliases: Iterable[tuple[str, str, str]] | None = None,
    ) -> None:
        # Keys are (domain.lower(), alias.strip().upper()).
        self._map: dict[tuple[str, str], str] = {}
        for (domain, alias), canonical in BUILTIN_ALIASES.items():
            self._map[(domain.lower(), alias.strip().upper())] = canonical
        for domain, alias, canonical in db_aliases or ():
            self._map[(domain.strip().lower(), alias.strip().upper())] = canonical

    def canonical_for(self, value: str, *, domain: str = "", field: str = "") -> str | None:
        """Return the canonical code for a spelling, or ``None`` if unknown."""

        candidate = value.strip()
        if not candidate or is_placeholder(candidate):
            return None
        key = candidate.upper()
        scopes = [domain, field]
        # Built-in starter domains are named by meaning ("country",
        # "payment_terms"); a column called "country_code" should still
        # find them, so try the field stem as a fallback scope.
        for suffix in ("_code", "_id"):
            if field.endswith(suffix):
                scopes.append(field[: -len(suffix)])
                break
        scopes.append("global")
        seen: set[str] = set()
        for scope in scopes:
            if not scope or scope.lower() in seen:
                continue
            seen.add(scope.lower())
            canonical = self._map.get((scope.strip().lower(), key))
            if canonical is not None:
                return canonical
        return None

    def is_alias_spelling(self, value: Any, *, domain: str = "", field: str = "") -> bool:
        """Whether ``value`` is a noncanonical spelling of a known code."""

        if not isinstance(value, str):
            return False
        canonical = self.canonical_for(value, domain=domain, field=field)
        return canonical is not None and canonical != value.strip()

    def resolve(
        self,
        value: Any,
        *,
        domain: str = "",
        field: str = "",
        source_row: int | None = None,
        target_entity: str = "",
    ) -> tuple[Any, LoadIssue | None]:
        """Resolve one cell, returning ``(canonical_or_original, issue)``."""

        if not isinstance(value, str):
            return value, None
        canonical = self.canonical_for(value, domain=domain, field=field)
        if canonical is None or canonical == value.strip():
            return value, None
        return canonical, LoadIssue(
            kind=LoadIssueKind.ALIAS_RESOLVED,
            source_row=source_row,
            field=field,
            before=value,
            after=canonical,
            message=f"{value.strip()!r} means {canonical!r}.",
            target_entity=target_entity,
            stage="aliases",
        )

    def snapshot(self, used: Mapping[tuple[str, str], str]) -> dict[str, str]:
        """Render used ``(domain, alias) -> canonical`` pairs for pinning."""

        return {
            f"{domain}:{alias}": canonical for (domain, alias), canonical in sorted(used.items())
        }
