"""Build reporting views from the field catalogue (INS-07, ADR-0051).

A developer command, never used by the running application. It writes an
Alembic migration with the SQL in full, for review like any other::

    python -m app.domains.reporting.view_builder customer \\
        --revision 20270105_0061 --down-revision 20270104_0060

Name one or more record types. The database in ``WAREHOUSE2_DATABASE_URL`` must
be at the current head: an existing view keeps its columns in their order, and
new ones go at the end, so saved queries and grants survive. Renaming or
removing a column needs a migration written by hand.
"""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from textwrap import dedent, indent, wrap

from sqlalchemy import Connection, text

from app.core.db import get_engine
from app.domains.reporting.field_catalogue import FieldKind, RecordTypeSpec, Sensitivity
from app.domains.reporting.record_types import RECORD_TYPES

VERSIONS_DIR = Path(__file__).resolve().parents[3] / "alembic" / "versions"


class ViewBuildError(RuntimeError):
    """The view cannot be generated; it needs a migration written by hand."""


@dataclass(frozen=True)
class ExistingView:
    """A view as it stands in the database."""

    columns: tuple[str, ...]
    definition: str
    comment: str


def view_name(record: RecordTypeSpec) -> str:
    """Return the name of the generated view; documents have none."""

    if record.view_name is None:
        raise ViewBuildError(f"{record.label} has no generated view")
    return record.view_name


def view_columns(record: RecordTypeSpec) -> dict[str, str]:
    """Map each view column to its SQL, for the Open fields only."""

    columns: dict[str, str] = {}
    for spec in record.fields_with(Sensitivity.OPEN):
        if spec.in_view:
            source = f"r.{spec.key}"
            columns[spec.view_column or spec.key] = (
                f"{source}::text" if spec.kind is FieldKind.TEXT else source
            )
        if spec.link:
            sources = (spec.link.code_column, spec.link.name_column)
            readable = [f"{spec.link.prefix}_ref.{column}::text" for column in sources if column]
            columns.update(zip(spec.link.readable_keys, readable, strict=True))
    return columns


def select_sql(record: RecordTypeSpec, existing: Sequence[str] = ()) -> str:
    """Return the view's SELECT, with ``existing`` columns first and new ones last."""

    columns = view_columns(record)
    removed = [name for name in existing if name not in columns]
    if removed:
        raise ViewBuildError(
            f"{view_name(record)} would lose {', '.join(removed)}: write that migration by hand"
        )
    ordered = [*existing, *(name for name in columns if name not in existing)]
    selected = ",\n".join(f"    {columns[name]} AS {name}" for name in ordered)
    joins = "".join(
        f"\nLEFT JOIN {spec.link.table} {spec.link.prefix}_ref"
        f" ON {spec.link.prefix}_ref.{spec.link.join_column} = r.{spec.key}"
        for spec in record.fields_with(Sensitivity.OPEN)
        if spec.link
    )
    return f"SELECT\n{selected}\nFROM {record.model.__tablename__} r{joins}"


def view_comment(record: RecordTypeSpec) -> str:
    """Return the comment stored on the view."""

    return (
        f"One row per {record.label.lower()}, active or not. Open fields only (INS-07). "
        "Generated from the field catalogue; do not edit by hand."
    )


def read_view(connection: Connection, name: str) -> ExistingView | None:
    """Read a view's columns, definition and comment, or ``None`` if it is new."""

    row = connection.execute(
        text(
            "SELECT pg_get_viewdef(to_regclass(:name)) AS definition,"
            " obj_description(to_regclass(:name)) AS comment"
        ),
        {"name": f"public.{name}"},
    ).one()
    if row.definition is None:
        return None
    columns = connection.scalars(
        text(
            "SELECT column_name FROM information_schema.columns"
            " WHERE table_schema = 'public' AND table_name = :name ORDER BY ordinal_position"
        ),
        {"name": name},
    )
    return ExistingView(tuple(columns), row.definition.strip().rstrip(";"), row.comment or "")


def _execute(sql: str) -> str:
    """Return one ``op.execute`` call holding ``sql``."""

    return f'op.execute(\n    """\n{indent(sql, "    ")}\n    """\n)'


def _create(verb: str, name: str, select: str, comment: str) -> str:
    """Return the calls that create one view and its comment.

    PostgreSQL joins string literals on separate lines, which keeps lines short
    without storing the line breaks.
    """

    lines = wrap(comment.replace("'", "''"), 80) or [""]
    literals = "\n".join([*(f"'{line} '" for line in lines[:-1]), f"'{lines[-1]}'"])
    return "\n".join(
        (
            _execute(f"{verb} VIEW {name} AS\n{select}"),
            _execute(f"COMMENT ON VIEW {name} IS\n{literals}"),
        )
    )


def migration_source(
    records: Sequence[RecordTypeSpec],
    existing: dict[str, ExistingView],
    *,
    revision: str,
    down_revision: str,
    created: date,
) -> str:
    """Return the full text of the migration that brings the views up to date."""

    upgrades: list[str] = []
    downgrades: list[str] = []
    for record in records:
        name = view_name(record)
        current = existing.get(name)
        verb = "CREATE OR REPLACE" if current else "CREATE"
        select = select_sql(record, current.columns if current else ())
        upgrades.append(_create(verb, name, select, view_comment(record)))
        downgrades.append(f'op.execute("DROP VIEW IF EXISTS {name}")')
        if current:
            downgrades.append(_create("CREATE", name, current.definition, current.comment))
    names = ", ".join(view_name(record) for record in records)
    header = dedent(
        f'''\
        """Generate reporting views from the field catalogue (feature 40, INS-07).

        Revision ID: {revision}
        Revises: {down_revision}
        Create Date: {created.isoformat()}

        Views: {names}.

        Written by ``python -m app.domains.reporting.view_builder``. Re-run
        ``docs/reporting-role.sql`` after upgrading or downgrading: a view that is new
        or has been dropped and created again has no grants.
        """

        from collections.abc import Sequence

        from alembic import op

        # revision identifiers, used by Alembic.
        revision: str = "{revision}"
        down_revision: str | None = "{down_revision}"
        branch_labels: str | Sequence[str] | None = None
        depends_on: str | Sequence[str] | None = None


        '''
    )
    upgrade = indent("\n".join(upgrades), "    ")
    downgrade = indent("\n".join(downgrades), "    ")
    return f"{header}def upgrade() -> None:\n{upgrade}\n\n\ndef downgrade() -> None:\n{downgrade}\n"


def main(argv: Sequence[str] | None = None) -> int:
    """Write the migration file and print its path."""

    choices = sorted(key for key, record in RECORD_TYPES.items() if record.view_name)
    parser = argparse.ArgumentParser(description="Generate reporting views as a migration.")
    parser.add_argument("record_types", nargs="+", choices=choices)
    parser.add_argument("--revision", required=True, help="for example 20270105_0061")
    parser.add_argument("--down-revision", required=True, help="the current head")
    args = parser.parse_args(argv)

    records = [RECORD_TYPES[key] for key in args.record_types]
    with get_engine().connect() as connection:
        views = {name: read_view(connection, name) for name in map(view_name, records)}
    source = migration_source(
        records,
        {name: view for name, view in views.items() if view},
        revision=args.revision,
        down_revision=args.down_revision,
        created=date.today(),
    )
    path = VERSIONS_DIR / f"{args.revision}_generated_reporting_views.py"
    with path.open("x", encoding="utf-8") as file:
        file.write(source)
    print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
