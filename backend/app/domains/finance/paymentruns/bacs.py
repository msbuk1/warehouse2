"""BACS Standard 18 payment file writer (feature 24, R2R-69).

Implements the published customer-file layout (Zoho Books "Generate BACS
File" field tables, cross-checked against the Access/Dimensions Standard 18
guide) behind the :class:`PaymentFileWriter` protocol so another bank
variant can be added without touching confirmation:

* label records (VOL1/HDR1/HDR2/UHL1/EOF1/EOF2/UTL1) are 80 characters;
* payment data records (STD per payee and one CONTRA) are 106 characters;
* amounts are in pence, zero-filled; every record ends CRLF; ASCII only.

Bank-variant fields that the published tables leave ambiguous (chosen
conventions, flagged here as the brief requires):

* VOL1 serial (positions 5-10): the tables say only "6 digit serial number".
  We derive it in the service as ``DDD`` (day of run date) plus a running
  three-digit sequence of confirmed runs that day, zero-padded, never all
  spaces or zeroes.
* HDR1 expiry date (48-53): presence is agreed but the derivation is not
  published (it must follow the UHL1 processing day). We use run date + 3
  calendar days, in ``␣YYDDD`` form like the creation date.
* HDR2 record length (11-15): Zoho publishes ``00100`` (single processing
  day) although its own STD field table spans 106 positions; banks differ.
  We follow Zoho verbatim (``00100``) while writing 106-character records
  with positions 101-106 blank.
* UHL1 country code (23-28): Zoho lists a single ``0`` for two/four/six
  character fields here; we zero-fill all six positions, and the currency
  code (21-22) is ``00``.
* UHL1 file number (38-40): Zoho says "a random 3 digit number"; we reuse
  the VOL serial's running three digits so a file is reproducible.
* CONTRA narrative (47-64): Zoho puts user narrative here and ``CONTRA``
  at 65-82; the feature-24 pin puts ``CONTRA`` in the narrative/reference
  fields, so both fields carry ``CONTRA``.
* EOF records repeat HDR1/HDR2 verbatim apart from the first four
  characters (per Zoho), including the zero-filled block count.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

MAX_BACS_PENCE = 99_999_999_999  # 11 digits: £999,999,999.99 per record

_SORT_CODE_RE = re.compile(r"^\d{6}$")
_ACCOUNT_RE = re.compile(r"^\d{1,8}$")


def normalise_sort_code(value: str | None) -> str | None:
    """Sort code with dashes/spaces removed, or ``None`` when not 6 digits."""

    if value is None:
        return None
    cleaned = value.replace("-", "").replace(" ", "")
    return cleaned if _SORT_CODE_RE.match(cleaned) else None


def normalise_account_number(value: str | None) -> str | None:
    """Account number as 8 zero-padded digits, or ``None`` when unusable."""

    if value is None:
        return None
    cleaned = value.replace("-", "").replace(" ", "")
    return cleaned.zfill(8) if _ACCOUNT_RE.match(cleaned) else None


def sanitise_bacs_text(value: str | None) -> str:
    """Transliterate to printable ASCII, collapsing runs of whitespace."""

    if not value:
        return ""
    decomposed = unicodedata.normalize("NFKD", value)
    ascii_only = decomposed.encode("ascii", "ignore").decode("ascii")
    printable = "".join(char if 32 <= ord(char) <= 126 else " " for char in ascii_only)
    return " ".join(printable.split())


def _field18(value: str | None) -> str:
    return sanitise_bacs_text(value)[:18].ljust(18)


def _bacs_date(day: date) -> str:
    """``␣YYDDD`` — blank, two-digit year, day of year (Positions are 6)."""

    return f" {day.strftime('%y')}{day.timetuple().tm_yday:03d}"


def amount_to_pence(amount: Decimal) -> int:
    """Exact pence for a 2dp money amount; rejects negative or over-cap."""

    pence = int((amount * 100).to_integral_value())
    if pence < 0 or pence > MAX_BACS_PENCE:
        raise ValueError(f"Amount {amount} exceeds the BACS record limit (£999,999,999.99).")
    return pence


@dataclass(frozen=True)
class BacsPayee:
    """One STD record's worth of data (normalised sort/account already)."""

    supplier_id: str
    sort_code: str
    account_number: str
    account_name: str
    amount: Decimal


@dataclass(frozen=True)
class BacsControlTotals:
    """Totals recalculated by re-parsing a generated file."""

    debit_pence: int
    credit_pence: int
    debit_count: int
    credit_count: int


def _record(segments: Sequence[tuple[int, str]], *, expected: int) -> str:
    record = "".join(value.ljust(width)[:width] for width, value in segments)
    if len(record) != expected:  # pragma: no cover - construction guard
        raise ValueError(f"BACS record built at {len(record)} chars, expected {expected}.")
    return record


class BacsStandard18Writer:
    """Zoho-layout BACS Standard 18 writer (see the module docstring)."""

    def build(
        self,
        *,
        sun: str,
        originating_sort_code: str,
        originating_account_number: str,
        originator_name: str,
        processing_date: date,
        reference: str,
        payees: Sequence[BacsPayee],
        serial: str,
    ) -> bytes:
        """Build the complete file (CRLF after every record, ASCII only)."""

        if re.fullmatch(r"\d{6}", sun) is None:
            raise ValueError("SUN must be six digits.")
        if re.fullmatch(r"\d{6}", serial) is None or serial == "000000":
            raise ValueError("VOL serial must be six digits and not all zeroes.")
        if not payees:
            raise ValueError("A BACS file needs at least one payment.")
        clean_reference = _field18(reference)
        clean_originator = _field18(originator_name)
        if not clean_originator.strip():
            raise ValueError("Originator name must not be empty after sanitising.")
        amounts = [amount_to_pence(payee.amount) for payee in payees]
        total_pence = sum(amounts)
        if total_pence > MAX_BACS_PENCE:
            raise ValueError("Payment total exceeds the BACS contra record limit.")

        vol1 = _record(
            [
                (4, "VOL1"),
                (6, serial),
                (1, "0"),
                (30, ""),
                (6, sun),
                (32, ""),
                (1, "1"),
            ],
            expected=80,
        )
        hdr1 = _record(
            [
                (4, "HDR1"),
                (1, "A"),
                (6, sun),
                (1, "S"),
                (2, ""),
                (1, "1"),
                (6, ""),
                (6, serial),
                (4, "0001"),
                (4, "0001"),
                (6, ""),
                (6, _bacs_date(processing_date)),
                (6, _bacs_date(processing_date + timedelta(days=3))),
                (1, "0"),
                (6, "000000"),
                (20, ""),
            ],
            expected=80,
        )
        hdr2 = _record(
            [
                (4, "HDR2"),
                (1, "F"),
                (5, "02000"),
                (5, "00100"),
                (35, ""),
                (2, "00"),
                (28, ""),
            ],
            expected=80,
        )
        uhl1 = _record(
            [
                (4, "UHL1"),
                (6, _bacs_date(processing_date)),
                (10, "999999"),
                (2, "00"),
                (6, "000000"),
                (9, "1 DAILY"),
                (3, serial[-3:]),
                (7, ""),
                (7, "   0000"),
                (26, ""),
            ],
            expected=80,
        )

        records = [vol1, hdr1, hdr2, uhl1]
        for payee, pence in zip(payees, amounts, strict=True):
            records.append(
                _record(
                    [
                        (6, payee.sort_code),
                        (8, payee.account_number),
                        (1, "0"),
                        (2, "99"),
                        (6, originating_sort_code),
                        (8, originating_account_number),
                        (4, ""),
                        (11, str(pence).zfill(11)),
                        (18, clean_originator),
                        (18, clean_reference),
                        (18, _field18(payee.account_name)),
                        (6, ""),
                    ],
                    expected=106,
                )
            )
        records.append(
            _record(
                [
                    (6, originating_sort_code),
                    (8, originating_account_number),
                    (1, "0"),
                    (2, "17"),
                    (6, originating_sort_code),
                    (8, originating_account_number),
                    (4, ""),
                    (11, str(total_pence).zfill(11)),
                    (18, "CONTRA"),
                    (18, "CONTRA"),
                    (18, clean_originator),
                    (6, ""),
                ],
                expected=106,
            )
        )
        records.append("EOF1" + hdr1[4:])
        records.append("EOF2" + hdr2[4:])
        records.append(
            _record(
                [
                    (4, "UTL1"),
                    (13, str(total_pence).zfill(13)),
                    (13, str(total_pence).zfill(13)),
                    (7, "0000001"),
                    (7, str(len(payees)).zfill(7)),
                    (10, ""),
                    (26, ""),
                ],
                expected=80,
            )
        )
        return ("\r\n".join(records) + "\r\n").encode("ascii")

    def verify(
        self,
        data: bytes,
        *,
        expected_total_pence: int,
        expected_payment_count: int,
    ) -> BacsControlTotals:
        """Re-parse ``data`` and recalculate control totals against detail.

        Raises ``ValueError`` on any structural or total mismatch. Used both
        right after generation (before the blob is stored) and on download.
        """

        try:
            text = data.decode("ascii")
        except UnicodeDecodeError as exc:
            raise ValueError("BACS file is not ASCII.") from exc
        if "\r\n" not in text or not text.endswith("\r\n"):
            raise ValueError("BACS records must end with CRLF.")
        records = text[:-2].split("\r\n") if text.endswith("\r\n") else text.split("\r\n")
        if any("\r" in record or "\n" in record for record in records):
            raise ValueError("BACS file contains stray line breaks.")
        if len(records) < 8:
            raise ValueError("BACS file is too short.")
        labels = records[:4] + records[-3:]
        if [label[:4] for label in labels] != [
            "VOL1",
            "HDR1",
            "HDR2",
            "UHL1",
            "EOF1",
            "EOF2",
            "UTL1",
        ]:
            raise ValueError("BACS label records are out of order.")
        if any(len(label) != 80 for label in labels):
            raise ValueError("BACS label records must be 80 characters.")
        if records[-3] != "EOF1" + records[1][4:] or records[-2] != "EOF2" + records[2][4:]:
            raise ValueError("BACS EOF records do not repeat the HDR records.")
        data_records = records[4:-3]
        if len(data_records) < 2 or any(len(record) != 106 for record in data_records):
            raise ValueError("BACS data records must be 106 characters.")
        std_records, contra = data_records[:-1], data_records[-1]
        if contra[15:17] != "17":
            raise ValueError("BACS contra record must carry transaction code 17.")
        credit_pence = 0
        for record in std_records:
            if record[15:17] != "99":
                raise ValueError("BACS payment records must carry transaction code 99.")
            amount_text = record[35:46]
            if not amount_text.isdigit():
                raise ValueError("BACS payment amount is not numeric.")
            credit_pence += int(amount_text)
        contra_text = contra[35:46]
        if not contra_text.isdigit():
            raise ValueError("BACS contra amount is not numeric.")
        debit_pence = int(contra_text)
        utl = records[-1]
        totals = BacsControlTotals(
            debit_pence=debit_pence,
            credit_pence=credit_pence,
            debit_count=1,
            credit_count=len(std_records),
        )
        if utl[4:17] != str(debit_pence).zfill(13) or utl[17:30] != str(credit_pence).zfill(13):
            raise ValueError("BACS UTL1 totals do not match the detail records.")
        if utl[30:37] != "0000001" or utl[37:44] != str(len(std_records)).zfill(7):
            raise ValueError("BACS UTL1 counts do not match the detail records.")
        if credit_pence != debit_pence:
            raise ValueError("BACS contra total does not match the payment records.")
        if credit_pence != expected_total_pence or len(std_records) != expected_payment_count:
            raise ValueError("BACS control totals do not match the posted payments.")
        return totals


__all__ = [
    "MAX_BACS_PENCE",
    "BacsControlTotals",
    "BacsPayee",
    "BacsStandard18Writer",
    "amount_to_pence",
    "normalise_account_number",
    "normalise_sort_code",
    "sanitise_bacs_text",
]
