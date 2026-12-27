"""Email template merge-field substitution (SMTP document emailing, section 3).

The merge fields are the fixed set the brief names: ``{{document_number}}``,
``{{partner_name}}``, ``{{amount_due}}`` and ``{{due_date}}``. Substitution
runs at **queue time** and the rendered subject/body land on the outbox row,
so a later template edit cannot rewrite queued mail. Rendering is a plain
token scan over ``str`` values — no expression evaluation, matching the
DOC-25 "declarative only" rule of thumb in this codebase — and an unknown
``{{field}}`` stays verbatim in the output so a typo is visible instead of
being silently deleted.
"""

from __future__ import annotations

import re
from collections.abc import Mapping

EMAIL_MERGE_FIELDS: tuple[str, ...] = (
    "document_number",
    "partner_name",
    "amount_due",
    "due_date",
)

# Message-template code per supported document type. The codes are seeded by
# migration 20261226_0056 into the existing ``message_template`` table.
TEMPLATE_CODES: dict[str, str] = {
    "SALES_INVOICE": "email.sales_invoice",
    "STATEMENT": "email.statement",
    "SALES_ACKNOWLEDGEMENT": "email.sales_acknowledgement",
}

_TOKEN_RE = re.compile(r"\{\{(.*?)\}\}", re.DOTALL)


def render_template(text: str, values: Mapping[str, str]) -> str:
    """Replace every known ``{{field}}`` placeholder; leave unknown ones verbatim."""

    def _replace(match: re.Match[str]) -> str:
        token = match.group(1).strip()
        if token in values:
            return values[token]
        return match.group(0)

    return _TOKEN_RE.sub(_replace, text)


__all__ = ["EMAIL_MERGE_FIELDS", "TEMPLATE_CODES", "render_template"]
