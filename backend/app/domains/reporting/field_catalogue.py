"""Field declarations shared by reporting views and the record inspector (INS-05; ADR-0051).

A record type declares each of its stored fields once, beside its model: what
the field is called, what it holds and who may see it. Later slices of feature
40 build the reporting view and the inspector from the same declaration, so
the two cannot drift apart. The catalogue describes fields; it never reads
data and does not draw data entry screens.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum

from pydantic import BaseModel

from app.models.base import Base


class FieldKind(StrEnum):
    """What a field holds, which decides how its value is formatted."""

    ID = "id"
    TEXT = "text"
    INTEGER = "integer"
    MONEY = "money"
    QUANTITY = "quantity"
    MEASUREMENT = "measurement"
    RATE = "rate"
    """An exchange rate, held to more decimal places than money."""
    BOOLEAN = "boolean"
    DATE = "date"
    TIMESTAMP = "timestamp"
    STATUS = "status"
    """A document status: a shared number (X-25) or the document's own word."""


class Sensitivity(StrEnum):
    """Where a field may appear (INS-05)."""

    OPEN = "open"
    """May appear in reporting views, exports and the inspector.

    A document has no generated view, so its Open fields are only in the
    hand-written views that hold them (ADR-0052).
    """

    RESTRICTED = "restricted"
    """Only in the inspector, and only with the permission named on the field."""

    HIDDEN = "hidden"
    """Named in the inspector without its value; never in a view."""


@dataclass(frozen=True)
class RecordLink:
    """The record an ID field points to and the columns that name it (QRY-09).

    ``view_permission`` opens the linked record's own page, and is ``None`` for
    a record that has no page of its own. The code and name show without it, as
    they do in the reporting views. ``join_column`` is the linked table's column
    the field holds: the surrogate ``id``, or the code itself where the code is
    the primary key (ADR-0056).
    """

    table: str
    prefix: str
    name_column: str = "name"
    code_column: str | None = "code"
    join_column: str = "id"
    view_permission: str | None = field(kw_only=True)

    @property
    def code_key(self) -> str | None:
        """Return the key of the readable code shown beside the link."""

        if self.code_column is None:
            return None
        # The other views call these vat_code and vat_code_name, not vat_code_code.
        return self.prefix if self.prefix.endswith("_code") else f"{self.prefix}_code"

    @property
    def readable_keys(self) -> tuple[str, ...]:
        """Return the keys of the readable values shown beside the ID."""

        if self.code_key is None:
            return (f"{self.prefix}_name",)
        return (self.code_key, f"{self.prefix}_name")


@dataclass(frozen=True)
class FieldSpec:
    """One stored field; ``key`` is the column and API name.

    ``view_column`` renames the field in the reporting view, so that a record's
    ID, code and name match the columns the other views already use.
    """

    key: str
    label: str
    kind: FieldKind = FieldKind.TEXT
    sensitivity: Sensitivity = Sensitivity.OPEN
    permission: str | None = None
    link: RecordLink | None = None
    view_column: str | None = None
    #: Whether the field's own column appears in the generated view. An ID
    #: field with a link still shows the linked record's code and name, and
    #: the inspector still reads the field itself (INS-01..07); only the raw
    #: UUID column is kept out of the view (issue 198).
    in_view: bool = True

    def __post_init__(self) -> None:
        if (self.sensitivity is Sensitivity.RESTRICTED) != (self.permission is not None):
            raise ValueError(
                f"{self.key}: a restricted field names a permission and no other field may"
            )
        # A link needs the field that holds the linked record's identifier: an
        # ID field, or the record's own code where the code is the key.
        if (
            self.link is not None
            and self.kind is not FieldKind.ID
            and self.key != self.link.code_key
        ):
            raise ValueError(f"{self.key}: only an ID field can link to another record")
        if self.view_column is not None and self.sensitivity is not Sensitivity.OPEN:
            raise ValueError(f"{self.key}: only an Open field appears in a view")


@dataclass(frozen=True)
class RelationSpec:
    """Records in another table that belong to a record, such as a customer's orders.

    ``parent_column`` holds the record's ID and ``view_permission`` is the one
    the related records' own list needs. ``only`` keeps the rows where one
    column has one value. Rows come newest first, or by ``order_by`` where they
    have an order of their own. The fields are the few that identify a row, all
    Open.
    """

    key: str
    label: str
    table: str
    parent_column: str
    view_permission: str
    fields: tuple[FieldSpec, ...]
    only: tuple[str, str] | None = None
    order_by: str | None = None

    def __post_init__(self) -> None:
        if any(spec.sensitivity is not Sensitivity.OPEN for spec in self.fields):
            raise ValueError(f"{self.key}: a related list shows Open fields only")


@dataclass(frozen=True)
class RecordTypeSpec:
    """One record type: its model, its own view permission and all its fields.

    ``view_name`` is the generated view. A document has none: the hand-written
    view of its lines is the one to query (ADR-0052).

    ``api_only`` lists values the record's API works out and does not store on
    the record, each with the reason. They are not part of the catalogue.
    """

    key: str
    label: str
    view_name: str | None
    model: type[Base]
    api_schema: type[BaseModel]
    view_permission: str
    fields: tuple[FieldSpec, ...]
    api_only: Mapping[str, str] = field(default_factory=dict)
    relations: tuple[RelationSpec, ...] = ()

    def __post_init__(self) -> None:
        keys = [spec.view_column or spec.key for spec in self.fields if spec.in_view]
        # A link's code and name are columns of the generated view only. A document
        # has no such view, and stores its own copy of names such as customer_name.
        # A link whose code key is its own field's view column replaces that
        # column in place (the field holds the code), so it declares one column.
        has_generated_view = self.view_name is not None
        if has_generated_view:
            keys += [
                key
                for spec in self.fields
                if spec.link
                for key in spec.link.readable_keys
                if key != (spec.view_column or spec.key)
            ]
        repeated = sorted({key for key in keys if keys.count(key) > 1})
        if repeated:
            raise ValueError(f"{self.key}: declared more than once: {', '.join(repeated)}")

    def fields_with(self, sensitivity: Sensitivity) -> tuple[FieldSpec, ...]:
        """Return the fields of one sensitivity, in declared order."""

        return tuple(spec for spec in self.fields if spec.sensitivity is sensitivity)


def restricted(key: str, label: str, permission: str) -> FieldSpec:
    """Declare a text field that only the inspector shows, behind ``permission``."""

    return FieldSpec(key, label, sensitivity=Sensitivity.RESTRICTED, permission=permission)


def document_fields(date_key: str | None = None, *, total: bool = True) -> tuple[FieldSpec, ...]:
    """Declare the columns that identify a document in a related list."""

    return (
        FieldSpec("document_number", "Number"),
        *((FieldSpec(date_key, "Date", FieldKind.DATE),) if date_key else ()),
        FieldSpec("status", "Status", FieldKind.STATUS),
        *(
            (
                FieldSpec("grand_total", "Total", FieldKind.MONEY),
                FieldSpec("currency_code", "Currency"),
            )
            if total
            else ()
        ),
        FieldSpec("created_at", "Created", FieldKind.TIMESTAMP),
    )


def master_data_fields(view_permission: str) -> tuple[FieldSpec, ...]:
    """Declare the columns every ``MasterDataMixin`` record shares.

    The two user columns hold login names, so they stay out of bulk views.
    """

    return (
        FieldSpec("is_active", "Active", FieldKind.BOOLEAN),
        FieldSpec("version", "Version", FieldKind.INTEGER),
        restricted("created_by", "Created by", view_permission),
        restricted("updated_by", "Updated by", view_permission),
        FieldSpec("created_at", "Created", FieldKind.TIMESTAMP),
        FieldSpec("updated_at", "Last updated", FieldKind.TIMESTAMP),
    )


def user_link(key: str, label: str, view_permission: str) -> FieldSpec:
    """Declare the user account behind a login name, withheld like the name itself."""

    return FieldSpec(
        key,
        label,
        FieldKind.ID,
        Sensitivity.RESTRICTED,
        view_permission,
        RecordLink(
            "app_user",
            key.removesuffix("_user_id"),
            name_column="display_name",
            code_column=None,
            view_permission="identity:users:view",
        ),
    )


def document_header_fields(view_permission: str) -> tuple[FieldSpec, ...]:
    """Declare the columns every ``DocumentMixin`` record shares."""

    return (
        FieldSpec("document_type", "Document type"),
        FieldSpec("currency_code", "Currency"),
        FieldSpec("exchange_rate", "Exchange rate", FieldKind.RATE),
        FieldSpec("rate_source", "Rate source"),
        FieldSpec("forward_contract_ref", "Forward contract"),
        FieldSpec("source_document_type", "Source document type"),
        FieldSpec("source_document_id", "Source document"),
        FieldSpec("posted_at", "Posted", FieldKind.TIMESTAMP),
        FieldSpec("version", "Version", FieldKind.INTEGER),
        restricted("created_by", "Created by", view_permission),
        restricted("updated_by", "Updated by", view_permission),
        FieldSpec("created_at", "Created", FieldKind.TIMESTAMP),
        FieldSpec("updated_at", "Last updated", FieldKind.TIMESTAMP),
    )


def document_total_fields() -> tuple[FieldSpec, ...]:
    """Declare a document's totals, in its own currency and then in GBP."""

    totals = (
        ("line_net_total", "Lines net"),
        ("line_vat_total", "Lines VAT"),
        ("charge_net_total", "Charges net"),
        ("charge_vat_total", "Charges VAT"),
        ("grand_total", "Total"),
    )
    return (
        *(FieldSpec(key, label, FieldKind.MONEY) for key, label in totals),
        *(FieldSpec(f"{key}_base", f"{label} (GBP)", FieldKind.MONEY) for key, label in totals),
    )


def address_fields(prefix: str, label: str, view_permission: str) -> tuple[FieldSpec, ...]:
    """Declare an address copied onto a document; its street lines are Restricted."""

    return (
        restricted(f"{prefix}_address_line1", f"{label} address line 1", view_permission),
        restricted(f"{prefix}_address_line2", f"{label} address line 2", view_permission),
        FieldSpec(f"{prefix}_city", f"{label} town or city"),
        FieldSpec(f"{prefix}_county", f"{label} county"),
        FieldSpec(f"{prefix}_postcode", f"{label} postcode"),
        FieldSpec(f"{prefix}_country_code", f"{label} country code"),
    )


def line_fields(price_key: str, price_label: str) -> tuple[FieldSpec, ...]:
    """Declare the columns that identify a document line, starting with its product."""

    return (
        FieldSpec(
            "product_id",
            "Product",
            FieldKind.ID,
            link=RecordLink(
                "product",
                "product",
                name_column="description",
                code_column="sku",
                view_permission="catalog:product:view",
            ),
        ),
        FieldSpec("line_number", "Line", FieldKind.INTEGER),
        FieldSpec("quantity", "Quantity", FieldKind.QUANTITY),
        FieldSpec("uom_code", "Unit"),
        FieldSpec(price_key, price_label, FieldKind.MONEY),
        FieldSpec("net_amount", "Net amount", FieldKind.MONEY),
        FieldSpec("vat_amount", "VAT", FieldKind.MONEY),
    )


CHARGE_FIELDS = (
    FieldSpec("definition_name", "Charge"),
    FieldSpec("definition_code", "Code"),
    FieldSpec("line_number", "Line", FieldKind.INTEGER),
    FieldSpec("amount", "Calculated amount", FieldKind.MONEY),
    FieldSpec("override_amount", "Changed to", FieldKind.MONEY),
)
WAREHOUSE_LINK = RecordLink("warehouse", "warehouse", view_permission="warehouse:warehouse:view")
PAYMENT_TERM_FIELD = FieldSpec(
    "payment_term_id",
    "Payment terms",
    FieldKind.ID,
    link=RecordLink("payment_term", "payment_term", view_permission="partners:payment-term:view"),
    in_view=False,
)
# Values a document's API works out or adds from other tables.
DOCUMENT_API_ONLY = {
    "lines": "separate records, shown under related records",
    "charges": "separate records, shown under related records",
    "status_label": "the name of the stored status",
    "base_currency_code": "the company's base currency, not the document's",
    "rate_feed_variance_pct": "worked out from today's rate",
}
