"""Feature 32 slice 1: currency reference data, exchange rates, base setting.

Revision ID: 20261225_0052
Revises: 20261220_0051
Create Date: 2026-12-25

Creates the ``currency`` ISO 4217 reference table (code primary key, full seed
of 178 currencies, GBP active), the ``exchange_rate`` table keyed
``(currency_code, rate_date)`` with full-precision FC-per-GBP rates, and the
``company_currency_setting`` singleton defaulting to GBP. The downgrade drops
the three tables (seed data included).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261225_0052"
down_revision: str | None = "20261220_0051"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ISO_4217: tuple[tuple[str, str, str, int | None], ...] = (
    ("AED", "UAE Dirham", "AED", 2),
    ("AFN", "Afghani", "AFN", 2),
    ("ALL", "Lek", "ALL", 2),
    ("AMD", "Armenian Dram", "AMD", 2),
    ("AOA", "Kwanza", "AOA", 2),
    ("ARS", "Argentine Peso", "ARS", 2),
    ("AUD", "Australian Dollar", "A$", 2),
    ("AWG", "Aruban Florin", "AWG", 2),
    ("AZN", "Azerbaijan Manat", "AZN", 2),
    ("BAM", "Convertible Mark", "BAM", 2),
    ("BBD", "Barbados Dollar", "BBD", 2),
    ("BDT", "Taka", "BDT", 2),
    ("BHD", "Bahraini Dinar", "BHD", 3),
    ("BIF", "Burundi Franc", "BIF", 0),
    ("BMD", "Bermudian Dollar", "BMD", 2),
    ("BND", "Brunei Dollar", "BND", 2),
    ("BOB", "Boliviano", "BOB", 2),
    ("BOV", "Mvdol", "BOV", 2),
    ("BRL", "Brazilian Real", "R$", 2),
    ("BSD", "Bahamian Dollar", "BSD", 2),
    ("BTN", "Ngultrum", "BTN", 2),
    ("BWP", "Pula", "BWP", 2),
    ("BYN", "Belarusian Ruble", "BYN", 2),
    ("BZD", "Belize Dollar", "BZD", 2),
    ("CAD", "Canadian Dollar", "CA$", 2),
    ("CDF", "Congolese Franc", "CDF", 2),
    ("CHE", "WIR Euro", "CHE", 2),
    ("CHF", "Swiss Franc", "CHF", 2),
    ("CHW", "WIR Franc", "CHW", 2),
    ("CLF", "Unidad de Fomento", "CLF", 4),
    ("CLP", "Chilean Peso", "CLP", 0),
    ("CNY", "Yuan Renminbi", "CN¥", 2),
    ("COP", "Colombian Peso", "COP", 2),
    ("COU", "Unidad de Valor Real", "COU", 2),
    ("CRC", "Costa Rican Colon", "CRC", 2),
    ("CUP", "Cuban Peso", "CUP", 2),
    ("CVE", "Cabo Verde Escudo", "CVE", 2),
    ("CZK", "Czech Koruna", "CZK", 2),
    ("DJF", "Djibouti Franc", "DJF", 0),
    ("DKK", "Danish Krone", "DKK", 2),
    ("DOP", "Dominican Peso", "DOP", 2),
    ("DZD", "Algerian Dinar", "DZD", 2),
    ("EGP", "Egyptian Pound", "EGP", 2),
    ("ERN", "Nakfa", "ERN", 2),
    ("ETB", "Ethiopian Birr", "ETB", 2),
    ("EUR", "Euro", "€", 2),
    ("FJD", "Fiji Dollar", "FJD", 2),
    ("FKP", "Falkland Islands Pound", "FKP", 2),
    ("GBP", "Pound Sterling", "£", 2),
    ("GEL", "Lari", "GEL", 2),
    ("GHS", "Ghana Cedi", "GHS", 2),
    ("GIP", "Gibraltar Pound", "GIP", 2),
    ("GMD", "Dalasi", "GMD", 2),
    ("GNF", "Guinean Franc", "GNF", 0),
    ("GTQ", "Quetzal", "GTQ", 2),
    ("GYD", "Guyana Dollar", "GYD", 2),
    ("HKD", "Hong Kong Dollar", "HK$", 2),
    ("HNL", "Lempira", "HNL", 2),
    ("HTG", "Gourde", "HTG", 2),
    ("HUF", "Forint", "HUF", 2),
    ("IDR", "Rupiah", "IDR", 2),
    ("ILS", "New Israeli Sheqel", "₪", 2),
    ("INR", "Indian Rupee", "₹", 2),
    ("IQD", "Iraqi Dinar", "IQD", 3),
    ("IRR", "Iranian Rial", "IRR", 2),
    ("ISK", "Iceland Krona", "ISK", 0),
    ("JMD", "Jamaican Dollar", "JMD", 2),
    ("JOD", "Jordanian Dinar", "JOD", 3),
    ("JPY", "Yen", "¥", 0),
    ("KES", "Kenyan Shilling", "KES", 2),
    ("KGS", "Som", "KGS", 2),
    ("KHR", "Riel", "KHR", 2),
    ("KMF", "Comorian Franc", "KMF", 0),
    ("KPW", "North Korean Won", "KPW", 2),
    ("KRW", "Won", "₩", 0),
    ("KWD", "Kuwaiti Dinar", "KWD", 3),
    ("KYD", "Cayman Islands Dollar", "KYD", 2),
    ("KZT", "Tenge", "KZT", 2),
    ("LAK", "Lao Kip", "LAK", 2),
    ("LBP", "Lebanese Pound", "LBP", 2),
    ("LKR", "Sri Lanka Rupee", "LKR", 2),
    ("LRD", "Liberian Dollar", "LRD", 2),
    ("LSL", "Loti", "LSL", 2),
    ("LYD", "Libyan Dinar", "LYD", 3),
    ("MAD", "Moroccan Dirham", "MAD", 2),
    ("MDL", "Moldovan Leu", "MDL", 2),
    ("MGA", "Malagasy Ariary", "MGA", 2),
    ("MKD", "Denar", "MKD", 2),
    ("MMK", "Kyat", "MMK", 2),
    ("MNT", "Tugrik", "MNT", 2),
    ("MOP", "Pataca", "MOP", 2),
    ("MRU", "Ouguiya", "MRU", 2),
    ("MUR", "Mauritius Rupee", "MUR", 2),
    ("MVR", "Rufiyaa", "MVR", 2),
    ("MWK", "Malawi Kwacha", "MWK", 2),
    ("MXN", "Mexican Peso", "MX$", 2),
    ("MXV", "Mexican Unidad de Inversion (UDI)", "MXV", 2),
    ("MYR", "Malaysian Ringgit", "MYR", 2),
    ("MZN", "Mozambique Metical", "MZN", 2),
    ("NAD", "Namibia Dollar", "NAD", 2),
    ("NGN", "Naira", "NGN", 2),
    ("NIO", "Cordoba Oro", "NIO", 2),
    ("NOK", "Norwegian Krone", "NOK", 2),
    ("NPR", "Nepalese Rupee", "NPR", 2),
    ("NZD", "New Zealand Dollar", "NZ$", 2),
    ("OMR", "Rial Omani", "OMR", 3),
    ("PAB", "Balboa", "PAB", 2),
    ("PEN", "Sol", "PEN", 2),
    ("PGK", "Kina", "PGK", 2),
    ("PHP", "Philippine Peso", "₱", 2),
    ("PKR", "Pakistan Rupee", "PKR", 2),
    ("PLN", "Zloty", "PLN", 2),
    ("PYG", "Guarani", "PYG", 0),
    ("QAR", "Qatari Rial", "QAR", 2),
    ("RON", "Romanian Leu", "RON", 2),
    ("RSD", "Serbian Dinar", "RSD", 2),
    ("RUB", "Russian Ruble", "RUB", 2),
    ("RWF", "Rwanda Franc", "RWF", 0),
    ("SAR", "Saudi Riyal", "SAR", 2),
    ("SBD", "Solomon Islands Dollar", "SBD", 2),
    ("SCR", "Seychelles Rupee", "SCR", 2),
    ("SDG", "Sudanese Pound", "SDG", 2),
    ("SEK", "Swedish Krona", "SEK", 2),
    ("SGD", "Singapore Dollar", "SGD", 2),
    ("SHP", "Saint Helena Pound", "SHP", 2),
    ("SLE", "Leone", "SLE", 2),
    ("SOS", "Somali Shilling", "SOS", 2),
    ("SRD", "Surinam Dollar", "SRD", 2),
    ("SSP", "South Sudanese Pound", "SSP", 2),
    ("STN", "Dobra", "STN", 2),
    ("SVC", "El Salvador Colon", "SVC", 2),
    ("SYP", "Syrian Pound", "SYP", 2),
    ("SZL", "Lilangeni", "SZL", 2),
    ("THB", "Baht", "THB", 2),
    ("TJS", "Somoni", "TJS", 2),
    ("TMT", "Turkmenistan New Manat", "TMT", 2),
    ("TND", "Tunisian Dinar", "TND", 3),
    ("TOP", "Pa'anga", "TOP", 2),
    ("TRY", "Turkish Lira", "TRY", 2),
    ("TTD", "Trinidad and Tobago Dollar", "TTD", 2),
    ("TWD", "New Taiwan Dollar", "NT$", 2),
    ("TZS", "Tanzanian Shilling", "TZS", 2),
    ("UAH", "Hryvnia", "UAH", 2),
    ("UGX", "Uganda Shilling", "UGX", 0),
    ("USD", "US Dollar", "$", 2),
    ("USN", "US Dollar (Next day)", "USN", 2),
    ("UYI", "Uruguay Peso en Unidades Indexadas (UI)", "UYI", 0),
    ("UYU", "Peso Uruguayo", "UYU", 2),
    ("UYW", "Unidad Previsional", "UYW", 4),
    ("UZS", "Uzbekistan Sum", "UZS", 2),
    ("VED", "Bolívar Soberano", "VED", 2),
    ("VES", "Bolívar Soberano", "VES", 2),
    ("VND", "Dong", "₫", 0),
    ("VUV", "Vatu", "VUV", 0),
    ("WST", "Tala", "WST", 2),
    ("XAD", "Arab Accounting Dinar", "XAD", 2),
    ("XAF", "CFA Franc BEAC", "FCFA", 0),
    ("XAG", "Silver", "XAG", None),
    ("XAU", "Gold", "XAU", None),
    ("XBA", "Bond Markets Unit European Composite Unit (EURCO)", "XBA", None),
    ("XBB", "Bond Markets Unit European Monetary Unit (E.M.U.-6)", "XBB", None),
    ("XBC", "Bond Markets Unit European Unit of Account 9 (E.U.A.-9)", "XBC", None),
    ("XBD", "Bond Markets Unit European Unit of Account 17 (E.U.A.-17)", "XBD", None),
    ("XCD", "East Caribbean Dollar", "EC$", 2),
    ("XCG", "Caribbean Guilder", "Cg.", 2),
    ("XDR", "SDR (Special Drawing Right)", "XDR", None),
    ("XOF", "CFA Franc BCEAO", "F\\u202fCFA", 0),
    ("XPD", "Palladium", "XPD", None),
    ("XPF", "CFP Franc", "CFPF", 0),
    ("XPT", "Platinum", "XPT", None),
    ("XSU", "Sucre", "XSU", None),
    ("XTS", "Codes specifically reserved for testing purposes", "XTS", None),
    ("XUA", "ADB Unit of Account", "XUA", None),
    ("XXX", "The codes assigned for transactions where no currency is involved", "¤", None),
    ("YER", "Yemeni Rial", "YER", 2),
    ("ZAR", "Rand", "ZAR", 2),
    ("ZMW", "Zambian Kwacha", "ZMW", 2),
    ("ZWG", "Zimbabwe Gold", "ZWG", 2),
)


def upgrade() -> None:
    op.create_table(
        "currency",
        sa.Column("code", sa.String(length=3), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("symbol", sa.String(length=10), nullable=False),
        sa.Column("minor_units", sa.SmallInteger(), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("code ~ '^[A-Z]{3}$'", name=op.f("ck_currency_code_format")),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 100",
            name=op.f("ck_currency_name_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(symbol)) BETWEEN 1 AND 10",
            name=op.f("ck_currency_symbol_present"),
        ),
        sa.CheckConstraint(
            "minor_units IS NULL OR minor_units BETWEEN 0 AND 4",
            name=op.f("ck_currency_minor_units_range"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_currency_version_positive")),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0", name=op.f("ck_currency_created_by_present")
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0", name=op.f("ck_currency_updated_by_present")
        ),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_currency")),
    )

    op.create_table(
        "exchange_rate",
        sa.Column("currency_code", sa.String(length=3), nullable=False),
        sa.Column("rate_date", sa.Date(), nullable=False),
        sa.Column("rate", sa.Numeric(28, 12), nullable=False),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("entered_by", sa.String(length=100), nullable=False),
        sa.Column(
            "entered_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency_code ~ '^[A-Z]{3}$'",
            name=op.f("ck_exchange_rate_currency_code_format"),
        ),
        sa.CheckConstraint("rate > 0", name=op.f("ck_exchange_rate_rate_positive")),
        sa.CheckConstraint(
            "source IN ('FEED', 'MANUAL')", name=op.f("ck_exchange_rate_source_allowed")
        ),
        sa.CheckConstraint(
            "length(btrim(entered_by)) > 0",
            name=op.f("ck_exchange_rate_entered_by_present"),
        ),
        sa.ForeignKeyConstraint(
            ["currency_code"],
            ["currency.code"],
            name=op.f("fk_exchange_rate_currency_code_currency"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("currency_code", "rate_date", name=op.f("pk_exchange_rate")),
    )
    op.create_index("ix_exchange_rate_rate_date", "exchange_rate", ["rate_date"], unique=False)

    op.create_table(
        "company_currency_setting",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column(
            "base_currency_code",
            sa.String(length=3),
            server_default=sa.text("'GBP'"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "updated_by",
            sa.String(length=100),
            server_default=sa.text("'system'"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("id = 1", name=op.f("ck_company_currency_setting_singleton_row")),
        sa.CheckConstraint(
            "version >= 1", name=op.f("ck_company_currency_setting_version_positive")
        ),
        sa.CheckConstraint(
            "length(btrim(base_currency_code)) = 3",
            name=op.f("ck_company_currency_setting_base_currency_code_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(created_by)) > 0",
            name=op.f("ck_company_currency_setting_created_by_present"),
        ),
        sa.CheckConstraint(
            "length(btrim(updated_by)) > 0",
            name=op.f("ck_company_currency_setting_updated_by_present"),
        ),
        sa.ForeignKeyConstraint(
            ["base_currency_code"],
            ["currency.code"],
            name=op.f("fk_company_currency_setting_base_currency_code_currency"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_company_currency_setting")),
    )

    currency_table = sa.table(
        "currency",
        sa.column("code", sa.String),
        sa.column("name", sa.String),
        sa.column("symbol", sa.String),
        sa.column("minor_units", sa.SmallInteger),
        sa.column("is_active", sa.Boolean),
    )
    op.bulk_insert(
        currency_table,
        [
            {
                "code": code,
                "name": name,
                "symbol": symbol,
                "minor_units": minor_units,
                "is_active": code == "GBP",
            }
            for code, name, symbol, minor_units in _ISO_4217
        ],
    )
    op.execute("INSERT INTO company_currency_setting (id, base_currency_code) VALUES (1, 'GBP')")


def downgrade() -> None:
    op.drop_constraint(
        "fk_company_currency_setting_base_currency_code_currency",
        "company_currency_setting",
        type_="foreignkey",
    )
    op.drop_table("company_currency_setting")
    op.drop_index("ix_exchange_rate_rate_date", table_name="exchange_rate")
    op.drop_table("exchange_rate")
    op.drop_table("currency")
