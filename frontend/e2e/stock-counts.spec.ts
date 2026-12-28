import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const WAREHOUSE_MAIN_ID = "00000000-0000-0000-0000-000000005001";
const WAREHOUSE_NORTH_ID = "00000000-0000-0000-0000-000000005002";
const LOCATION_A1_ID = "00000000-0000-0000-0000-000000005101";
const LOCATION_QA_ID = "00000000-0000-0000-0000-000000005102";
const LOCATION_A2_ID = "00000000-0000-0000-0000-000000005103";
const LOCATION_B1_ID = "00000000-0000-0000-0000-000000005104";
const PRODUCT_1_ID = "00000000-0000-0000-0000-000000006001";
const PRODUCT_2_ID = "00000000-0000-0000-0000-000000006002";
const PRODUCT_SERIAL_ID = "00000000-0000-0000-0000-000000006003";
const PRODUCT_LOT_ID = "00000000-0000-0000-0000-000000006004";
const DOCUMENT_1_ID = "00000000-0000-0000-0000-000000007001";
const SESSION_DRAFT_ID = "00000000-0000-0000-0000-000000008001";
const SESSION_COUNTING_ID = "00000000-0000-0000-0000-000000008002";
const SESSION_SUBMITTED_ID = "00000000-0000-0000-0000-000000008003";
const SESSION_APPROVED_ID = "00000000-0000-0000-0000-000000008004";
const SESSION_POSTED_ID = "00000000-0000-0000-0000-000000008005";
const NEW_SESSION_ID = "00000000-0000-0000-0000-000000008099";
const NEW_LINE_ID = "00000000-0000-0000-0000-000000008199";
const LOT_ID = "00000000-0000-0000-0000-000000009001";
const SERIAL_LOT_ID = "00000000-0000-0000-0000-000000009002";

// No inventory:count:approve: the blind counter session used by most tests.
const COUNTER_PERMISSIONS = [
  "dashboard:view",
  "inventory:count:view",
  "inventory:count:create",
  "inventory:count:execute",
  "inventory:count:cancel",
  "inventory:stock:view",
];

// Approver sees snapshots while counting; approve/reject need re-auth.
const FULL_PERMISSIONS = [
  ...COUNTER_PERMISSIONS,
  "inventory:count:approve",
];

const BASE_USER = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  explicitPermissions: [],
  locationScope: null,
  theme: "standard" as const,
  themeMode: "dark" as const,
  density: "comfy" as const,
  breakGlass: [],
  reauthenticatedUntil: null,
};

function authUser(permissions: string[]): AuthUser {
  return { ...BASE_USER, permissions };
}

function wireUser(user: AuthUser) {
  return {
    id: user.id,
    login: user.login,
    display_name: user.displayName,
    role: user.role,
    roles: user.roles,
    permissions: user.permissions,
    explicit_permissions: user.explicitPermissions,
    location_scope: user.locationScope,
    theme: user.theme,
    theme_mode: user.themeMode,
    break_glass: [],
    reauthenticated_until: null,
  };
}

async function mockSession(page: Page, permissions: string[]) {
  const body = JSON.stringify({
    status: "authenticated",
    user: wireUser(authUser(permissions)),
  });
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body }),
  );
  await page.route("**/api/v1/auth/preferences", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body }),
  );
  await page.route("**/api/v1/auth/sign-out", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
}

type Row = Record<string, unknown>;

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function errorJson(route: Route, status: number, code: string, message: string) {
  return json(
    route,
    { error: { code, message, details: null, request_id: "req-test" } },
    status,
  );
}

function bodyJson(route: Route): Row {
  try {
    return route.request().postDataJSON() as Row;
  } catch {
    return {};
  }
}

function pageSlice(rows: Row[], url: URL): Row {
  const page = Number(url.searchParams.get("page") ?? "1") || 1;
  const pageSize = Number(url.searchParams.get("page_size") ?? "20") || 20;
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      page_size: pageSize,
      total: rows.length,
      pages: Math.max(1, Math.ceil(rows.length / pageSize)),
    },
  };
}

// ---------------------------------------------------------------------------
// Master data + lots + one stock document (for the posted STA link)
// ---------------------------------------------------------------------------

const WAREHOUSES = [
  {
    id: WAREHOUSE_MAIN_ID,
    code: "MAIN",
    name: "Main Warehouse",
    address: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: WAREHOUSE_NORTH_ID,
    code: "NORTH",
    name: "North Warehouse",
    address: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

function locationRow(
  id: string,
  warehouseId: string,
  code: string,
  name: string | null,
  locationType: string,
) {
  return {
    id,
    warehouse_id: warehouseId,
    code,
    name,
    zone: "A",
    rack: "01",
    shelf: "03",
    capacity_weight_kg: null,
    capacity_volume_m3: null,
    is_virtual: ["DAMAGED", "QC_HOLD", "IN_TRANSIT"].includes(locationType),
    location_type: locationType,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const LOCATIONS = [
  locationRow(LOCATION_A1_ID, WAREHOUSE_MAIN_ID, "A-01-03", "Picking bay", "STANDARD"),
  locationRow(LOCATION_A2_ID, WAREHOUSE_MAIN_ID, "A-02-01", "Reserve bay", "STANDARD"),
  locationRow(LOCATION_QA_ID, WAREHOUSE_MAIN_ID, "QA-HOLD", "Quarantine", "QC_HOLD"),
  locationRow(LOCATION_B1_ID, WAREHOUSE_NORTH_ID, "B-01-01", "North bay", "STANDARD"),
];

function productRow(
  id: string,
  sku: string,
  description: string,
  tracking: { lot?: boolean; serial?: boolean } = {},
) {
  return {
    id,
    sku,
    description,
    category_id: "00000000-0000-0000-0000-000000006101",
    category_code: "BEA",
    category_name: "Bearings",
    type_id: "00000000-0000-0000-0000-000000006102",
    type_code: "FIN",
    type_name: "Finished",
    uom_id: "00000000-0000-0000-0000-000000006103",
    retail_price: "6.95",
    wac: "4.8200",
    lead_time_days: 7,
    net_weight_kg: "0.120",
    gross_weight_kg: "0.150",
    unit_volume_m3: "0.001",
    lot_tracked: tracking.lot ?? false,
    lot_policy: null,
    serial_tracked: tracking.serial ?? false,
    expiry_tracked: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const PRODUCTS = [
  productRow(PRODUCT_1_ID, "FG-001-01", "Industrial Bearing 6204"),
  productRow(PRODUCT_2_ID, "FG-001-02", "Sealed Bearing 6205"),
  productRow(PRODUCT_SERIAL_ID, "SER-001", "Serialised Motor", { serial: true }),
  productRow(PRODUCT_LOT_ID, "LT-001", "Lot Tracked Widget", { lot: true }),
];

const LOTS = [
  {
    id: LOT_ID,
    product_id: PRODUCT_LOT_ID,
    lot_number: "LOT-2026-01",
    serial_number: null,
    expiry_date: null,
    received_date: "2026-03-01",
    status: "SELLABLE",
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-03-01T09:00:00Z",
    updated_at: "2026-03-01T09:00:00Z",
  },
  {
    id: SERIAL_LOT_ID,
    product_id: PRODUCT_SERIAL_ID,
    lot_number: null,
    serial_number: "SN-001",
    expiry_date: null,
    received_date: "2026-03-01",
    status: "SELLABLE",
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-03-01T09:00:00Z",
    updated_at: "2026-03-01T09:00:00Z",
  },
];

const STOCK_DOCUMENT = {
  id: DOCUMENT_1_ID,
  document_number: "STM-2026-900",
  document_type: "ADJUST",
  status: "POSTED",
  warehouse_id: WAREHOUSE_MAIN_ID,
  source_type: "STOCK_COUNT",
  source_id: SESSION_POSTED_ID,
  source_document_number: "SC-2026-005",
  reason: "Stock count SC-2026-005",
  reverses_id: null,
  reversed_by_id: null,
  journal_entry_id: null,
  version: 1,
  created_by: "MSBUK1",
  created_at: "2026-04-01T09:00:00Z",
  updated_at: "2026-04-01T09:00:00Z",
  lines: [
    {
      id: "00000000-0000-0000-0000-000000007211",
      line_number: 1,
      product_id: PRODUCT_1_ID,
      source_location_id: null,
      destination_location_id: LOCATION_A1_ID,
      quantity: "9.5000",
      counted_quantity: "9.5000",
      unit_cost: "4.8200",
      lot_id: null,
      dimensions: [],
    },
  ],
};

async function mockMasterData(page: Page) {
  await page.route("**/api/v1/warehouses**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/warehouses") {
      return json(route, pageSlice(WAREHOUSES as unknown as Row[], url));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/locations**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/locations") {
      const warehouseId = url.searchParams.get("warehouse_id");
      const rows = warehouseId
        ? LOCATIONS.filter((row) => row.warehouse_id === warehouseId)
        : LOCATIONS;
      return json(route, pageSlice(rows as unknown as Row[], url));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, pageSlice(PRODUCTS as unknown as Row[], url));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/lots**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET") {
      const productId = url.searchParams.get("product_id");
      const rows = productId
        ? LOTS.filter((row) => row.product_id === productId)
        : LOTS;
      return json(route, pageSlice(rows as unknown as Row[], url));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/stock/documents/**", async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      /^\/api\/v1\/stock\/documents\/[^/]+$/.test(url.pathname)
    ) {
      return json(route, STOCK_DOCUMENT);
    }
    return route.fallback();
  });
  await page.route("**/api/v1/records/**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, {
        data: [],
        pagination: { page: 1, page_size: 20, total: 0, pages: 1 },
      });
    }
    return route.fallback();
  });
}

// ---------------------------------------------------------------------------
// Stateful stock-count mock with server-side blind presenting (mirrors the
// backend single presenter: approver holders OR submitted sessions see the
// snapshot; everyone else gets null snapshot/variance fields while counting)
// ---------------------------------------------------------------------------

interface SessionRow {
  id: string;
  document_number: string;
  warehouse_id: string;
  warehouse_code: string;
  status: string;
  scope_location_ids: string[];
  scope_product_ids: string[] | null;
  snapshot_at: string | null;
  submitted_at: string | null;
  approval_id: string | null;
  stock_document_id: string | null;
  variance_value_at_submit: string | null;
  skipped_blank_line_ids: string[];
  cancelled_by: string | null;
  cancelled_by_user_id: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  version: number;
  created_by: string;
  created_by_user_id: string | null;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

interface LineRow {
  id: string;
  stock_count_id: string;
  product_id: string;
  product_sku: string;
  product_description: string;
  location_id: string;
  location_code: string;
  lot_id: string | null;
  lot_number: string | null;
  serial_number: string | null;
  snapshot_qty: string;
  counted_quantity: string | null;
  note: string | null;
  counted_by: string | null;
  counted_by_user_id: string | null;
  counted_at: string | null;
  expected_at_submit: string | null;
  variance_at_submit: string | null;
  variance_value_at_submit: string | null;
  expected_at_posting: string | null;
  variance_at_posting: string | null;
  allocated_at_submit: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

interface ApprovalRow {
  id: string;
  document_type: string;
  document_id: string;
  status: string;
  requested_by: string;
  requested_at: string;
  document_created_by_user_id: string | null;
  decided_by: string | null;
  decided_at: string | null;
  threshold: string;
  value: string;
  reason: string | null;
  decision_reason: string | null;
}

interface CountsState {
  permissions: string[];
  sessions: Map<string, SessionRow>;
  lines: Map<string, LineRow[]>;
  approvals: Map<string, ApprovalRow[]>;
  createBody: Row | null;
  addLineBody: Row | null;
  putBodies: Map<string, Row>;
  decideBodies: Row[];
  cancelBody: Row | null;
  postBody: Row | null;
  reauthenticated: boolean;
  lastIfMatch: string | null;
}

function decSub(a: string, b: string): string {
  return (Number(a) - Number(b)).toFixed(4);
}

function decMul2(a: string): string {
  return (Number(a) * 2).toFixed(4);
}

function lineId(sessionBase: number, index: number): string {
  const n = 8100 + sessionBase * 10 + index;
  return `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
}

function makeLines(
  sessionId: string,
  base: number,
  countedPreset: boolean,
): LineRow[] {
  const stamp = "2026-04-01T10:00:00Z";
  const common = {
    stock_count_id: sessionId,
    note: null,
    counted_by_user_id: null,
    expected_at_submit: null,
    variance_at_submit: null,
    variance_value_at_submit: null,
    expected_at_posting: null,
    variance_at_posting: null,
    allocated_at_submit: null,
    version: 1,
    created_at: stamp,
    updated_at: stamp,
  };
  return [
    {
      ...common,
      id: lineId(base, 1),
      product_id: PRODUCT_1_ID,
      product_sku: "FG-001-01",
      product_description: "Industrial Bearing 6204",
      location_id: LOCATION_A1_ID,
      location_code: "A-01-03",
      lot_id: null,
      lot_number: null,
      serial_number: null,
      snapshot_qty: "10.0000",
      counted_quantity: countedPreset ? "9.5000" : null,
      counted_by: countedPreset ? "MSBUK1" : null,
      counted_at: countedPreset ? stamp : null,
      allocated_at_submit: "10.0000",
    },
    {
      ...common,
      id: lineId(base, 2),
      product_id: PRODUCT_2_ID,
      product_sku: "FG-001-02",
      product_description: "Sealed Bearing 6205",
      location_id: LOCATION_A1_ID,
      location_code: "A-01-03",
      lot_id: null,
      lot_number: null,
      serial_number: null,
      snapshot_qty: "5.0000",
      counted_quantity: null,
      counted_by: null,
      counted_at: null,
    },
    {
      ...common,
      id: lineId(base, 3),
      product_id: PRODUCT_SERIAL_ID,
      product_sku: "SER-001",
      product_description: "Serialised Motor",
      location_id: LOCATION_A1_ID,
      location_code: "A-01-03",
      lot_id: SERIAL_LOT_ID,
      lot_number: null,
      serial_number: "SN-001",
      snapshot_qty: "1.0000",
      counted_quantity: null,
      counted_by: null,
      counted_at: null,
    },
    {
      ...common,
      id: lineId(base, 4),
      product_id: PRODUCT_1_ID,
      product_sku: "FG-001-01",
      product_description: "Industrial Bearing 6204",
      location_id: LOCATION_A2_ID,
      location_code: "A-02-01",
      lot_id: null,
      lot_number: null,
      serial_number: null,
      snapshot_qty: "2.0000",
      counted_quantity: "2.0000",
      counted_by: "COUNTER1",
      counted_at: stamp,
    },
  ];
}

function freeze(session: SessionRow, lines: LineRow[]) {
  let total = 0;
  for (const line of lines) {
    if (line.counted_quantity === null) {
      continue;
    }
    line.expected_at_submit = line.snapshot_qty;
    line.variance_at_submit = decSub(line.counted_quantity, line.snapshot_qty);
    line.variance_value_at_submit = decMul2(line.variance_at_submit);
    total += Number(line.variance_value_at_submit);
  }
  session.variance_value_at_submit = total.toFixed(4);
}

function clearFrozen(session: SessionRow, lines: LineRow[]) {
  for (const line of lines) {
    line.expected_at_submit = null;
    line.variance_at_submit = null;
    line.variance_value_at_submit = null;
    line.expected_at_posting = null;
    line.variance_at_posting = null;
    line.allocated_at_submit = null;
  }
  session.variance_value_at_submit = null;
  session.submitted_at = null;
}

function sessionRow(
  id: string,
  number: string,
  status: string,
  overrides: Partial<SessionRow> = {},
): SessionRow {
  return {
    id,
    document_number: number,
    warehouse_id: WAREHOUSE_MAIN_ID,
    warehouse_code: "MAIN",
    status,
    scope_location_ids: [LOCATION_A1_ID, LOCATION_A2_ID],
    scope_product_ids: null,
    snapshot_at: null,
    submitted_at: null,
    approval_id: null,
    stock_document_id: null,
    variance_value_at_submit: null,
    skipped_blank_line_ids: [],
    cancelled_by: null,
    cancelled_by_user_id: null,
    cancelled_at: null,
    cancellation_reason: null,
    version: 1,
    created_by: "MSBUK1",
    created_by_user_id: "00000000-0000-0000-0000-000000000001",
    updated_by: "MSBUK1",
    created_at: "2026-04-01T09:00:00Z",
    updated_at: "2026-04-01T09:30:00Z",
    ...overrides,
  };
}

function approvalRow(
  id: string,
  session: SessionRow,
  status: string,
  decidedBy: string | null = null,
  decisionReason: string | null = null,
): ApprovalRow {
  return {
    id,
    document_type: "STOCK_COUNT",
    document_id: session.id,
    status,
    requested_by: "MSBUK1",
    requested_at: "2026-04-01T11:00:00Z",
    document_created_by_user_id: "00000000-0000-0000-0000-000000000001",
    decided_by: decidedBy,
    decided_at: decidedBy ? "2026-04-01T12:00:00Z" : null,
    threshold: "0.0000",
    value: session.variance_value_at_submit ?? "0.0000",
    reason: `Stock count ${session.document_number} approval`,
    decision_reason: decisionReason,
  };
}

function freshState(permissions: string[]): CountsState {
  const sessions = new Map<string, SessionRow>();
  const lines = new Map<string, LineRow[]>();
  const approvals = new Map<string, ApprovalRow[]>();

  const draft = sessionRow(SESSION_DRAFT_ID, "SC-2026-001", "DRAFT");
  const counting = sessionRow(SESSION_COUNTING_ID, "SC-2026-002", "COUNTING", {
    snapshot_at: "2026-04-01T10:00:00Z",
  });
  const submitted = sessionRow(
    SESSION_SUBMITTED_ID,
    "SC-2026-003",
    "SUBMITTED",
    {
      snapshot_at: "2026-04-01T10:00:00Z",
      submitted_at: "2026-04-01T11:00:00Z",
      version: 3,
    },
  );
  const approved = sessionRow(
    SESSION_APPROVED_ID,
    "SC-2026-004",
    "APPROVED",
    {
      snapshot_at: "2026-04-01T10:00:00Z",
      submitted_at: "2026-04-01T11:00:00Z",
      version: 4,
    },
  );
  const posted = sessionRow(SESSION_POSTED_ID, "SC-2026-005", "POSTED", {
    snapshot_at: "2026-04-01T10:00:00Z",
    submitted_at: "2026-04-01T11:00:00Z",
    stock_document_id: DOCUMENT_1_ID,
    version: 5,
  });

  for (const [session, base, preset] of [
    [draft, 1, false],
    [counting, 2, false],
    [submitted, 3, true],
    [approved, 4, true],
    [posted, 5, true],
  ] as const) {
    sessions.set(session.id, session);
    lines.set(session.id, makeLines(session.id, base, preset));
  }
  for (const session of [submitted, approved, posted]) {
    const sessionLines = lines.get(session.id) ?? [];
    freeze(session, sessionLines);
    for (const line of sessionLines) {
      line.allocated_at_submit =
        line.id === lineId(session === submitted ? 3 : session === approved ? 4 : 5, 1)
          ? "10.0000"
          : line.allocated_at_submit;
    }
  }
  const submittedApproval = approvalRow(
    "00000000-0000-0000-0000-000000009501",
    submitted,
    "PENDING",
  );
  submitted.approval_id = submittedApproval.id;
  approvals.set(submitted.id, [submittedApproval]);
  const approvedApproval = approvalRow(
    "00000000-0000-0000-0000-000000009502",
    approved,
    "APPROVED",
    "APPROVER1",
    "Counts checked and agreed",
  );
  approved.approval_id = approvedApproval.id;
  approvals.set(approved.id, [approvedApproval]);
  const postedApproval = approvalRow(
    "00000000-0000-0000-0000-000000009503",
    posted,
    "APPROVED",
    "APPROVER1",
    "Counts checked and agreed",
  );
  posted.approval_id = postedApproval.id;
  approvals.set(posted.id, [postedApproval]);

  return {
    permissions,
    sessions,
    lines,
    approvals,
    createBody: null,
    addLineBody: null,
    putBodies: new Map(),
    decideBodies: [],
    cancelBody: null,
    postBody: null,
    reauthenticated: false,
    lastIfMatch: null,
  };
}

function showSnapshot(state: CountsState, session: SessionRow): boolean {
  return (
    state.permissions.includes("inventory:count:approve") ||
    session.submitted_at !== null
  );
}

function presentSession(state: CountsState, session: SessionRow): Row {
  const sessionLines = state.lines.get(session.id) ?? [];
  const show = showSnapshot(state, session);
  return {
    ...session,
    variance_value_at_submit: show ? session.variance_value_at_submit : null,
    counted_line_count: sessionLines.filter(
      (line) => line.counted_quantity !== null,
    ).length,
    blank_line_count: sessionLines.filter(
      (line) => line.counted_quantity === null,
    ).length,
  } as unknown as Row;
}

function presentLine(state: CountsState, session: SessionRow, line: LineRow): Row {
  const show = showSnapshot(state, session);
  return {
    ...line,
    snapshot_qty: show ? line.snapshot_qty : null,
    expected_at_submit: show ? line.expected_at_submit : null,
    variance_at_submit: show ? line.variance_at_submit : null,
    variance_value_at_submit: show ? line.variance_value_at_submit : null,
    expected_at_posting: show ? line.expected_at_posting : null,
    variance_at_posting: show ? line.variance_at_posting : null,
    allocated_exceeds_counted:
      line.allocated_at_submit !== null &&
      line.counted_quantity !== null &&
      Number(line.allocated_at_submit) > Number(line.counted_quantity),
  } as unknown as Row;
}

function etagOf(session: SessionRow): string {
  return `"${session.version}"`;
}

function touch(session: SessionRow) {
  session.version += 1;
  session.updated_at = "2026-04-02T10:00:00Z";
}

async function mockCounts(page: Page, state: CountsState) {
  await page.route("**/api/v1/auth/reauthenticate", async (route) => {
    if (route.request().method() === "POST") {
      state.reauthenticated = true;
      return json(route, { reauthenticated_until: "2026-04-02T12:00:00Z" });
    }
    return route.fallback();
  });

  await page.route("**/api/v1/stock-counts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    const base = /^\/api\/v1\/stock-counts$/;
    const detail = path.match(
      /^\/api\/v1\/stock-counts\/([^/]+)(?:\/(lines|approvals|start|submit|approve|reject|cancel|post)(?:\/([^/]+))?)?$/,
    );

    // Create.
    if (method === "POST" && base.test(path)) {
      const body = bodyJson(route);
      state.createBody = body;
      const created = sessionRow(NEW_SESSION_ID, "SC-2026-099", "DRAFT", {
        warehouse_id: String(body.warehouse_id ?? WAREHOUSE_MAIN_ID),
        scope_location_ids: (body.scope_location_ids as string[]) ?? [
          LOCATION_A1_ID,
        ],
        scope_product_ids:
          (body.scope_product_ids as string[] | undefined) ?? null,
      });
      state.sessions.set(created.id, created);
      state.lines.set(created.id, []);
      state.approvals.set(created.id, []);
      return json(route, presentSession(state, created), 201, etagOf(created));
    }

    // List.
    if (method === "GET" && base.test(path)) {
      const warehouseId = url.searchParams.get("warehouse_id");
      const status = url.searchParams.get("status");
      let rows = [...state.sessions.values()];
      if (warehouseId) {
        rows = rows.filter((row) => row.warehouse_id === warehouseId);
      }
      if (status) {
        rows = rows.filter((row) => row.status === status);
      }
      const presented = rows.map(
        (row) => presentSession(state, row) as unknown as Row,
      );
      return json(route, pageSlice(presented, url));
    }

    if (!detail) {
      return route.fallback();
    }
    const sessionId = detail[1] ?? "";
    const action = detail[2];
    const lineIdParam = detail[3];
    const session = state.sessions.get(sessionId);
    if (!session) {
      return errorJson(route, 404, "not_found", "Stock count not found.");
    }
    const sessionLines = state.lines.get(sessionId) ?? [];

    // Get one (lazy approval sync is a no-op in the mock).
    if (method === "GET" && !action) {
      return json(route, presentSession(state, session), 200, etagOf(session));
    }

    // Lines list.
    if (method === "GET" && action === "lines") {
      let rows = [...sessionLines];
      const locationId = url.searchParams.get("location_id");
      const productId = url.searchParams.get("product_id");
      const counted = url.searchParams.get("counted");
      if (locationId) {
        rows = rows.filter((row) => row.location_id === locationId);
      }
      if (productId) {
        rows = rows.filter((row) => row.product_id === productId);
      }
      if (counted === "only") {
        rows = rows.filter((row) => row.counted_quantity !== null);
      }
      if (counted === "missing") {
        rows = rows.filter((row) => row.counted_quantity === null);
      }
      const presented = rows.map(
        (row) => presentLine(state, session, row) as unknown as Row,
      );
      return json(route, pageSlice(presented, url));
    }

    // Add line.
    if (method === "POST" && action === "lines" && !lineIdParam) {
      const body = bodyJson(route);
      state.addLineBody = body;
      if (session.status !== "COUNTING") {
        return errorJson(route, 422, "unprocessable", "Lines can only be added while COUNTING.");
      }
      const product = PRODUCTS.find(
        (row) => row.id === String(body.product_id),
      );
      const location = LOCATIONS.find(
        (row) => row.id === String(body.location_id),
      );
      const lot = LOTS.find((row) => row.id === String(body.lot_id ?? ""));
      const counted =
        body.counted_quantity === undefined || body.counted_quantity === null
          ? null
          : String(body.counted_quantity);
      const line: LineRow = {
        id: NEW_LINE_ID,
        stock_count_id: sessionId,
        product_id: String(body.product_id),
        product_sku: product?.sku ?? String(body.product_id),
        product_description: product?.description ?? String(body.product_id),
        location_id: String(body.location_id),
        location_code: location?.code ?? "",
        lot_id: (body.lot_id as string | undefined) ?? null,
        lot_number: lot?.lot_number ?? null,
        serial_number: lot?.serial_number ?? null,
        snapshot_qty: "0.0000",
        counted_quantity: counted,
        note: (body.note as string | undefined) ?? null,
        counted_by: counted ? "MSBUK1" : null,
        counted_by_user_id: counted
          ? "00000000-0000-0000-0000-000000000001"
          : null,
        counted_at: counted ? "2026-04-02T10:00:00Z" : null,
        expected_at_submit: null,
        variance_at_submit: null,
        variance_value_at_submit: null,
        expected_at_posting: null,
        variance_at_posting: null,
        allocated_at_submit: null,
        version: 1,
        created_at: "2026-04-02T10:00:00Z",
        updated_at: "2026-04-02T10:00:00Z",
      };
      sessionLines.push(line);
      state.lines.set(sessionId, sessionLines);
      return json(route, presentLine(state, session, line), 201);
    }

    // Put one counted quantity.
    if (method === "PUT" && action === "lines" && lineIdParam) {
      const body = bodyJson(route);
      state.putBodies.set(lineIdParam, body);
      const line = sessionLines.find((row) => row.id === lineIdParam);
      if (!line) {
        return errorJson(route, 404, "not_found", "Stock count line not found.");
      }
      line.counted_quantity = String(body.counted_quantity);
      line.counted_by = "MSBUK1";
      line.counted_by_user_id = "00000000-0000-0000-0000-000000000001";
      line.counted_at = "2026-04-02T10:00:00Z";
      if (typeof body.note === "string") {
        line.note = body.note;
      }
      line.version += 1;
      return json(route, presentLine(state, session, line));
    }

    // Session transitions all require the current ETag as If-Match.
    if (method === "POST" && action && action !== "lines") {
      const ifMatch = request.headers()["if-match"] ?? null;
      state.lastIfMatch = ifMatch;
      if (ifMatch !== etagOf(session)) {
        return errorJson(route, 409, "conflict", "ETag mismatch.");
      }
      const body = bodyJson(route);

      if (action === "start") {
        session.status = "COUNTING";
        session.snapshot_at = "2026-04-02T10:00:00Z";
        touch(session);
        return json(route, presentSession(state, session), 200, etagOf(session));
      }

      if (action === "submit") {
        freeze(session, sessionLines);
        session.submitted_at = "2026-04-02T10:05:00Z";
        session.status = "SUBMITTED";
        const history = state.approvals.get(sessionId) ?? [];
        const pending = approvalRow(
          `00000000-0000-0000-0000-0000000095${String(history.length).padStart(2, "0")}`,
          session,
          "PENDING",
        );
        history.push(pending);
        state.approvals.set(sessionId, history);
        session.approval_id = pending.id;
        touch(session);
        return json(route, presentSession(state, session), 200, etagOf(session));
      }

      if (action === "approve" || action === "reject") {
        state.decideBodies.push(body);
        if (!state.reauthenticated) {
          return errorJson(
            route,
            403,
            "reauthentication_required",
            "Re-authentication required.",
          );
        }
        const history = state.approvals.get(sessionId) ?? [];
        const pending = [...history]
          .reverse()
          .find((row) => row.status === "PENDING");
        if (action === "approve") {
          if (pending) {
            pending.status = "APPROVED";
            pending.decided_by = "APPROVER1";
            pending.decided_at = "2026-04-02T11:00:00Z";
            pending.decision_reason = String(body.reason ?? "");
          }
          session.status = "APPROVED";
        } else {
          if (pending) {
            pending.status = "REJECTED";
            pending.decided_by = "APPROVER1";
            pending.decided_at = "2026-04-02T11:00:00Z";
            pending.decision_reason = String(body.reason ?? "");
          }
          clearFrozen(session, sessionLines);
          session.status = "COUNTING";
        }
        touch(session);
        return json(route, presentSession(state, session), 200, etagOf(session));
      }

      if (action === "cancel") {
        state.cancelBody = body;
        const reason = String(body.reason ?? "").trim();
        if (reason === "") {
          return errorJson(route, 422, "unprocessable", "A reason is required to cancel a stock count.");
        }
        session.status = "CANCELLED";
        session.cancellation_reason = reason;
        session.cancelled_by = "MSBUK1";
        session.cancelled_at = "2026-04-02T10:00:00Z";
        touch(session);
        return json(route, presentSession(state, session), 200, etagOf(session));
      }

      if (action === "post") {
        state.postBody = body;
        const blanks = sessionLines.filter(
          (line) => line.counted_quantity === null,
        );
        session.skipped_blank_line_ids = blanks.map((line) => line.id);
        for (const line of sessionLines) {
          if (line.counted_quantity !== null) {
            line.expected_at_posting = line.expected_at_submit ?? line.snapshot_qty;
            line.variance_at_posting =
              line.variance_at_submit ??
              decSub(line.counted_quantity, line.snapshot_qty);
          }
        }
        session.status = "POSTED";
        session.stock_document_id = DOCUMENT_1_ID;
        touch(session);
        return json(route, presentSession(state, session), 200, etagOf(session));
      }
    }

    // Approvals history.
    if (method === "GET" && action === "approvals") {
      const rows = (state.approvals.get(sessionId) ?? []).map(
        (row) => row as unknown as Row,
      );
      return json(route, pageSlice(rows, url));
    }

    return route.fallback();
  });
}

async function setup(page: Page, permissions: string[]): Promise<CountsState> {
  const state = freshState(permissions);
  await mockSession(page, permissions);
  await mockMasterData(page);
  await mockCounts(page, state);
  return state;
}

async function decideWithReauth(
  page: Page,
  kind: "APPROVE" | "REJECT",
  reason: string,
) {
  const dialog = page.getByRole("dialog");
  await dialog.locator("#count-decision-reason").fill(reason);
  await dialog.getByRole("button", { name: `[ ${kind} ]` }).click();
  // First attempt is refused until the user re-authenticates.
  await expect(
    page.getByRole("heading", { name: "Re-authenticate" }),
  ).toBeVisible();
  await page.locator("#reauth-password").fill("secret");
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText(/RE-AUTHENTICATED/)).toBeVisible();
  // The decision dialog is still open: record the decision again.
  await dialog.getByRole("button", { name: `[ ${kind} ]` }).click();
}

test("count list renders sessions with status, scope and variance", async ({
  page,
}) => {
  await setup(page, FULL_PERMISSIONS);

  await page.goto("/inventory/counts");

  await expect(
    page.getByRole("heading", { name: "STOCK COUNTS" }).first(),
  ).toBeVisible();
  await expect(page.getByText("SC-2026-001")).toBeVisible();
  await expect(page.getByText("SC-2026-002")).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Draft" }).first()).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Counting" }).first()).toBeVisible();
  await expect(page.getByText("2 locations · All products").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "New count" })).toBeVisible();
});

test("create flow posts warehouse, sellable + ticked virtual locations and a product subset", async ({
  page,
}) => {
  const state = await setup(page, FULL_PERMISSIONS);

  await page.goto("/inventory/counts/new");
  await expect(
    page.getByRole("heading", { name: "NEW STOCK COUNT" }),
  ).toBeVisible();
  await expect(page.getByText(/WAREHOUSE IS REQUIRED/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "[ CREATE COUNT SESSION ]" }),
  ).toBeDisabled();

  await page.locator("#count-warehouse").selectOption(WAREHOUSE_MAIN_ID);
  await expect(page.locator(`#count-location-${LOCATION_A1_ID}`)).toBeChecked();
  await expect(page.locator(`#count-location-${LOCATION_QA_ID}`)).not.toBeChecked();

  await page.locator(`#count-location-${LOCATION_QA_ID}`).check();
  await page.getByRole("button", { name: "[ ADD PRODUCT ]" }).click();
  const picker = page.getByRole("dialog");
  await picker.getByPlaceholder("SEARCH SKU OR DESCRIPTION").fill("FG-001-01");
  await picker
    .getByRole("row")
    .filter({ hasText: "Industrial Bearing 6204" })
    .click();
  await expect(page.getByText("FG-001-01 · Industrial Bearing 6204")).toBeVisible();

  await page.getByRole("button", { name: "[ CREATE COUNT SESSION ]" }).click();

  await expect.poll(() => state.createBody).not.toBeNull();
  const body = state.createBody as Row;
  expect(body.warehouse_id).toBe(WAREHOUSE_MAIN_ID);
  const locationIds = body.scope_location_ids as string[];
  expect(locationIds).toContain(LOCATION_A1_ID);
  expect(locationIds).toContain(LOCATION_A2_ID);
  expect(locationIds).toContain(LOCATION_QA_ID);
  expect(locationIds).not.toContain(LOCATION_B1_ID);
  expect(body.scope_product_ids).toEqual([PRODUCT_1_ID]);
  await expect(page).toHaveURL(new RegExp(`/inventory/counts/${NEW_SESSION_ID}$`));
  await expect(
    page.getByRole("heading", { name: "SC-2026-099" }),
  ).toBeVisible();
  await expect(page.locator(".status-pill", { hasText: "Draft" }).first()).toBeVisible();
});

test("detail DRAFT start counting opens the sheet", async ({ page }) => {
  const state = await setup(page, COUNTER_PERMISSIONS);

  await page.goto(`/inventory/counts/${SESSION_DRAFT_ID}`);
  await expect(page.getByText("NOT STARTED")).toBeVisible();

  await page.getByRole("button", { name: "[ START COUNTING ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "START COUNTING" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "[ START COUNTING ]" }).click();

  await expect(page.locator(".status-pill", { hasText: "Counting" }).first()).toBeVisible();
  await expect(state.lastIfMatch).toBe('"1"');
  await expect(page.getByText(/BLIND COUNTING/)).toBeVisible();
  // Blind: no SNAPSHOT column header in the count sheet thead.
  await expect(
    page.locator(".doc-table thead").getByText("SNAPSHOT", { exact: true }),
  ).toHaveCount(0);
});

test("blind sheet: counted entry is a decimal string and serial FOUND sends 1", async ({
  page,
}) => {
  const state = await setup(page, COUNTER_PERMISSIONS);
  const line1 = lineId(2, 1);
  const serialLine = lineId(2, 3);

  await page.goto(`/inventory/counts/${SESSION_COUNTING_ID}`);
  await expect(page.getByText(/BLIND COUNTING/)).toBeVisible();
  await expect(
    page.locator(".doc-table thead").getByText("SNAPSHOT", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.locator(".doc-table thead").getByText("EXPECTED", { exact: true }),
  ).toHaveCount(0);
  // Location group headers carry loaded counted/total.
  await expect(page.getByText(/A-01-03/)).toBeVisible();

  const countedInput = page
    .getByLabel("Counted quantity for FG-001-01")
    .first();
  await countedInput.fill("9.5");
  await countedInput.press("Enter");

  await expect.poll(() => state.putBodies.get(line1)?.counted_quantity).toBe("9.5");

  await page
    .getByRole("group", { name: "Counted quantity for SER-001" })
    .getByRole("button", { name: "FOUND", exact: true })
    .click();
  await expect.poll(() => state.putBodies.get(serialLine)?.counted_quantity).toBe("1");
});

test("add line dialog posts a tracked lot line with a counted quantity", async ({
  page,
}) => {
  const state = await setup(page, COUNTER_PERMISSIONS);

  await page.goto(`/inventory/counts/${SESSION_COUNTING_ID}`);
  await page.getByRole("button", { name: "[ ADD LINE ]" }).first().click();

  const dialog = page.getByRole("dialog").filter({ hasText: "FOUND STOCK AT SNAPSHOT ZERO" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Browse product" }).click();
  const picker = page.getByRole("dialog").last();
  await picker.getByPlaceholder("SEARCH SKU OR DESCRIPTION").fill("LT-001");
  await picker
    .getByRole("row")
    .filter({ hasText: "Lot Tracked Widget" })
    .click();

  await dialog.locator("#count-add-location").selectOption(LOCATION_A2_ID);
  await expect(dialog.locator("#count-add-lot")).toBeVisible();
  await dialog.locator("#count-add-lot").selectOption(LOT_ID);
  await dialog.locator("#count-add-counted").fill("3");
  await dialog.getByRole("button", { name: "[ ADD LINE ]" }).click();

  await expect.poll(() => state.addLineBody).not.toBeNull();
  expect(state.addLineBody).toMatchObject({
    product_id: PRODUCT_LOT_ID,
    location_id: LOCATION_A2_ID,
    lot_id: LOT_ID,
    counted_quantity: "3",
  });
  await expect(dialog).toBeHidden();
  await expect(page.getByText("LOT-2026-01")).toBeVisible();
});

test("submit freezes variances and review columns appear", async ({ page }) => {
  const state = await setup(page, COUNTER_PERMISSIONS);

  await page.goto(`/inventory/counts/${SESSION_COUNTING_ID}`);
  // Count one line first so the submit summary has something counted beyond
  // the preset line in A-02-01.
  const countedInput = page
    .getByLabel("Counted quantity for FG-001-01")
    .first();
  await countedInput.fill("9.5");
  await countedInput.press("Enter");
  await expect.poll(() => state.putBodies.size).toBeGreaterThan(0);

  await page.getByRole("button", { name: "[ SUBMIT FOR APPROVAL ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/BLANK \(NOT COUNTED/)).toBeVisible();
  await dialog.getByRole("button", { name: "[ SUBMIT FOR APPROVAL ]" }).click();

  await expect(page.getByText("Submitted").first()).toBeVisible();
  const head = page.locator(".doc-table thead");
  await expect(head.getByText("SNAPSHOT", { exact: true })).toBeVisible();
  await expect(head.getByText("EXPECTED", { exact: true })).toBeVisible();
  await expect(head.getByText("VARIANCE", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "REVIEW" }),
  ).toBeVisible();
  await expect(page.getByText(/NOT COUNTED LINES/i)).toBeVisible();
  await expect(page.getByText(/ALLOCATED EXCEEDS COUNTED/i).first()).toBeVisible();
  await expect(page.getByText("Pending")).toBeVisible();
});

for (const density of ["comfy", "compact"]) {
  test(`count sheet columns never overlap in ${density} density (issue 111)`, async ({
    page,
  }) => {
    await setup(page, FULL_PERMISSIONS);
    // Counting has inputs; submitted adds the snapshot and variance columns.
    for (const id of [SESSION_COUNTING_ID, SESSION_SUBMITTED_ID]) {
      await page.goto(`/inventory/counts/${id}`);
      const table = page.locator(".doc-table");
      await expect(table).toContainText("Industrial Bearing 6204");
      await page
        .locator("html")
        .evaluate((root, value) => root.setAttribute("data-density", value), density);
      expect(await overlappingCells(table)).toEqual([]);
    }
  });
}

test("approve goes through re-authentication and unlocks posting", async ({
  page,
}) => {
  const state = await setup(page, FULL_PERMISSIONS);

  await page.goto(`/inventory/counts/${SESSION_SUBMITTED_ID}`);
  await expect(page.getByText("Submitted").first()).toBeVisible();

  await page.getByRole("button", { name: "[ APPROVE ]" }).click();
  await decideWithReauth(page, "APPROVE", "Counts checked and agreed");

  await expect.poll(() => state.decideBodies.length).toBe(2);
  expect(state.decideBodies[1]).toMatchObject({
    reason: "Counts checked and agreed",
  });
  await expect(page.locator(".status-pill", { hasText: "Approved" }).first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "[ POST VARIANCE ]" }),
  ).toBeVisible();
  await expect(page.getByText(/Counts checked and agreed/)).toBeVisible();
});

test("reject returns the count to counting for a recount", async ({ page }) => {
  const state = await setup(page, FULL_PERMISSIONS);

  await page.goto(`/inventory/counts/${SESSION_SUBMITTED_ID}`);
  await page.getByRole("button", { name: "[ REJECT ]" }).click();
  await decideWithReauth(page, "REJECT", "Recount the pick faces");

  await expect.poll(() => state.decideBodies.length).toBe(2);
  await expect(page.locator(".status-pill", { hasText: "Counting" }).first()).toBeVisible();
  await expect(page.getByText("Rejected")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "[ SUBMIT FOR APPROVAL ]" }),
  ).toBeVisible();
});

test("post variance ends POSTED with the adjustment document link", async ({
  page,
}) => {
  const state = await setup(page, FULL_PERMISSIONS);

  await page.goto(`/inventory/counts/${SESSION_APPROVED_ID}`);
  await page.getByRole("button", { name: "[ POST VARIANCE ]" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#count-post-reason")).toHaveValue(
    "Stock count SC-2026-004",
  );
  await dialog.getByRole("button", { name: "[ POST VARIANCE ]" }).click();

  await expect.poll(() => state.postBody).not.toBeNull();
  expect(state.postBody).toMatchObject({ reason: "Stock count SC-2026-004" });
  await expect(page.locator(".status-pill", { hasText: "Posted" }).first()).toBeVisible();
  await expect(page.getByText(/BLANK LINES WERE SKIPPED/i)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "VIEW ADJUSTMENT DOCUMENT" }).first(),
  ).toBeVisible();

  await page
    .getByRole("link", { name: "VIEW ADJUSTMENT DOCUMENT" })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/inventory/documents/${DOCUMENT_1_ID}$`));
  await expect(
    page.getByRole("heading", { name: "STM-2026-900" }),
  ).toBeVisible();
});

test("cancel with an empty reason is blocked client-side", async ({ page }) => {
  const state = await setup(page, FULL_PERMISSIONS);

  await page.goto(`/inventory/counts/${SESSION_DRAFT_ID}`);
  await page.getByRole("button", { name: "[ CANCEL COUNT ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "[ CANCEL COUNT ]" }),
  ).toBeDisabled();
  expect(state.cancelBody).toBeNull();

  await dialog.locator("#count-cancel-reason").fill("Opened in error");
  await dialog.getByRole("button", { name: "[ CANCEL COUNT ]" }).click();

  await expect.poll(() => state.cancelBody).not.toBeNull();
  expect(state.cancelBody).toMatchObject({ reason: "Opened in error" });
  await expect(page.locator(".status-pill", { hasText: "Cancelled" }).first()).toBeVisible();
});

test("denied without inventory:count:view", async ({ page }) => {
  await setup(page, ["dashboard:view"]);

  await page.goto("/inventory/counts");

  await page.waitForURL(/\/denied/);
  await expect(
    page.getByRole("heading", { name: "ACCESS DENIED" }),
  ).toBeVisible();
  await expect(page.getByText("inventory:count:view")).toBeVisible();
});
