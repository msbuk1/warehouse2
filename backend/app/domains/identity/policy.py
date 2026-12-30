"""Identity policy: permission catalogue, public routes and approval policy.

The catalogue is the single source for the seed script and for the generated
API contract. Scopes are atomic. ``identity:self`` is the baseline capability
of every authenticated user: it covers self-service MFA enrolment, theme
preferences, language and re-authentication.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.core.errors import PermissionDeniedError
from app.domains.identity.context import ActorContext
from app.domains.identity.models import APPROVAL_DOCUMENT_TYPES


@dataclass(frozen=True)
class PermissionDefinition:
    code: str
    domain: str
    name: str
    description: str


PERMISSION_CATALOGUE: tuple[PermissionDefinition, ...] = (
    PermissionDefinition(
        "dashboard:view", "dashboard", "View dashboard", "Open the operations dashboard."
    ),
    PermissionDefinition(
        "identity:self", "identity", "Self service", "Manage own MFA and theme preference."
    ),
    PermissionDefinition(
        "audit:view", "identity", "View audit", "Read the append-only audit trail."
    ),
    PermissionDefinition(
        "identity:users:view", "identity", "View users", "Read application users."
    ),
    PermissionDefinition(
        "identity:users:manage",
        "identity",
        "Manage users",
        "Create and update users and role assignments.",
    ),
    PermissionDefinition(
        "identity:roles:view", "identity", "View roles", "Read roles and their permission bundles."
    ),
    PermissionDefinition(
        "identity:roles:manage",
        "identity",
        "Manage roles",
        "Create roles and change their permissions.",
    ),
    PermissionDefinition(
        "identity:permissions:view",
        "identity",
        "View permissions",
        "Read the permission catalogue.",
    ),
    PermissionDefinition(
        "identity:grants:manage",
        "identity",
        "Manage grants",
        "Grant or revoke explicit user permissions.",
    ),
    PermissionDefinition(
        "identity:mfa:reset", "identity", "Reset MFA", "Reset another user's MFA credential."
    ),
    PermissionDefinition(
        "identity:sessions:manage", "identity", "Manage sessions", "Revoke another user's sessions."
    ),
    PermissionDefinition(
        "identity:break_glass:request",
        "identity",
        "Request break glass",
        "Grant time-bound break-glass access with a reason.",
    ),
    PermissionDefinition(
        "identity:break_glass:view",
        "identity",
        "View break glass",
        "Read active and expired break-glass grants.",
    ),
    PermissionDefinition(
        "approvals:view", "approvals", "View approvals", "Read the approval inbox and records."
    ),
    PermissionDefinition(
        "approvals:request",
        "approvals",
        "Request approval",
        "Request approval for an eligible document.",
    ),
    PermissionDefinition(
        "approvals:decide",
        "approvals",
        "Decide approvals",
        "Approve or reject an eligible document.",
    ),
    PermissionDefinition(
        "approvals:thresholds:manage",
        "approvals",
        "Manage approval thresholds",
        "Change the approval threshold configuration.",
    ),
    PermissionDefinition(
        "approvals:override:threshold",
        "approvals",
        "Override approval threshold",
        "Request approval below the configured threshold with an audited reason.",
    ),
    PermissionDefinition(
        "approvals:override:segregation",
        "approvals",
        "Override segregation of duties",
        "Decide an approval for a document the same user created, with an audited reason.",
    ),
    PermissionDefinition(
        "documents:view", "documents", "View documents", "Read document lineage and relationships."
    ),
    PermissionDefinition(
        "catalog:uom:view", "catalog", "View units of measure", "Read units of measure."
    ),
    PermissionDefinition(
        "catalog:uom:edit",
        "catalog",
        "Manage units of measure",
        "Create and update units of measure and their precision.",
    ),
    PermissionDefinition(
        "catalog:product:view", "catalog", "View products", "Read products and their pricing."
    ),
    PermissionDefinition(
        "catalog:product:edit",
        "catalog",
        "Manage products",
        "Create and update products, pricing and tracking policy.",
    ),
    PermissionDefinition(
        "catalog:supplier-price:edit",
        "catalog",
        "Change agreed purchase prices",
        "Set, change or clear the price agreed with a supplier for a product.",
    ),
    PermissionDefinition(
        "warehouse:warehouse:view", "warehouse", "View warehouses", "Read warehouses."
    ),
    PermissionDefinition(
        "warehouse:warehouse:edit",
        "warehouse",
        "Manage warehouses",
        "Create and update warehouses.",
    ),
    PermissionDefinition(
        "warehouse:location:view", "warehouse", "View locations", "Read warehouse locations."
    ),
    PermissionDefinition(
        "warehouse:location:edit",
        "warehouse",
        "Manage locations",
        "Create and update warehouse locations.",
    ),
    PermissionDefinition("jobs:view", "system", "View jobs", "Read long-running job status."),
    # Feature 23 (DL-01): imports:view is retired; imports:run is the only
    # load-centre scope. Old imports:view grants are not converted (X-14).
    PermissionDefinition(
        "imports:run", "system", "Run imports", "Validate and commit CSV imports."
    ),
    PermissionDefinition(
        "inventory:view", "inventory", "View inventory", "Read stock, movements and counts."
    ),
    PermissionDefinition(
        "inventory:count:create", "inventory", "Create stock counts", "Start a stock count."
    ),
    PermissionDefinition(
        "inventory:count:approve",
        "inventory",
        "Approve stock counts",
        "Approve a stock count variance.",
    ),
    PermissionDefinition(
        "inventory:count:execute",
        "inventory",
        "Execute stock counts",
        "Count stock, submit counts for approval and post approved counts.",
    ),
    PermissionDefinition(
        "inventory:count:cancel",
        "inventory",
        "Cancel stock counts",
        "Cancel a stock count before posting, with a reason.",
    ),
    PermissionDefinition(
        "stock:post", "inventory", "Post stock movements", "Post stock movements and adjustments."
    ),
    PermissionDefinition("stock:adjust", "inventory", "Adjust stock", "Create stock adjustments."),
    PermissionDefinition(
        "stock:transfer", "inventory", "Transfer stock", "Create stock transfers."
    ),
    PermissionDefinition(
        "purchasing:view",
        "purchasing",
        "View purchasing",
        "Read purchase orders and planned purchase orders.",
    ),
    PermissionDefinition(
        "purchasing:order:create", "purchasing", "Create purchase orders", "Enter a purchase order."
    ),
    PermissionDefinition(
        "purchasing:order:approve",
        "purchasing",
        "Approve purchase orders",
        "Approve a purchase order confirmation.",
    ),
    PermissionDefinition(
        "purchasing:order:confirm",
        "purchasing",
        "Confirm purchase orders",
        "Send a purchase order confirmation.",
    ),
    PermissionDefinition(
        "purchasing:order:post",
        "purchasing",
        "Post purchase orders",
        "Post committed purchase orders.",
    ),
    PermissionDefinition(
        "purchasing:planned_po:create",
        "purchasing",
        "Create planned purchase orders",
        "Create a planned purchase order.",
    ),
    PermissionDefinition(
        "purchasing:planned_po:release",
        "purchasing",
        "Release planned purchase orders",
        "Release a planned purchase order.",
    ),
    # Planned purchase order scopes (feature 19, catalogue .10): view/edit/
    # cancel sit beside the pre-existing create/release pair.
    PermissionDefinition(
        "purchasing:planned_po:view",
        "purchasing",
        "View planned purchase orders",
        "Read planned purchase orders.",
    ),
    PermissionDefinition(
        "purchasing:planned_po:edit",
        "purchasing",
        "Edit planned purchase orders",
        "Edit a draft planned purchase order.",
    ),
    PermissionDefinition(
        "purchasing:planned_po:cancel",
        "purchasing",
        "Cancel planned purchase orders",
        "Cancel a planned purchase order with a reason.",
    ),
    PermissionDefinition(
        "purchasing:receipt:create",
        "purchasing",
        "Create goods receipts",
        "Record a goods receipt.",
    ),
    PermissionDefinition(
        "purchasing:invoice:create",
        "purchasing",
        "Create purchase invoices",
        "Enter a purchase invoice.",
    ),
    PermissionDefinition("sales:view", "sales", "View sales", "Read sales orders and shipments."),
    PermissionDefinition(
        "sales:order:create", "sales", "Create sales orders", "Enter a sales order."
    ),
    PermissionDefinition(
        "sales:order:approve",
        "sales",
        "Approve sales orders",
        "Approve a sales order confirmation.",
    ),
    PermissionDefinition(
        "sales:order:confirm", "sales", "Confirm sales orders", "Acknowledge a sales order."
    ),
    PermissionDefinition(
        "sales:shipment:create", "sales", "Create shipments", "Record a shipment."
    ),
    PermissionDefinition(
        "sales:invoice:issue", "sales", "Issue sales invoices", "Issue a sales invoice."
    ),
    PermissionDefinition(
        "partners:view", "partners", "View partners", "Read customers and suppliers."
    ),
    PermissionDefinition(
        "partners:manage",
        "partners",
        "Manage partners",
        "Create and update customers and suppliers.",
    ),
    PermissionDefinition(
        "partners:banking:view",
        "partners",
        "View bank details",
        "Read masked or full partner bank details.",
    ),
    PermissionDefinition(
        "partners:banking:edit", "partners", "Edit bank details", "Change partner bank details."
    ),
    PermissionDefinition(
        "accounting:view", "accounting", "View accounting", "Read journals and periods."
    ),
    PermissionDefinition(
        "accounting:journal:post", "accounting", "Post journals", "Post a journal."
    ),
    PermissionDefinition(
        "accounting:journal:reverse", "accounting", "Reverse journals", "Reverse a posted journal."
    ),
    PermissionDefinition(
        "accounting:period:close", "accounting", "Close periods", "Close an accounting period."
    ),
    PermissionDefinition(
        "accounting:payment:run",
        "accounting",
        "Run payment proposals",
        "Propose a supplier payment run.",
    ),
    PermissionDefinition(
        "accounting:payment:pay", "accounting", "Pay suppliers", "Confirm and pay a payment run."
    ),
    # Payment-run cancel (feature 24, catalogue .13). accounting:payment:view
    # already exists above (Read payments); the run routes reuse it.
    PermissionDefinition(
        "accounting:payment:cancel",
        "accounting",
        "Cancel payment runs",
        "Cancel a proposed payment run with a reason.",
    ),
    # Attachment record-type permissions (feature 27, X-32). Each type maps to
    # a view/edit pair following the catalog pattern; credit_note shares the
    # sales invoice pair (same aggregate) and a journal's edit is its create
    # scope. ``accounting:journal:create`` is listed here, not near the other
    # journal scopes, so this block stays the single attachment registry
    # companion. Attachment access also needs the documents scopes below.
    PermissionDefinition(
        "purchasing:order:view", "purchasing", "View purchase orders", "Read purchase orders."
    ),
    PermissionDefinition(
        "purchasing:order:edit", "purchasing", "Edit purchase orders", "Edit purchase orders."
    ),
    # Purchase-order lifecycle scopes (feature 09): cancel and close-short are
    # separate from edit/confirm so they can be granted or withheld on their own.
    PermissionDefinition(
        "purchasing:order:cancel",
        "purchasing",
        "Cancel purchase orders",
        "Cancel a purchase order with a reason.",
    ),
    PermissionDefinition(
        "purchasing:order:close",
        "purchasing",
        "Close purchase orders short",
        "Close a purchase order line or order short with a reason.",
    ),
    PermissionDefinition(
        "purchasing:receipt:view", "purchasing", "View goods receipts", "Read goods receipts."
    ),
    PermissionDefinition(
        "purchasing:receipt:edit", "purchasing", "Edit goods receipts", "Edit goods receipts."
    ),
    # Goods-receipt reversal (feature 10, P2P-15): posted receipts are never
    # edited or deleted, so reversal is its own scope beside view/create.
    PermissionDefinition(
        "purchasing:receipt:reverse",
        "purchasing",
        "Reverse goods receipts",
        "Reverse a posted goods receipt, its stock IN and GRNI journal.",
    ),
    PermissionDefinition(
        "purchasing:invoice:view",
        "purchasing",
        "View purchase invoices",
        "Read purchase invoices.",
    ),
    PermissionDefinition(
        "purchasing:invoice:edit",
        "purchasing",
        "Edit purchase invoices",
        "Edit purchase invoices.",
    ),
    # Purchase-invoice void (feature 11, R2R-23): recorded invoices are frozen
    # at entry, so voiding with a reversal journal is its own finance scope.
    PermissionDefinition(
        "purchasing:invoice:void",
        "purchasing",
        "Void purchase invoices",
        "Void a recorded purchase invoice with a linked reversal journal.",
    ),
    # Supplier payments, party credits, purchase returns and supplier
    # performance (feature 12, P2P-21..24, R2R-26..34). Applying held party
    # credit uses purchasing:payment:create (it is the same write path).
    PermissionDefinition(
        "purchasing:payment:view",
        "purchasing",
        "View supplier payments",
        "Read supplier payments, allocations and party credits.",
    ),
    PermissionDefinition(
        "purchasing:payment:create",
        "purchasing",
        "Create supplier payments",
        "Post a supplier payment and apply held supplier credit.",
    ),
    PermissionDefinition(
        "purchasing:payment:reverse",
        "purchasing",
        "Reverse supplier payments",
        "Reverse a posted supplier payment with a linked reversal journal.",
    ),
    PermissionDefinition(
        "purchasing:return:view",
        "purchasing",
        "View purchase returns",
        "Read purchase returns and debit notes.",
    ),
    PermissionDefinition(
        "purchasing:return:create",
        "purchasing",
        "Create purchase returns",
        "Post a purchase return and its debit note.",
    ),
    PermissionDefinition(
        "purchasing:return:reverse",
        "purchasing",
        "Reverse purchase returns",
        "Reverse a posted purchase return, its stock OUT and debit-note journal.",
    ),
    PermissionDefinition(
        "purchasing:performance:view",
        "purchasing",
        "View supplier performance",
        "Read derived supplier performance metrics.",
    ),
    PermissionDefinition("partners:supplier:view", "partners", "View suppliers", "Read suppliers."),
    PermissionDefinition("partners:supplier:edit", "partners", "Edit suppliers", "Edit suppliers."),
    PermissionDefinition("sales:order:view", "sales", "View sales orders", "Read sales orders."),
    PermissionDefinition("sales:order:edit", "sales", "Edit sales orders", "Edit sales orders."),
    PermissionDefinition(
        "sales:fulfilment-method:view",
        "sales",
        "View fulfilment methods",
        "Read fulfilment method settings (feature 47).",
    ),
    PermissionDefinition(
        "sales:fulfilment-method:edit",
        "sales",
        "Edit fulfilment methods",
        "Create, update, deactivate and delete fulfilment methods and pick the default.",
    ),
    PermissionDefinition("sales:shipment:view", "sales", "View shipments", "Read shipments."),
    PermissionDefinition("sales:shipment:edit", "sales", "Edit shipments", "Edit shipments."),
    PermissionDefinition(
        "sales:invoice:view", "sales", "View sales invoices", "Read sales invoices."
    ),
    PermissionDefinition(
        "sales:invoice:edit", "sales", "Edit sales invoices", "Edit sales invoices."
    ),
    PermissionDefinition(
        "accounting:payment:view", "accounting", "View payments", "Read payments."
    ),
    PermissionDefinition(
        "accounting:payment:edit", "accounting", "Edit payments", "Edit payments."
    ),
    PermissionDefinition(
        "accounting:journal:view", "accounting", "View journals", "Read journal entries."
    ),
    PermissionDefinition(
        "accounting:journal:create", "accounting", "Create journals", "Create journal entries."
    ),
    PermissionDefinition(
        "inventory:count:view", "inventory", "View stock counts", "Read stock counts."
    ),
    PermissionDefinition(
        "inventory:count:edit", "inventory", "Edit stock counts", "Edit stock counts."
    ),
    PermissionDefinition("partners:customer:view", "partners", "View customers", "Read customers."),
    PermissionDefinition("partners:customer:edit", "partners", "Edit customers", "Edit customers."),
    # Sales-order lifecycle and credit scopes (feature 15, O2C-16/17/24).
    # sales:order:view/edit/create already exist above (features 03/27).
    PermissionDefinition(
        "sales:order:acknowledge",
        "sales",
        "Acknowledge sales orders",
        "Acknowledge a sales order (credit and hold gates apply).",
    ),
    PermissionDefinition(
        "sales:order:cancel",
        "sales",
        "Cancel sales orders",
        "Cancel a sales order with a reason.",
    ),
    PermissionDefinition(
        "sales:order:close",
        "sales",
        "Close sales orders short",
        "Close a sales order short with a reason.",
    ),
    PermissionDefinition(
        "sales:credit:override",
        "sales",
        "Override credit limit",
        "Acknowledge past the credit limit with a reason (audited, O2C-17).",
    ),
    PermissionDefinition(
        "partners:customer:hold",
        "partners",
        "Hold customers",
        "Place a customer on credit hold or release the hold, with a reason (O2C-24).",
    ),
    # Allocation, picking and shipping scopes (feature 16, O2C-18..28).
    # sales:shipment:create/view/edit already exist above (features 03/27).
    PermissionDefinition(
        "sales:allocation:view",
        "sales",
        "View allocations",
        "Read sales order allocations and derived line allocation state.",
    ),
    PermissionDefinition(
        "sales:allocation:allocate",
        "sales",
        "Allocate sales orders",
        "Reserve stock against acknowledged sales orders.",
    ),
    PermissionDefinition(
        "sales:allocation:release",
        "sales",
        "Release allocations",
        "Release a sales allocation back to available stock.",
    ),
    PermissionDefinition(
        "warehouse:pick:view",
        "warehouse",
        "View picks",
        "Read pick lists for packed shipments.",
    ),
    PermissionDefinition(
        "warehouse:pick:execute",
        "warehouse",
        "Execute picks and packing",
        "Record picks (including short-picks) and register packages on a shipment.",
    ),
    PermissionDefinition(
        "warehouse:ship:dispatch",
        "warehouse",
        "Dispatch shipments",
        "Dispatch a packed shipment: Stock OUT, COGS journal and charge recalculation.",
    ),
    # Partner master-data scopes (feature 05). The supplier, customer and
    # banking scopes above already exist; the group and payment-term pairs
    # are added here so every partner route declares its own scope.
    PermissionDefinition(
        "partners:customer-group:view", "partners", "View customer groups", "Read customer groups."
    ),
    PermissionDefinition(
        "partners:customer-group:edit", "partners", "Edit customer groups", "Edit customer groups."
    ),
    PermissionDefinition(
        "partners:payment-term:view", "partners", "View payment terms", "Read payment terms."
    ),
    PermissionDefinition(
        "partners:payment-term:edit", "partners", "Edit payment terms", "Edit payment terms."
    ),
    # Payment-method scopes (R2R-84, migration 0018); same bundle shape as
    # payment terms.
    PermissionDefinition(
        "partners:payment-method:view", "partners", "View payment methods", "Read payment methods."
    ),
    PermissionDefinition(
        "partners:payment-method:edit",
        "partners",
        "Edit payment methods",
        "Edit payment methods.",
    ),
    PermissionDefinition(
        "documents:attachment:view",
        "documents",
        "View attachments",
        "Read attachment metadata and download files with the record view permission.",
    ),
    PermissionDefinition(
        "documents:attachment:upload",
        "documents",
        "Upload attachments",
        "Upload and supersede attachments with the record edit permission.",
    ),
    # Document designer scope (feature 28, DOC-01..07).
    PermissionDefinition(
        "documents:design:edit",
        "documents",
        "Design documents",
        "Manage the company document profile, logo and print templates.",
    ),
    # SMTP document emailing scopes (documents:emailing:view|manage|send).
    # ``manage`` is sensitive (MFA) like accounting:settings:edit; it cannot
    # reveal the stored SMTP password, which the API never returns.
    PermissionDefinition(
        "documents:emailing:view",
        "documents",
        "View email settings",
        "Read the SMTP settings and the document email outbox.",
    ),
    PermissionDefinition(
        "documents:emailing:manage",
        "documents",
        "Manage email settings",
        "Change the SMTP settings and test the connection.",
    ),
    PermissionDefinition(
        "documents:emailing:send",
        "documents",
        "Send documents by email",
        "Queue document emails and retry failed sends.",
    ),
    # Ledger core scopes (feature 06). accounting:journal:view/create,
    # accounting:journal:post/reverse and accounting:period:close already
    # exist above; the account, settings, fiscal-year and VAT pairs plus
    # period reopen are added here so every ledger route declares its scope.
    PermissionDefinition(
        "accounting:account:view", "accounting", "View accounts", "Read the chart of accounts."
    ),
    PermissionDefinition(
        "accounting:account:edit",
        "accounting",
        "Manage accounts",
        "Create and update accounts in the chart.",
    ),
    PermissionDefinition(
        "accounting:period:reopen",
        "accounting",
        "Reopen periods",
        "Reopen a closed accounting period with a reason.",
    ),
    PermissionDefinition(
        "accounting:settings:view",
        "accounting",
        "View accounting settings",
        "Read fiscal-year and cutoff settings.",
    ),
    PermissionDefinition(
        "accounting:settings:edit",
        "accounting",
        "Manage accounting settings",
        "Change fiscal-year and cutoff settings and generate fiscal years.",
    ),
    PermissionDefinition(
        "accounting:fiscalyear:close",
        "accounting",
        "Close fiscal years",
        "Run the user-initiated year-end close.",
    ),
    PermissionDefinition(
        "accounting:vat:view", "accounting", "View VAT codes", "Read VAT codes and rates."
    ),
    PermissionDefinition(
        "accounting:vat:edit",
        "accounting",
        "Manage VAT codes",
        "Create and update VAT codes and effective-dated rates.",
    ),
    # Currency reference data and exchange rates (feature 32, slice 1).
    PermissionDefinition(
        "accounting:currency:view",
        "accounting",
        "View currencies",
        "Read currencies and exchange rates.",
    ),
    PermissionDefinition(
        "accounting:currency:edit",
        "accounting",
        "Edit currencies",
        "Activate currencies and enter exchange rates.",
    ),
    # GL account determination scopes (feature 06A, GLD-01..GLD-12).
    PermissionDefinition(
        "accounting:determination:view",
        "accounting",
        "View account determination",
        "Read determination rules and effective accounts.",
    ),
    PermissionDefinition(
        "accounting:determination:edit",
        "accounting",
        "Manage account determination",
        "Create, update and deactivate determination rules.",
    ),
    PermissionDefinition(
        "accounting:determination:simulate",
        "accounting",
        "Simulate account determination",
        "Run an audited determination simulation without posting.",
    ),
    # Journal template and recurring journal scopes (feature 06B, R2R-55..58).
    PermissionDefinition(
        "accounting:template:view",
        "accounting",
        "View journal templates",
        "Read journal templates.",
    ),
    PermissionDefinition(
        "accounting:template:edit",
        "accounting",
        "Manage journal templates",
        "Create, update and deactivate journal templates.",
    ),
    PermissionDefinition(
        "accounting:recurring:view",
        "accounting",
        "View recurring journals",
        "Read recurring schedules, runs and scheduled reversals.",
    ),
    PermissionDefinition(
        "accounting:recurring:edit",
        "accounting",
        "Manage recurring journals",
        "Create, update and deactivate recurring schedules.",
    ),
    PermissionDefinition(
        "accounting:recurring:post",
        "accounting",
        "Post recurring journals",
        "Edit and post suggested recurring journal runs.",
    ),
    PermissionDefinition(
        "accounting:recurring:skip",
        "accounting",
        "Skip recurring journal runs",
        "Skip a suggested recurring journal run with a reason.",
    ),
    # Accounting dimension scopes (feature 06D, DIM-01..08). The override
    # scope is granted to OPERATIONS since feature 09 (purchase-order lines).
    PermissionDefinition(
        "accounting:dimension:view",
        "accounting",
        "View accounting dimensions",
        "Read dimensions, their values and master defaults.",
    ),
    PermissionDefinition(
        "accounting:dimension:edit",
        "accounting",
        "Manage accounting dimensions",
        "Create, update and deactivate dimensions and set master defaults.",
    ),
    PermissionDefinition(
        "accounting:dimension:value:view",
        "accounting",
        "View dimension values",
        "Read the values owned by a dimension.",
    ),
    PermissionDefinition(
        "accounting:dimension:value:edit",
        "accounting",
        "Manage dimension values",
        "Create, update and deactivate dimension values.",
    ),
    PermissionDefinition(
        "accounting:dimension:override",
        "accounting",
        "Override dimension values",
        "Override a resolved dimension value on a document line, with a reason.",
    ),
    PermissionDefinition(
        "accounting:budget:view",
        "accounting",
        "View budgets",
        "Read budget versions and their amounts.",
    ),
    PermissionDefinition(
        "accounting:budget:edit",
        "accounting",
        "Manage budgets",
        "Create, edit, spread, copy and archive draft budgets.",
    ),
    PermissionDefinition(
        "accounting:budget:activate",
        "accounting",
        "Activate budgets",
        "Make a draft the fiscal year's active budget.",
    ),
    PermissionDefinition("reports:view", "reports", "View reports", "Run read-only reports."),
    # Reporting scopes (feature 21, catalogue .12). There is deliberately no
    # ``reports:audit:view``: report-run audit reads reuse ``audit:view``.
    PermissionDefinition(
        "reports:financial:view",
        "reports",
        "View financial reports",
        "Read financial reports (trial balance, P&L, aged AR/AP, VAT return).",
    ),
    PermissionDefinition(
        "reports:operational:view",
        "reports",
        "View operational reports",
        "Read operational reports (stock position, order status and fulfilment).",
    ),
    PermissionDefinition(
        "reports:export",
        "reports",
        "Export reports",
        "Create and download asynchronous report exports.",
    ),
    # Query report writer scopes (feature 22, QRY-01, catalogue .15). Held
    # only by the seeded REPORTING role bundle: withheld from ADMINISTRATOR
    # and BREAK_GLASS below, so seed sync never grants them to either.
    PermissionDefinition(
        "reports:query:view",
        "reports",
        "View query writer",
        "Open the query report writer workspace.",
    ),
    PermissionDefinition(
        "reports:query:run",
        "reports",
        "Run queries",
        "Run visual-builder and raw-SQL queries through the reporting role.",
    ),
    PermissionDefinition(
        "reports:query:save",
        "reports",
        "Save queries",
        "Create, update and delete own saved queries.",
    ),
    PermissionDefinition(
        "reports:query:manage",
        "reports",
        "Manage queries",
        "Share saved queries and read other users' run history.",
    ),
    # Document charge scopes (feature 06C, X-28). charges:override is granted
    # to OPERATIONS since feature 09 (purchase-order charge overrides).
    PermissionDefinition(
        "charges:definition:view",
        "charges",
        "View charge definitions",
        "Read charge definitions and their effective accounts.",
    ),
    PermissionDefinition(
        "charges:definition:edit",
        "charges",
        "Manage charge definitions",
        "Create, update and deactivate charge definitions.",
    ),
    PermissionDefinition(
        "charges:override",
        "charges",
        "Override document charges",
        "Override a calculated document charge amount with a reason.",
    ),
    # Stock engine scopes (feature 07, P2I-17..21). The capacity-override
    # scope starts in no role bundle (like charges:override): it is granted
    # explicitly to the users allowed to exceed location capacity.
    PermissionDefinition(
        "inventory:stock:view", "inventory", "View stock", "Read balances, documents and log."
    ),
    PermissionDefinition(
        "inventory:stock:post",
        "inventory",
        "Post stock movements",
        "Post receipts, issues, moves and reversals.",
    ),
    PermissionDefinition(
        "inventory:stock:adjust",
        "inventory",
        "Adjust stock",
        "Post stock adjustments with their GL variance.",
    ),
    PermissionDefinition(
        "inventory:stock:capacity_override",
        "inventory",
        "Override location capacity",
        "Receive stock beyond a location's configured weight/volume capacity.",
    ),
    # Lot/serial scopes (feature 08, P2I-27..34). The override scope starts
    # with SUPERVISOR (an explicit grant, not OPERATIONS): it is the audited
    # supervisor override P2I-32 requires to issue a blocked lot.
    PermissionDefinition(
        "inventory:lot:view",
        "inventory",
        "View lots and serials",
        "Read lots, serials, per-location lot balances, traces and reconciliation.",
    ),
    PermissionDefinition(
        "inventory:lot:create",
        "inventory",
        "Create lots and serials",
        "Create lot and serial master records.",
    ),
    PermissionDefinition(
        "inventory:lot:edit",
        "inventory",
        "Change lot status",
        "Hold, release, block or expire a lot or serial record.",
    ),
    PermissionDefinition(
        "inventory:lot:override",
        "inventory",
        "Override blocked lot issue",
        "Issue expired, QC-held or blocked lots with an audited reason (P2I-32).",
    ),
    # Customer pricing scopes (feature 14, O2C-07..15). sales:pricing:edit
    # manages price lists, customer prices and discounts; the preview is a
    # view-scope read that writes nothing.
    PermissionDefinition(
        "sales:pricing:view",
        "sales",
        "View customer pricing",
        "Read price lists, customer prices and discounts, and preview prices.",
    ),
    PermissionDefinition(
        "sales:pricing:edit",
        "sales",
        "Manage customer pricing",
        "Create, update and deactivate price lists, customer prices and discounts.",
    ),
    # Custom labels and languages (feature 38, stage 2).
    PermissionDefinition(
        "labels:manage",
        "labels",
        "Manage labels",
        "Reword or translate on-screen text and add languages.",
    ),
    PermissionDefinition(
        "system:admin", "system", "System administration", "Administer system configuration."
    ),
    # Sales invoices, receipts, credit notes, returns and write-offs
    # (feature 17, O2C-29..37, R2R-10..20/82/83). sales:invoice:view/issue/edit
    # already exist above (features 03/27); receipts ride the shared
    # payment aggregate under the finance:receipt family.
    PermissionDefinition(
        "sales:invoice:void",
        "sales",
        "Void sales invoices",
        "Void an issued sales invoice or credit note with a reversal journal.",
    ),
    PermissionDefinition(
        "sales:invoice:writeoff",
        "sales",
        "Write off sales invoices",
        "Write off an unpaid sales invoice balance with a reason (R2R-82).",
    ),
    PermissionDefinition(
        "sales:creditnote:issue",
        "sales",
        "Issue credit notes",
        "Issue a sales credit note against an original invoice.",
    ),
    PermissionDefinition(
        "sales:return:view",
        "sales",
        "View sales returns",
        "Read RMAs and their receipts/credits.",
    ),
    PermissionDefinition(
        "sales:return:process",
        "sales",
        "Process sales returns",
        "Open RMAs, record stock receipts and issue linked credit notes.",
    ),
    PermissionDefinition(
        "finance:receipt:view",
        "finance",
        "View customer receipts",
        "Read customer receipts, allocations and customer credit.",
    ),
    PermissionDefinition(
        "finance:receipt:post",
        "finance",
        "Post customer receipts",
        "Post a customer receipt and apply held customer credit.",
    ),
    PermissionDefinition(
        "finance:receipt:reverse",
        "finance",
        "Reverse customer receipts",
        "Reverse a posted customer receipt with a linked reversal journal.",
    ),
    # Customer statements and credit control (feature 25, catalogue .13).
    PermissionDefinition(
        "sales:statements:view",
        "sales",
        "View customer statements",
        "Preview and read customer statements.",
    ),
    PermissionDefinition(
        "sales:statements:run",
        "sales",
        "Run customer statements",
        "Create and render customer statement runs.",
    ),
    PermissionDefinition(
        "sales:creditcontrol:view",
        "sales",
        "View credit control",
        "Read reminder policies, suggestions, disputes and promises to pay.",
    ),
    PermissionDefinition(
        "sales:creditcontrol:manage",
        "sales",
        "Manage credit control",
        "Manage reminder policies, disputes and promises to pay.",
    ),
    PermissionDefinition(
        "sales:reminder:suggest",
        "sales",
        "Suggest reminders",
        "Generate reminder suggestions for review.",
    ),
    PermissionDefinition(
        "sales:reminder:release",
        "sales",
        "Release reminders",
        "Release reviewed reminder suggestions for sending.",
    ),
    # Company bank accounts and reconciliation (feature 13, R2R-30/35/36/37).
    # accounting:bank:view is also granted to OPERATIONS (masked list for
    # the payment picker); the reveal scope is sensitive (MFA) and withheld
    # from break-glass below. Statement import and reconciliation running
    # land with chunk 2 under the reconciliation scopes.
    PermissionDefinition(
        "accounting:bank:view",
        "accounting",
        "View bank accounts",
        "Read company bank accounts (masked unless the reveal scope is held).",
    ),
    PermissionDefinition(
        "accounting:bank:edit",
        "accounting",
        "Manage bank accounts",
        "Create and update company bank accounts.",
    ),
    PermissionDefinition(
        "accounting:bank:reveal",
        "accounting",
        "Reveal bank account details",
        "Read full company bank account numbers and sort codes (audited).",
    ),
    PermissionDefinition(
        "accounting:reconciliation:view",
        "accounting",
        "View reconciliations",
        "Read bank transactions and reconciliations.",
    ),
    PermissionDefinition(
        "accounting:reconciliation:run",
        "accounting",
        "Run reconciliations",
        "Import statements and match bank transactions.",
    ),
    PermissionDefinition(
        "accounting:reconciliation:finalise",
        "accounting",
        "Finalise reconciliations",
        "Finalise a bank reconciliation, locking its matched lines.",
    ),
    # Forecasting and reorder planning scopes (feature 18, P2I-01..11;
    # chunk 1 seeds the catalogue and the policy routes, generation and
    # suggestion review follow in chunk 2).
    PermissionDefinition(
        "planning:forecast:view", "planning", "View forecasts", "Read demand forecasts."
    ),
    PermissionDefinition(
        "planning:forecast:edit",
        "planning",
        "Edit forecasts",
        "Create and update demand forecasts.",
    ),
    PermissionDefinition(
        "planning:forecast:import",
        "planning",
        "Import forecasts",
        "Import demand forecasts in bulk.",
    ),
    PermissionDefinition(
        "planning:policy:view",
        "planning",
        "View reorder policies",
        "Read per-product/warehouse reorder policies.",
    ),
    PermissionDefinition(
        "planning:policy:edit",
        "planning",
        "Edit reorder policies",
        "Update reorder point, safety stock, MOQ, multiple and lead time.",
    ),
    PermissionDefinition(
        "planning:suggestion:view",
        "planning",
        "View reorder suggestions",
        "Read generated reorder suggestions and their inputs.",
    ),
    PermissionDefinition(
        "planning:suggestion:review",
        "planning",
        "Review reorder suggestions",
        "Review or suppress generated reorder suggestions.",
    ),
    # Read-only AI assistant scopes (feature 48, AST-01). Only administrators
    # may hold assistant:admin and every use of it requires verified MFA; the
    # services and the seed enforce that rule. assistant:finance:view
    # additionally gates registry-marked financial columns (margin, cost,
    # restricted price) once slice 2 adds the column registry.
    PermissionDefinition(
        "assistant:use",
        "assistant",
        "Use the assistant",
        "Open the read-only AI assistant and ask questions.",
    ),
    PermissionDefinition(
        "assistant:admin",
        "assistant",
        "Administer the assistant",
        "View the assistant provider configuration and run Test connection.",
    ),
    PermissionDefinition(
        "assistant:finance:view",
        "assistant",
        "View assistant financial columns",
        "See financial columns (margin, cost, restricted price) in assistant results.",
    ),
)

# Scopes that may change access, money configuration or bank details. A session
# exercising any of them must hold a verified MFA factor (X-17), regardless of
# how the permission was obtained (direct grant, edited role bundle or role
# flag). Matching is exact for the manage scopes and by prefix for families.
SENSITIVE_PERMISSION_PREFIXES: tuple[str, ...] = (
    "identity:users:manage",
    "identity:roles:manage",
    "identity:grants:",
    "identity:mfa:",
    "identity:sessions:",
    "identity:break_glass:",
    "approvals:thresholds:",
    "accounting:period:",
    "accounting:settings:edit",
    "accounting:fiscalyear:close",
    # SMTP settings carry a stored password and change outbound mail; the
    # scope is MFA-gated like accounting:settings:edit.
    "documents:emailing:manage",
    "partners:banking:",
    "accounting:bank:reveal",
    # Query-writer scopes are sensitive (feature 22, QRY-01): a session
    # exercising any reports:query: scope must hold a verified MFA factor.
    "reports:query:",
    # Every use of the assistant administration scope requires verified MFA
    # (feature 48, AST-01). assistant:use and assistant:finance:view are not
    # MFA-gated.
    "assistant:admin",
    "system:admin",
)

SENSITIVE_PERMISSIONS: frozenset[str] = frozenset(
    definition.code
    for definition in PERMISSION_CATALOGUE
    if any(
        definition.code == prefix or definition.code.startswith(prefix)
        for prefix in SENSITIVE_PERMISSION_PREFIXES
    )
)


# Permissions the break-glass bundle must never carry. The identity scopes
# would let a time-bound emergency session mint permanent access (X-18). The
# approval scopes are one side of every create/approve pair, so a break-glass
# session cannot satisfy segregation of duties by itself (X-15, X-18).
BREAK_GLASS_WITHHELD_PERMISSIONS: frozenset[str] = frozenset(
    {
        "identity:users:manage",
        "identity:roles:manage",
        "identity:grants:manage",
        "identity:mfa:reset",
        "identity:sessions:manage",
        "identity:break_glass:request",
        "approvals:thresholds:manage",
        "purchasing:order:approve",
        "sales:order:approve",
        "purchasing:planned_po:release",
        "inventory:count:approve",
        "accounting:bank:reveal",
        # Rewording screens is never an emergency task.
        "labels:manage",
        # The query writer is a specialist tool held only by the REPORTING
        # bundle (QRY-01); emergency break-glass access never carries it.
        "reports:query:view",
        "reports:query:run",
        "reports:query:save",
        "reports:query:manage",
        # Only administrators may hold assistant:admin (feature 48, AST-01),
        # so a break-glass bundle cannot carry it either.
        "assistant:admin",
        "system:admin",
    }
)

# Query-writer scopes (feature 22, QRY-01). ONLY the seeded REPORTING system
# role bundle holds these: ADMINISTRATOR (whole-catalogue bundle minus this
# set) and BREAK_GLASS (whole catalogue minus the withheld set above) are
# excluded, so a seed sync cannot hand raw-SQL capability to either.
QUERY_REPORT_PERMISSIONS: frozenset[str] = frozenset(
    {
        "reports:query:view",
        "reports:query:run",
        "reports:query:save",
        "reports:query:manage",
    }
)

# Opens the record inspector and allows a user to switch it on (INS-01, INS-02).
INSPECTOR_PERMISSION = "reports:query:view"

ADMINISTRATOR_CODE = "ADMINISTRATOR"
FINANCE_CODE = "FINANCE"
OPERATIONS_CODE = "OPERATIONS"
SUPERVISOR_CODE = "SUPERVISOR"
VIEWER_CODE = "VIEWER"
BREAK_GLASS_CODE = "BREAK_GLASS"
REPORTING_CODE = "REPORTING"

# Only an administrator may hold this scope. Migration 20261206_0009 strips it
# from other roles and explicit grants; the seed and the services enforce the
# same rule so a later change cannot quietly re-open the threshold bypass.
THRESHOLDS_MANAGE_PERMISSION = "approvals:thresholds:manage"

# Read-only AI assistant scopes (feature 48, AST-01). assistant:admin follows
# the same administrator-only rule as the threshold scope, and every use of it
# additionally requires verified MFA (SENSITIVE_PERMISSION_PREFIXES).
ASSISTANT_USE_PERMISSION = "assistant:use"
ASSISTANT_ADMIN_PERMISSION = "assistant:admin"
ASSISTANT_FINANCE_VIEW_PERMISSION = "assistant:finance:view"

# Scopes only an administrator may hold. The seed strips them from every other
# role and from explicit user grants; the identity services refuse to grant
# them anywhere else.
ADMINISTRATOR_ONLY_PERMISSIONS: frozenset[str] = frozenset(
    {THRESHOLDS_MANAGE_PERMISSION, ASSISTANT_ADMIN_PERMISSION}
)

# Rejection wording and machine policy codes for the administrator-only scopes.
ADMINISTRATOR_ONLY_SCOPE_LABELS: dict[str, str] = {
    THRESHOLDS_MANAGE_PERMISSION: "the approval-threshold scope",
    ASSISTANT_ADMIN_PERMISSION: "the assistant administration scope",
}

ADMINISTRATOR_ONLY_SCOPE_POLICIES: dict[str, str] = {
    THRESHOLDS_MANAGE_PERMISSION: "thresholds_manage_administrators_only",
    ASSISTANT_ADMIN_PERMISSION: "assistant_admin_administrators_only",
}

_ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    # Whole catalogue EXCEPT the query-writer scopes (QRY-01): only the
    # REPORTING bundle holds those, so seed sync strips them from any
    # administrator role row that previously picked up the full catalogue.
    ADMINISTRATOR_CODE: frozenset(item.code for item in PERMISSION_CATALOGUE)
    - QUERY_REPORT_PERMISSIONS,
    FINANCE_CODE: frozenset(
        {
            "dashboard:view",
            "identity:self",
            "audit:view",
            "approvals:view",
            "approvals:decide",
            "documents:view",
            "documents:emailing:view",
            "documents:emailing:manage",
            "documents:emailing:send",
            "catalog:uom:view",
            "catalog:product:view",
            "warehouse:warehouse:view",
            "warehouse:location:view",
            "partners:view",
            "partners:supplier:view",
            "partners:customer:view",
            "partners:customer-group:view",
            "partners:payment-term:view",
            "partners:payment-method:view",
            "partners:banking:view",
            "partners:banking:edit",
            "accounting:view",
            "accounting:account:view",
            "accounting:journal:view",
            "accounting:journal:create",
            "accounting:journal:post",
            "accounting:journal:reverse",
            "accounting:period:close",
            "accounting:settings:view",
            "accounting:fiscalyear:close",
            "accounting:vat:view",
            "accounting:vat:edit",
            "accounting:currency:view",
            "accounting:currency:edit",
            "accounting:determination:view",
            "accounting:determination:edit",
            "accounting:determination:simulate",
            "accounting:template:view",
            "accounting:template:edit",
            "accounting:recurring:view",
            "accounting:recurring:edit",
            "accounting:recurring:post",
            "accounting:recurring:skip",
            "accounting:dimension:view",
            "accounting:dimension:edit",
            "accounting:dimension:value:view",
            "accounting:dimension:value:edit",
            "accounting:budget:view",
            "accounting:budget:edit",
            "accounting:budget:activate",
            "charges:definition:view",
            "charges:definition:edit",
            "sales:pricing:view",
            "sales:pricing:edit",
            "sales:fulfilment-method:view",
            "sales:order:view",
            "sales:credit:override",
            "partners:customer:hold",
            "accounting:payment:run",
            "accounting:payment:pay",
            "accounting:payment:view",
            "accounting:payment:cancel",
            "inventory:stock:view",
            "inventory:stock:adjust",
            "inventory:lot:view",
            "inventory:count:view",
            "purchasing:view",
            "purchasing:planned_po:view",
            "purchasing:receipt:view",
            "purchasing:invoice:view",
            "purchasing:invoice:create",
            "purchasing:invoice:void",
            "purchasing:payment:view",
            "purchasing:payment:create",
            "purchasing:payment:reverse",
            "purchasing:return:view",
            "purchasing:return:create",
            "purchasing:return:reverse",
            "purchasing:performance:view",
            "sales:invoice:view",
            "sales:invoice:void",
            "sales:invoice:writeoff",
            "sales:creditnote:issue",
            "sales:return:view",
            "sales:return:process",
            "finance:receipt:view",
            "finance:receipt:post",
            "finance:receipt:reverse",
            "sales:statements:view",
            "sales:statements:run",
            "sales:creditcontrol:view",
            "sales:creditcontrol:manage",
            "sales:reminder:suggest",
            "sales:reminder:release",
            "accounting:bank:view",
            "accounting:bank:edit",
            "accounting:bank:reveal",
            "accounting:reconciliation:view",
            "accounting:reconciliation:run",
            "accounting:reconciliation:finalise",
            "planning:forecast:view",
            "planning:policy:view",
            "planning:suggestion:view",
            "reports:view",
            "reports:financial:view",
            "reports:operational:view",
            "reports:export",
        }
    ),
    OPERATIONS_CODE: frozenset(
        {
            "dashboard:view",
            "identity:self",
            "documents:view",
            "documents:emailing:view",
            "documents:emailing:send",
            "catalog:uom:view",
            "catalog:uom:edit",
            "catalog:product:view",
            "catalog:product:edit",
            "catalog:supplier-price:edit",
            "warehouse:warehouse:view",
            "warehouse:warehouse:edit",
            "warehouse:location:view",
            "warehouse:location:edit",
            "inventory:view",
            "inventory:count:create",
            "inventory:count:execute",
            "inventory:count:view",
            "inventory:count:edit",
            "inventory:count:cancel",
            "inventory:stock:view",
            "inventory:stock:post",
            "inventory:stock:adjust",
            "inventory:lot:view",
            "inventory:lot:create",
            "stock:post",
            "stock:adjust",
            "stock:transfer",
            "purchasing:view",
            "approvals:request",
            # decide() needs approvals:decide as well as the document-type
            # approve scope (planned-po release), or Ops approve buttons are dead.
            "approvals:decide",
            "purchasing:order:view",
            "purchasing:order:create",
            "purchasing:order:edit",
            "purchasing:order:confirm",
            "purchasing:order:cancel",
            "purchasing:order:close",
            "accounting:dimension:override",
            "charges:override",
            "purchasing:planned_po:create",
            "purchasing:planned_po:view",
            "purchasing:planned_po:edit",
            "purchasing:planned_po:cancel",
            "purchasing:planned_po:release",
            "purchasing:receipt:view",
            "purchasing:receipt:create",
            "purchasing:receipt:reverse",
            "purchasing:invoice:view",
            "purchasing:invoice:create",
            "purchasing:payment:view",
            "purchasing:return:view",
            "purchasing:return:create",
            "purchasing:performance:view",
            "sales:view",
            "sales:order:view",
            "sales:order:create",
            "sales:order:edit",
            "sales:fulfilment-method:view",
            "sales:fulfilment-method:edit",
            "sales:order:confirm",
            "sales:order:acknowledge",
            "sales:order:cancel",
            "sales:order:close",
            "partners:customer:hold",
            "sales:shipment:create",
            "sales:shipment:view",
            "sales:invoice:view",
            "sales:invoice:issue",
            "sales:creditnote:issue",
            "sales:return:view",
            "sales:return:process",
            "sales:statements:view",
            "sales:statements:run",
            "sales:creditcontrol:view",
            "sales:reminder:suggest",
            "sales:allocation:view",
            "sales:allocation:allocate",
            "sales:allocation:release",
            "warehouse:pick:view",
            "warehouse:pick:execute",
            "warehouse:ship:dispatch",
            "sales:pricing:view",
            "sales:pricing:edit",
            "charges:definition:view",
            "partners:view",
            "partners:supplier:view",
            "partners:supplier:edit",
            "partners:customer:view",
            "partners:customer:edit",
            "partners:customer-group:view",
            "partners:customer-group:edit",
            "partners:payment-term:view",
            "partners:payment-term:edit",
            "partners:payment-method:view",
            "partners:payment-method:edit",
            # Masked bank-account list only, for the payment picker (feature
            # 13): no edit, no reveal, no reconciliation scopes.
            "accounting:bank:view",
            # Payment runs are read-only for Operations (feature 24): no
            # propose/pay/cancel scopes.
            "accounting:payment:view",
            "planning:forecast:view",
            "planning:forecast:edit",
            "planning:forecast:import",
            "planning:policy:view",
            "planning:policy:edit",
            "planning:suggestion:view",
            "planning:suggestion:review",
            "reports:view",
            "reports:operational:view",
            "reports:export",
        }
    ),
    SUPERVISOR_CODE: frozenset(
        {
            "dashboard:view",
            "identity:self",
            "documents:view",
            "documents:emailing:view",
            "catalog:uom:view",
            "catalog:product:view",
            "warehouse:warehouse:view",
            "warehouse:location:view",
            "inventory:view",
            "inventory:count:approve",
            "inventory:count:view",
            "inventory:count:cancel",
            "inventory:stock:view",
            "inventory:stock:post",
            "inventory:lot:view",
            "inventory:lot:edit",
            "inventory:lot:override",
            "purchasing:receipt:view",
            "purchasing:receipt:reverse",
            "purchasing:invoice:view",
            "purchasing:payment:view",
            "purchasing:return:view",
            "purchasing:performance:view",
            "sales:invoice:view",
            "sales:return:view",
            "sales:statements:view",
            "sales:creditcontrol:view",
            "sales:creditcontrol:manage",
            "sales:allocation:view",
            "sales:shipment:view",
            "warehouse:pick:view",
            "approvals:view",
            "approvals:decide",
            "stock:post",
            "purchasing:view",
            "purchasing:planned_po:view",
            "purchasing:planned_po:release",
            "sales:view",
            "sales:order:view",
            "sales:fulfilment-method:view",
            "sales:pricing:view",
            "partners:view",
            "partners:supplier:view",
            "partners:customer:view",
            "partners:customer-group:view",
            "partners:payment-term:view",
            "partners:payment-method:view",
            "accounting:account:view",
            "accounting:journal:view",
            "accounting:settings:view",
            "accounting:settings:edit",
            "accounting:period:close",
            "accounting:period:reopen",
            "accounting:vat:view",
            "accounting:currency:view",
            "accounting:determination:view",
            "accounting:determination:simulate",
            "accounting:template:view",
            "accounting:recurring:view",
            "accounting:dimension:view",
            "accounting:dimension:value:view",
            "accounting:budget:view",
            "charges:definition:view",
            "planning:forecast:view",
            "planning:policy:view",
            "planning:suggestion:view",
            "reports:view",
            "reports:operational:view",
        }
    ),
    VIEWER_CODE: frozenset(
        {
            "dashboard:view",
            "identity:self",
            "documents:view",
            "documents:emailing:view",
            "catalog:uom:view",
            "catalog:product:view",
            "warehouse:warehouse:view",
            "warehouse:location:view",
            "inventory:view",
            "inventory:stock:view",
            "inventory:lot:view",
            "purchasing:view",
            "purchasing:receipt:view",
            "purchasing:invoice:view",
            "purchasing:payment:view",
            "purchasing:return:view",
            "purchasing:performance:view",
            "sales:view",
            "sales:order:view",
            "sales:fulfilment-method:view",
            "sales:invoice:view",
            "sales:return:view",
            "finance:receipt:view",
            "sales:allocation:view",
            "sales:shipment:view",
            "warehouse:pick:view",
            "sales:pricing:view",
            "partners:view",
            "partners:supplier:view",
            "partners:customer:view",
            "partners:customer-group:view",
            "partners:payment-term:view",
            "partners:payment-method:view",
            "accounting:view",
            "accounting:account:view",
            "accounting:journal:view",
            "accounting:settings:view",
            "accounting:vat:view",
            "accounting:currency:view",
            "accounting:determination:view",
            "accounting:bank:view",
            "accounting:reconciliation:view",
            "planning:forecast:view",
            "planning:policy:view",
            "planning:suggestion:view",
            "reports:view",
            "reports:operational:view",
        }
    ),
    BREAK_GLASS_CODE: frozenset(item.code for item in PERMISSION_CATALOGUE)
    - BREAK_GLASS_WITHHELD_PERMISSIONS,
    # Exactly the four query-writer scopes (QRY-01): no other seeded bundle
    # holds them, and the role requires MFA (ROLE_DEFINITIONS below).
    REPORTING_CODE: QUERY_REPORT_PERMISSIONS,
}

ROLE_DEFINITIONS: tuple[dict[str, object], ...] = (
    {
        "code": ADMINISTRATOR_CODE,
        "name": "Administrator",
        "description": "Full configuration access. MFA is required.",
        "requires_mfa": True,
        "is_break_glass": False,
        "is_system": True,
    },
    {
        "code": FINANCE_CODE,
        "name": "Finance",
        "description": "Accounting, payment and banking access. MFA is required.",
        "requires_mfa": True,
        "is_break_glass": False,
        "is_system": True,
    },
    {
        "code": OPERATIONS_CODE,
        "name": "Operations",
        "description": "Purchasing, sales and stock entry.",
        "requires_mfa": False,
        "is_break_glass": False,
        "is_system": True,
    },
    {
        "code": SUPERVISOR_CODE,
        "name": "Supervisor",
        "description": "Approve stock counts and review operational work.",
        "requires_mfa": False,
        "is_break_glass": False,
        "is_system": True,
    },
    {
        "code": VIEWER_CODE,
        "name": "Viewer",
        "description": "Read-only access to operational data.",
        "requires_mfa": False,
        "is_break_glass": False,
        "is_system": True,
    },
    {
        "code": BREAK_GLASS_CODE,
        "name": "Break glass",
        "description": "Explicit, time-bound emergency access. Always audited.",
        "requires_mfa": True,
        "is_break_glass": True,
        "is_system": True,
    },
    {
        "code": REPORTING_CODE,
        "name": "Reporting",
        "description": (
            "Query report writer access (feature 22). MFA is required; "
            "unassigned until an administrator grants it."
        ),
        "requires_mfa": True,
        "is_break_glass": False,
        "is_system": True,
    },
)

ROLE_PERMISSION_BUNDLES: dict[str, frozenset[str]] = _ROLE_PERMISSIONS

PERMISSION_CATALOGUE_VERSION = "2026-12-30.23"

assert {definition.code for definition in PERMISSION_CATALOGUE} >= BREAK_GLASS_WITHHELD_PERMISSIONS


def is_sensitive_permission(scope: str) -> bool:
    """Return whether exercising ``scope`` requires a verified MFA factor.

    Matching the prefixes rather than the seeded catalogue means a custom or
    stale permission row in a sensitive family still requires MFA.
    """

    return any(
        scope == prefix or scope.startswith(prefix) for prefix in SENSITIVE_PERMISSION_PREFIXES
    )


def ensure_not_break_glass(actor: ActorContext, action: str) -> None:
    """Reject permanent access changes made under time-bound break-glass (X-18)."""

    if actor.is_break_glass:
        raise PermissionDeniedError(
            "Break-glass access cannot change users, roles or grants.",
            details={
                "policy": "no_break_glass_identity_mutation",
                "action": action,
            },
        )


@dataclass(frozen=True)
class ApprovalDocumentPolicy:
    """The permissions a document type uses around its approval gate."""

    document_type: str
    label: str
    create_permission: str
    approve_permission: str


APPROVAL_DOCUMENT_POLICIES: dict[str, ApprovalDocumentPolicy] = {
    "PURCHASE_ORDER": ApprovalDocumentPolicy(
        "PURCHASE_ORDER",
        "Purchase order confirmation",
        "purchasing:order:create",
        "purchasing:order:approve",
    ),
    "SALES_ORDER": ApprovalDocumentPolicy(
        "SALES_ORDER",
        "Sales order confirmation",
        "sales:order:create",
        "sales:order:approve",
    ),
    "PLANNED_PURCHASE_ORDER": ApprovalDocumentPolicy(
        "PLANNED_PURCHASE_ORDER",
        "Planned purchase order release",
        "purchasing:planned_po:create",
        "purchasing:planned_po:release",
    ),
    "STOCK_COUNT": ApprovalDocumentPolicy(
        "STOCK_COUNT",
        "Stock count approval",
        "inventory:count:create",
        "inventory:count:approve",
    ),
}

EVENT_DOCUMENT_TYPES: frozenset[str] = frozenset(
    {
        "GOODS_RECEIPT",
        "GRN",
        "STOCK_MOVEMENT",
        "STOCK_ADJUSTMENT",
        "STOCK_TRANSFER",
        "JOURNAL",
        "PURCHASE_INVOICE",
        "SALES_INVOICE",
        "CREDIT_NOTE",
        "SUPPLIER_PAYMENT",
        "CUSTOMER_PAYMENT",
        "PAYMENT",
        "WRITE_OFF",
    }
)

assert frozenset(APPROVAL_DOCUMENT_POLICIES) == frozenset(APPROVAL_DOCUMENT_TYPES)

PUBLIC_ROUTES: frozenset[str] = frozenset(
    {
        "/",
        "/api/v1/health",
        "/api/v1/ready",
        "/api/v1/auth/sign-in",
        "/api/v1/auth/sign-out",
        "/api/v1/auth/session",
        "/api/v1/auth/mfa/verify",
        # On-screen text only: the sign-in page is shown in the user's language.
        "/api/v1/labels/text/{language}",
    }
)

DOCS_ROUTES: frozenset[str] = frozenset(
    {
        "/openapi.json",
        "/docs",
        "/docs/oauth2-redirect",
        "/redoc",
    }
)
