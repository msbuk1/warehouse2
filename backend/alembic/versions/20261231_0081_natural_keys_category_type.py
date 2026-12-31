"""Natural keys for product category and type (ADR-0056, issue 179 slice 179b).

``product_category.code`` and ``product_type.code`` become the primary keys
and the surrogate UUID ``id`` columns go, so every product query carries
readable codes instead of UUIDs. The referencing columns move with them:
``product.category_code``/``type_code``, ``discount.category_code``/
``product_type_code`` and ``account_determination_rule.product_category_code``
replace their UUID columns (restoring the five foreign keys and their indexes),
the determination rule's coalesce unique-scope index uses the empty string as
the product-category sentinel, and ``dimension_default.owner_id`` becomes text
for every owner type: product-category defaults store the category code, all
other owner types keep their UUID identifier as text (product owner's decision,
2026-12-30). The two reporting views that exposed ``category_id``/``type_id``
are dropped at the start and recreated at the end without the raw UUID
columns, then the reporting-role grants are reapplied.

Rollback limit (ADR-0056): this migration is treated as one-way. The
downgrade is best-effort so ``alembic downgrade base`` keeps working on real
data: it regenerates lookup UUIDs and remaps references by code, so the
resulting ``id`` values are NOT the originals — audit ``entity_id`` history is
left exactly as written and never remapped. ``dimension_default.owner_id``
rows that hold neither a known category code nor a UUID text cannot be mapped
back and are removed (the accepted lossy path). Back up the database first
and regenerate the sandbox template after upgrading.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "20261231_0081"
down_revision: str | None = "20261230_0080"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NULL_UUID = "'00000000-0000-0000-0000-000000000000'::uuid"
_UUID_TEXT_PATTERN = (
    "'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'"
)

# The scope CHECK as the database names it: migration 20261209_0026 passed a
# pre-prefixed name through the naming convention, doubling the prefix.
_DISCOUNT_SCOPE_CHECK = "ck_discount_ck_discount_scope_target_consistent"
_OLD_DISCOUNT_SCOPE_SQL = (
    "((scope_type)::text = 'PRODUCT'::text AND product_id IS NOT NULL "
    "AND product_type_id IS NULL AND category_id IS NULL) OR "
    "((scope_type)::text = 'TYPE'::text AND product_type_id IS NOT NULL "
    "AND product_id IS NULL AND category_id IS NULL) OR "
    "((scope_type)::text = 'CATEGORY'::text AND category_id IS NOT NULL "
    "AND product_id IS NULL AND product_type_id IS NULL)"
)
_NEW_DISCOUNT_SCOPE_SQL = (
    "((scope_type)::text = 'PRODUCT'::text AND product_id IS NOT NULL "
    "AND product_type_code IS NULL AND category_code IS NULL) OR "
    "((scope_type)::text = 'TYPE'::text AND product_type_code IS NOT NULL "
    "AND product_id IS NULL AND category_code IS NULL) OR "
    "((scope_type)::text = 'CATEGORY'::text AND category_code IS NOT NULL "
    "AND product_id IS NULL AND product_type_code IS NULL)"
)

_OLD_SCOPE_INDEX_COLUMNS = f"""\
    transaction_type,
    role,
    COALESCE(warehouse_id, {_NULL_UUID}),
    COALESCE(product_category_id, {_NULL_UUID}),
    COALESCE(product_id, {_NULL_UUID}),
    COALESCE(supplier_id, {_NULL_UUID}),
    COALESCE(customer_id, {_NULL_UUID}),
    COALESCE(customer_group_id, {_NULL_UUID}),
    COALESCE(country, ''::character varying),
    COALESCE(charge_definition_id, {_NULL_UUID})"""
_NEW_SCOPE_INDEX_COLUMNS = f"""\
    transaction_type,
    role,
    COALESCE(warehouse_id, {_NULL_UUID}),
    COALESCE(product_category_code, ''::character varying),
    COALESCE(product_id, {_NULL_UUID}),
    COALESCE(supplier_id, {_NULL_UUID}),
    COALESCE(customer_id, {_NULL_UUID}),
    COALESCE(customer_group_id, {_NULL_UUID}),
    COALESCE(country, ''::character varying),
    COALESCE(charge_definition_id, {_NULL_UUID})"""

# reporting_products as generated from the field catalogue
# (``python -m app.domains.reporting.view_builder``), byte-identical to
# migration 20261227_0061 except that the raw ``category_id``/``type_id``
# columns are gone and the category/type joins are on ``code``.
_REPORTING_PRODUCTS_SELECT = """\
SELECT
    r.id AS product_id,
    r.sku::text AS product_code,
    r.description::text AS product_name,
    category_ref.code::text AS category_code,
    category_ref.name::text AS category_name,
    type_ref.code::text AS type_code,
    type_ref.name::text AS type_name,
    r.uom_id AS uom_id,
    uom_ref.code::text AS uom_code,
    uom_ref.description::text AS uom_name,
    r.sales_uom_id AS sales_uom_id,
    sales_uom_ref.code::text AS sales_uom_code,
    sales_uom_ref.description::text AS sales_uom_name,
    r.sales_uom_conversion AS sales_uom_conversion,
    r.retail_price AS retail_price,
    r.wac AS wac,
    r.vat_code_id AS vat_code_id,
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

# reporting_products before this migration: migration 20261227_0061 verbatim.
_REPORTING_PRODUCTS_SELECT_0061 = """\
SELECT
    r.id AS product_id,
    r.sku::text AS product_code,
    r.description::text AS product_name,
    r.category_id AS category_id,
    category_ref.code::text AS category_code,
    category_ref.name::text AS category_name,
    r.type_id AS type_id,
    type_ref.code::text AS type_code,
    type_ref.name::text AS type_name,
    r.uom_id AS uom_id,
    uom_ref.code::text AS uom_code,
    uom_ref.description::text AS uom_name,
    r.sales_uom_id AS sales_uom_id,
    sales_uom_ref.code::text AS sales_uom_code,
    sales_uom_ref.description::text AS sales_uom_name,
    r.sales_uom_conversion AS sales_uom_conversion,
    r.retail_price AS retail_price,
    r.wac AS wac,
    r.vat_code_id AS vat_code_id,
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
LEFT JOIN product_category category_ref ON category_ref.id = r.category_id
LEFT JOIN product_type type_ref ON type_ref.id = r.type_id
LEFT JOIN uom uom_ref ON uom_ref.id = r.uom_id
LEFT JOIN uom sales_uom_ref ON sales_uom_ref.id = r.sales_uom_id
LEFT JOIN vat_code vat_code_ref ON vat_code_ref.id = r.vat_code_id"""

_REPORTING_PRODUCTS_COMMENT = """\
COMMENT ON VIEW reporting_products IS
'One row per product, active or not. Open fields only (INS-07). Generated from '
'the field catalogue; do not edit by hand.'"""

# reporting_stock_balances as it stands after migration 20261229_0076
# (verbatim), and this migration's version without the raw ``p.category_id``
# column and with the category join on ``code``.
_STOCK_VIEW_COLUMNS_0076 = """\
    ib.id AS balance_id,
    ib.product_id,
    p.sku AS product_code,
    p.description AS product_name,
    p.wac,
    p.category_id,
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
    l.name AS location_name"""
_STOCK_VIEW_COLUMNS = """\
    ib.id AS balance_id,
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
    l.name AS location_name"""
_STOCK_VIEW_COMMENT = (
    "Current stock positions at product x location grain with product\n"
    "        SKU/description/WAC/category and location code/warehouse/type/virtual\n"
    "        flag. on_hand and allocated are stored separately and available is\n"
    "        on_hand minus allocated. reorder_point is the nullable product x\n"
    "        warehouse planning row (left joined), so low-stock filters exclude\n"
    "        rows without one. Valuation is on_hand x wac (R2R-43).\n"
    "        Business-readable companions: category_code and category_name\n"
    "        from the product category master, warehouse_code and warehouse_name\n"
    "        from the location warehouse, and location_name from the location\n"
    "        master."
)

_GRANTS = """\
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'warehouse2_reporting') THEN
        EXECUTE 'GRANT SELECT ON reporting_products, reporting_stock_balances'
            || ' TO warehouse2_reporting';
    END IF;
END
$$"""


def upgrade() -> None:
    # 1. The generated views read the dropped columns; recreate them at the end.
    op.execute("DROP VIEW IF EXISTS reporting_products")
    op.execute("DROP VIEW IF EXISTS reporting_stock_balances")

    # 2. The new code columns sit beside the old UUID columns until backfilled.
    op.execute("ALTER TABLE product ADD COLUMN category_code VARCHAR(10)")
    op.execute("ALTER TABLE product ADD COLUMN type_code VARCHAR(20)")
    op.execute("ALTER TABLE discount ADD COLUMN category_code VARCHAR(10)")
    op.execute("ALTER TABLE discount ADD COLUMN product_type_code VARCHAR(20)")
    op.execute(
        "ALTER TABLE account_determination_rule ADD COLUMN product_category_code VARCHAR(10)"
    )

    # 3. Backfill from the lookup tables through the old UUID columns.
    op.execute(
        "UPDATE product SET category_code = pc.code"
        " FROM product_category pc WHERE pc.id = product.category_id"
    )
    op.execute(
        "UPDATE product SET type_code = pt.code FROM product_type pt WHERE pt.id = product.type_id"
    )
    op.execute(
        "UPDATE discount SET category_code = pc.code"
        " FROM product_category pc"
        " WHERE discount.category_id IS NOT NULL AND pc.id = discount.category_id"
    )
    op.execute(
        "UPDATE discount SET product_type_code = pt.code"
        " FROM product_type pt"
        " WHERE discount.product_type_id IS NOT NULL AND pt.id = discount.product_type_id"
    )
    op.execute(
        "UPDATE account_determination_rule adr SET product_category_code = pc.code"
        " FROM product_category pc"
        " WHERE adr.product_category_id IS NOT NULL AND pc.id = adr.product_category_id"
    )

    # 4. The product references were required and now hold codes.
    op.execute("ALTER TABLE product ALTER COLUMN category_code SET NOT NULL")
    op.execute("ALTER TABLE product ALTER COLUMN type_code SET NOT NULL")

    # 5. One text owner_id for every owner type (ADR-0056, product owner
    # 2026-12-30): category defaults hold the category code, everything else
    # its UUID identifier as text. Must precede dropping product_category.id;
    # uq_dimension_default_owner_dimension and ix_dimension_default_owner
    # rebuild with the type change.
    op.execute(
        "ALTER TABLE dimension_default ALTER COLUMN owner_id TYPE text USING (owner_id::text)"
    )
    op.execute(
        "UPDATE dimension_default dd SET owner_id = pc.code"
        " FROM product_category pc"
        " WHERE dd.owner_type = 'product_category' AND pc.id::text = dd.owner_id"
    )

    # 6. Swap the five foreign keys to the code columns. The old ones must go
    # before the lookup primary keys move off id, and the new ones bind to the
    # code primary keys, so they are created after step 7.
    op.execute("ALTER TABLE product DROP CONSTRAINT fk_product_category_id_product_category")
    op.execute("ALTER TABLE product DROP CONSTRAINT fk_product_type_id_product_type")
    op.execute("ALTER TABLE discount DROP CONSTRAINT fk_discount_category_id_product_category")
    op.execute("ALTER TABLE discount DROP CONSTRAINT fk_discount_product_type_id_product_type")
    op.execute(
        "ALTER TABLE account_determination_rule"
        " DROP CONSTRAINT fk_adr_product_category_id_product_category"
    )

    # 7. code becomes the primary key; the id column and the now-redundant
    # unique constraints go. The uq_..._code drop must precede the new foreign
    # keys so they bind to the primary key, not the redundant unique index.
    op.execute("ALTER TABLE product_category DROP CONSTRAINT uq_product_category_code")
    op.execute("ALTER TABLE product_category DROP CONSTRAINT pk_product_category")
    op.execute("ALTER TABLE product_category DROP COLUMN id")
    op.execute("ALTER TABLE product_category ADD CONSTRAINT pk_product_category PRIMARY KEY (code)")
    op.execute("ALTER TABLE product_type DROP CONSTRAINT uq_product_type_code")
    op.execute("ALTER TABLE product_type DROP CONSTRAINT pk_product_type")
    op.execute("ALTER TABLE product_type DROP COLUMN id")
    op.execute("ALTER TABLE product_type ADD CONSTRAINT pk_product_type PRIMARY KEY (code)")

    # 8. The new foreign keys reference the code primary keys.
    op.execute(
        "ALTER TABLE product ADD CONSTRAINT fk_product_category_code_product_category"
        " FOREIGN KEY (category_code) REFERENCES product_category (code) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE product ADD CONSTRAINT fk_product_type_code_product_type"
        " FOREIGN KEY (type_code) REFERENCES product_type (code) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE discount ADD CONSTRAINT fk_discount_category_code_product_category"
        " FOREIGN KEY (category_code) REFERENCES product_category (code) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE discount ADD CONSTRAINT fk_discount_product_type_code_product_type"
        " FOREIGN KEY (product_type_code) REFERENCES product_type (code) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE account_determination_rule"
        " ADD CONSTRAINT fk_adr_product_category_code_product_category"
        " FOREIGN KEY (product_category_code) REFERENCES product_category (code)"
        " ON DELETE RESTRICT"
    )

    # 9. Swap the foreign-key indexes to the code columns.
    op.execute("DROP INDEX ix_product_category_id")
    op.execute("DROP INDEX ix_product_type_id")
    op.execute("DROP INDEX ix_discount_category_id")
    op.execute("DROP INDEX ix_discount_product_type_id")
    op.execute("DROP INDEX ix_account_determination_rule_product_category_id")
    op.execute("CREATE INDEX ix_product_category_code ON product (category_code)")
    op.execute("CREATE INDEX ix_product_type_code ON product (type_code)")
    op.execute("CREATE INDEX ix_discount_category_code ON discount (category_code)")
    op.execute("CREATE INDEX ix_discount_product_type_code ON discount (product_type_code)")
    op.execute(
        "CREATE INDEX ix_account_determination_rule_product_category_code"
        " ON account_determination_rule (product_category_code)"
    )

    # 10. The discount scope CHECK moves to the code columns (same name), and
    # the determination scope index uses the empty string as the missing
    # product-category sentinel instead of the null UUID.
    op.execute(f"ALTER TABLE discount DROP CONSTRAINT {_DISCOUNT_SCOPE_CHECK}")
    op.execute(
        f"ALTER TABLE discount ADD CONSTRAINT {_DISCOUNT_SCOPE_CHECK}"
        f" CHECK ({_NEW_DISCOUNT_SCOPE_SQL})"
    )
    op.execute("DROP INDEX uq_account_determination_rule_scope")
    op.execute(
        "CREATE UNIQUE INDEX uq_account_determination_rule_scope"
        " ON account_determination_rule"
        f" ({_NEW_SCOPE_INDEX_COLUMNS}) WHERE is_active"
    )

    # 11. Drop the old UUID columns.
    op.execute("ALTER TABLE product DROP COLUMN category_id")
    op.execute("ALTER TABLE product DROP COLUMN type_id")
    op.execute("ALTER TABLE discount DROP COLUMN category_id")
    op.execute("ALTER TABLE discount DROP COLUMN product_type_id")
    op.execute("ALTER TABLE account_determination_rule DROP COLUMN product_category_id")

    # 12. Recreate the views without the raw UUID columns.
    op.execute(f"CREATE VIEW reporting_products AS\n{_REPORTING_PRODUCTS_SELECT}")
    op.execute(_REPORTING_PRODUCTS_COMMENT)
    op.execute(
        f"""
        CREATE VIEW reporting_stock_balances AS
        SELECT
{_STOCK_VIEW_COLUMNS},
            (ib.on_hand - ib.allocated) AS available,
            pw.reorder_point
        FROM inventory_balance ib
        JOIN product p ON p.id = ib.product_id
        JOIN location l ON l.id = ib.location_id
        LEFT JOIN product_category pc ON pc.code = p.category_code
        LEFT JOIN warehouse wh ON wh.id = l.warehouse_id
        LEFT JOIN product_warehouse pw
            ON pw.product_id = ib.product_id AND pw.warehouse_id = l.warehouse_id
        """
    )
    op.execute(f"COMMENT ON VIEW reporting_stock_balances IS '{_STOCK_VIEW_COMMENT}'")

    # 13. A recreated view loses its grants (docs/reporting-role.sql).
    op.execute(_GRANTS)


def downgrade() -> None:
    # Best-effort rollback (ADR-0056): lookup UUIDs are regenerated and
    # references remapped by code, so the old id values cannot come back.
    op.execute("DROP VIEW IF EXISTS reporting_products")
    op.execute("DROP VIEW IF EXISTS reporting_stock_balances")

    # The code-column foreign keys must go before the code primary keys can.
    op.execute(
        "ALTER TABLE account_determination_rule"
        " DROP CONSTRAINT fk_adr_product_category_code_product_category"
    )
    op.execute("ALTER TABLE discount DROP CONSTRAINT fk_discount_product_type_code_product_type")
    op.execute("ALTER TABLE discount DROP CONSTRAINT fk_discount_category_code_product_category")
    op.execute("ALTER TABLE product DROP CONSTRAINT fk_product_type_code_product_type")
    op.execute("ALTER TABLE product DROP CONSTRAINT fk_product_category_code_product_category")

    # Regenerate the lookup UUIDs and put the primary keys back on id.
    op.execute("ALTER TABLE product_category ADD COLUMN id uuid")
    op.execute("UPDATE product_category SET id = gen_random_uuid()")
    op.execute("ALTER TABLE product_category ALTER COLUMN id SET NOT NULL")
    op.execute("ALTER TABLE product_category DROP CONSTRAINT pk_product_category")
    op.execute("ALTER TABLE product_category ADD CONSTRAINT pk_product_category PRIMARY KEY (id)")
    op.execute("ALTER TABLE product_category ADD CONSTRAINT uq_product_category_code UNIQUE (code)")
    op.execute("ALTER TABLE product_type ADD COLUMN id uuid")
    op.execute("UPDATE product_type SET id = gen_random_uuid()")
    op.execute("ALTER TABLE product_type ALTER COLUMN id SET NOT NULL")
    op.execute("ALTER TABLE product_type DROP CONSTRAINT pk_product_type")
    op.execute("ALTER TABLE product_type ADD CONSTRAINT pk_product_type PRIMARY KEY (id)")
    op.execute("ALTER TABLE product_type ADD CONSTRAINT uq_product_type_code UNIQUE (code)")

    # Remap the referencing rows back to the regenerated UUIDs.
    op.execute("ALTER TABLE product ADD COLUMN category_id uuid")
    op.execute("ALTER TABLE product ADD COLUMN type_id uuid")
    op.execute(
        "UPDATE product SET category_id = pc.id"
        " FROM product_category pc WHERE pc.code = product.category_code"
    )
    op.execute(
        "UPDATE product SET type_id = pt.id FROM product_type pt WHERE pt.code = product.type_code"
    )
    op.execute("ALTER TABLE product ALTER COLUMN category_id SET NOT NULL")
    op.execute("ALTER TABLE product ALTER COLUMN type_id SET NOT NULL")
    op.execute("ALTER TABLE discount ADD COLUMN category_id uuid")
    op.execute("ALTER TABLE discount ADD COLUMN product_type_id uuid")
    op.execute(
        "UPDATE discount SET category_id = pc.id"
        " FROM product_category pc WHERE pc.code = discount.category_code"
    )
    op.execute(
        "UPDATE discount SET product_type_id = pt.id"
        " FROM product_type pt WHERE pt.code = discount.product_type_code"
    )
    op.execute("ALTER TABLE account_determination_rule ADD COLUMN product_category_id uuid")
    op.execute(
        "UPDATE account_determination_rule adr SET product_category_id = pc.id"
        " FROM product_category pc WHERE pc.code = adr.product_category_code"
    )

    # dimension_default.owner_id back to uuid: category rows map code to the
    # regenerated id, other rows cast when the text is a UUID. Rows that hold
    # neither are the accepted lossy path of ADR 0056 and are removed.
    op.execute("ALTER TABLE dimension_default ADD COLUMN owner_id_mapped uuid")
    op.execute(
        "UPDATE dimension_default dd SET owner_id_mapped = pc.id"
        " FROM product_category pc"
        " WHERE dd.owner_type = 'product_category' AND pc.code = dd.owner_id"
    )
    op.execute(
        "UPDATE dimension_default SET owner_id_mapped = owner_id::uuid"
        f" WHERE owner_id_mapped IS NULL AND owner_id ~ {_UUID_TEXT_PATTERN}"
    )
    op.execute("DELETE FROM dimension_default WHERE owner_id_mapped IS NULL")
    op.execute(
        "ALTER TABLE dimension_default ALTER COLUMN owner_id TYPE uuid USING owner_id_mapped"
    )
    op.execute("ALTER TABLE dimension_default DROP COLUMN owner_id_mapped")
    op.execute("ALTER TABLE dimension_default ALTER COLUMN owner_id SET NOT NULL")

    # Old foreign keys and their indexes.
    op.execute(
        "ALTER TABLE product ADD CONSTRAINT fk_product_category_id_product_category"
        " FOREIGN KEY (category_id) REFERENCES product_category (id) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE product ADD CONSTRAINT fk_product_type_id_product_type"
        " FOREIGN KEY (type_id) REFERENCES product_type (id) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE discount ADD CONSTRAINT fk_discount_category_id_product_category"
        " FOREIGN KEY (category_id) REFERENCES product_category (id) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE discount ADD CONSTRAINT fk_discount_product_type_id_product_type"
        " FOREIGN KEY (product_type_id) REFERENCES product_type (id) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE account_determination_rule"
        " ADD CONSTRAINT fk_adr_product_category_id_product_category"
        " FOREIGN KEY (product_category_id) REFERENCES product_category (id) ON DELETE RESTRICT"
    )
    op.execute("DROP INDEX ix_product_category_code")
    op.execute("DROP INDEX ix_product_type_code")
    op.execute("DROP INDEX ix_discount_category_code")
    op.execute("DROP INDEX ix_discount_product_type_code")
    op.execute("DROP INDEX ix_account_determination_rule_product_category_code")
    op.execute("CREATE INDEX ix_product_category_id ON product (category_id)")
    op.execute("CREATE INDEX ix_product_type_id ON product (type_id)")
    op.execute("CREATE INDEX ix_discount_category_id ON discount (category_id)")
    op.execute("CREATE INDEX ix_discount_product_type_id ON discount (product_type_id)")
    op.execute(
        "CREATE INDEX ix_account_determination_rule_product_category_id"
        " ON account_determination_rule (product_category_id)"
    )

    # The old discount scope CHECK and the null-UUID-sentinel scope index.
    op.execute(f"ALTER TABLE discount DROP CONSTRAINT {_DISCOUNT_SCOPE_CHECK}")
    op.execute(
        f"ALTER TABLE discount ADD CONSTRAINT {_DISCOUNT_SCOPE_CHECK}"
        f" CHECK ({_OLD_DISCOUNT_SCOPE_SQL})"
    )
    op.execute("DROP INDEX uq_account_determination_rule_scope")
    op.execute(
        "CREATE UNIQUE INDEX uq_account_determination_rule_scope"
        " ON account_determination_rule"
        f" ({_OLD_SCOPE_INDEX_COLUMNS}) WHERE is_active"
    )

    # The code columns on the referencing tables are gone.
    op.execute("ALTER TABLE product DROP COLUMN category_code")
    op.execute("ALTER TABLE product DROP COLUMN type_code")
    op.execute("ALTER TABLE discount DROP COLUMN category_code")
    op.execute("ALTER TABLE discount DROP COLUMN product_type_code")
    op.execute("ALTER TABLE account_determination_rule DROP COLUMN product_category_code")

    # The pre-179b views, verbatim from 20261227_0061 and 20261229_0076.
    op.execute(f"CREATE VIEW reporting_products AS\n{_REPORTING_PRODUCTS_SELECT_0061}")
    op.execute(_REPORTING_PRODUCTS_COMMENT)
    op.execute(
        f"""
        CREATE VIEW reporting_stock_balances AS
        SELECT
{_STOCK_VIEW_COLUMNS_0076},
            (ib.on_hand - ib.allocated) AS available,
            pw.reorder_point
        FROM inventory_balance ib
        JOIN product p ON p.id = ib.product_id
        JOIN location l ON l.id = ib.location_id
        LEFT JOIN product_category pc ON pc.id = p.category_id
        LEFT JOIN warehouse wh ON wh.id = l.warehouse_id
        LEFT JOIN product_warehouse pw
            ON pw.product_id = ib.product_id AND pw.warehouse_id = l.warehouse_id
        """
    )
    op.execute(f"COMMENT ON VIEW reporting_stock_balances IS '{_STOCK_VIEW_COMMENT}'")

    # Recreated views lose their grants (docs/reporting-role.sql).
    op.execute(_GRANTS)
