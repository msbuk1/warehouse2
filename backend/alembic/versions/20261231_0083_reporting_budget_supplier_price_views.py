"""Budget, supplier-item and price-list reporting views (issue 199).

Three new hand-written ``reporting_*`` views join the fourteen from
migration ``20261231_0082``, on the same natural-key terms (QRY-09, issue
198): no UUID column appears in any of them, and every referenced record
is identified by its business code and/or name.

- ``reporting_budgets`` — one row per budget line (budget x account x
  period x dimensions). All budget statuses (DRAFT, ACTIVE, ARCHIVED)
  stay visible with ``budget_status``; the fiscal year is identified by
  ``fiscal_year_name`` and its dates (the source table carries no code)
  and the period by ``period_number`` and its dates (the source table
  carries no name or label). Amounts stay in the stored debit-positive
  sign (R2R-77: budgeted income on a REVENUE account is negative).
  ``dimensions``, ``dimension_value_names`` and ``dimension_names`` are
  JSONB maps keyed by dimension code, resolved from the budget line's
  stored ``[{dimension_id, value_id}]`` list; all three are ``{}`` when
  the line carries no dimensions. A budget with no lines has no rows.
- ``reporting_supplier_items`` — one row per ``item_supplier`` (what
  differs by supplier for one product, SIT-01), identified by
  ``supplier_code``/``supplier_name`` and ``product_code``/
  ``product_name``. ``unit_cost`` is the agreed price in
  ``currency_code`` (always GBP today); NULL means no agreed price, and
  every other blank optional field means "use the general value"
  (SIT-02). Inactive rows stay visible with ``is_active``.
- ``reporting_price_lists`` — one row per price point: the base row of
  each ``price_list_product`` (``row_kind = 'BASE'``,
  ``minimum_quantity = 1``, ``unit_price`` the price for quantity 1)
  plus one ``'BREAK'`` row per quantity break (``minimum_quantity`` is
  the break's ``min_qty``). ``customer_code``/``customer_name`` are NULL
  on a general list; a set pair marks the one customer-specific
  structure. Validity bounds come from the range: NULL is unbounded.
  ``unit_price`` is in the list's ``currency_code``, and
  ``prices_include_tax`` says whether it is gross or net.

The grants to the ``warehouse2_reporting`` role are reapplied here when
the role exists (the 0082 precedent); ``docs/reporting-role.sql`` lists
all seventeen views. The downgrade drops the three views.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261231_0083"
down_revision: str | None = "20261231_0082"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VIEW_NAMES = (
    "reporting_budgets",
    "reporting_supplier_items",
    "reporting_price_lists",
)

_GRANTS = """\
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'warehouse2_reporting') THEN
        EXECUTE 'GRANT SELECT ON reporting_budgets,'
            || ' reporting_supplier_items, reporting_price_lists'
            || ' TO warehouse2_reporting';
    END IF;
END
$$"""

_BUDGETS = """\
SELECT
    fy.name AS fiscal_year_name,
    fy.start_date AS fiscal_year_start_date,
    fy.end_date AS fiscal_year_end_date,
    fy.status AS fiscal_year_status,
    b.version_number,
    b.name AS budget_name,
    b.status AS budget_status,
    a.code AS account_code,
    a.name AS account_name,
    a.account_type,
    ap.period_number,
    ap.start_date AS period_start_date,
    ap.end_date AS period_end_date,
    ap.status AS period_status,
    bl.amount,
    COALESCE(dims.dimensions, '{}'::jsonb) AS dimensions,
    COALESCE(dims.dimension_value_names, '{}'::jsonb)
        AS dimension_value_names,
    COALESCE(dims.dimension_names, '{}'::jsonb) AS dimension_names
FROM budget b
JOIN budget_line bl ON bl.budget_id = b.id
JOIN fiscal_year fy ON fy.id = b.fiscal_year_id
JOIN account a ON a.id = bl.account_id
JOIN accounting_period ap ON ap.id = bl.period_id
LEFT JOIN LATERAL (
    SELECT
        jsonb_object_agg(d.code, dv.code) AS dimensions,
        jsonb_object_agg(d.code, dv.name) AS dimension_value_names,
        jsonb_object_agg(d.code, d.name) AS dimension_names
    FROM jsonb_array_elements(bl.dimensions) AS elem
    JOIN dimension d ON d.id = (elem ->> 'dimension_id')::uuid
    JOIN dimension_value dv
        ON dv.id = (elem ->> 'value_id')::uuid
        AND dv.dimension_id = d.id
) dims ON true"""

_BUDGETS_COMMENT = (
    "Budget lines at budget_line grain: one row per budget version "
    "(fiscal_year_name with its dates and fiscal_year_status, "
    "version_number, budget_name), account (account_code, "
    "account_name, account_type) and accounting period (period_number "
    "with its dates and period_status). The fiscal year source table "
    "carries no code, so it is identified by name and dates; periods "
    "carry no name or label, so the period number and dates are the "
    "reference. budget_status keeps every version visible (DRAFT, "
    "ACTIVE, ARCHIVED) - filter it for the active plan. amount is the "
    "stored debit-positive budget (R2R-77), so budgeted income on a "
    "REVENUE account is negative. dimensions is a JSONB object "
    "{dimension_code: value_code}; dimension_value_names is "
    "{dimension_code: dimension_value.name} and dimension_names is "
    "{dimension_code: dimension.name}; all three are {} when the line "
    "carries no dimensions. Budgets with no lines have no rows. No UUID "
    "columns are exposed (issue 199)."
)

_SUPPLIER_ITEMS = """\
SELECT
    sup.code AS supplier_code,
    sup.name AS supplier_name,
    p.sku AS product_code,
    p.description AS product_name,
    isp.supplier_part_number,
    isp.unit_cost,
    isp.currency_code,
    isp.lead_time_days,
    isp.moq,
    isp.order_multiple,
    isp.is_default,
    isp.incoterm_code,
    isp.incoterm_version,
    isp.incoterm_location,
    isp.is_active
FROM item_supplier isp
JOIN supplier sup ON sup.id = isp.supplier_id
JOIN product p ON p.id = isp.product_id"""

_SUPPLIER_ITEMS_COMMENT = (
    "Supplier items at item_supplier grain: one row per (supplier, "
    "product) pair, identified by supplier_code and supplier_name and "
    "by product_code (SKU) and product_name. supplier_part_number is "
    "the supplier's own part number; unit_cost is the agreed price in "
    "currency_code (GBP today) and NULL means no agreed price was "
    "recorded. lead_time_days, moq and order_multiple blank means use "
    "the general value (SIT-02). is_default marks at most one row per "
    "product. incoterm_code, incoterm_version and incoterm_location "
    "carry the row's own delivery-terms override (NULL when it has "
    "none). Inactive rows stay visible with is_active. No UUID columns "
    "are exposed (issue 199)."
)

_PRICE_LISTS = """\
SELECT
    pl.name AS price_list_name,
    c.code::text AS customer_code,
    c.name::text AS customer_name,
    r.valid_from,
    r.valid_to,
    p.sku::text AS product_code,
    p.description::text AS product_name,
    'BASE'::text AS row_kind,
    1::numeric AS minimum_quantity,
    plp.unit_price,
    pl.currency_code,
    pl.prices_include_tax,
    pl.is_active AS price_list_is_active
FROM price_list pl
JOIN price_list_range r ON r.price_list_id = pl.id
JOIN price_list_product plp ON plp.range_id = r.id
JOIN product p ON p.id = plp.product_id
LEFT JOIN customer c ON c.id = pl.customer_id
UNION ALL
SELECT
    pl.name,
    c.code::text,
    c.name::text,
    r.valid_from,
    r.valid_to,
    p.sku::text,
    p.description::text,
    'BREAK'::text,
    plb.min_qty,
    plb.unit_price,
    pl.currency_code,
    pl.prices_include_tax,
    pl.is_active
FROM price_list pl
JOIN price_list_range r ON r.price_list_id = pl.id
JOIN price_list_product plp ON plp.range_id = r.id
JOIN price_list_break plb ON plb.price_list_product_id = plp.id
JOIN product p ON p.id = plp.product_id
LEFT JOIN customer c ON c.id = pl.customer_id"""

_PRICE_LISTS_COMMENT = (
    "Price-list prices at price-point grain: a BASE row per product in "
    "each effective range (minimum_quantity 1, unit_price the price "
    "for quantity 1) plus one BREAK row per quantity break "
    "(minimum_quantity the break minimum). price_list_name names the "
    "list; customer_code and customer_name are NULL on a general list "
    "and name the customer on the one customer-specific structure. "
    "valid_from and valid_to come from the effective range (NULL is "
    "unbounded). Products are identified by product_code (SKU) and "
    "product_name. unit_price is in the list currency_code; "
    "prices_include_tax says whether stored prices are gross (true) "
    "or net (false). Deactivated lists stay visible with "
    "price_list_is_active. No UUID columns are exposed (issue 199)."
)


def _comment(view: str, text: str) -> str:
    """COMMENT ON VIEW statement with the comment text SQL-escaped."""

    escaped = text.replace("'", "''")
    return f"COMMENT ON VIEW {view} IS '{escaped}'"


def upgrade() -> None:
    op.execute(f"CREATE VIEW reporting_budgets AS {_BUDGETS}")
    op.execute(_comment("reporting_budgets", _BUDGETS_COMMENT))
    op.execute(f"CREATE VIEW reporting_supplier_items AS {_SUPPLIER_ITEMS}")
    op.execute(_comment("reporting_supplier_items", _SUPPLIER_ITEMS_COMMENT))
    op.execute(f"CREATE VIEW reporting_price_lists AS {_PRICE_LISTS}")
    op.execute(_comment("reporting_price_lists", _PRICE_LISTS_COMMENT))
    op.execute(_GRANTS)


def downgrade() -> None:
    for view in _VIEW_NAMES:
        op.execute(f"DROP VIEW IF EXISTS {view}")
