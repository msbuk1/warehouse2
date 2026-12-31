-- Query report writer: read-only reporting database role (feature 22, QRY-04).
--
-- Run ONCE per database, as the `postgres` superuser, AFTER Alembic has
-- migrated to head (the reporting_* views must exist first). Re-run the
-- GRANT block after any migration that creates or recreates views: a
-- recreated view loses its grants, and a brand-new view (migration 0047's
-- four document cubes) is not reachable by the existing role until SELECT
-- is granted on it. The application role (WAREHOUSE2_DATABASE_URL) cannot
-- create roles; that is deliberate.
--
-- Replace <choose-a-password> with a strong password using only letters,
-- digits, '-' and '_' so the DSN in WAREHOUSE2_REPORTING_DATABASE_URL
-- needs no percent-encoding. Never commit a filled-in copy of this file.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'warehouse2_reporting') THEN
        CREATE ROLE warehouse2_reporting
            LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
            PASSWORD '<choose-a-password>';
    END IF;
END $$;

ALTER ROLE warehouse2_reporting SET default_transaction_read_only = on;
ALTER ROLE warehouse2_reporting SET statement_timeout = '30s';

-- Replace <database> with the database this script is run against
-- (warehouse2 in development, warehouse2_test for the test suite).
GRANT CONNECT ON DATABASE <database> TO warehouse2_reporting;
GRANT USAGE ON SCHEMA public TO warehouse2_reporting;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM warehouse2_reporting;
GRANT SELECT ON
    reporting_journal_lines,
    reporting_account_daily_balances,
    reporting_sales_invoice_lines,
    reporting_purchase_invoice_lines,
    reporting_allocations,
    reporting_stock_balances,
    reporting_stock_movements,
    reporting_sales_order_lines,
    reporting_purchase_order_lines,
    reporting_goods_receipt_lines,
    reporting_shipment_lines,
    reporting_customers,
    reporting_suppliers,
    reporting_products,
    reporting_budgets,
    reporting_supplier_items,
    reporting_price_lists
TO warehouse2_reporting;

-- Verify (as warehouse2_reporting): current_setting('default_transaction_read_only')
-- is 'on', counts work on reporting_* views, and SELECT on app_user /
-- audit_event / supplier_bank_details is denied.
