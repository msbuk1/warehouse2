"""Reporting views carry natural keys only, plus rate and base totals (issue 198).

Every ``reporting_*`` view loses every UUID column: ``*_id`` join keys,
``dimension_value_ids``, ``debit_note_ids`` (``debit_note_numbers`` stays),
source UUIDs and balance/stock-log ids. Rows are identified and joined by
their natural keys instead — ``customer_code``, ``product_code``,
``account_code`` and ``document_number`` plus ``line_number`` (with
``*_line_number`` companions where a line link used to be a UUID) — and the
code-keyed ``dimensions`` and ``dimension_value_names`` JSONB maps stay.

Added columns (appended, so kept columns keep their order):

- ``reporting_purchase_order_lines``: line ``price_source``,
  ``supplier_part_number`` and ``incoterm_code``/``incoterm_version``/
  ``incoterm_location``, plus header ``header_incoterm_code``/
  ``header_incoterm_version``/``header_incoterm_location`` and
  ``goods_in_instructions``; both order cubes and both invoice views also
  gain header ``exchange_rate``, ``rate_source`` and the five ``*_base``
  totals their source tables carry.
- ``reporting_sales_order_lines``: header ``fulfilment_method_code``/
  ``fulfilment_method_name`` beside the same rate/base columns.

The three generated views (customers, suppliers, products) are recreated
from the field catalogue with the ID fields marked ``in_view=False``
(``view_builder.view_columns``), so their SQL below is the generated SQL.

Column removal cannot use ``CREATE OR REPLACE VIEW``, so every view is
dropped and recreated in both directions and the reporting-role grants are
reapplied (``docs/reporting-role.sql``). The downgrade recreates the
20261231_0081 definitions byte-for-byte from ``pg_get_viewdef``.
"""

# ruff: noqa: E501
# The downgrade definitions are byte-identical ``pg_get_viewdef`` output, so
# their SQL lines are not wrapped to this project's line length.
from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261231_0082"
down_revision: str | None = "20261231_0081"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VIEW_NAMES = (
    "reporting_journal_lines",
    "reporting_account_daily_balances",
    "reporting_sales_invoice_lines",
    "reporting_purchase_invoice_lines",
    "reporting_allocations",
    "reporting_stock_balances",
    "reporting_stock_movements",
    "reporting_sales_order_lines",
    "reporting_purchase_order_lines",
    "reporting_goods_receipt_lines",
    "reporting_shipment_lines",
    "reporting_customers",
    "reporting_suppliers",
    "reporting_products",
)

_GRANTS = """\
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'warehouse2_reporting') THEN
        EXECUTE 'GRANT SELECT ON reporting_journal_lines,'
            || ' reporting_account_daily_balances, reporting_sales_invoice_lines,'
            || ' reporting_purchase_invoice_lines, reporting_allocations,'
            || ' reporting_stock_balances, reporting_stock_movements,'
            || ' reporting_sales_order_lines, reporting_purchase_order_lines,'
            || ' reporting_goods_receipt_lines, reporting_shipment_lines,'
            || ' reporting_customers, reporting_suppliers, reporting_products'
            || ' TO warehouse2_reporting';
    END IF;
END
$$"""

_JOURNAL_LINES = """\
SELECT
    je.journal_number,
    je.accounting_date,
    je.document_date,
    je.status,
    je.is_closing,
    je.source_type,
    je.description AS entry_description,
    jl.line_number,
    jl.debit,
    jl.credit,
    jl.description AS line_description,
    a.code AS account_code,
    a.name AS account_name,
    a.account_type,
    a.is_header,
    a.is_control,
    COALESCE(dims.dimensions, '{}'::jsonb) AS dimensions,
    rev.journal_number::text AS reverses_journal_number,
    revby.journal_number::text AS reversed_by_journal_number,
    COALESCE(dims.dimension_value_names, '{}'::jsonb)
        AS dimension_value_names
FROM journal_entry je
JOIN journal_line jl ON jl.journal_entry_id = je.id
JOIN account a ON a.id = jl.account_id
LEFT JOIN journal_entry rev ON rev.id = je.reverses_id
LEFT JOIN journal_entry revby ON revby.id = je.reversed_by_id
LEFT JOIN LATERAL (
    SELECT
        jsonb_object_agg(jld.dimension_code, jld.value_code)
            AS dimensions,
        jsonb_object_agg(jld.dimension_code, dv.name)
            AS dimension_value_names
    FROM journal_line_dimension jld
    LEFT JOIN dimension_value dv ON dv.id = jld.value_id
    WHERE jld.journal_line_id = jl.id
) dims ON true
WHERE je.status IN ('POSTED', 'REVERSED')"""

_JOURNAL_LINES_COMMENT = (
    "Posted journal lines at line grain with account snapshot and the "
    "DIM-02 dimension maps aggregated per line. dimensions is a JSONB object "
    "{dimension_code: value_code} and dimension_value_names is "
    "{dimension_code: dimension_value.name}; both are {} when the line "
    "carries no dimensions. Rows are identified by journal_number and "
    "line_number; reverses_journal_number and reversed_by_journal_number "
    "expose the linked reversal entry numbers (NULL when unlinked). "
    "Includes POSTED and REVERSED entries (status column) so reversal pairs "
    "net to zero; closing entries carry is_closing. No UUID columns are "
    "exposed (issue 198)."
)

_ACCOUNT_DAILY_BALANCES = """\
SELECT
    a.code AS account_code,
    a.account_type,
    je.accounting_date,
    SUM(jl.debit) AS total_debit,
    SUM(jl.credit) AS total_credit,
    COUNT(*) AS line_count,
    a.name AS account_name
FROM journal_entry je
JOIN journal_line jl ON jl.journal_entry_id = je.id
JOIN account a ON a.id = jl.account_id
WHERE je.status IN ('POSTED', 'REVERSED')
GROUP BY a.code, a.name, a.account_type, je.accounting_date"""

_ACCOUNT_DAILY_BALANCES_COMMENT = (
    "Daily debit/credit totals per account over POSTED and REVERSED journal "
    "entries, keyed by account_code with the account name alongside. "
    "Reversal pairs net to zero per day; closing entries are included in "
    "their accounting date (filter via reporting_journal_lines is_closing "
    "when a closing-free view is required)."
)

_SALES_INVOICE_LINES = """\
SELECT
    'LINE'::text AS row_kind,
    si.document_number,
    si.document_date,
    si.accounting_date,
    si.due_date,
    si.status,
    si.invoice_type,
    si.is_opening,
    sil.line_number,
    sil.quantity,
    sil.quantity_stock_uom,
    sil.net_amount,
    sil.vat_amount,
    sil.gross_amount,
    sil.vat_rate_pct,
    NULL::text AS charge_description,
    c.code::text AS customer_code,
    c.name::text AS customer_name,
    orig.document_number::text AS original_document_number,
    p.sku::text AS product_code,
    p.description::text AS product_name,
    vc.code::text AS vat_code,
    vc.name::text AS vat_code_name,
    pa.code::text AS posting_account_code,
    pa.name::text AS posting_account_name,
    ara.code::text AS ar_control_account_code,
    ara.name::text AS ar_control_account_name,
    so.document_number::text AS sales_order_number,
    sh.document_number::text AS shipment_number,
    si.exchange_rate,
    si.rate_source::text AS rate_source,
    si.line_net_total_base,
    si.line_vat_total_base,
    si.charge_net_total_base,
    si.charge_vat_total_base,
    si.grand_total_base
FROM sales_invoice si
JOIN sales_invoice_line sil ON sil.sales_invoice_id = si.id
LEFT JOIN customer c ON c.id = si.customer_id
LEFT JOIN sales_invoice orig ON orig.id = si.original_invoice_id
LEFT JOIN product p ON p.id = sil.product_id
LEFT JOIN vat_code vc ON vc.id = sil.vat_code_id
LEFT JOIN account pa ON pa.id = sil.revenue_account_id
LEFT JOIN account ara ON ara.id = si.ar_control_account_id
LEFT JOIN sales_order so ON so.id = si.sales_order_id
LEFT JOIN shipment_line sl ON sl.id = sil.shipment_line_id
LEFT JOIN shipment sh ON sh.id = sl.shipment_id
WHERE si.status <> 'VOID'
UNION ALL
SELECT
    'CHARGE'::text,
    si.document_number,
    si.document_date,
    si.accounting_date,
    si.due_date,
    si.status,
    si.invoice_type,
    si.is_opening,
    sic.line_number,
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    COALESCE(sic.override_amount, sic.amount),
    ROUND(
        COALESCE(sic.override_amount, sic.amount)
        * COALESCE(sic.vat_rate_pct, 0) / 100, 2),
    COALESCE(sic.override_amount, sic.amount)
        + ROUND(
            COALESCE(sic.override_amount, sic.amount)
            * COALESCE(sic.vat_rate_pct, 0) / 100, 2),
    sic.vat_rate_pct,
    COALESCE(sic.definition_name, sic.definition_code),
    c.code::text,
    c.name::text,
    orig.document_number::text,
    NULL::text,
    NULL::text,
    vc.code::text,
    vc.name::text,
    pa.code::text,
    pa.name::text,
    ara.code::text,
    ara.name::text,
    so.document_number::text,
    sh.document_number::text,
    si.exchange_rate,
    si.rate_source::text,
    si.line_net_total_base,
    si.line_vat_total_base,
    si.charge_net_total_base,
    si.charge_vat_total_base,
    si.grand_total_base
FROM sales_invoice si
JOIN sales_invoice_charge sic ON sic.sales_invoice_id = si.id
LEFT JOIN customer c ON c.id = si.customer_id
LEFT JOIN sales_invoice orig ON orig.id = si.original_invoice_id
LEFT JOIN vat_code vc ON vc.id = sic.vat_code_id
LEFT JOIN account pa ON pa.id = sic.resolved_account_id
LEFT JOIN account ara ON ara.id = si.ar_control_account_id
LEFT JOIN sales_order so ON so.id = si.sales_order_id
LEFT JOIN shipment_charge sc ON sc.id = sic.source_shipment_charge_id
LEFT JOIN shipment sh ON sh.id = sc.shipment_id
WHERE si.status <> 'VOID'"""

_SALES_INVOICE_LINES_COMMENT = (
    "Sales invoice and credit-note lines at line grain as a LINE/CHARGE "
    "union (row_kind), identified by document_number and line_number. VOID "
    "invoices are excluded outright; status distinguishes ISSUED, "
    "PARTIALLY_PAID, PAID and WRITTEN_OFF. is_opening marks cutover items "
    "the VAT return excludes (R2R-62). Charge rows carry the effective "
    "amount (override else calculated) as net_amount, VAT recomputed at the "
    "snapshotted rate, and charge_description from the definition snapshot. "
    "Business-readable companions: customer_code and customer_name, "
    "original_document_number of the credited invoice on credit notes (NULL "
    "on invoices), product_code (SKU) and product_name on lines (NULL on "
    "charges), vat_code and vat_code_name, posting_account_code and "
    "posting_account_name, ar_control_account_code and "
    "ar_control_account_name, sales_order_number and shipment_number for "
    "the order and shipment each row was invoiced from (NULL when none). "
    "Header exchange_rate, rate_source and the *_base totals (GBP) repeat "
    "on every row. No UUID columns are exposed (issue 198)."
)

_PURCHASE_INVOICE_LINES = """\
SELECT
    'LINE'::text AS row_kind,
    pi.document_number,
    pi.invoice_reference,
    pi.document_date,
    pi.accounting_date,
    pi.due_date,
    pi.status,
    pi.is_opening,
    pil.line_number,
    pil.quantity,
    pil.unit_cost,
    pil.expected_unit_cost,
    pil.price_variance_amount,
    pil.is_stock_line,
    pil.net_amount,
    pil.vat_amount,
    pil.gross_amount,
    pil.vat_rate_pct,
    NULL::text AS charge_description,
    sup.code::text AS supplier_code,
    sup.name::text AS supplier_name,
    po.document_number::text AS purchase_order_number,
    wh.code::text AS warehouse_code,
    wh.name::text AS warehouse_name,
    p.sku::text AS product_code,
    p.description::text AS product_name,
    vc.code::text AS vat_code,
    vc.name::text AS vat_code_name,
    pa.code::text AS posting_account_code,
    pa.name::text AS posting_account_name,
    apa.code::text AS ap_control_account_code,
    apa.name::text AS ap_control_account_name,
    (
        SELECT COALESCE(
            jsonb_agg(dn.document_number ORDER BY dn.document_number),
            '[]'::jsonb)
        FROM debit_note dn
        WHERE dn.purchase_invoice_id = pi.id
    ) AS debit_note_numbers,
    pi.exchange_rate,
    pi.rate_source::text AS rate_source,
    pi.line_net_total_base,
    pi.line_vat_total_base,
    pi.charge_net_total_base,
    pi.charge_vat_total_base,
    pi.grand_total_base
FROM purchase_invoice pi
JOIN purchase_invoice_line pil ON pil.purchase_invoice_id = pi.id
LEFT JOIN supplier sup ON sup.id = pi.supplier_id
LEFT JOIN purchase_order po ON po.id = pi.purchase_order_id
LEFT JOIN warehouse wh ON wh.id = pi.warehouse_id
LEFT JOIN product p ON p.id = pil.product_id
LEFT JOIN vat_code vc ON vc.id = pil.vat_code_id
LEFT JOIN account pa ON pa.id = pil.purchase_expense_account_id
LEFT JOIN account apa ON apa.id = pi.ap_control_account_id
WHERE pi.status <> 'VOID'
UNION ALL
SELECT
    'CHARGE'::text,
    pi.document_number,
    pi.invoice_reference,
    pi.document_date,
    pi.accounting_date,
    pi.due_date,
    pi.status,
    pi.is_opening,
    pic.line_number,
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::boolean,
    COALESCE(pic.override_amount, pic.amount),
    ROUND(
        COALESCE(pic.override_amount, pic.amount)
        * COALESCE(pic.vat_rate_pct, 0) / 100, 2),
    COALESCE(pic.override_amount, pic.amount)
        + ROUND(
            COALESCE(pic.override_amount, pic.amount)
            * COALESCE(pic.vat_rate_pct, 0) / 100, 2),
    pic.vat_rate_pct,
    COALESCE(pic.definition_name, pic.definition_code),
    sup.code::text,
    sup.name::text,
    po.document_number::text,
    wh.code::text,
    wh.name::text,
    NULL::text,
    NULL::text,
    vc.code::text,
    vc.name::text,
    pa.code::text,
    pa.name::text,
    apa.code::text,
    apa.name::text,
    (
        SELECT COALESCE(
            jsonb_agg(dn.document_number ORDER BY dn.document_number),
            '[]'::jsonb)
        FROM debit_note dn
        WHERE dn.purchase_invoice_id = pi.id
    ),
    pi.exchange_rate,
    pi.rate_source::text,
    pi.line_net_total_base,
    pi.line_vat_total_base,
    pi.charge_net_total_base,
    pi.charge_vat_total_base,
    pi.grand_total_base
FROM purchase_invoice pi
JOIN purchase_invoice_charge pic ON pic.purchase_invoice_id = pi.id
LEFT JOIN supplier sup ON sup.id = pi.supplier_id
LEFT JOIN purchase_order po ON po.id = pi.purchase_order_id
LEFT JOIN warehouse wh ON wh.id = pi.warehouse_id
LEFT JOIN vat_code vc ON vc.id = pic.vat_code_id
LEFT JOIN account pa ON pa.id = pic.resolved_account_id
LEFT JOIN account apa ON apa.id = pi.ap_control_account_id
WHERE pi.status <> 'VOID'"""

_PURCHASE_INVOICE_LINES_COMMENT = (
    "Purchase invoice lines at line grain as a LINE/CHARGE union "
    "(row_kind), identified by document_number and line_number, mirroring "
    "reporting_sales_invoice_lines. VOID invoices are excluded outright. "
    "due_date is the snapshot stamped at recording. debit_note_numbers "
    "lists the debit notes raised against this invoice (purchase returns) "
    "as document numbers ordered by document_number ([] when none). Charge "
    "rows carry the effective amount as net_amount with VAT recomputed at "
    "the snapshotted rate. Business-readable companions: supplier_code and "
    "supplier_name, purchase_order_number, warehouse_code and "
    "warehouse_name, product_code (SKU) and product_name on lines (NULL on "
    "charges), vat_code and vat_code_name, posting_account_code and "
    "posting_account_name, ap_control_account_code and "
    "ap_control_account_name. Header exchange_rate, rate_source and the "
    "*_base totals (GBP) repeat on every row. No UUID columns are exposed "
    "(issue 198)."
)

_ALLOCATIONS = """\
SELECT
    base.kind,
    base.status,
    base.source_type,
    base.payment_type,
    base.party_type,
    base.invoice_document_number,
    base.invoice_document_date,
    base.invoice_due_date,
    base.invoice_status,
    base.payment_document_number,
    base.settlement_document_date,
    base.settlement_accounting_date,
    base.payment_status,
    base.amount,
    base.allocation_created_at,
    COALESCE(c.code, s.code) AS party_code,
    COALESCE(c.name, s.name) AS party_name,
    ca.code AS control_account_code,
    ca.name AS control_account_name,
    cn.document_number AS credit_note_number
FROM (
    SELECT
        'PAYMENT_ALLOCATION'::text AS kind,
        pa.status,
        pa.source_type,
        p.payment_type,
        COALESCE(p.party_type, pc.party_type) AS party_type,
        COALESCE(p.supplier_id, pc.supplier_id, p.customer_id, pc.customer_id)
            AS party_id,
        COALESCE(pi.document_number, si.document_number)
            AS invoice_document_number,
        COALESCE(pi.document_date, si.document_date) AS invoice_document_date,
        COALESCE(si.due_date, pi.due_date) AS invoice_due_date,
        COALESCE(pi.status, si.status) AS invoice_status,
        COALESCE(
            si.ar_control_account_id,
            pi.ap_control_account_id,
            p.ar_gl_account_id,
            p.ap_gl_account_id) AS control_account_id,
        p.document_number AS payment_document_number,
        p.document_date AS settlement_document_date,
        p.accounting_date AS settlement_accounting_date,
        p.status AS payment_status,
        pa.amount,
        pa.created_at AS allocation_created_at,
        pa.id AS allocation_id
    FROM payment_allocation pa
    LEFT JOIN payment p ON p.id = pa.payment_id
    LEFT JOIN party_credit pc ON pc.id = pa.party_credit_id
    LEFT JOIN purchase_invoice pi ON pi.id = pa.purchase_invoice_id
    LEFT JOIN sales_invoice si ON si.id = pa.sales_invoice_id
    UNION ALL
    SELECT
        'CREDIT_NOTE_APPLICATION'::text,
        cn.status,
        NULL::varchar(20),
        NULL::varchar(20),
        'CUSTOMER'::varchar(20),
        cn.customer_id,
        orig.document_number,
        orig.document_date,
        orig.due_date,
        orig.status,
        cn.ar_control_account_id,
        NULL::varchar(40),
        cn.document_date,
        cn.accounting_date,
        NULL::varchar(20),
        cn.applied_amount,
        cn.created_at,
        cn.id
    FROM sales_invoice cn
    JOIN sales_invoice orig ON orig.id = cn.original_invoice_id
    WHERE cn.invoice_type = 'CREDIT_NOTE'
      AND cn.status <> 'VOID'
      AND cn.applied_amount > 0
    UNION ALL
    SELECT
        'WRITE_OFF'::text,
        wo.status,
        NULL::varchar(20),
        NULL::varchar(20),
        'CUSTOMER'::varchar(20),
        si.customer_id,
        si.document_number,
        si.document_date,
        si.due_date,
        si.status,
        COALESCE(wo.ar_control_account_id, si.ar_control_account_id),
        NULL::varchar(40),
        je.document_date,
        je.accounting_date,
        NULL::varchar(20),
        wo.amount,
        wo.created_at,
        wo.id
    FROM write_off_allocation wo
    JOIN sales_invoice si ON si.id = wo.sales_invoice_id
    LEFT JOIN journal_entry je ON je.id = wo.journal_entry_id
) base
LEFT JOIN customer c
    ON base.party_type = 'CUSTOMER' AND c.id = base.party_id
LEFT JOIN supplier s
    ON base.party_type = 'SUPPLIER' AND s.id = base.party_id
LEFT JOIN account ca ON ca.id = base.control_account_id
LEFT JOIN sales_invoice cn
    ON base.kind = 'CREDIT_NOTE_APPLICATION' AND cn.id = base.allocation_id"""

_ALLOCATIONS_COMMENT = (
    "How invoices were settled, as a three-way union (kind): "
    "PAYMENT_ALLOCATION rows from the shared payment aggregate (CASH or "
    "PARTY_CREDIT sourced; payment columns are NULL for stand-alone credit "
    "applications), CREDIT_NOTE_APPLICATION rows for the applied portion of "
    "non-VOID sales credit notes against their original invoice, and "
    "WRITE_OFF rows from write-off allocations (settlement dates are the "
    "write-off journal dates). Reversed allocations stay visible with "
    "status REVERSED: open-balance consumers filter status ACTIVE. Rows are "
    "identified by invoice_document_number, payment_document_number and "
    "credit_note_number. Business-readable companions: party_code and "
    "party_name resolved from the customer or supplier master via "
    "party_type, control_account_code and control_account_name, and "
    "credit_note_number (NULL except on CREDIT_NOTE_APPLICATION rows). No "
    "UUID columns are exposed (issue 198)."
)

_STOCK_BALANCES = """\
SELECT
    p.sku AS product_code,
    p.description AS product_name,
    p.wac,
    l.code AS location_code,
    l.location_type,
    l.is_virtual,
    ib.on_hand,
    ib.allocated,
    pc.code AS category_code,
    pc.name AS category_name,
    wh.code AS warehouse_code,
    wh.name AS warehouse_name,
    l.name AS location_name,
    (ib.on_hand - ib.allocated) AS available,
    pw.reorder_point
FROM inventory_balance ib
JOIN product p ON p.id = ib.product_id
JOIN location l ON l.id = ib.location_id
LEFT JOIN product_category pc ON pc.code = p.category_code
LEFT JOIN warehouse wh ON wh.id = l.warehouse_id
LEFT JOIN product_warehouse pw
    ON pw.product_id = ib.product_id AND pw.warehouse_id = l.warehouse_id"""

_STOCK_BALANCES_COMMENT = (
    "Current stock positions at product x location grain with product "
    "SKU/description/WAC/category and location code/warehouse/type/virtual "
    "flag, identified by product_code and location_code. on_hand and "
    "allocated are stored separately and available is on_hand minus "
    "allocated. reorder_point is the nullable product x warehouse planning "
    "row (left joined), so low-stock filters exclude rows without one. "
    "Valuation is on_hand x wac (R2R-43). Business-readable companions: "
    "category_code and category_name from the product category master, "
    "warehouse_code and warehouse_name from the location warehouse, and "
    "location_name from the location master. No UUID columns are exposed "
    "(issue 198)."
)

_STOCK_MOVEMENTS = """\
SELECT
    sl.created_at,
    sl.quantity_delta,
    sl.movement_type,
    sl.unit_cost,
    sd.document_number,
    sd.document_type,
    sd.status AS document_status,
    sd.source_type AS document_source_type,
    p.sku AS product_code,
    p.description AS product_name,
    l.code AS location_code,
    l.name AS location_name,
    wh.code AS warehouse_code,
    wh.name AS warehouse_name,
    il.lot_number,
    il.serial_number,
    il.expiry_date AS lot_expiry_date,
    sdl.line_number AS stock_document_line_number
FROM stock_log sl
JOIN stock_document sd ON sd.id = sl.stock_document_id
LEFT JOIN stock_document_line sdl ON sdl.id = sl.stock_document_line_id
LEFT JOIN product p ON p.id = sl.product_id
LEFT JOIN location l ON l.id = sl.location_id
LEFT JOIN warehouse wh ON wh.id = sd.warehouse_id
LEFT JOIN inventory_lot il ON il.id = sl.lot_id"""

_STOCK_MOVEMENTS_COMMENT = (
    "Append-only stock movements joined to their stock document header "
    "(document type, number and warehouse), identified by document_number "
    "and stock_document_line_number with product_code and location_code. "
    "Reversed documents stay visible with document_status REVERSED "
    "alongside their POSTED reversal document; consumers net by "
    "movement_type or filter document_status. Business-readable companions: "
    "product_code (SKU) and product_name (description), location_code and "
    "location_name, warehouse_code and warehouse_name from the stock "
    "document warehouse, and lot_number, serial_number and lot_expiry_date "
    "from the lot master (NULL when the movement carries no lot). No UUID "
    "columns are exposed (issue 198)."
)

_SALES_ORDER_STATUS = """\
CASE so.status
    WHEN 10 THEN 'Planned'
    WHEN 20 THEN 'Entered'
    WHEN 30 THEN 'Acknowledged'
    WHEN 40 THEN 'Allocated'
    WHEN 50 THEN 'Packing'
    WHEN 60 THEN 'Shipped'
    WHEN 70 THEN 'Invoiced'
    WHEN 90 THEN 'Closed'
    WHEN 99 THEN 'Cancelled'
    ELSE so.status::text
END"""

_SALES_ORDER_LINES = f"""\
SELECT
    'LINE'::text AS row_kind,
    so.document_number::text AS document_number,
    so.status AS status,
    {_SALES_ORDER_STATUS} AS status_label,
    so.order_date,
    so.required_date,
    so.due_date,
    so.reference::text AS reference,
    c.code::text AS customer_code,
    c.name::text AS customer_name,
    wh.code::text AS warehouse_code,
    wh.name::text AS warehouse_name,
    so.currency_code::text AS currency_code,
    so.line_net_total,
    so.line_vat_total,
    so.charge_net_total,
    so.charge_vat_total,
    so.grand_total,
    so.acknowledged_at,
    sol.line_number,
    sol.product_sku::text AS product_code,
    sol.product_description::text AS product_name,
    sol.product_type_code::text AS product_type_code,
    sol.uom_code::text AS uom_code,
    sol.stock_uom_code::text AS stock_uom_code,
    sol.quantity,
    sol.unit_price,
    sol.discount_percent,
    sol.price_source::text AS price_source,
    sol.is_price_override,
    vc.code::text AS vat_code,
    vc.name::text AS vat_code_name,
    sol.vat_rate_pct,
    sol.net_amount,
    sol.vat_amount,
    sol.gross_amount,
    sol.fulfilment_status::text AS fulfilment_status,
    sol.quantity_allocated,
    sol.quantity_fulfilled,
    sol.quantity_invoiced,
    sol.quantity_invoiced_stock_uom,
    sol.quantity_closed,
    sol.dimensions,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18, 4) AS rate,
    NULL::numeric(18, 4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name,
    so.exchange_rate,
    so.rate_source::text AS rate_source,
    so.line_net_total_base,
    so.line_vat_total_base,
    so.charge_net_total_base,
    so.charge_vat_total_base,
    so.grand_total_base,
    so.fulfilment_method_code::text AS fulfilment_method_code,
    so.fulfilment_method_name::text AS fulfilment_method_name
FROM sales_order so
JOIN sales_order_line sol ON sol.sales_order_id = so.id
LEFT JOIN customer c ON c.id = so.customer_id
LEFT JOIN warehouse wh ON wh.id = so.warehouse_id
LEFT JOIN vat_code vc ON vc.id = sol.vat_code_id
UNION ALL
SELECT
    'CHARGE'::text,
    so.document_number::text,
    so.status,
    {_SALES_ORDER_STATUS},
    so.order_date,
    so.required_date,
    so.due_date,
    so.reference::text,
    c.code::text,
    c.name::text,
    wh.code::text,
    wh.name::text,
    so.currency_code::text,
    so.line_net_total,
    so.line_vat_total,
    so.charge_net_total,
    so.charge_vat_total,
    so.grand_total,
    so.acknowledged_at,
    soc.line_number,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::text,
    NULL::boolean,
    vc.code::text,
    vc.name::text,
    soc.vat_rate_pct,
    COALESCE(soc.override_amount, soc.amount),
    ROUND(
        COALESCE(soc.override_amount, soc.amount)
        * COALESCE(soc.vat_rate_pct, 0) / 100, 2),
    COALESCE(soc.override_amount, soc.amount)
        + ROUND(
            COALESCE(soc.override_amount, soc.amount)
            * COALESCE(soc.vat_rate_pct, 0) / 100, 2),
    NULL::text,
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::jsonb,
    COALESCE(soc.definition_name, soc.definition_code)::text,
    soc.definition_code::text,
    soc.definition_name::text,
    soc.basis::text,
    soc.applies_per::text,
    soc.rate,
    soc.basis_quantity,
    soc.account_role::text,
    pa.code::text,
    pa.name::text,
    so.exchange_rate,
    so.rate_source::text,
    so.line_net_total_base,
    so.line_vat_total_base,
    so.charge_net_total_base,
    so.charge_vat_total_base,
    so.grand_total_base,
    so.fulfilment_method_code::text,
    so.fulfilment_method_name::text
FROM sales_order so
JOIN sales_order_charge soc ON soc.sales_order_id = so.id
LEFT JOIN customer c ON c.id = so.customer_id
LEFT JOIN warehouse wh ON wh.id = so.warehouse_id
LEFT JOIN vat_code vc ON vc.id = soc.vat_code_id
LEFT JOIN account pa ON pa.id = soc.resolved_account_id"""

_SALES_ORDER_LINES_COMMENT = (
    "Sales orders at line/charge grain as a LINE/CHARGE union (row_kind), "
    "identified by document_number and line_number; the order header "
    "(status integer and readable status_label, dates, reference, "
    "customer/warehouse codes and names, currency, header totals, "
    "exchange_rate, rate_source, *_base totals, fulfilment_method_code and "
    "fulfilment_method_name, acknowledged_at) repeats on every row. All "
    "order statuses are kept, including 10 Planned and 99 Cancelled "
    "(consumers filter status when a specific lifecycle view is needed); "
    "orders with no lines or charges produce no rows. LINE rows carry the "
    "entry-time product snapshot, UoM, quantity/price/discount, "
    "price_source/is_price_override, VAT snapshot, amounts, fulfilment "
    "status/counters and the dimensions JSONB snapshot. CHARGE rows are "
    "header charges with product/quantity columns NULL, charge_description "
    "(definition_name else definition_code), definition code/name, "
    "basis/applies_per/rate/basis_quantity, account_role, effective "
    "net_amount (override else calculated), VAT recomputed at the "
    "snapshotted rate and gross_amount; posting_account_* is the resolved "
    "charge account on CHARGE rows (NULL on LINE rows). Header totals must "
    "not be summed across rows without first taking one row per order. No "
    "UUID columns are exposed (issue 198)."
)

_PURCHASE_ORDER_STATUS = """\
CASE po.status
    WHEN 10 THEN 'Planned'
    WHEN 20 THEN 'Entered'
    WHEN 30 THEN 'Confirmed'
    WHEN 40 THEN 'Partially Received'
    WHEN 50 THEN 'Received'
    WHEN 90 THEN 'Closed'
    WHEN 99 THEN 'Cancelled'
    ELSE po.status::text
END"""

_PURCHASE_ORDER_LINES = f"""\
SELECT
    'LINE'::text AS row_kind,
    po.document_number::text AS document_number,
    po.status AS status,
    {_PURCHASE_ORDER_STATUS} AS status_label,
    po.order_date,
    po.reference::text AS reference,
    sup.code::text AS supplier_code,
    sup.name::text AS supplier_name,
    wh.code::text AS warehouse_code,
    wh.name::text AS warehouse_name,
    ppo.document_number::text AS planned_po_number,
    po.currency_code::text AS currency_code,
    po.line_net_total,
    po.line_vat_total,
    po.charge_net_total,
    po.charge_vat_total,
    po.grand_total,
    pol.line_number,
    pol.product_sku::text AS product_code,
    pol.product_description::text AS product_name,
    pol.product_type_code::text AS product_type_code,
    pol.uom_code::text AS uom_code,
    pol.quantity,
    pol.unit_cost,
    pol.discount_percent,
    pol.expected_date,
    vc.code::text AS vat_code,
    vc.name::text AS vat_code_name,
    pol.vat_rate_pct,
    pol.net_amount,
    pol.vat_amount,
    pol.gross_amount,
    pol.quantity_received,
    pol.quantity_invoiced,
    pol.quantity_closed,
    pol.dimensions,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18, 4) AS rate,
    NULL::numeric(18, 4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name,
    po.exchange_rate,
    po.rate_source::text AS rate_source,
    po.line_net_total_base,
    po.line_vat_total_base,
    po.charge_net_total_base,
    po.charge_vat_total_base,
    po.grand_total_base,
    pol.price_source::text AS price_source,
    pol.supplier_part_number::text AS supplier_part_number,
    pol.incoterm_code::text AS incoterm_code,
    pol.incoterm_version::text AS incoterm_version,
    pol.incoterm_location::text AS incoterm_location,
    po.incoterm_code::text AS header_incoterm_code,
    po.incoterm_version::text AS header_incoterm_version,
    po.incoterm_location::text AS header_incoterm_location,
    po.goods_in_instructions::text AS goods_in_instructions
FROM purchase_order po
JOIN purchase_order_line pol ON pol.purchase_order_id = po.id
LEFT JOIN supplier sup ON sup.id = po.supplier_id
LEFT JOIN warehouse wh ON wh.id = po.warehouse_id
LEFT JOIN planned_purchase_order ppo ON ppo.id = po.planned_po_id
LEFT JOIN vat_code vc ON vc.id = pol.vat_code_id
UNION ALL
SELECT
    'CHARGE'::text,
    po.document_number::text,
    po.status,
    {_PURCHASE_ORDER_STATUS},
    po.order_date,
    po.reference::text,
    sup.code::text,
    sup.name::text,
    wh.code::text,
    wh.name::text,
    ppo.document_number::text,
    po.currency_code::text,
    po.line_net_total,
    po.line_vat_total,
    po.charge_net_total,
    po.charge_vat_total,
    po.grand_total,
    poc.line_number,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::date,
    vc.code::text,
    vc.name::text,
    poc.vat_rate_pct,
    COALESCE(poc.override_amount, poc.amount),
    ROUND(
        COALESCE(poc.override_amount, poc.amount)
        * COALESCE(poc.vat_rate_pct, 0) / 100, 2),
    COALESCE(poc.override_amount, poc.amount)
        + ROUND(
            COALESCE(poc.override_amount, poc.amount)
            * COALESCE(poc.vat_rate_pct, 0) / 100, 2),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::jsonb,
    COALESCE(poc.definition_name, poc.definition_code)::text,
    poc.definition_code::text,
    poc.definition_name::text,
    poc.basis::text,
    poc.applies_per::text,
    poc.rate,
    poc.basis_quantity,
    poc.account_role::text,
    pa.code::text,
    pa.name::text,
    po.exchange_rate,
    po.rate_source::text,
    po.line_net_total_base,
    po.line_vat_total_base,
    po.charge_net_total_base,
    po.charge_vat_total_base,
    po.grand_total_base,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::text,
    po.incoterm_code::text,
    po.incoterm_version::text,
    po.incoterm_location::text,
    po.goods_in_instructions::text
FROM purchase_order po
JOIN purchase_order_charge poc ON poc.purchase_order_id = po.id
LEFT JOIN supplier sup ON sup.id = po.supplier_id
LEFT JOIN warehouse wh ON wh.id = po.warehouse_id
LEFT JOIN planned_purchase_order ppo ON ppo.id = po.planned_po_id
LEFT JOIN vat_code vc ON vc.id = poc.vat_code_id
LEFT JOIN account pa ON pa.id = poc.resolved_account_id"""

_PURCHASE_ORDER_LINES_COMMENT = (
    "Purchase orders at line/charge grain as a LINE/CHARGE union (row_kind), "
    "identified by document_number and line_number, mirroring "
    "reporting_sales_order_lines. Header columns repeat on every row: "
    "document_number, status integer and readable status_label, order_date, "
    "reference, supplier and warehouse codes/names, planned_po_number when "
    "released from a planned PO, currency_code, header totals, "
    "exchange_rate, rate_source, *_base totals, header_incoterm_code, "
    "header_incoterm_version, header_incoterm_location and "
    "goods_in_instructions. All statuses are kept, including 10 Planned and "
    "99 Cancelled; orders with no lines or charges produce no rows. LINE "
    "rows carry the frozen product snapshot, UoM, quantity/unit_cost/"
    "discount, price_source, supplier_part_number, line incoterm_code, "
    "incoterm_version and incoterm_location, expected_date, VAT snapshot, "
    "amounts, received/invoiced/closed counters and the dimensions JSONB "
    "snapshot. CHARGE rows hold header charges with product/quantity "
    "columns NULL, charge_description, definition code/name, "
    "basis/applies_per/rate/basis_quantity, account_role, effective "
    "net_amount (override else calculated), VAT recomputed at the "
    "snapshotted rate, gross_amount and posting_account_*. Header totals "
    "must not be summed across rows without first taking one row per order. "
    "No UUID columns are exposed (issue 198)."
)

_GOODS_RECEIPT_LINES = """\
SELECT
    'LINE'::text AS row_kind,
    gr.document_number::text AS document_number,
    gr.status AS status,
    CASE gr.status
        WHEN 30 THEN 'Posted'
        WHEN 99 THEN 'Reversed'
        ELSE gr.status::text
    END AS status_label,
    gr.receipt_date,
    gr.reference::text AS reference,
    po.document_number::text AS purchase_order_number,
    sup.code::text AS supplier_code,
    sup.name::text AS supplier_name,
    wh.code::text AS warehouse_code,
    wh.name::text AS warehouse_name,
    sd.document_number::text AS stock_document_number,
    gr.total_quantity,
    gr.receipt_net_total,
    (gr.status = 99 OR gr.reversed_at IS NOT NULL) AS is_reversed,
    gr.reversed_at,
    grl.line_number,
    grl.product_sku::text AS product_code,
    grl.product_description::text AS product_name,
    grl.product_type_code::text AS product_type_code,
    grl.uom_code::text AS uom_code,
    grl.quantity,
    grl.unit_cost,
    grl.line_net_amount,
    grl.ordered_quantity,
    grl.quantity_received_before,
    grl.quantity_received_after,
    grl.is_stock_line,
    l.code::text AS location_code,
    l.name::text AS location_name,
    grl.lot_number::text AS lot_number,
    grl.serial_number::text AS serial_number,
    grl.expiry_date,
    grl.line_net_amount AS net_amount,
    NULL::numeric AS vat_amount,
    NULL::numeric AS gross_amount,
    NULL::text AS vat_code,
    NULL::text AS vat_code_name,
    NULL::numeric AS vat_rate_pct,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18, 4) AS rate,
    NULL::numeric(18, 4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name,
    pol.line_number AS purchase_order_line_number,
    sdl.line_number AS stock_document_line_number
FROM goods_receipt gr
JOIN goods_receipt_line grl ON grl.goods_receipt_id = gr.id
LEFT JOIN purchase_order po ON po.id = gr.purchase_order_id
LEFT JOIN purchase_order_line pol ON pol.id = grl.purchase_order_line_id
LEFT JOIN supplier sup ON sup.id = gr.supplier_id
LEFT JOIN warehouse wh ON wh.id = gr.warehouse_id
LEFT JOIN stock_document sd ON sd.id = gr.stock_document_id
LEFT JOIN stock_document_line sdl ON sdl.id = grl.stock_document_line_id
LEFT JOIN location l ON l.id = grl.location_id
UNION ALL
SELECT
    'CHARGE'::text,
    gr.document_number::text,
    gr.status,
    CASE gr.status
        WHEN 30 THEN 'Posted'
        WHEN 99 THEN 'Reversed'
        ELSE gr.status::text
    END,
    gr.receipt_date,
    gr.reference::text,
    po.document_number::text,
    sup.code::text,
    sup.name::text,
    wh.code::text,
    wh.name::text,
    sd.document_number::text,
    gr.total_quantity,
    gr.receipt_net_total,
    (gr.status = 99 OR gr.reversed_at IS NOT NULL),
    gr.reversed_at,
    grc.line_number,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::boolean,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::date,
    COALESCE(grc.override_amount, grc.amount),
    ROUND(
        COALESCE(grc.override_amount, grc.amount)
        * COALESCE(grc.vat_rate_pct, 0) / 100, 2),
    COALESCE(grc.override_amount, grc.amount)
        + ROUND(
            COALESCE(grc.override_amount, grc.amount)
            * COALESCE(grc.vat_rate_pct, 0) / 100, 2),
    vc.code::text,
    vc.name::text,
    grc.vat_rate_pct,
    COALESCE(grc.definition_name, grc.definition_code)::text,
    grc.definition_code::text,
    grc.definition_name::text,
    grc.basis::text,
    grc.applies_per::text,
    grc.rate,
    grc.basis_quantity,
    grc.account_role::text,
    pa.code::text,
    pa.name::text,
    NULL::integer,
    NULL::integer
FROM goods_receipt gr
JOIN goods_receipt_charge grc ON grc.goods_receipt_id = gr.id
LEFT JOIN purchase_order po ON po.id = gr.purchase_order_id
LEFT JOIN supplier sup ON sup.id = gr.supplier_id
LEFT JOIN warehouse wh ON wh.id = gr.warehouse_id
LEFT JOIN stock_document sd ON sd.id = gr.stock_document_id
LEFT JOIN vat_code vc ON vc.id = grc.vat_code_id
LEFT JOIN account pa ON pa.id = grc.resolved_account_id"""

_GOODS_RECEIPT_LINES_COMMENT = (
    "Goods receipts at line/charge grain as a LINE/CHARGE union (row_kind), "
    "identified by document_number and line_number; the receipt header "
    "(status 30 Posted or 99 Reversed plus readable status_label, "
    "receipt_date, reference, purchase_order_number, supplier and warehouse "
    "codes/names, stock_document_number, total_quantity, receipt_net_total, "
    "is_reversed and reversed_at) repeats on every row. Reversed receipts "
    "stay visible with status 99 and is_reversed rather than being dropped. "
    "LINE rows carry purchase_order_line_number for the PO line, the frozen "
    "product snapshot, UoM, quantity, unit_cost, line_net_amount (mirrored "
    "as net_amount), ordered/received before/after quantities, "
    "is_stock_line, location code/name, lot/serial/expiry snapshots and "
    "stock_document_line_number. Receipt lines carry no VAT snapshot (VAT "
    "posts at purchase invoice), so vat_code/vat_rate_pct/vat_amount and "
    "gross_amount are NULL on LINE rows. CHARGE rows are receipt-level "
    "charges stored at receipt (never posted at receipt): "
    "product/quantity/location/lot columns are NULL, net_amount is the "
    "effective charge amount (override else calculated), VAT is recomputed "
    "at the snapshotted rate, gross_amount adds it, and posting_account_* "
    "is the resolved charge account. Header totals must not be summed "
    "across rows without first taking one row per receipt. No UUID columns "
    "are exposed (issue 198)."
)

_SHIPMENT_LINES = """\
SELECT
    'LINE'::text AS row_kind,
    sh.document_number::text AS document_number,
    sh.status::text AS status,
    CASE sh.status
        WHEN 'PACKED' THEN 'Packed'
        WHEN 'DISPATCHED' THEN 'Dispatched'
        ELSE sh.status::text
    END AS status_label,
    sh.dispatch_date,
    sh.dispatched_at,
    sh.carrier::text AS carrier,
    sh.tracking_number::text AS tracking_number,
    so.document_number::text AS sales_order_number,
    c.code::text AS customer_code,
    c.name::text AS customer_name,
    wh.code::text AS warehouse_code,
    wh.name::text AS warehouse_name,
    sd.document_number::text AS stock_document_number,
    je.journal_number::text AS journal_number,
    sl.line_number,
    sl.product_sku::text AS product_code,
    p.description::text AS product_name,
    sl.product_type_code::text AS product_type_code,
    sl.quantity_allocated,
    sl.quantity_picked,
    sl.quantity_shipped,
    sl.short_pick_reason::text AS short_pick_reason,
    sl.scanned_barcode::text AS scanned_barcode,
    sl.cogs_unit_cost,
    NULL::numeric AS net_amount,
    NULL::numeric AS vat_amount,
    NULL::numeric AS gross_amount,
    NULL::text AS vat_code,
    NULL::text AS vat_code_name,
    NULL::numeric AS vat_rate_pct,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18, 4) AS rate,
    NULL::numeric(18, 4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name,
    sol.line_number AS sales_order_line_number,
    sdl.line_number AS stock_document_line_number
FROM shipment sh
JOIN shipment_line sl ON sl.shipment_id = sh.id
LEFT JOIN sales_order so ON so.id = sh.sales_order_id
LEFT JOIN sales_order_line sol ON sol.id = sl.sales_order_line_id
LEFT JOIN stock_document_line sdl ON sdl.id = sl.stock_document_line_id
LEFT JOIN customer c ON c.id = sh.customer_id
LEFT JOIN warehouse wh ON wh.id = sh.warehouse_id
LEFT JOIN stock_document sd ON sd.id = sh.stock_document_id
LEFT JOIN journal_entry je ON je.id = sh.journal_entry_id
LEFT JOIN product p ON p.id = sl.product_id
UNION ALL
SELECT
    'CHARGE'::text,
    sh.document_number::text,
    sh.status::text,
    CASE sh.status
        WHEN 'PACKED' THEN 'Packed'
        WHEN 'DISPATCHED' THEN 'Dispatched'
        ELSE sh.status::text
    END,
    sh.dispatch_date,
    sh.dispatched_at,
    sh.carrier::text,
    sh.tracking_number::text,
    so.document_number::text,
    c.code::text,
    c.name::text,
    wh.code::text,
    wh.name::text,
    sd.document_number::text,
    je.journal_number::text,
    shc.line_number,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::numeric(18, 4),
    NULL::text,
    NULL::text,
    NULL::numeric(18, 4),
    COALESCE(shc.override_amount, shc.amount),
    ROUND(
        COALESCE(shc.override_amount, shc.amount)
        * COALESCE(shc.vat_rate_pct, 0) / 100, 2),
    COALESCE(shc.override_amount, shc.amount)
        + ROUND(
            COALESCE(shc.override_amount, shc.amount)
            * COALESCE(shc.vat_rate_pct, 0) / 100, 2),
    vc.code::text,
    vc.name::text,
    shc.vat_rate_pct,
    COALESCE(shc.definition_name, shc.definition_code)::text,
    shc.definition_code::text,
    shc.definition_name::text,
    shc.basis::text,
    shc.applies_per::text,
    shc.rate,
    shc.basis_quantity,
    shc.account_role::text,
    pa.code::text,
    pa.name::text,
    NULL::integer,
    NULL::integer
FROM shipment sh
JOIN shipment_charge shc ON shc.shipment_id = sh.id
LEFT JOIN sales_order so ON so.id = sh.sales_order_id
LEFT JOIN customer c ON c.id = sh.customer_id
LEFT JOIN warehouse wh ON wh.id = sh.warehouse_id
LEFT JOIN stock_document sd ON sd.id = sh.stock_document_id
LEFT JOIN journal_entry je ON je.id = sh.journal_entry_id
LEFT JOIN vat_code vc ON vc.id = shc.vat_code_id
LEFT JOIN account pa ON pa.id = shc.resolved_account_id"""

_SHIPMENT_LINES_COMMENT = (
    "Shipments at line/charge grain as a LINE/CHARGE union (row_kind), "
    "identified by document_number and line_number; the shipment header "
    "(status PACKED/DISPATCHED with readable status_label, dispatch_date, "
    "dispatched_at, carrier, tracking_number, sales_order_number, "
    "customer/warehouse codes and names, stock_document_number and COGS "
    "journal_number) repeats on every row. Packed shipments stay visible "
    "before dispatch (dispatch and stock-document/journal columns NULL "
    "until dispatch). LINE rows carry sales_order_line_number for the SO "
    "line, product_code from the shipment line product_sku snapshot and "
    "product_name joined from the product master, product type, "
    "allocated/picked/shipped quantities, short_pick_reason, "
    "scanned_barcode, cogs_unit_cost and stock_document_line_number. "
    "Shipment lines carry no monetary snapshot, so net/vat/gross and VAT "
    "columns are NULL on LINE rows. CHARGE rows are shipment-level charges "
    "recalculated at dispatch and stored unposted (no GL): "
    "product/quantity columns NULL, effective net_amount (override else "
    "calculated), VAT recomputed at the snapshotted rate, gross_amount and "
    "posting_account_* resolved from the charge resolved account. Header "
    "values must not be summed across rows without first taking one row per "
    "shipment. No UUID columns are exposed (issue 198)."
)

# The three generated views: the SQL ``view_builder.select_sql`` produces
# with the ID fields marked ``in_view=False`` (INS-07). Do not edit by hand
# without updating the field catalogue the same way.
_CUSTOMERS = """\
SELECT
    r.code::text AS customer_code,
    r.name::text AS customer_name,
    customer_group_ref.code::text AS customer_group_code,
    customer_group_ref.name::text AS customer_group_name,
    payment_term_ref.code::text AS payment_term_code,
    payment_term_ref.name::text AS payment_term_name,
    r.credit_limit AS credit_limit,
    r.credit_hold AS credit_hold,
    r.credit_warn_only AS credit_warn_only,
    r.currency::text AS currency,
    r.vat_registration_number::text AS vat_registration_number,
    r.tax_status::text AS tax_status,
    vat_code_ref.code::text AS vat_code,
    vat_code_ref.name::text AS vat_code_name,
    r.city::text AS city,
    r.county::text AS county,
    r.postcode::text AS postcode,
    r.country_code::text AS country_code,
    r.is_active AS is_active,
    r.version AS version,
    r.created_at AS created_at,
    r.updated_at AS updated_at
FROM customer r
LEFT JOIN customer_group customer_group_ref ON customer_group_ref.id = r.customer_group_id
LEFT JOIN payment_term payment_term_ref ON payment_term_ref.id = r.payment_term_id
LEFT JOIN vat_code vat_code_ref ON vat_code_ref.id = r.vat_code_id"""

_SUPPLIERS = """\
SELECT
    r.code::text AS supplier_code,
    r.name::text AS supplier_name,
    payment_term_ref.code::text AS payment_term_code,
    payment_term_ref.name::text AS payment_term_name,
    r.lead_time_days AS lead_time_days,
    r.incoterm_code::text AS incoterm_code,
    r.incoterm_version::text AS incoterm_version,
    r.incoterm_location::text AS incoterm_location,
    r.currency::text AS currency,
    r.vat_registration_number::text AS vat_registration_number,
    r.tax_status::text AS tax_status,
    vat_code_ref.code::text AS vat_code,
    vat_code_ref.name::text AS vat_code_name,
    r.city::text AS city,
    r.county::text AS county,
    r.postcode::text AS postcode,
    r.country_code::text AS country_code,
    r.is_active AS is_active,
    r.version AS version,
    r.created_at AS created_at,
    r.updated_at AS updated_at
FROM supplier r
LEFT JOIN payment_term payment_term_ref ON payment_term_ref.id = r.payment_term_id
LEFT JOIN vat_code vat_code_ref ON vat_code_ref.id = r.vat_code_id"""

_PRODUCTS = """\
SELECT
    r.sku::text AS product_code,
    r.description::text AS product_name,
    category_ref.code::text AS category_code,
    category_ref.name::text AS category_name,
    type_ref.code::text AS type_code,
    type_ref.name::text AS type_name,
    uom_ref.code::text AS uom_code,
    uom_ref.description::text AS uom_name,
    sales_uom_ref.code::text AS sales_uom_code,
    sales_uom_ref.description::text AS sales_uom_name,
    r.sales_uom_conversion AS sales_uom_conversion,
    r.retail_price AS retail_price,
    r.wac AS wac,
    vat_code_ref.code::text AS vat_code,
    vat_code_ref.name::text AS vat_code_name,
    r.lead_time_days AS lead_time_days,
    r.net_weight_kg AS net_weight_kg,
    r.gross_weight_kg AS gross_weight_kg,
    r.unit_volume_m3 AS unit_volume_m3,
    r.lot_tracked AS lot_tracked,
    r.lot_policy::text AS lot_policy,
    r.serial_tracked AS serial_tracked,
    r.expiry_tracked AS expiry_tracked,
    r.is_active AS is_active,
    r.version AS version,
    r.created_at AS created_at,
    r.updated_at AS updated_at
FROM product r
LEFT JOIN product_category category_ref ON category_ref.code = r.category_code
LEFT JOIN product_type type_ref ON type_ref.code = r.type_code
LEFT JOIN uom uom_ref ON uom_ref.id = r.uom_id
LEFT JOIN uom sales_uom_ref ON sales_uom_ref.id = r.sales_uom_id
LEFT JOIN vat_code vat_code_ref ON vat_code_ref.id = r.vat_code_id"""

_GENERATED_COMMENT = (
    "One row per {label}, active or not. Open fields only (INS-07). "
    "Generated from the field catalogue; do not edit by hand."
)

_NEW_VIEWS: dict[str, tuple[str, str]] = {
    "reporting_journal_lines": (_JOURNAL_LINES, _JOURNAL_LINES_COMMENT),
    "reporting_account_daily_balances": (
        _ACCOUNT_DAILY_BALANCES,
        _ACCOUNT_DAILY_BALANCES_COMMENT,
    ),
    "reporting_sales_invoice_lines": (_SALES_INVOICE_LINES, _SALES_INVOICE_LINES_COMMENT),
    "reporting_purchase_invoice_lines": (
        _PURCHASE_INVOICE_LINES,
        _PURCHASE_INVOICE_LINES_COMMENT,
    ),
    "reporting_allocations": (_ALLOCATIONS, _ALLOCATIONS_COMMENT),
    "reporting_stock_balances": (_STOCK_BALANCES, _STOCK_BALANCES_COMMENT),
    "reporting_stock_movements": (_STOCK_MOVEMENTS, _STOCK_MOVEMENTS_COMMENT),
    "reporting_sales_order_lines": (_SALES_ORDER_LINES, _SALES_ORDER_LINES_COMMENT),
    "reporting_purchase_order_lines": (
        _PURCHASE_ORDER_LINES,
        _PURCHASE_ORDER_LINES_COMMENT,
    ),
    "reporting_goods_receipt_lines": (_GOODS_RECEIPT_LINES, _GOODS_RECEIPT_LINES_COMMENT),
    "reporting_shipment_lines": (_SHIPMENT_LINES, _SHIPMENT_LINES_COMMENT),
    "reporting_customers": (
        _CUSTOMERS,
        _GENERATED_COMMENT.format(label="customer"),
    ),
    "reporting_suppliers": (
        _SUPPLIERS,
        _GENERATED_COMMENT.format(label="supplier"),
    ),
    "reporting_products": (_PRODUCTS, _GENERATED_COMMENT.format(label="product")),
}

_OLD_VIEWS: dict[str, tuple[str, str]] = {
    "reporting_journal_lines": (
        """\
SELECT je.id AS journal_entry_id,
    je.journal_number,
    je.accounting_date,
    je.document_date,
    je.status,
    je.is_closing,
    je.reverses_id,
    je.reversed_by_id,
    je.source_type,
    je.source_id,
    je.description AS entry_description,
    jl.id AS journal_line_id,
    jl.line_number,
    jl.account_id,
    jl.debit,
    jl.credit,
    jl.description AS line_description,
    a.code AS account_code,
    a.name AS account_name,
    a.account_type,
    a.is_header,
    a.is_control,
    COALESCE(dims.dimensions, '{}'::jsonb) AS dimensions,
    COALESCE(dims.dimension_value_ids, '{}'::jsonb) AS dimension_value_ids,
    (rev.journal_number)::text AS reverses_journal_number,
    (revby.journal_number)::text AS reversed_by_journal_number,
    COALESCE(dims.dimension_value_names, '{}'::jsonb) AS dimension_value_names
   FROM (((((journal_entry je
     JOIN journal_line jl ON ((jl.journal_entry_id = je.id)))
     JOIN account a ON ((a.id = jl.account_id)))
     LEFT JOIN journal_entry rev ON ((rev.id = je.reverses_id)))
     LEFT JOIN journal_entry revby ON ((revby.id = je.reversed_by_id)))
     LEFT JOIN LATERAL ( SELECT jsonb_object_agg(jld.dimension_code, jld.value_code) AS dimensions,
            jsonb_object_agg(jld.dimension_code, (jld.value_id)::text) AS dimension_value_ids,
            jsonb_object_agg(jld.dimension_code, dv.name) AS dimension_value_names
           FROM (journal_line_dimension jld
             LEFT JOIN dimension_value dv ON ((dv.id = jld.value_id)))
          WHERE (jld.journal_line_id = jl.id)) dims ON (true))
  WHERE ((je.status)::text = ANY ((ARRAY['POSTED'::character varying, 'REVERSED'::character varying])::text[]))""",
        """\
Posted journal lines at line grain with account snapshot and the
        DIM-02 dimension maps aggregated per line. dimensions is a JSONB object
        {dimension_code: value_code}; dimension_value_ids is
        {dimension_code: value_id text}; dimension_value_names is
        {dimension_code: dimension_value.name}; all are {} when the line
        carries no dimensions. reverses_journal_number and
        reversed_by_journal_number expose the linked reversal entry numbers
        (NULL when unlinked). Includes POSTED and REVERSED entries (status
        column) so reversal pairs net to zero; closing entries carry
        is_closing.""",
    ),
    "reporting_account_daily_balances": (
        """\
SELECT jl.account_id,
    a.code AS account_code,
    a.account_type,
    je.accounting_date,
    sum(jl.debit) AS total_debit,
    sum(jl.credit) AS total_credit,
    count(*) AS line_count,
    a.name AS account_name
   FROM ((journal_entry je
     JOIN journal_line jl ON ((jl.journal_entry_id = je.id)))
     JOIN account a ON ((a.id = jl.account_id)))
  WHERE ((je.status)::text = ANY ((ARRAY['POSTED'::character varying, 'REVERSED'::character varying])::text[]))
  GROUP BY jl.account_id, a.code, a.name, a.account_type, je.accounting_date""",
        """\
Daily debit/credit totals per account over POSTED and REVERSED journal
        entries, with the account name (account_name) alongside the account
        code and type. Reversal pairs net to zero per day; closing entries are
        included in their accounting date (filter via reporting_journal_lines
        is_closing when a closing-free view is required).""",
    ),
    "reporting_sales_invoice_lines": (
        """\
SELECT 'LINE'::text AS row_kind,
    si.id AS invoice_id,
    si.document_number,
    si.document_date,
    si.accounting_date,
    si.due_date,
    si.status,
    si.invoice_type,
    si.customer_id,
    si.ar_control_account_id,
    si.is_opening,
    si.original_invoice_id,
    sil.id AS line_id,
    sil.line_number,
    sil.product_id,
    sil.quantity,
    sil.quantity_stock_uom,
    sil.net_amount,
    sil.vat_amount,
    sil.gross_amount,
    sil.vat_code_id,
    sil.vat_rate_pct,
    NULL::text AS charge_description,
    sil.revenue_account_id AS posting_account_id,
    (c.code)::text AS customer_code,
    (c.name)::text AS customer_name,
    (orig.document_number)::text AS original_document_number,
    (p.sku)::text AS product_code,
    (p.description)::text AS product_name,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name,
    (ara.code)::text AS ar_control_account_code,
    (ara.name)::text AS ar_control_account_name,
    si.sales_order_id,
    (so.document_number)::text AS sales_order_number,
    sl.shipment_id,
    (sh.document_number)::text AS shipment_number
   FROM ((((((((((sales_invoice si
     JOIN sales_invoice_line sil ON ((sil.sales_invoice_id = si.id)))
     LEFT JOIN customer c ON ((c.id = si.customer_id)))
     LEFT JOIN sales_invoice orig ON ((orig.id = si.original_invoice_id)))
     LEFT JOIN product p ON ((p.id = sil.product_id)))
     LEFT JOIN vat_code vc ON ((vc.id = sil.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = sil.revenue_account_id)))
     LEFT JOIN account ara ON ((ara.id = si.ar_control_account_id)))
     LEFT JOIN sales_order so ON ((so.id = si.sales_order_id)))
     LEFT JOIN shipment_line sl ON ((sl.id = sil.shipment_line_id)))
     LEFT JOIN shipment sh ON ((sh.id = sl.shipment_id)))
  WHERE ((si.status)::text <> 'VOID'::text)
UNION ALL
 SELECT 'CHARGE'::text AS row_kind,
    si.id AS invoice_id,
    si.document_number,
    si.document_date,
    si.accounting_date,
    si.due_date,
    si.status,
    si.invoice_type,
    si.customer_id,
    si.ar_control_account_id,
    si.is_opening,
    si.original_invoice_id,
    sic.id AS line_id,
    sic.line_number,
    NULL::uuid AS product_id,
    NULL::numeric(18,4) AS quantity,
    NULL::numeric(18,4) AS quantity_stock_uom,
    COALESCE(sic.override_amount, sic.amount) AS net_amount,
    round(((COALESCE(sic.override_amount, sic.amount) * COALESCE(sic.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2) AS vat_amount,
    (COALESCE(sic.override_amount, sic.amount) + round(((COALESCE(sic.override_amount, sic.amount) * COALESCE(sic.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2)) AS gross_amount,
    sic.vat_code_id,
    sic.vat_rate_pct,
    COALESCE(sic.definition_name, sic.definition_code) AS charge_description,
    sic.resolved_account_id AS posting_account_id,
    (c.code)::text AS customer_code,
    (c.name)::text AS customer_name,
    (orig.document_number)::text AS original_document_number,
    NULL::text AS product_code,
    NULL::text AS product_name,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name,
    (ara.code)::text AS ar_control_account_code,
    (ara.name)::text AS ar_control_account_name,
    si.sales_order_id,
    (so.document_number)::text AS sales_order_number,
    sc.shipment_id,
    (sh.document_number)::text AS shipment_number
   FROM (((((((((sales_invoice si
     JOIN sales_invoice_charge sic ON ((sic.sales_invoice_id = si.id)))
     LEFT JOIN customer c ON ((c.id = si.customer_id)))
     LEFT JOIN sales_invoice orig ON ((orig.id = si.original_invoice_id)))
     LEFT JOIN vat_code vc ON ((vc.id = sic.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = sic.resolved_account_id)))
     LEFT JOIN account ara ON ((ara.id = si.ar_control_account_id)))
     LEFT JOIN sales_order so ON ((so.id = si.sales_order_id)))
     LEFT JOIN shipment_charge sc ON ((sc.id = sic.source_shipment_charge_id)))
     LEFT JOIN shipment sh ON ((sh.id = sc.shipment_id)))
  WHERE ((si.status)::text <> 'VOID'::text)""",
        """\
Sales invoice and credit-note lines at line grain as a LINE/CHARGE
        union (row_kind). VOID invoices are excluded outright; status
        distinguishes ISSUED, PARTIALLY_PAID, PAID and WRITTEN_OFF. is_opening
        marks cutover items the VAT return excludes (R2R-62). Charge rows carry
        the effective amount (override else calculated) as net_amount, VAT
        recomputed at the snapshotted rate, and charge_description from the
        definition snapshot (definition_name else definition_code);
        posting_account_id is the revenue account on lines and the resolved
        charge account on charges. Business-readable companions: customer_code
        and customer_name from the customer master, original_document_number
        of the credited invoice on credit notes (NULL on invoices),
        product_code (SKU) and product_name (description) on lines (NULL on
        charges), vat_code and vat_code_name, posting_account_code and
        posting_account_name, and ar_control_account_code and
        ar_control_account_name. sales_order_id and
        sales_order_number link every row to its order; shipment_id and
        shipment_number are the shipment that line or charge was billed from (NULL
        when it did not come from one).""",
    ),
    "reporting_purchase_invoice_lines": (
        """\
SELECT 'LINE'::text AS row_kind,
    pi.id AS invoice_id,
    pi.document_number,
    pi.invoice_reference,
    pi.document_date,
    pi.accounting_date,
    pi.due_date,
    pi.status,
    pi.purchase_order_id,
    pi.supplier_id,
    pi.warehouse_id,
    pi.ap_control_account_id,
    pi.is_opening,
    ( SELECT COALESCE(jsonb_agg(dn.id), '[]'::jsonb) AS "coalesce"
           FROM debit_note dn
          WHERE (dn.purchase_invoice_id = pi.id)) AS debit_note_ids,
    pil.id AS line_id,
    pil.line_number,
    pil.product_id,
    pil.quantity,
    pil.unit_cost,
    pil.expected_unit_cost,
    pil.price_variance_amount,
    pil.is_stock_line,
    pil.net_amount,
    pil.vat_amount,
    pil.gross_amount,
    pil.vat_code_id,
    pil.vat_rate_pct,
    NULL::text AS charge_description,
    pil.purchase_expense_account_id AS posting_account_id,
    (sup.code)::text AS supplier_code,
    (sup.name)::text AS supplier_name,
    (po.document_number)::text AS purchase_order_number,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    (p.sku)::text AS product_code,
    (p.description)::text AS product_name,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name,
    (apa.code)::text AS ap_control_account_code,
    (apa.name)::text AS ap_control_account_name,
    ( SELECT COALESCE(jsonb_agg(dn.document_number ORDER BY dn.document_number), '[]'::jsonb) AS "coalesce"
           FROM debit_note dn
          WHERE (dn.purchase_invoice_id = pi.id)) AS debit_note_numbers
   FROM ((((((((purchase_invoice pi
     JOIN purchase_invoice_line pil ON ((pil.purchase_invoice_id = pi.id)))
     LEFT JOIN supplier sup ON ((sup.id = pi.supplier_id)))
     LEFT JOIN purchase_order po ON ((po.id = pi.purchase_order_id)))
     LEFT JOIN warehouse wh ON ((wh.id = pi.warehouse_id)))
     LEFT JOIN product p ON ((p.id = pil.product_id)))
     LEFT JOIN vat_code vc ON ((vc.id = pil.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = pil.purchase_expense_account_id)))
     LEFT JOIN account apa ON ((apa.id = pi.ap_control_account_id)))
  WHERE ((pi.status)::text <> 'VOID'::text)
UNION ALL
 SELECT 'CHARGE'::text AS row_kind,
    pi.id AS invoice_id,
    pi.document_number,
    pi.invoice_reference,
    pi.document_date,
    pi.accounting_date,
    pi.due_date,
    pi.status,
    pi.purchase_order_id,
    pi.supplier_id,
    pi.warehouse_id,
    pi.ap_control_account_id,
    pi.is_opening,
    ( SELECT COALESCE(jsonb_agg(dn.id), '[]'::jsonb) AS "coalesce"
           FROM debit_note dn
          WHERE (dn.purchase_invoice_id = pi.id)) AS debit_note_ids,
    pic.id AS line_id,
    pic.line_number,
    NULL::uuid AS product_id,
    NULL::numeric(18,4) AS quantity,
    NULL::numeric(18,4) AS unit_cost,
    NULL::numeric(18,4) AS expected_unit_cost,
    NULL::numeric(18,4) AS price_variance_amount,
    NULL::boolean AS is_stock_line,
    COALESCE(pic.override_amount, pic.amount) AS net_amount,
    round(((COALESCE(pic.override_amount, pic.amount) * COALESCE(pic.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2) AS vat_amount,
    (COALESCE(pic.override_amount, pic.amount) + round(((COALESCE(pic.override_amount, pic.amount) * COALESCE(pic.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2)) AS gross_amount,
    pic.vat_code_id,
    pic.vat_rate_pct,
    COALESCE(pic.definition_name, pic.definition_code) AS charge_description,
    pic.resolved_account_id AS posting_account_id,
    (sup.code)::text AS supplier_code,
    (sup.name)::text AS supplier_name,
    (po.document_number)::text AS purchase_order_number,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    NULL::text AS product_code,
    NULL::text AS product_name,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name,
    (apa.code)::text AS ap_control_account_code,
    (apa.name)::text AS ap_control_account_name,
    ( SELECT COALESCE(jsonb_agg(dn.document_number ORDER BY dn.document_number), '[]'::jsonb) AS "coalesce"
           FROM debit_note dn
          WHERE (dn.purchase_invoice_id = pi.id)) AS debit_note_numbers
   FROM (((((((purchase_invoice pi
     JOIN purchase_invoice_charge pic ON ((pic.purchase_invoice_id = pi.id)))
     LEFT JOIN supplier sup ON ((sup.id = pi.supplier_id)))
     LEFT JOIN purchase_order po ON ((po.id = pi.purchase_order_id)))
     LEFT JOIN warehouse wh ON ((wh.id = pi.warehouse_id)))
     LEFT JOIN vat_code vc ON ((vc.id = pic.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = pic.resolved_account_id)))
     LEFT JOIN account apa ON ((apa.id = pi.ap_control_account_id)))
  WHERE ((pi.status)::text <> 'VOID'::text)""",
        """\
Purchase invoice lines at line grain as a LINE/CHARGE union (row_kind),
        mirroring reporting_sales_invoice_lines. VOID invoices are excluded
        outright. ap_control_account_id and due_date are the snapshots stamped
        at recording (migration 0042 backfills both; ap_control_account_id is
        NULL when the journal credited several control accounts or none).
        debit_note_ids lists the debit notes raised against this invoice
        (purchase returns); debit_note_numbers carries the same debit notes as
        document numbers ordered by document_number ([] when none). Charge rows
        carry the effective amount as net_amount with VAT recomputed at the
        snapshotted rate; posting_account_id is the purchase-expense account on
        non-stock lines (NULL on stock lines, which clear GRNI) and the
        resolved charge account on charges. Business-readable companions:
        supplier_code and supplier_name, purchase_order_number, warehouse_code
        and warehouse_name, product_code (SKU) and product_name (description)
        on lines (NULL on charges), vat_code and vat_code_name,
        posting_account_code and posting_account_name, ap_control_account_code
        and ap_control_account_name.""",
    ),
    "reporting_allocations": (
        """\
SELECT base.kind,
    base.allocation_id,
    base.status,
    base.source_type,
    base.payment_id,
    base.payment_type,
    base.party_type,
    base.party_id,
    base.purchase_invoice_id,
    base.sales_invoice_id,
    base.invoice_document_number,
    base.invoice_document_date,
    base.invoice_due_date,
    base.invoice_status,
    base.control_account_id,
    base.payment_document_number,
    base.settlement_document_date,
    base.settlement_accounting_date,
    base.payment_status,
    base.journal_entry_id,
    base.amount,
    base.allocation_created_at,
    COALESCE(c.code, s.code) AS party_code,
    COALESCE(c.name, s.name) AS party_name,
    ca.code AS control_account_code,
    ca.name AS control_account_name,
    cn.document_number AS credit_note_number
   FROM ((((( SELECT 'PAYMENT_ALLOCATION'::text AS kind,
            pa.id AS allocation_id,
            pa.status,
            pa.source_type,
            pa.payment_id,
            p.payment_type,
            COALESCE(p.party_type, pc.party_type) AS party_type,
            COALESCE(p.supplier_id, pc.supplier_id, p.customer_id, pc.customer_id) AS party_id,
            pa.purchase_invoice_id,
            pa.sales_invoice_id,
            COALESCE(pi.document_number, si.document_number) AS invoice_document_number,
            COALESCE(pi.document_date, si.document_date) AS invoice_document_date,
            COALESCE(si.due_date, pi.due_date) AS invoice_due_date,
            COALESCE(pi.status, si.status) AS invoice_status,
            COALESCE(si.ar_control_account_id, pi.ap_control_account_id, p.ar_gl_account_id, p.ap_gl_account_id) AS control_account_id,
            p.document_number AS payment_document_number,
            p.document_date AS settlement_document_date,
            p.accounting_date AS settlement_accounting_date,
            p.status AS payment_status,
            p.journal_entry_id,
            pa.amount,
            pa.created_at AS allocation_created_at
           FROM ((((payment_allocation pa
             LEFT JOIN payment p ON ((p.id = pa.payment_id)))
             LEFT JOIN party_credit pc ON ((pc.id = pa.party_credit_id)))
             LEFT JOIN purchase_invoice pi ON ((pi.id = pa.purchase_invoice_id)))
             LEFT JOIN sales_invoice si ON ((si.id = pa.sales_invoice_id)))
        UNION ALL
         SELECT 'CREDIT_NOTE_APPLICATION'::text AS text,
            cn_1.id,
            cn_1.status,
            NULL::character varying(20) AS "varchar",
            NULL::uuid AS uuid,
            NULL::character varying(20) AS "varchar",
            'CUSTOMER'::character varying(20) AS "varchar",
            cn_1.customer_id,
            NULL::uuid AS uuid,
            cn_1.original_invoice_id,
            orig.document_number,
            orig.document_date,
            orig.due_date,
            orig.status,
            cn_1.ar_control_account_id,
            NULL::character varying(40) AS "varchar",
            cn_1.document_date,
            cn_1.accounting_date,
            NULL::character varying(20) AS "varchar",
            cn_1.journal_entry_id,
            cn_1.applied_amount,
            cn_1.created_at
           FROM (sales_invoice cn_1
             JOIN sales_invoice orig ON ((orig.id = cn_1.original_invoice_id)))
          WHERE (((cn_1.invoice_type)::text = 'CREDIT_NOTE'::text) AND ((cn_1.status)::text <> 'VOID'::text) AND (cn_1.applied_amount > (0)::numeric))
        UNION ALL
         SELECT 'WRITE_OFF'::text AS text,
            wo.id,
            wo.status,
            NULL::character varying(20) AS "varchar",
            NULL::uuid AS uuid,
            NULL::character varying(20) AS "varchar",
            'CUSTOMER'::character varying(20) AS "varchar",
            si.customer_id,
            NULL::uuid AS uuid,
            wo.sales_invoice_id,
            si.document_number,
            si.document_date,
            si.due_date,
            si.status,
            COALESCE(wo.ar_control_account_id, si.ar_control_account_id) AS "coalesce",
            NULL::character varying(40) AS "varchar",
            je.document_date,
            je.accounting_date,
            NULL::character varying(20) AS "varchar",
            wo.journal_entry_id,
            wo.amount,
            wo.created_at
           FROM ((write_off_allocation wo
             JOIN sales_invoice si ON ((si.id = wo.sales_invoice_id)))
             LEFT JOIN journal_entry je ON ((je.id = wo.journal_entry_id)))) base
     LEFT JOIN customer c ON ((((base.party_type)::text = 'CUSTOMER'::text) AND (c.id = base.party_id))))
     LEFT JOIN supplier s ON ((((base.party_type)::text = 'SUPPLIER'::text) AND (s.id = base.party_id))))
     LEFT JOIN account ca ON ((ca.id = base.control_account_id)))
     LEFT JOIN sales_invoice cn ON (((base.kind = 'CREDIT_NOTE_APPLICATION'::text) AND (cn.id = base.allocation_id))))""",
        """\
How invoices were settled, as a three-way union (kind):
        PAYMENT_ALLOCATION rows from the shared payment aggregate (CASH or
        PARTY_CREDIT sourced; payment columns are NULL for stand-alone credit
        applications), CREDIT_NOTE_APPLICATION rows for the applied portion of
        non-VOID sales credit notes against their original invoice, and
        WRITE_OFF rows from write-off allocations (settlement dates are the
        write-off journal dates). Reversed allocations stay visible with
        status REVERSED: open-balance consumers filter status ACTIVE.
        control_account_id derivation: the invoice snapshotted control (sales
        AR always, purchase AP from migration 0042), falling back to the
        payment snapshotted GL control; credit-note rows use the credit note
        own AR snapshot (the account its journal credited). Business-readable
        companions: party_code and party_name resolved from the customer or
        supplier master via party_type and party_id, control_account_code and
        control_account_name from the account master, and credit_note_number
        (the credit note document number on CREDIT_NOTE_APPLICATION rows, NULL
        otherwise).""",
    ),
    "reporting_stock_balances": (
        """\
SELECT ib.id AS balance_id,
    ib.product_id,
    p.sku AS product_code,
    p.description AS product_name,
    p.wac,
    ib.location_id,
    l.code AS location_code,
    l.warehouse_id,
    l.location_type,
    l.is_virtual,
    ib.on_hand,
    ib.allocated,
    pc.code AS category_code,
    pc.name AS category_name,
    wh.code AS warehouse_code,
    wh.name AS warehouse_name,
    l.name AS location_name,
    (ib.on_hand - ib.allocated) AS available,
    pw.reorder_point
   FROM (((((inventory_balance ib
     JOIN product p ON ((p.id = ib.product_id)))
     JOIN location l ON ((l.id = ib.location_id)))
     LEFT JOIN product_category pc ON (((pc.code)::text = (p.category_code)::text)))
     LEFT JOIN warehouse wh ON ((wh.id = l.warehouse_id)))
     LEFT JOIN product_warehouse pw ON (((pw.product_id = ib.product_id) AND (pw.warehouse_id = l.warehouse_id))))""",
        """\
Current stock positions at product x location grain with product
        SKU/description/WAC/category and location code/warehouse/type/virtual
        flag. on_hand and allocated are stored separately and available is
        on_hand minus allocated. reorder_point is the nullable product x
        warehouse planning row (left joined), so low-stock filters exclude
        rows without one. Valuation is on_hand x wac (R2R-43).
        Business-readable companions: category_code and category_name
        from the product category master, warehouse_code and warehouse_name
        from the location warehouse, and location_name from the location
        master.""",
    ),
    "reporting_stock_movements": (
        """\
SELECT sl.id AS stock_log_id,
    sl.created_at,
    sl.product_id,
    sl.location_id,
    sl.lot_id,
    sl.quantity_delta,
    sl.movement_type,
    sl.unit_cost,
    sl.stock_document_id,
    sl.stock_document_line_id,
    sd.document_number,
    sd.document_type,
    sd.status AS document_status,
    sd.source_type AS document_source_type,
    sd.source_id AS document_source_id,
    sl.source_type AS log_source_type,
    sl.source_id AS log_source_id,
    sd.warehouse_id,
    p.sku AS product_code,
    p.description AS product_name,
    l.code AS location_code,
    l.name AS location_name,
    wh.code AS warehouse_code,
    wh.name AS warehouse_name,
    il.lot_number,
    il.serial_number,
    il.expiry_date AS lot_expiry_date
   FROM (((((stock_log sl
     JOIN stock_document sd ON ((sd.id = sl.stock_document_id)))
     LEFT JOIN product p ON ((p.id = sl.product_id)))
     LEFT JOIN location l ON ((l.id = sl.location_id)))
     LEFT JOIN warehouse wh ON ((wh.id = sd.warehouse_id)))
     LEFT JOIN inventory_lot il ON ((il.id = sl.lot_id)))""",
        """\
Append-only stock movements joined to their stock document header
        (document type, number, source lineage and warehouse). Reversed
        documents stay visible with document_status REVERSED alongside their
        POSTED reversal document; consumers net by movement_type or filter
        document_status. Business-readable companions: product_code (SKU) and
        product_name (description), location_code and location_name,
        warehouse_code and warehouse_name from the stock document warehouse,
        and lot_number, serial_number and lot_expiry_date from the lot master
        (NULL when the movement carries no lot).""",
    ),
    "reporting_sales_order_lines": (
        """\
SELECT 'LINE'::text AS row_kind,
    so.id AS sales_order_id,
    (so.document_number)::text AS document_number,
    so.status,
        CASE so.status
            WHEN 10 THEN 'Planned'::text
            WHEN 20 THEN 'Entered'::text
            WHEN 30 THEN 'Acknowledged'::text
            WHEN 40 THEN 'Allocated'::text
            WHEN 50 THEN 'Packing'::text
            WHEN 60 THEN 'Shipped'::text
            WHEN 70 THEN 'Invoiced'::text
            WHEN 90 THEN 'Closed'::text
            WHEN 99 THEN 'Cancelled'::text
            ELSE (so.status)::text
        END AS status_label,
    so.order_date,
    so.required_date,
    so.due_date,
    (so.reference)::text AS reference,
    so.customer_id,
    (c.code)::text AS customer_code,
    (c.name)::text AS customer_name,
    so.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    (so.currency_code)::text AS currency_code,
    so.line_net_total,
    so.line_vat_total,
    so.charge_net_total,
    so.charge_vat_total,
    so.grand_total,
    so.acknowledged_at,
    sol.id AS line_id,
    sol.line_number,
    sol.product_id,
    (sol.product_sku)::text AS product_code,
    (sol.product_description)::text AS product_name,
    (sol.product_type_code)::text AS product_type_code,
    (sol.uom_code)::text AS uom_code,
    (sol.stock_uom_code)::text AS stock_uom_code,
    sol.quantity,
    sol.unit_price,
    sol.discount_percent,
    (sol.price_source)::text AS price_source,
    sol.is_price_override,
    sol.vat_code_id,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    sol.vat_rate_pct,
    sol.net_amount,
    sol.vat_amount,
    sol.gross_amount,
    (sol.fulfilment_status)::text AS fulfilment_status,
    sol.quantity_allocated,
    sol.quantity_fulfilled,
    sol.quantity_invoiced,
    sol.quantity_invoiced_stock_uom,
    sol.quantity_closed,
    sol.dimensions,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18,4) AS rate,
    NULL::numeric(18,4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::uuid AS posting_account_id,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name
   FROM ((((sales_order so
     JOIN sales_order_line sol ON ((sol.sales_order_id = so.id)))
     LEFT JOIN customer c ON ((c.id = so.customer_id)))
     LEFT JOIN warehouse wh ON ((wh.id = so.warehouse_id)))
     LEFT JOIN vat_code vc ON ((vc.id = sol.vat_code_id)))
UNION ALL
 SELECT 'CHARGE'::text AS row_kind,
    so.id AS sales_order_id,
    (so.document_number)::text AS document_number,
    so.status,
        CASE so.status
            WHEN 10 THEN 'Planned'::text
            WHEN 20 THEN 'Entered'::text
            WHEN 30 THEN 'Acknowledged'::text
            WHEN 40 THEN 'Allocated'::text
            WHEN 50 THEN 'Packing'::text
            WHEN 60 THEN 'Shipped'::text
            WHEN 70 THEN 'Invoiced'::text
            WHEN 90 THEN 'Closed'::text
            WHEN 99 THEN 'Cancelled'::text
            ELSE (so.status)::text
        END AS status_label,
    so.order_date,
    so.required_date,
    so.due_date,
    (so.reference)::text AS reference,
    so.customer_id,
    (c.code)::text AS customer_code,
    (c.name)::text AS customer_name,
    so.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    (so.currency_code)::text AS currency_code,
    so.line_net_total,
    so.line_vat_total,
    so.charge_net_total,
    so.charge_vat_total,
    so.grand_total,
    so.acknowledged_at,
    soc.id AS line_id,
    soc.line_number,
    NULL::uuid AS product_id,
    NULL::text AS product_code,
    NULL::text AS product_name,
    NULL::text AS product_type_code,
    NULL::text AS uom_code,
    NULL::text AS stock_uom_code,
    NULL::numeric(18,4) AS quantity,
    NULL::numeric(18,4) AS unit_price,
    NULL::numeric(18,4) AS discount_percent,
    NULL::text AS price_source,
    NULL::boolean AS is_price_override,
    soc.vat_code_id,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    soc.vat_rate_pct,
    COALESCE(soc.override_amount, soc.amount) AS net_amount,
    round(((COALESCE(soc.override_amount, soc.amount) * COALESCE(soc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2) AS vat_amount,
    (COALESCE(soc.override_amount, soc.amount) + round(((COALESCE(soc.override_amount, soc.amount) * COALESCE(soc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2)) AS gross_amount,
    NULL::text AS fulfilment_status,
    NULL::numeric(18,4) AS quantity_allocated,
    NULL::numeric(18,4) AS quantity_fulfilled,
    NULL::numeric(18,4) AS quantity_invoiced,
    NULL::numeric(18,4) AS quantity_invoiced_stock_uom,
    NULL::numeric(18,4) AS quantity_closed,
    NULL::jsonb AS dimensions,
    (COALESCE(soc.definition_name, soc.definition_code))::text AS charge_description,
    (soc.definition_code)::text AS definition_code,
    (soc.definition_name)::text AS definition_name,
    (soc.basis)::text AS basis,
    (soc.applies_per)::text AS applies_per,
    soc.rate,
    soc.basis_quantity,
    (soc.account_role)::text AS account_role,
    soc.resolved_account_id AS posting_account_id,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name
   FROM (((((sales_order so
     JOIN sales_order_charge soc ON ((soc.sales_order_id = so.id)))
     LEFT JOIN customer c ON ((c.id = so.customer_id)))
     LEFT JOIN warehouse wh ON ((wh.id = so.warehouse_id)))
     LEFT JOIN vat_code vc ON ((vc.id = soc.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = soc.resolved_account_id)))""",
        """\
Sales orders at line/charge grain as a LINE/CHARGE union (row_kind);
        the order header (including status integer and readable status_label,
        dates, reference, customer/warehouse codes and names, currency and
        header totals) is repeated on every row. All order statuses are kept,
        including 10 Planned and 99 Cancelled (consumers filter status when a
        specific lifecycle view is needed); orders with no lines or charges
        produce no rows. LINE rows carry the entry-time product snapshot
        (product_sku/product_description), UoM, quantity/price/discount,
        price_source/is_price_override, VAT snapshot, amounts, fulfilment
        status/counters and the dimensions JSONB snapshot. CHARGE rows are
        header charges with product/quantity columns NULL, charge_description
        (definition_name else definition_code), definition code/name,
        basis/applies_per/rate/basis_quantity, account_role, effective
        net_amount (override else calculated), VAT recomputed at the
        snapshotted rate and gross_amount; posting_account_* is the resolved
        charge account on CHARGE rows (NULL on LINE rows). Header totals must
        not be summed across rows without first taking one row per order.""",
    ),
    "reporting_purchase_order_lines": (
        """\
SELECT 'LINE'::text AS row_kind,
    po.id AS purchase_order_id,
    (po.document_number)::text AS document_number,
    po.status,
        CASE po.status
            WHEN 10 THEN 'Planned'::text
            WHEN 20 THEN 'Entered'::text
            WHEN 30 THEN 'Confirmed'::text
            WHEN 40 THEN 'Partially Received'::text
            WHEN 50 THEN 'Received'::text
            WHEN 90 THEN 'Closed'::text
            WHEN 99 THEN 'Cancelled'::text
            ELSE (po.status)::text
        END AS status_label,
    po.order_date,
    (po.reference)::text AS reference,
    po.supplier_id,
    (sup.code)::text AS supplier_code,
    (sup.name)::text AS supplier_name,
    po.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    po.planned_po_id,
    (ppo.document_number)::text AS planned_po_number,
    (po.currency_code)::text AS currency_code,
    po.line_net_total,
    po.line_vat_total,
    po.charge_net_total,
    po.charge_vat_total,
    po.grand_total,
    pol.id AS line_id,
    pol.line_number,
    pol.product_id,
    (pol.product_sku)::text AS product_code,
    (pol.product_description)::text AS product_name,
    (pol.product_type_code)::text AS product_type_code,
    (pol.uom_code)::text AS uom_code,
    pol.quantity,
    pol.unit_cost,
    pol.discount_percent,
    pol.expected_date,
    pol.vat_code_id,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    pol.vat_rate_pct,
    pol.net_amount,
    pol.vat_amount,
    pol.gross_amount,
    pol.quantity_received,
    pol.quantity_invoiced,
    pol.quantity_closed,
    pol.dimensions,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18,4) AS rate,
    NULL::numeric(18,4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::uuid AS posting_account_id,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name
   FROM (((((purchase_order po
     JOIN purchase_order_line pol ON ((pol.purchase_order_id = po.id)))
     LEFT JOIN supplier sup ON ((sup.id = po.supplier_id)))
     LEFT JOIN warehouse wh ON ((wh.id = po.warehouse_id)))
     LEFT JOIN planned_purchase_order ppo ON ((ppo.id = po.planned_po_id)))
     LEFT JOIN vat_code vc ON ((vc.id = pol.vat_code_id)))
UNION ALL
 SELECT 'CHARGE'::text AS row_kind,
    po.id AS purchase_order_id,
    (po.document_number)::text AS document_number,
    po.status,
        CASE po.status
            WHEN 10 THEN 'Planned'::text
            WHEN 20 THEN 'Entered'::text
            WHEN 30 THEN 'Confirmed'::text
            WHEN 40 THEN 'Partially Received'::text
            WHEN 50 THEN 'Received'::text
            WHEN 90 THEN 'Closed'::text
            WHEN 99 THEN 'Cancelled'::text
            ELSE (po.status)::text
        END AS status_label,
    po.order_date,
    (po.reference)::text AS reference,
    po.supplier_id,
    (sup.code)::text AS supplier_code,
    (sup.name)::text AS supplier_name,
    po.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    po.planned_po_id,
    (ppo.document_number)::text AS planned_po_number,
    (po.currency_code)::text AS currency_code,
    po.line_net_total,
    po.line_vat_total,
    po.charge_net_total,
    po.charge_vat_total,
    po.grand_total,
    poc.id AS line_id,
    poc.line_number,
    NULL::uuid AS product_id,
    NULL::text AS product_code,
    NULL::text AS product_name,
    NULL::text AS product_type_code,
    NULL::text AS uom_code,
    NULL::numeric(18,4) AS quantity,
    NULL::numeric(18,4) AS unit_cost,
    NULL::numeric(18,4) AS discount_percent,
    NULL::date AS expected_date,
    poc.vat_code_id,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    poc.vat_rate_pct,
    COALESCE(poc.override_amount, poc.amount) AS net_amount,
    round(((COALESCE(poc.override_amount, poc.amount) * COALESCE(poc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2) AS vat_amount,
    (COALESCE(poc.override_amount, poc.amount) + round(((COALESCE(poc.override_amount, poc.amount) * COALESCE(poc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2)) AS gross_amount,
    NULL::numeric(18,4) AS quantity_received,
    NULL::numeric(18,4) AS quantity_invoiced,
    NULL::numeric(18,4) AS quantity_closed,
    NULL::jsonb AS dimensions,
    (COALESCE(poc.definition_name, poc.definition_code))::text AS charge_description,
    (poc.definition_code)::text AS definition_code,
    (poc.definition_name)::text AS definition_name,
    (poc.basis)::text AS basis,
    (poc.applies_per)::text AS applies_per,
    poc.rate,
    poc.basis_quantity,
    (poc.account_role)::text AS account_role,
    poc.resolved_account_id AS posting_account_id,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name
   FROM ((((((purchase_order po
     JOIN purchase_order_charge poc ON ((poc.purchase_order_id = po.id)))
     LEFT JOIN supplier sup ON ((sup.id = po.supplier_id)))
     LEFT JOIN warehouse wh ON ((wh.id = po.warehouse_id)))
     LEFT JOIN planned_purchase_order ppo ON ((ppo.id = po.planned_po_id)))
     LEFT JOIN vat_code vc ON ((vc.id = poc.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = poc.resolved_account_id)))""",
        """\
Purchase orders at line/charge grain as a LINE/CHARGE union (row_kind),
        mirroring reporting_sales_order_lines. Header columns repeat on every
        row: purchase_order_id, document_number, status integer and readable
        status_label, order_date, reference, supplier and warehouse codes/names,
        planned_po_id plus planned_po_number when released from a planned PO,
        currency_code and header totals. All statuses are kept, including 10
        Planned and 99 Cancelled; orders with no lines or charges produce no
        rows. LINE rows carry the frozen product snapshot
        (product_sku/product_description), UoM, quantity/unit_cost/discount,
        expected_date, VAT snapshot, amounts, received/invoiced/closed counters
        and the dimensions JSONB snapshot. CHARGE rows hold header charges with
        product/quantity columns NULL, charge_description, definition
        code/name, basis/applies_per/rate/basis_quantity, account_role,
        effective net_amount (override else calculated), VAT recomputed at the
        snapshotted rate, gross_amount and posting_account_* resolved from
        resolved_account_id. Header totals must not be summed across rows
        without first taking one row per order.""",
    ),
    "reporting_goods_receipt_lines": (
        """\
SELECT 'LINE'::text AS row_kind,
    gr.id AS goods_receipt_id,
    (gr.document_number)::text AS document_number,
    gr.status,
        CASE gr.status
            WHEN 30 THEN 'Posted'::text
            WHEN 99 THEN 'Reversed'::text
            ELSE (gr.status)::text
        END AS status_label,
    gr.receipt_date,
    (gr.reference)::text AS reference,
    gr.purchase_order_id,
    (po.document_number)::text AS purchase_order_number,
    gr.supplier_id,
    (sup.code)::text AS supplier_code,
    (sup.name)::text AS supplier_name,
    gr.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    gr.stock_document_id,
    (sd.document_number)::text AS stock_document_number,
    gr.total_quantity,
    gr.receipt_net_total,
    ((gr.status = 99) OR (gr.reversed_at IS NOT NULL)) AS is_reversed,
    gr.reversed_at,
    grl.id AS line_id,
    grl.line_number,
    grl.purchase_order_line_id,
    grl.product_id,
    (grl.product_sku)::text AS product_code,
    (grl.product_description)::text AS product_name,
    (grl.product_type_code)::text AS product_type_code,
    (grl.uom_code)::text AS uom_code,
    grl.quantity,
    grl.unit_cost,
    grl.line_net_amount,
    grl.ordered_quantity,
    grl.quantity_received_before,
    grl.quantity_received_after,
    grl.is_stock_line,
    grl.location_id,
    (l.code)::text AS location_code,
    (l.name)::text AS location_name,
    grl.lot_id,
    (grl.lot_number)::text AS lot_number,
    (grl.serial_number)::text AS serial_number,
    grl.expiry_date,
    grl.stock_document_line_id,
    grl.line_net_amount AS net_amount,
    NULL::numeric AS vat_amount,
    NULL::numeric AS gross_amount,
    NULL::uuid AS vat_code_id,
    NULL::text AS vat_code,
    NULL::text AS vat_code_name,
    NULL::numeric AS vat_rate_pct,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18,4) AS rate,
    NULL::numeric(18,4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::uuid AS posting_account_id,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name
   FROM ((((((goods_receipt gr
     JOIN goods_receipt_line grl ON ((grl.goods_receipt_id = gr.id)))
     LEFT JOIN purchase_order po ON ((po.id = gr.purchase_order_id)))
     LEFT JOIN supplier sup ON ((sup.id = gr.supplier_id)))
     LEFT JOIN warehouse wh ON ((wh.id = gr.warehouse_id)))
     LEFT JOIN stock_document sd ON ((sd.id = gr.stock_document_id)))
     LEFT JOIN location l ON ((l.id = grl.location_id)))
UNION ALL
 SELECT 'CHARGE'::text AS row_kind,
    gr.id AS goods_receipt_id,
    (gr.document_number)::text AS document_number,
    gr.status,
        CASE gr.status
            WHEN 30 THEN 'Posted'::text
            WHEN 99 THEN 'Reversed'::text
            ELSE (gr.status)::text
        END AS status_label,
    gr.receipt_date,
    (gr.reference)::text AS reference,
    gr.purchase_order_id,
    (po.document_number)::text AS purchase_order_number,
    gr.supplier_id,
    (sup.code)::text AS supplier_code,
    (sup.name)::text AS supplier_name,
    gr.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    gr.stock_document_id,
    (sd.document_number)::text AS stock_document_number,
    gr.total_quantity,
    gr.receipt_net_total,
    ((gr.status = 99) OR (gr.reversed_at IS NOT NULL)) AS is_reversed,
    gr.reversed_at,
    grc.id AS line_id,
    grc.line_number,
    NULL::uuid AS purchase_order_line_id,
    NULL::uuid AS product_id,
    NULL::text AS product_code,
    NULL::text AS product_name,
    NULL::text AS product_type_code,
    NULL::text AS uom_code,
    NULL::numeric(18,4) AS quantity,
    NULL::numeric(18,4) AS unit_cost,
    NULL::numeric(18,4) AS line_net_amount,
    NULL::numeric(18,4) AS ordered_quantity,
    NULL::numeric(18,4) AS quantity_received_before,
    NULL::numeric(18,4) AS quantity_received_after,
    NULL::boolean AS is_stock_line,
    NULL::uuid AS location_id,
    NULL::text AS location_code,
    NULL::text AS location_name,
    NULL::uuid AS lot_id,
    NULL::text AS lot_number,
    NULL::text AS serial_number,
    NULL::date AS expiry_date,
    NULL::uuid AS stock_document_line_id,
    COALESCE(grc.override_amount, grc.amount) AS net_amount,
    round(((COALESCE(grc.override_amount, grc.amount) * COALESCE(grc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2) AS vat_amount,
    (COALESCE(grc.override_amount, grc.amount) + round(((COALESCE(grc.override_amount, grc.amount) * COALESCE(grc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2)) AS gross_amount,
    grc.vat_code_id,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    grc.vat_rate_pct,
    (COALESCE(grc.definition_name, grc.definition_code))::text AS charge_description,
    (grc.definition_code)::text AS definition_code,
    (grc.definition_name)::text AS definition_name,
    (grc.basis)::text AS basis,
    (grc.applies_per)::text AS applies_per,
    grc.rate,
    grc.basis_quantity,
    (grc.account_role)::text AS account_role,
    grc.resolved_account_id AS posting_account_id,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name
   FROM (((((((goods_receipt gr
     JOIN goods_receipt_charge grc ON ((grc.goods_receipt_id = gr.id)))
     LEFT JOIN purchase_order po ON ((po.id = gr.purchase_order_id)))
     LEFT JOIN supplier sup ON ((sup.id = gr.supplier_id)))
     LEFT JOIN warehouse wh ON ((wh.id = gr.warehouse_id)))
     LEFT JOIN stock_document sd ON ((sd.id = gr.stock_document_id)))
     LEFT JOIN vat_code vc ON ((vc.id = grc.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = grc.resolved_account_id)))""",
        """\
Goods receipts at line/charge grain as a LINE/CHARGE union (row_kind);
        the receipt header (goods_receipt_id, document_number, status 30 Posted
        or 99 Reversed plus readable status_label, receipt_date, reference,
        purchase_order_id/number, supplier and warehouse codes/names,
        stock_document_id/number, total_quantity, receipt_net_total, is_reversed
        and reversed_at) repeats on every row. Reversed receipts stay visible
        with status 99 and is_reversed rather than being dropped. LINE rows
        carry the PO-line link, frozen product snapshot, UoM, quantity,
        unit_cost, line_net_amount (mirrored as net_amount), ordered/received
        before/after quantities, is_stock_line, location code/name, lot/serial/
        expiry snapshots from the receipt line and stock_document_line_id.
        Receipt lines carry no VAT snapshot (VAT posts at purchase invoice), so
        vat_code/vat_rate_pct/vat_amount and gross_amount are NULL on LINE rows.
        CHARGE rows are receipt-level charges stored at receipt (never posted at
        receipt): product/quantity/location/lot columns are NULL, net_amount is
        the effective charge amount (override else calculated), VAT is
        recomputed at the snapshotted rate, gross_amount adds it, and
        posting_account_* is the resolved charge account. Header totals must not
        be summed across rows without first taking one row per receipt.""",
    ),
    "reporting_shipment_lines": (
        """\
SELECT 'LINE'::text AS row_kind,
    sh.id AS shipment_id,
    (sh.document_number)::text AS document_number,
    (sh.status)::text AS status,
        CASE sh.status
            WHEN 'PACKED'::text THEN 'Packed'::text
            WHEN 'DISPATCHED'::text THEN 'Dispatched'::text
            ELSE (sh.status)::text
        END AS status_label,
    sh.dispatch_date,
    sh.dispatched_at,
    (sh.carrier)::text AS carrier,
    (sh.tracking_number)::text AS tracking_number,
    sh.sales_order_id,
    (so.document_number)::text AS sales_order_number,
    sh.customer_id,
    (c.code)::text AS customer_code,
    (c.name)::text AS customer_name,
    sh.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    sh.stock_document_id,
    (sd.document_number)::text AS stock_document_number,
    sh.journal_entry_id,
    (je.journal_number)::text AS journal_number,
    sl.id AS line_id,
    sl.line_number,
    sl.sales_order_line_id,
    sl.sales_order_allocation_id,
    sl.product_id,
    (sl.product_sku)::text AS product_code,
    (p.description)::text AS product_name,
    (sl.product_type_code)::text AS product_type_code,
    sl.quantity_allocated,
    sl.quantity_picked,
    sl.quantity_shipped,
    (sl.short_pick_reason)::text AS short_pick_reason,
    (sl.scanned_barcode)::text AS scanned_barcode,
    sl.cogs_unit_cost,
    sl.stock_document_line_id,
    NULL::numeric AS net_amount,
    NULL::numeric AS vat_amount,
    NULL::numeric AS gross_amount,
    NULL::uuid AS vat_code_id,
    NULL::text AS vat_code,
    NULL::text AS vat_code_name,
    NULL::numeric AS vat_rate_pct,
    NULL::text AS charge_description,
    NULL::text AS definition_code,
    NULL::text AS definition_name,
    NULL::text AS basis,
    NULL::text AS applies_per,
    NULL::numeric(18,4) AS rate,
    NULL::numeric(18,4) AS basis_quantity,
    NULL::text AS account_role,
    NULL::uuid AS posting_account_id,
    NULL::text AS posting_account_code,
    NULL::text AS posting_account_name
   FROM (((((((shipment sh
     JOIN shipment_line sl ON ((sl.shipment_id = sh.id)))
     LEFT JOIN sales_order so ON ((so.id = sh.sales_order_id)))
     LEFT JOIN customer c ON ((c.id = sh.customer_id)))
     LEFT JOIN warehouse wh ON ((wh.id = sh.warehouse_id)))
     LEFT JOIN stock_document sd ON ((sd.id = sh.stock_document_id)))
     LEFT JOIN journal_entry je ON ((je.id = sh.journal_entry_id)))
     LEFT JOIN product p ON ((p.id = sl.product_id)))
UNION ALL
 SELECT 'CHARGE'::text AS row_kind,
    sh.id AS shipment_id,
    (sh.document_number)::text AS document_number,
    (sh.status)::text AS status,
        CASE sh.status
            WHEN 'PACKED'::text THEN 'Packed'::text
            WHEN 'DISPATCHED'::text THEN 'Dispatched'::text
            ELSE (sh.status)::text
        END AS status_label,
    sh.dispatch_date,
    sh.dispatched_at,
    (sh.carrier)::text AS carrier,
    (sh.tracking_number)::text AS tracking_number,
    sh.sales_order_id,
    (so.document_number)::text AS sales_order_number,
    sh.customer_id,
    (c.code)::text AS customer_code,
    (c.name)::text AS customer_name,
    sh.warehouse_id,
    (wh.code)::text AS warehouse_code,
    (wh.name)::text AS warehouse_name,
    sh.stock_document_id,
    (sd.document_number)::text AS stock_document_number,
    sh.journal_entry_id,
    (je.journal_number)::text AS journal_number,
    shc.id AS line_id,
    shc.line_number,
    NULL::uuid AS sales_order_line_id,
    NULL::uuid AS sales_order_allocation_id,
    NULL::uuid AS product_id,
    NULL::text AS product_code,
    NULL::text AS product_name,
    NULL::text AS product_type_code,
    NULL::numeric(18,4) AS quantity_allocated,
    NULL::numeric(18,4) AS quantity_picked,
    NULL::numeric(18,4) AS quantity_shipped,
    NULL::text AS short_pick_reason,
    NULL::text AS scanned_barcode,
    NULL::numeric(18,4) AS cogs_unit_cost,
    NULL::uuid AS stock_document_line_id,
    COALESCE(shc.override_amount, shc.amount) AS net_amount,
    round(((COALESCE(shc.override_amount, shc.amount) * COALESCE(shc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2) AS vat_amount,
    (COALESCE(shc.override_amount, shc.amount) + round(((COALESCE(shc.override_amount, shc.amount) * COALESCE(shc.vat_rate_pct, (0)::numeric)) / (100)::numeric), 2)) AS gross_amount,
    shc.vat_code_id,
    (vc.code)::text AS vat_code,
    (vc.name)::text AS vat_code_name,
    shc.vat_rate_pct,
    (COALESCE(shc.definition_name, shc.definition_code))::text AS charge_description,
    (shc.definition_code)::text AS definition_code,
    (shc.definition_name)::text AS definition_name,
    (shc.basis)::text AS basis,
    (shc.applies_per)::text AS applies_per,
    shc.rate,
    shc.basis_quantity,
    (shc.account_role)::text AS account_role,
    shc.resolved_account_id AS posting_account_id,
    (pa.code)::text AS posting_account_code,
    (pa.name)::text AS posting_account_name
   FROM ((((((((shipment sh
     JOIN shipment_charge shc ON ((shc.shipment_id = sh.id)))
     LEFT JOIN sales_order so ON ((so.id = sh.sales_order_id)))
     LEFT JOIN customer c ON ((c.id = sh.customer_id)))
     LEFT JOIN warehouse wh ON ((wh.id = sh.warehouse_id)))
     LEFT JOIN stock_document sd ON ((sd.id = sh.stock_document_id)))
     LEFT JOIN journal_entry je ON ((je.id = sh.journal_entry_id)))
     LEFT JOIN vat_code vc ON ((vc.id = shc.vat_code_id)))
     LEFT JOIN account pa ON ((pa.id = shc.resolved_account_id)))""",
        """\
Shipments at line/charge grain as a LINE/CHARGE union (row_kind); the
        shipment header (shipment_id, document_number, status PACKED/DISPATCHED
        with readable status_label Packed/Dispatched, dispatch_date,
        dispatched_at, carrier, tracking_number, sales_order_id/number,
        customer_id/code/name, warehouse_id/code/name, stock_document_id/number
        and COGS journal_entry_id/journal_number) repeats on every row. Packed
        shipments stay visible before dispatch (dispatch_date/dispatched_at/
        stock_document/journal columns NULL until dispatch); dispatched
        shipments carry the dispatch timestamp, Stock OUT document and COGS
        journal. LINE rows carry the SO line/allocation links, product_code
        from the shipment line product_sku snapshot and product_name joined from
        the product master (shipment lines snapshot no description), product
        type, allocated/picked/shipped quantities, short_pick_reason,
        scanned_barcode, cogs_unit_cost and stock_document_line_id. Shipment
        lines carry no monetary snapshot, so net/vat/gross and VAT columns are
        NULL on LINE rows. CHARGE rows are shipment-level charges recalculated
        at dispatch and stored unposted (no GL): product/quantity columns NULL,
        effective net_amount (override else calculated), VAT recomputed at the
        snapshotted rate, gross_amount and posting_account_* resolved from the
        charge resolved account. Header values must not be summed across rows
        without first taking one row per shipment.""",
    ),
    "reporting_customers": (
        """\
SELECT r.id AS customer_id,
    (r.code)::text AS customer_code,
    (r.name)::text AS customer_name,
    r.customer_group_id,
    (customer_group_ref.code)::text AS customer_group_code,
    (customer_group_ref.name)::text AS customer_group_name,
    r.payment_term_id,
    (payment_term_ref.code)::text AS payment_term_code,
    (payment_term_ref.name)::text AS payment_term_name,
    r.credit_limit,
    r.credit_hold,
    r.credit_warn_only,
    (r.currency)::text AS currency,
    (r.vat_registration_number)::text AS vat_registration_number,
    (r.tax_status)::text AS tax_status,
    r.vat_code_id,
    (vat_code_ref.code)::text AS vat_code,
    (vat_code_ref.name)::text AS vat_code_name,
    (r.city)::text AS city,
    (r.county)::text AS county,
    (r.postcode)::text AS postcode,
    (r.country_code)::text AS country_code,
    r.is_active,
    r.version,
    r.created_at,
    r.updated_at
   FROM (((customer r
     LEFT JOIN customer_group customer_group_ref ON ((customer_group_ref.id = r.customer_group_id)))
     LEFT JOIN payment_term payment_term_ref ON ((payment_term_ref.id = r.payment_term_id)))
     LEFT JOIN vat_code vat_code_ref ON ((vat_code_ref.id = r.vat_code_id)))""",
        """\
One row per customer, active or not. Open fields only (INS-07). Generated from the field catalogue; do not edit by hand.""",
    ),
    "reporting_suppliers": (
        """\
SELECT r.id AS supplier_id,
    (r.code)::text AS supplier_code,
    (r.name)::text AS supplier_name,
    r.payment_term_id,
    (payment_term_ref.code)::text AS payment_term_code,
    (payment_term_ref.name)::text AS payment_term_name,
    r.lead_time_days,
    (r.currency)::text AS currency,
    (r.vat_registration_number)::text AS vat_registration_number,
    (r.tax_status)::text AS tax_status,
    r.vat_code_id,
    (vat_code_ref.code)::text AS vat_code,
    (vat_code_ref.name)::text AS vat_code_name,
    (r.city)::text AS city,
    (r.county)::text AS county,
    (r.postcode)::text AS postcode,
    (r.country_code)::text AS country_code,
    r.is_active,
    r.version,
    r.created_at,
    r.updated_at,
    (r.incoterm_code)::text AS incoterm_code,
    (r.incoterm_version)::text AS incoterm_version,
    (r.incoterm_location)::text AS incoterm_location
   FROM ((supplier r
     LEFT JOIN payment_term payment_term_ref ON ((payment_term_ref.id = r.payment_term_id)))
     LEFT JOIN vat_code vat_code_ref ON ((vat_code_ref.id = r.vat_code_id)))""",
        """\
One row per supplier, active or not. Open fields only (INS-07). Generated from the field catalogue; do not edit by hand.""",
    ),
    "reporting_products": (
        """\
SELECT r.id AS product_id,
    (r.sku)::text AS product_code,
    (r.description)::text AS product_name,
    (category_ref.code)::text AS category_code,
    (category_ref.name)::text AS category_name,
    (type_ref.code)::text AS type_code,
    (type_ref.name)::text AS type_name,
    r.uom_id,
    (uom_ref.code)::text AS uom_code,
    (uom_ref.description)::text AS uom_name,
    r.sales_uom_id,
    (sales_uom_ref.code)::text AS sales_uom_code,
    (sales_uom_ref.description)::text AS sales_uom_name,
    r.sales_uom_conversion,
    r.retail_price,
    r.wac,
    r.vat_code_id,
    (vat_code_ref.code)::text AS vat_code,
    (vat_code_ref.name)::text AS vat_code_name,
    r.lead_time_days,
    r.net_weight_kg,
    r.gross_weight_kg,
    r.unit_volume_m3,
    r.lot_tracked,
    (r.lot_policy)::text AS lot_policy,
    r.serial_tracked,
    r.expiry_tracked,
    r.is_active,
    r.version,
    r.created_at,
    r.updated_at
   FROM (((((product r
     LEFT JOIN product_category category_ref ON (((category_ref.code)::text = (r.category_code)::text)))
     LEFT JOIN product_type type_ref ON (((type_ref.code)::text = (r.type_code)::text)))
     LEFT JOIN uom uom_ref ON ((uom_ref.id = r.uom_id)))
     LEFT JOIN uom sales_uom_ref ON ((sales_uom_ref.id = r.sales_uom_id)))
     LEFT JOIN vat_code vat_code_ref ON ((vat_code_ref.id = r.vat_code_id)))""",
        """\
One row per product, active or not. Open fields only (INS-07). Generated from the field catalogue; do not edit by hand.""",
    ),
}


def _create(name: str, select: str, comment: str) -> None:
    op.execute(f"CREATE VIEW {name} AS\n{select}")
    escaped = comment.replace("'", "''")
    op.execute(f"COMMENT ON VIEW {name} IS '{escaped}'")


def upgrade() -> None:
    for name in reversed(_VIEW_NAMES):
        op.execute(f"DROP VIEW IF EXISTS {name}")
    for name in _VIEW_NAMES:
        select, comment = _NEW_VIEWS[name]
        _create(name, select, comment)
    op.execute(_GRANTS)


def downgrade() -> None:
    for name in reversed(_VIEW_NAMES):
        op.execute(f"DROP VIEW IF EXISTS {name}")
    for name in _VIEW_NAMES:
        select, comment = _OLD_VIEWS[name]
        _create(name, select, comment)
    op.execute(_GRANTS)
