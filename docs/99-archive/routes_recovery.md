# routes.py Recovery Notes
# ========================
# File was wiped to 0 bytes by a patch collision during this session.
# File was ~5178 lines before loss.
#
# AVAILABLE FROM SESSION DB:
# - Lines ~1-1335 (with gaps) extracted to /tmp/routes_chunk_*.txt
# - Sales Order API Routes (lines ~4464-5000) in /tmp/sales_order_routes.txt
# - Stock Allocation API Routes (lines ~5000-5178) partially in session reads
#
# INTACT FILES (not affected):
# /home/matt/Documents/warehouse/app/models.py - SalesOrder/SalesOrderLine models exist
# /home/matt/Documents/warehouse/app/main.py - has /sales/orders and /sales/orders/new routes
# /home/matt/Documents/warehouse/app/templates/pages/sales_orders.html - complete list template
# /home/matt/Documents/warehouse/app/templates/pages/sales_order_form.html - complete form template
# /home/matt/Documents/warehouse/tests/conftest.py - has sales:orders permission seeded
# /home/matt/Documents/warehouse/tests/test_sales_orders.py - 31 tests written
# /home/matt/Documents/warehouse/tests/test_stock_allocation.py - tests written
#
# FILE STRUCTURE (what routes.py needs):
# Lines 1-10: Blueprint imports + setup
# Lines 11-4460: EXISTING ROUTES (Products, Categories, Types, Barcodes, Warehouses, Locations,
#               Stock IN/OUT/ADJUST/MOVE, Customers, Suppliers, Batches, Users, Roles,
#               Permissions, Reports, Query Builder, etc.)
# Lines ~4464-5000: Sales Order API Routes (11 endpoints - HAVE from heredoc)
# Lines ~5000-5178: Stock Allocation API Routes (5 endpoints - HAVE from reads)
#
# IMPORT LINE should be:
# from app.models import db, Category, ProductType, Warehouse, StockLocation, Product,
#     ProductBarcode, InventoryBalance, ProductWarehouse, StockLog, StockAllocation,
#     Supplier, Customer, DocumentSequence, generate_doc_number, SystemConfig,
#     WhsTransHead, WhsTransLine, User, Role, RolePermission, Permission,
#     convert_uom_qty, SalesOrder, SalesOrderLine
# from app.auth import permission_required
# from sqlalchemy import func, case, and_, or_, distinct, literal_column, text
# from sqlalchemy import extract as sa_extract
# from datetime import date, timedelta
#
# RECOVERY APPROACH:
# Option A: Write a new session to reconstruct from chunks + rewrite missing sections
# Option B: If Matt has a backup, restore from that
# Option C: Rebuild from scratch (substantial work - 4000+ lines of route code)
