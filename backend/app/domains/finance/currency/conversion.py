"""Document currency: rate resolution, override, lock and base twins.

Feature 32 slice 2 (32B sections 5 and 6): the one write path for
``currency_code``, ``exchange_rate``, ``rate_source`` and
``forward_contract_ref`` on a document header. Routes and document services
call this; nothing else writes those fields.

Rates are units of foreign currency per GBP (FX-02). The base currency
resolves to an effective rate of 1 with a NULL source and stores NULL in both
rate columns (32B section 4.1); every conversion therefore divides by the
header rate when it converts at all, and multiplies only where the rate is FC
per GBP applied to a base value (reprice, D-P5).
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import (
    ConflictError,
    MultiCurrencyDisabledError,
    PermissionDeniedError,
    UnprocessableError,
)
from app.domains.finance.currency.models import (
    CompanyCurrencySetting,
    Currency,
    ExchangeRate,
)
from app.domains.identity.context import ActorContext
from app.domains.platform.money import (
    ONE,
    RATE_SCALE,
    ZERO,
    as_decimal,
    round_line_money,
    to_money,
)

# FX-04 tolerance: a manual/forward rate beyond this percentage away from the
# feed rate for the same date warns (32B section 5.3, Matt's answer 8: a
# module constant at 5 %, not a company setting).
FX_RATE_TOLERANCE_PCT = Decimal("5")

# D-B4: resolution walks back at most this many days — the window the BoE
# feed covers — and never looks forward.
RATE_LOOKBACK_DAYS = 7

RATE_SOURCES = ("FEED", "MANUAL", "FORWARD")

CURRENCY_EDIT_SCOPE = "accounting:currency:edit"


class MissingExchangeRateError(UnprocessableError):
    """No rate row for the currency within the look-back window (D-B4)."""

    code = "missing_exchange_rate"
    default_message = "No exchange rate is available for that currency and date."


@dataclass(frozen=True)
class DocumentRate:
    """The effective rate for one document and the warning, if any."""

    rate: Decimal
    source: str | None
    variance_pct: Decimal | None = None

    @property
    def is_base(self) -> bool:
        return self.source is None


def _permissions_of(actor: str | ActorContext) -> frozenset[str]:
    return actor.permissions if isinstance(actor, ActorContext) else frozenset()


def _validate_rate_value(rate: Decimal | int | str) -> Decimal:
    value = as_decimal(rate)
    if not value.is_finite() or value <= 0:
        raise UnprocessableError(
            "exchange_rate must be greater than zero.", details={"field": "exchange_rate"}
        )
    exponent = value.as_tuple().exponent
    if not isinstance(exponent, int) or -exponent > RATE_SCALE:
        raise UnprocessableError(
            f"exchange_rate may have at most {RATE_SCALE} decimal places.",
            details={"field": "exchange_rate"},
        )
    return value


class DocumentCurrencyService:
    """Resolve, override and lock the four currency fields on a header."""

    def __init__(self, session: Session, *, settings: Settings | None = None) -> None:
        self._session = session
        self._settings = settings

    # ------------------------------------------------------------------ gate
    def enabled(self) -> bool:
        """Read the one feature switch at call time (32B section 15)."""
        settings = self._settings or get_settings()
        return bool(settings.multi_currency_enabled)

    def require_enabled(
        self,
        *,
        currency_code: str,
        explicit_rate: bool = False,
    ) -> None:
        """Refuse non-base documents and explicit rates while the flag is off.

        Raising before any rate row is read keeps flag-off behaviour identical
        to today: no non-GBP document, no exchange_rate row touched.
        """
        if self.enabled():
            return
        base = self.base_currency_code()
        if currency_code != base or explicit_rate:
            raise MultiCurrencyDisabledError(
                details={"currency_code": currency_code, "base_currency_code": base}
            )

    def require_documents_base(self, *documents: Any) -> None:
        """Refuse a non-base document in an allocation input (32C §11).

        The second slice-4 choke point: while the flag is off, no payment,
        receipt, credit, debit note or write-off may settle a document that
        is not in the base currency — the same setting and the same error
        as :meth:`require_enabled`. It reads no exchange-rate row, so
        flag-off behaviour stays exactly today's.
        """
        if self.enabled():
            return
        base: str | None = None
        for document in documents:
            code = getattr(document, "currency_code", None)
            if not code:
                continue
            if base is None:
                base = self.base_currency_code()
            if code != base:
                raise MultiCurrencyDisabledError(
                    details={"currency_code": code, "base_currency_code": base}
                )

    # -------------------------------------------------------------- lookups
    def base_currency_code(self) -> str:
        setting = self._session.get(CompanyCurrencySetting, 1)
        return setting.base_currency_code if setting is not None else "GBP"

    def _currency(self, code: str) -> Currency:
        currency = self._session.get(Currency, code)
        if currency is None:
            raise UnprocessableError(
                "Unknown currency.", details={"field": "currency_code", "currency_code": code}
            )
        return currency

    def minor_units_for(self, currency_code: str) -> int:
        """Minor units for document-currency rounding (FX-11); 2 as fallback."""
        if currency_code == self.base_currency_code():
            return self.base_minor_units()
        currency = self._currency(currency_code)
        return 2 if currency.minor_units is None else int(currency.minor_units)

    def base_minor_units(self) -> int:
        """Base-currency minor units; 2 when the reference row is absent."""
        base = self._session.get(Currency, self.base_currency_code())
        if base is None or base.minor_units is None:
            return 2
        return int(base.minor_units)

    def ensure_active(self, currency_code: str) -> Currency:
        """Activation gates use (32A): an inactive currency cannot be used."""
        currency = self._currency(currency_code)
        if not currency.is_active:
            raise UnprocessableError(
                "That currency is not active.",
                details={"field": "currency_code", "currency_code": currency_code},
            )
        return currency

    # ------------------------------------------------------------- resolve
    def resolve(self, *, currency_code: str, document_date: date) -> DocumentRate:
        """Resolve the rate for a document date (D-B4).

        Base currency -> effective rate 1, source NULL (no row is read).
        Otherwise the row for the document date, walking back up to seven
        days; never forward, never "latest available".
        """
        if currency_code == self.base_currency_code():
            return DocumentRate(rate=ONE, source=None)
        self.ensure_active(currency_code)
        row = self._session.execute(
            select(ExchangeRate)
            .where(
                ExchangeRate.currency_code == currency_code,
                ExchangeRate.rate_date <= document_date,
                ExchangeRate.rate_date >= document_date - timedelta(days=RATE_LOOKBACK_DAYS),
            )
            .order_by(ExchangeRate.rate_date.desc())
            .limit(1)
        ).scalar_one_or_none()
        if row is None:
            raise MissingExchangeRateError(
                details={
                    "currency_code": currency_code,
                    "document_date": document_date.isoformat(),
                }
            )
        return DocumentRate(rate=row.rate, source=row.source)

    def feed_rate_on(self, *, currency_code: str, document_date: date) -> Decimal | None:
        """The feed/manual row for exactly the document date, if present."""
        row = self._session.execute(
            select(ExchangeRate.rate).where(
                ExchangeRate.currency_code == currency_code,
                ExchangeRate.rate_date == document_date,
            )
        ).scalar_one_or_none()
        return None if row is None else as_decimal(row)

    # ------------------------------------------------------------- override
    def _variance_pct(self, chosen: Decimal, reference: Decimal) -> Decimal:
        if reference == 0:
            return Decimal("0")
        return ((chosen - reference) / reference * 100).quantize(Decimal("0.01"))

    def tolerance_variance_pct(
        self, *, currency_code: str, document_date: date, rate: Decimal | int | str | None
    ) -> Decimal | None:
        """The FX-04 advisory warning, carried on the HTTP response (32B §5.3).

        Returns the percentage the chosen rate sits away from the feed rate for
        the document date, and only when that distance is beyond
        ``FX_RATE_TOLERANCE_PCT`` — inside tolerance (and for the base
        currency, which has no feed row at all) there is no warning to carry.
        A NULL header rate is the base currency, so both the check and its
        lookup are skipped: a GBP document costs no query and the flag-off
        default is unchanged.
        """
        if rate is None or currency_code == self.base_currency_code():
            return None
        reference = self.feed_rate_on(currency_code=currency_code, document_date=document_date)
        if reference is None:
            return None
        variance = self._variance_pct(as_decimal(rate), reference)
        if abs(variance) > FX_RATE_TOLERANCE_PCT:
            return variance
        return None

    def _require_currency_edit(self, actor: str | ActorContext) -> None:
        """32B §5.2: an explicit rate or currency is a finance override."""
        if CURRENCY_EDIT_SCOPE not in _permissions_of(actor):
            raise PermissionDeniedError(
                "Setting an explicit exchange rate or currency requires the "
                "currency edit permission.",
                details={"required_scope": CURRENCY_EDIT_SCOPE},
            )

    def override(
        self,
        *,
        actor: str | ActorContext,
        currency_code: str,
        document_date: date,
        exchange_rate: Decimal | int | str,
        rate_source: str,
        forward_contract_ref: str | None = None,
    ) -> DocumentRate:
        """Accept an explicit client-supplied rate (section 5.2).

        Needs ``accounting:currency:edit`` on top of the route's own scope;
        ``FORWARD`` needs a contract reference; ``FEED`` is the resolver's
        label and cannot be supplied by a client.
        """
        self._require_currency_edit(actor)
        if rate_source == "FEED":
            raise UnprocessableError(
                "rate_source 'FEED' is set by rate resolution and cannot be supplied.",
                details={"field": "rate_source"},
            )
        if rate_source not in ("MANUAL", "FORWARD"):
            raise UnprocessableError(
                "rate_source must be MANUAL or FORWARD.",
                details={"field": "rate_source"},
            )
        if rate_source == "FORWARD" and not (forward_contract_ref or "").strip():
            raise UnprocessableError(
                "A FORWARD rate requires forward_contract_ref.",
                details={"field": "forward_contract_ref"},
            )
        if rate_source == "MANUAL" and forward_contract_ref:
            raise UnprocessableError(
                "forward_contract_ref is only valid with rate_source FORWARD.",
                details={"field": "forward_contract_ref"},
            )
        value = _validate_rate_value(exchange_rate)
        if currency_code == self.base_currency_code():
            raise UnprocessableError(
                "The base currency needs no exchange rate.",
                details={"field": "exchange_rate"},
            )
        self.ensure_active(currency_code)
        variance = self.tolerance_variance_pct(
            currency_code=currency_code, document_date=document_date, rate=value
        )
        return DocumentRate(rate=value, source=rate_source, variance_pct=variance)

    # --------------------------------------------------------------- apply
    def apply(
        self,
        *,
        actor: str | ActorContext,
        document: Any,
        currency_code: str,
        document_date: date,
        exchange_rate: Decimal | int | str | None = None,
        rate_source: str | None = None,
        forward_contract_ref: str | None = None,
        explicit_currency: bool = False,
        request_id: str | None = None,
        audit: Any | None = None,
    ) -> DocumentRate:
        """Resolve or override, then write the four fields onto ``document``.

        Base currency stores NULL rate and NULL source (section 4.1); an
        explicit rate is only accepted through :meth:`override`.

        ``explicit_currency`` marks a client naming a currency that changes
        what the document would otherwise have taken (32B section 5.2): that is
        an override like any other and needs ``accounting:currency:edit``,
        rate or no rate. Callers whose currency is inherited from a source
        document already refuse a differing code outright, so they leave the
        flag off — there is nothing to elevate.
        """
        code = (currency_code or "").strip().upper()
        if len(code) != 3 or not code.isalpha():
            raise UnprocessableError(
                "currency_code must be a three-letter ISO 4217 code.",
                details={"field": "currency_code"},
            )
        explicit = exchange_rate is not None or rate_source is not None
        self.require_enabled(currency_code=code, explicit_rate=explicit)
        if explicit_currency:
            # Section 5.2, after the section 15 gate: a non-base currency is
            # already a 422 while the flag is off, so flag-off GBP behaviour
            # is untouched either way.
            self._require_currency_edit(actor)

        if exchange_rate is not None or rate_source is not None:
            if rate_source is None:
                raise UnprocessableError(
                    "rate_source is required with an explicit exchange_rate.",
                    details={"field": "rate_source"},
                )
            resolved = self.override(
                actor=actor,
                currency_code=code,
                document_date=document_date,
                exchange_rate=exchange_rate if exchange_rate is not None else ONE,
                rate_source=rate_source,
                forward_contract_ref=forward_contract_ref,
            )
        else:
            if forward_contract_ref:
                raise UnprocessableError(
                    "forward_contract_ref requires an explicit rate_source FORWARD.",
                    details={"field": "forward_contract_ref"},
                )
            resolved = self.resolve(currency_code=code, document_date=document_date)

        before = {
            "currency_code": getattr(document, "currency_code", None),
            "exchange_rate": _rate_str(getattr(document, "exchange_rate", None)),
            "rate_source": getattr(document, "rate_source", None),
            "forward_contract_ref": getattr(document, "forward_contract_ref", None),
        }
        document.currency_code = code
        if resolved.is_base:
            document.exchange_rate = None
            document.rate_source = None
            document.forward_contract_ref = None
        else:
            document.exchange_rate = resolved.rate
            document.rate_source = resolved.source
            document.forward_contract_ref = (
                forward_contract_ref.strip()
                if resolved.source == "FORWARD" and forward_contract_ref
                else None
            )
        if audit is not None and (
            before["currency_code"] != code
            or before["exchange_rate"] != _rate_str(document.exchange_rate)
            or before["rate_source"] != document.rate_source
            or before["forward_contract_ref"] != document.forward_contract_ref
        ):
            audit.record(
                actor=actor.login if isinstance(actor, ActorContext) else str(actor),
                action="finance.document_currency_updated",
                entity_type=document.__tablename__,
                entity_id=str(getattr(document, "id", "")),
                before=before,
                after={
                    "currency_code": document.currency_code,
                    "exchange_rate": _rate_str(document.exchange_rate),
                    "rate_source": document.rate_source,
                    "forward_contract_ref": document.forward_contract_ref,
                },
                request_id=request_id,
            )
        return resolved

    # ---------------------------------------------------------------- lock
    def ensure_mutable(self, document: Any) -> None:
        """D-B5: rate fields are immutable once the document has committed.

        Invoices, receipts and returns lock at ``posted_at``; a sales order
        locks when it is acknowledged and a purchase order when it is
        confirmed. Orders keep their PATCH until then.
        """
        for attribute, state in (
            ("posted_at", "posted"),
            ("acknowledged_at", "acknowledged"),
            ("confirmed_at", "confirmed"),
        ):
            if getattr(document, attribute, None) is not None:
                raise ConflictError(
                    f"The currency and exchange rate are locked once the document is {state}.",
                    details={"field": "exchange_rate", "state": attribute},
                )

    # ---------------------------------------------------------- base twins
    def base_amount(self, value: Decimal | int | str, rate: Decimal | None) -> Decimal:
        """Rule A conversion: ``X_base = round(X_fc ÷ header rate)`` (FX-02).

        Rates are units of foreign currency per GBP (FX-02, ADR-0048, 32A
        D-E: "conversion divides"), so an FC amount divides by the header
        rate. A NULL rate means the base currency, so the FC amount passes
        through. Base amounts stay at the base currency's minor units
        (2 dp for GBP).

        32B D-B6 printed this as ``X_fc`` multiplied by ``header_rate``; that contradicts
        FX-02 and would overstate every base total by the rate squared, so the
        formula is corrected in this PR and disclosed there.
        """
        divisor = ONE if rate is None else as_decimal(rate)
        if divisor <= ZERO:
            raise UnprocessableError(
                "exchange_rate must be greater than zero.",
                details={"field": "exchange_rate"},
            )
        return round_line_money(as_decimal(value) / divisor, self.base_minor_units())

    def base_unit_cost(self, value: Decimal | int | str, rate: Decimal | None) -> Decimal:
        """A unit cost converted to base currency for the stock engine (32B §6.3).

        Weighted average cost is base-only: receiving must hand the engine a
        base-currency unit cost, never the document-currency one, or an FC
        receipt would blend foreign money into the sterling WAC.

        Unlike :meth:`base_amount` this quantises to the stored money scale
        (4 dp, ``MONEY_QUANTUM``) rather than to minor units: a unit cost is
        not a line amount, and rounding it to 2 dp would distort every blend.
        """
        divisor = ONE if rate is None else as_decimal(rate)
        if divisor <= ZERO:
            raise UnprocessableError(
                "exchange_rate must be greater than zero.",
                details={"field": "exchange_rate"},
            )
        return to_money(as_decimal(value) / divisor)

    def to_document_currency(
        self,
        value: Decimal | int | str,
        rate: Decimal | None,
        *,
        minor_units: int = 2,
    ) -> Decimal:
        """Base -> document currency: ``X_fc = X_base`` times ``rate`` (FX-02, D-P5).

        The inverse of :meth:`base_amount` — the direction reprice-from-base
        uses, where the rate multiplies. ``minor_units`` is the *target*
        currency's (a reprice into JPY rounds to 0 dp, FX-11).
        """
        multiplier = ONE if rate is None else as_decimal(rate)
        return round_line_money(as_decimal(value) * multiplier, minor_units)

    def base_total(self, values: Iterable[Decimal | int | str], rate: Decimal | None) -> Decimal:
        """Sum of ``values`` each converted to base (rule A, FX-02).

        The base twin of a total is the **sum of its converted components**,
        not an independent conversion of the total: a journal that posts the
        components and the header that reports the total must agree to the
        penny, and ``round(sum / r)`` and ``sum(round(x / r))`` are not the
        same number. This is the same argument :meth:`apply_base_twins` makes
        for the grand total, applied one level down. At rate 1 (every GBP
        row) both forms are identical, so nothing behind the flag moves.
        """
        total = ZERO
        for value in values:
            total += self.base_amount(value, rate)
        return round_line_money(total, self.base_minor_units())

    def apply_base_twins(
        self,
        document: Any,
        rate: Decimal | None,
        fields: tuple[str, ...],
        *,
        grand_field: str | None = None,
        grand_from: tuple[str, ...] = (),
    ) -> None:
        """Set each ``<field>_base`` twin from its document-currency total.

        ``grand_field`` names a total that is the sum of ``grand_from`` in
        document currency (32B section 4.2): its base twin is the **sum** of
        those converted siblings rather than an independent conversion, so
        the journal that posts the components and credits the grand total
        balances exactly. Converting each on its own would disagree with the
        sum by a rounding penny.
        """
        for field in fields:
            value = getattr(document, field, None)
            if value is None:
                continue
            setattr(document, f"{field}_base", self.base_amount(value, rate))
        if grand_field is not None:
            total = ZERO
            for sibling in grand_from:
                sibling_base = getattr(document, f"{sibling}_base", None)
                if sibling_base is not None:
                    total += sibling_base
            setattr(document, f"{grand_field}_base", total)

    def header_rate(self, document: Any) -> Decimal | None:
        """The stored header rate; ``None`` for base-currency documents."""
        return getattr(document, "exchange_rate", None)


def _effective(rate: Decimal | None) -> Decimal:
    """A NULL rate means the base currency: an effective rate of 1."""
    return ONE if rate is None else as_decimal(rate)


def grni_split(
    *,
    receipt_fc: Decimal | int | str,
    document_fc: Decimal | int | str,
    receipt_rate: Decimal | None,
    document_rate: Decimal | None,
    minor_units: int = 2,
) -> tuple[Decimal, Decimal]:
    """Split the receipt-vs-document difference into price and rate elements.

    Feature 32 FX-05 / ADR-0043 / 32B section 6.2, in base currency:

    - price element (PURCHASE_PRICE_VARIANCE) =
      ``(document_FC - receipt_FC) / r_document`` — the genuine price move,
      valued at the document's own rate;
    - rate element (FX_REALISED, account 5180) =
      ``receipt_FC x (1/r_document - 1/r_receipt)`` — the movement on the
      amount already booked at the receipt rate.

    Both are returned **debit-positive**, and they satisfy the section 6.2
    balancing identity **exactly**, to the rounding quantum::

        receipt_FC / r_receipt + PPV + FX == document_FC / r_document

    i.e. the GRNI debit already booked, plus both elements, equals the
    document credit. The identity is enforced rather than merely expected:
    the rate element keeps its closed form (so equal rates give FX exactly
    0, which is what reduces to today's behaviour) and the price element is
    taken as the residual, so at most one rounding penny lands there.

    With both rates NULL (GBP-only, the flag-off default) this reduces to
    today's behaviour exactly: PPV = the raw difference, FX = 0.

    32B section 6.2 printed ``x r_invoice`` / ``x (r_invoice - r_receipt)``;
    FX-02 says conversion divides, so the operators here are the corrected
    ones and the correction is disclosed in the PR.
    """
    receipt = as_decimal(receipt_fc)
    document = as_decimal(document_fc)
    r_document = _effective(document_rate)
    r_receipt = _effective(receipt_rate)
    if r_document <= ZERO or r_receipt <= ZERO:
        raise UnprocessableError(
            "exchange_rate must be greater than zero.",
            details={"field": "exchange_rate"},
        )
    receipt_base = round_line_money(receipt / r_receipt, minor_units)
    document_base = round_line_money(document / r_document, minor_units)
    rate_element = round_line_money(receipt * (ONE / r_document - ONE / r_receipt), minor_units)
    price_element = document_base - receipt_base - rate_element
    return price_element, rate_element


def _rate_str(value: Any) -> str | None:
    return None if value is None else str(value)
