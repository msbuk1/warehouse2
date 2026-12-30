"""UTF-8 CSV reader for the shared import engine (X-29).

The reader parses the whole file and returns every structural error it can
find. It does not validate business fields; that belongs to an
``ImportDefinition``. Values are strings, including decimals and dates, so no
float is ever introduced while reading.
"""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass

from app.domains.platform.imports.errors import ImportRowError


@dataclass(frozen=True)
class CsvRow:
    """One data row, keyed by header name.

    ``values`` are stripped (the historical engine behaviour); ``raw_values``
    keeps the unstripped cells so profiling can count whitespace issues
    without changing what validation sees.
    """

    row_number: int
    values: dict[str, str]
    raw_values: dict[str, str] | None = None


@dataclass(frozen=True)
class CsvDocument:
    """Parsed CSV content plus all structural errors."""

    headers: tuple[str, ...]
    rows: tuple[CsvRow, ...]
    errors: tuple[ImportRowError, ...]

    @property
    def is_valid(self) -> bool:
        return not self.errors


class CsvReader:
    """Read UTF-8 CSV with one header row."""

    def __init__(
        self,
        *,
        max_rows: int | None = None,
        max_columns: int | None = None,
        max_cells: int | None = None,
        max_cell_chars: int | None = None,
    ) -> None:
        self._max_rows = max_rows
        self._max_columns = max_columns
        self._max_cells = max_cells
        self._max_cell_chars = max_cell_chars

    def read(self, content: bytes | str) -> CsvDocument:
        if isinstance(content, bytes):
            try:
                text = content.decode("utf-8-sig")
            except UnicodeDecodeError as exc:
                return CsvDocument(
                    headers=(),
                    rows=(),
                    errors=(
                        ImportRowError(
                            row=1,
                            column="",
                            message=f"File is not valid UTF-8: {exc.reason}.",
                        ),
                    ),
                )
        else:
            text = content.removeprefix("\ufeff")

        if not text.strip():
            return CsvDocument(
                headers=(),
                rows=(),
                errors=(ImportRowError(row=1, column="", message="File is empty."),),
            )

        reader = csv.reader(io.StringIO(text, newline=""))
        errors: list[ImportRowError] = []
        headers: tuple[str, ...] | None = None
        rows: list[CsvRow] = []
        previous_line = 0
        cell_count = 0

        try:
            for record in reader:
                start_line = previous_line + 1
                previous_line = reader.line_num
                if not record or all(cell.strip() == "" for cell in record):
                    continue

                if headers is None:
                    headers = tuple(cell.strip() for cell in record)
                    errors.extend(self._validate_headers(headers))
                    if self._max_columns is not None and len(headers) > self._max_columns:
                        errors.append(
                            ImportRowError(
                                row=1,
                                column="",
                                message=f"File exceeds the {self._max_columns} column limit.",
                            )
                        )
                    if errors:
                        return CsvDocument(headers=headers, rows=(), errors=tuple(errors))
                    continue

                cell_count += len(record)
                if self._max_cells is not None and cell_count > self._max_cells:
                    errors.append(
                        ImportRowError(
                            row=start_line,
                            column="",
                            message=f"File exceeds the {self._max_cells} cell limit.",
                        )
                    )
                    break

                if self._max_cell_chars is not None:
                    oversize = next(
                        (
                            header
                            for header, value in zip(headers, record, strict=True)
                            if len(value) > self._max_cell_chars
                        ),
                        None,
                    )
                    if oversize is not None:
                        errors.append(
                            ImportRowError(
                                row=start_line,
                                column=oversize,
                                message=(
                                    f"Cell exceeds the {self._max_cell_chars} character limit."
                                ),
                            )
                        )
                        break

                if len(record) != len(headers):
                    errors.append(
                        ImportRowError(
                            row=start_line,
                            column="",
                            message=(f"Expected {len(headers)} column(s), found {len(record)}."),
                        )
                    )
                    continue

                if self._max_rows is not None and len(rows) >= self._max_rows:
                    errors.append(
                        ImportRowError(
                            row=start_line,
                            column="",
                            message=f"File exceeds the {self._max_rows} row limit.",
                        )
                    )
                    break

                rows.append(
                    CsvRow(
                        row_number=start_line,
                        values={
                            header: value.strip()
                            for header, value in zip(headers, record, strict=True)
                        },
                        raw_values=dict(zip(headers, record, strict=True)),
                    )
                )
        except csv.Error as exc:
            errors.append(
                ImportRowError(
                    row=previous_line + 1,
                    column="",
                    message=f"CSV syntax error: {exc}.",
                )
            )

        if headers is None:
            return CsvDocument(
                headers=(),
                rows=(),
                errors=(ImportRowError(row=1, column="", message="File has no header row."),),
            )

        return CsvDocument(headers=headers, rows=tuple(rows), errors=tuple(errors))

    @staticmethod
    def _validate_headers(headers: tuple[str, ...]) -> list[ImportRowError]:
        errors: list[ImportRowError] = []
        seen: set[str] = set()
        for index, header in enumerate(headers, start=1):
            if not header:
                errors.append(
                    ImportRowError(
                        row=1,
                        column=f"column {index}",
                        message="Header names must not be blank.",
                    )
                )
                continue
            if header in seen:
                errors.append(
                    ImportRowError(
                        row=1,
                        column=header,
                        message=f"Duplicate header {header!r}.",
                    )
                )
            seen.add(header)
        return errors
