import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";
import { overlappingCells } from "./column-overlap";

const USER_ID = "00000000-0000-0000-0000-000000000001";
const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const PRODUCT_2_ID = "00000000-0000-0000-0000-000000000302";
const WAREHOUSE_ID = "00000000-0000-0000-0000-000000000201";
const WAREHOUSE_2_ID = "00000000-0000-0000-0000-000000000202";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000000401";
const SUPPLIER_2_ID = "00000000-0000-0000-0000-000000000402";
const SUGGESTION_1_ID = "00000000-0000-0000-0000-000000000901";
const SUGGESTION_2_ID = "00000000-0000-0000-0000-000000000902";
const SUGGESTION_3_ID = "00000000-0000-0000-0000-000000000903";
const SUGGESTION_4_ID = "00000000-0000-0000-0000-000000000904";
const SUGGESTION_5_ID = "00000000-0000-0000-0000-000000000905";
const PPO_DRAFT_ID = "00000000-0000-0000-0000-000000001001";
const PPO_APPROVED_ID = "00000000-0000-0000-0000-000000001002";
const PPO_PENDING_ID = "00000000-0000-0000-0000-000000001003";
const PPO_ORDERED_ID = "00000000-0000-0000-0000-000000001004";
const APPROVAL_PENDING_ID = "00000000-0000-0000-0000-000000001101";
const APPROVAL_APPROVED_ID = "00000000-0000-0000-0000-000000001102";
const PO_ID = "00000000-0000-0000-0000-000000001201";
const RELEASED_PO = { id: PO_ID, document_number: "PO-2026-0042", version: 1 };

const BASE_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "catalog:product:edit",
  "catalog:uom:view",
  "warehouse:warehouse:view",
  "warehouse:location:view",
  "accounting:vat:view",
  "partners:supplier:view",
];

const FULL_PERMISSIONS = [
  ...BASE_PERMISSIONS,
  "planning:suggestion:view",
  "planning:suggestion:review",
  "purchasing:planned_po:view",
  "purchasing:planned_po:create",
  "purchasing:planned_po:edit",
  "purchasing:planned_po:cancel",
  "purchasing:planned_po:release",
  "approvals:view",
  "approvals:decide",
  "purchasing:order:view",
];

const BASE_USER = {
  id: USER_ID,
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

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function errorBody(message: string, code = "unprocessable", details: unknown = null) {
  return { error: { code, message, details, request_id: "test-req" } };
}

type MockRecord = Record<string, unknown>;

function productRow(id: string, sku: string, description: string): MockRecord {
  return {
    id,
    sku,
    description,
    category_id: "00000000-0000-0000-0000-000000000501",
    category_code: "BEA",
    category_name: "Bearings",
    type_id: "00000000-0000-0000-0000-000000000601",
    type_code: "FIN",
    type_name: "Finished",
    uom_id: "00000000-0000-0000-0000-000000000101",
    retail_price: "6.95",
    wac: "4.8200",
    lead_time_days: 7,
    net_weight_kg: "0.120",
    gross_weight_kg: "0.150",
    unit_volume_m3: "0.001",
    lot_tracked: false,
    lot_policy: null,
    serial_tracked: false,
    sales_uom_id: null,
    sales_uom_conversion: null,
    vat_code_id: null,
    expiry_tracked: false,
    default_supplier_id: SUPPLIER_ID,
    is_active: true,
    version: 3,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-02T09:00:00Z",
    updated_at: "2026-01-03T14:22:00Z",
  };
}

const PRODUCTS = [
  productRow(PRODUCT_ID, "FG-001-01", "Industrial Bearing 6204"),
  productRow(PRODUCT_2_ID, "FG-001-02", "Industrial Bearing 6205"),
];

function warehouseRow(id: string, code: string, name: string): MockRecord {
  return {
    id,
    code,
    name,
    address: null,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const WAREHOUSES = [
  warehouseRow(WAREHOUSE_ID, "MAIN", "Main Warehouse"),
  warehouseRow(WAREHOUSE_2_ID, "NORTH", "North Warehouse"),
];

function supplierRow(id: string, code: string, name: string): MockRecord {
  return {
    id,
    code,
    name,
    is_active: true,
    payment_term_id: null,
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    currency: "GBP",
    email: null,
    phone: null,
    lead_time_days: 7,
    has_bank_details: false,
    account_number_masked: null,
    address_line1: null,
    address_line2: null,
    city: "Leeds",
    county: null,
    postcode: "LS1 1AA",
    country_code: "GB",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const SUPPLIERS = [
  supplierRow(SUPPLIER_ID, "NW-001", "Northwind Components"),
  supplierRow(SUPPLIER_2_ID, "ACME-002", "Acme Supplies"),
];

function suggestionRow(opts: {
  id: string;
  productId: string;
  warehouseId: string;
  supplierId: string | null;
  status: string;
  reason: string | null;
  recommended: string | null;
}): MockRecord {
  return {
    id: opts.id,
    product_id: opts.productId,
    warehouse_id: opts.warehouseId,
    supplier_id: opts.supplierId,
    status: opts.status,
    suppression_reason: opts.reason,
    sellable_on_hand: "45.0000",
    allocated: "10.0000",
    backordered: "0.0000",
    committed: "5.0000",
    on_order: "12.5000",
    inventory_position: "35.0000",
    rop_used: "50.0000",
    safety_stock: "25.0000",
    moq: "10.0000",
    order_multiple: "5.0000",
    lead_time_days: 7,
    forecast_period_type: "MONTH",
    forecast_period_start: "2027-01-01",
    forecast_quantity: "120.5000",
    recommended_qty: opts.recommended,
    generated_at: "2026-12-15T08:30:00Z",
    generated_by: "MSBUK1",
    horizon_as_at: "2026-12-15",
    available: "35.0000",
    no_supplier: opts.supplierId === null,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-12-15T08:30:00Z",
    updated_at: "2026-12-15T08:30:00Z",
  };
}

function seedSuggestions(): MockRecord[] {
  return [
    suggestionRow({
      id: SUGGESTION_1_ID,
      productId: PRODUCT_ID,
      warehouseId: WAREHOUSE_ID,
      supplierId: SUPPLIER_ID,
      status: "OPEN",
      reason: null,
      recommended: "65.0000",
    }),
    suggestionRow({
      id: SUGGESTION_2_ID,
      productId: PRODUCT_2_ID,
      warehouseId: WAREHOUSE_ID,
      supplierId: SUPPLIER_ID,
      status: "OPEN",
      reason: null,
      recommended: "20.0000",
    }),
    suggestionRow({
      id: SUGGESTION_3_ID,
      productId: PRODUCT_2_ID,
      warehouseId: WAREHOUSE_ID,
      supplierId: SUPPLIER_ID,
      status: "SUPPRESSED",
      reason: "PLANNED_PO_ACTIVE",
      recommended: null,
    }),
    suggestionRow({
      id: SUGGESTION_4_ID,
      productId: PRODUCT_ID,
      warehouseId: WAREHOUSE_2_ID,
      supplierId: null,
      status: "OPEN",
      reason: null,
      recommended: "20.0000",
    }),
    suggestionRow({
      id: SUGGESTION_5_ID,
      productId: PRODUCT_ID,
      warehouseId: WAREHOUSE_2_ID,
      supplierId: SUPPLIER_2_ID,
      status: "OPEN",
      reason: null,
      recommended: "0.0000",
    }),
  ];
}

let lineCounter = 2000;
function nextLineId(): string {
  lineCounter += 1;
  return `00000000-0000-0000-0000-${String(lineCounter).padStart(12, "0")}`;
}

function plannedLine(
  productId: string,
  quantity: string,
  requiredDate: string | null,
  estimated: string | null,
  sourceSuggestionId: string | null = null,
): MockRecord {
  return {
    id: nextLineId(),
    line_number: 1,
    product_id: productId,
    quantity,
    required_date: requiredDate,
    estimated_unit_cost: estimated,
    price_source: estimated ? "TYPED" : null,
    notes: null,
    source_suggestion_id: sourceSuggestionId,
  };
}

/** A typed price, or the agreed one the server finds when none is sent. */
function estimateOf(line: MockRecord) {
  return line.estimated_unit_cost
    ? { estimated_unit_cost: line.estimated_unit_cost, price_source: "TYPED" }
    : { estimated_unit_cost: "4.1000", price_source: "SUPPLIER_ITEM" };
}

interface PlannedSeed {
  id: string;
  number: string;
  status: string;
  version: number;
  supplierId: string;
  warehouseId: string;
  requestedDate: string | null;
  approvalId: string | null;
  releasedPoId: string | null;
  line: MockRecord;
}

function plannedRow(seed: PlannedSeed): MockRecord {
  return {
    id: seed.id,
    document_type: "PLANNED_PURCHASE_ORDER",
    document_number: seed.number,
    status: seed.status,
    version: seed.version,
    currency_code: "GBP",
    supplier_id: seed.supplierId,
    warehouse_id: seed.warehouseId,
    notes: null,
    requested_date: seed.requestedDate,
    approval_id: seed.approvalId,
    released_po_id: seed.releasedPoId,
    created_by_user_id: USER_ID,
    cancel_reason: null,
    cancelled_at: null,
    cancelled_by: null,
    lines: [seed.line],
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-12-15T09:00:00Z",
    updated_at: "2026-12-15T09:30:00Z",
  };
}

function approvalRow(opts: {
  id: string;
  plannedPoId: string;
  status: string;
  value: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
}): MockRecord {
  return {
    id: opts.id,
    document_type: "PLANNED_PURCHASE_ORDER",
    document_id: opts.plannedPoId,
    status: opts.status,
    requested_by: "MSBUK1",
    requested_at: "2026-12-15T09:45:00Z",
    document_created_by_user_id: USER_ID,
    decided_by: opts.decidedBy,
    decided_at: opts.decidedAt,
    threshold: "0.00",
    value: opts.value,
    reason: "PLEASE REVIEW",
    decision_reason: opts.decisionReason,
  };
}

interface State {
  suggestions: MockRecord[];
  plannedPos: MockRecord[];
  approvals: Map<string, MockRecord>;
  reauthenticated: boolean;
  convertBodies: Array<Record<string, unknown>>;
  createBodies: Array<Record<string, unknown>>;
  patchBodies: Array<Record<string, unknown>>;
  patchIfMatch: Array<string | undefined>;
  submitBodies: Array<Record<string, unknown>>;
  decideBodies: Array<Record<string, unknown>>;
  cancelBodies: Array<Record<string, unknown>>;
  plannedCounter: number;
  approvalCounter: number;
}

function seedPlannedPos(): MockRecord[] {
  return [
    plannedRow({
      id: PPO_DRAFT_ID,
      number: "PPO-2026-0001",
      status: "DRAFT",
      version: 2,
      supplierId: SUPPLIER_ID,
      warehouseId: WAREHOUSE_ID,
      requestedDate: "2027-01-15",
      approvalId: null,
      releasedPoId: null,
      line: plannedLine(PRODUCT_ID, "10.0000", "2027-01-10", "4.5000"),
    }),
    plannedRow({
      id: PPO_APPROVED_ID,
      number: "PPO-2026-0002",
      status: "APPROVED",
      version: 3,
      supplierId: SUPPLIER_2_ID,
      warehouseId: WAREHOUSE_2_ID,
      requestedDate: "2027-01-20",
      approvalId: APPROVAL_APPROVED_ID,
      releasedPoId: null,
      line: plannedLine(PRODUCT_2_ID, "5.0000", "2027-01-18", "9.9900"),
    }),
    plannedRow({
      id: PPO_PENDING_ID,
      number: "PPO-2026-0003",
      status: "DRAFT",
      version: 4,
      supplierId: SUPPLIER_ID,
      warehouseId: WAREHOUSE_ID,
      requestedDate: "2027-01-22",
      approvalId: APPROVAL_PENDING_ID,
      releasedPoId: null,
      line: plannedLine(PRODUCT_ID, "3.0000", "2027-01-21", "2.0000"),
    }),
    plannedRow({
      id: PPO_ORDERED_ID,
      number: "PPO-2026-0004",
      status: "ORDERED",
      version: 5,
      supplierId: SUPPLIER_ID,
      warehouseId: WAREHOUSE_ID,
      requestedDate: "2027-01-05",
      approvalId: APPROVAL_APPROVED_ID,
      releasedPoId: PO_ID,
      line: plannedLine(PRODUCT_ID, "7.0000", "2027-01-04", "4.5000"),
    }),
  ];
}

function pageEnvelope(rows: MockRecord[], url: URL) {
  const page = Number(url.searchParams.get("page") ?? "1");
  const pageSize = Number(url.searchParams.get("page_size") ?? "20");
  const total = rows.length;
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      page_size: pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

function approvalForPlanned(
  state: State,
  approvalId: string | null,
): MockRecord | null {
  if (!approvalId) return null;
  return state.approvals.get(approvalId) ?? null;
}

function plannedValue(row: MockRecord): string {
  let total = 0;
  for (const line of (row.lines as MockRecord[]) ?? []) {
    total +=
      Number(line.quantity ?? 0) * Number(line.estimated_unit_cost ?? 0);
  }
  return total.toFixed(2);
}

async function setup(page: Page, permissions: string[] = FULL_PERMISSIONS) {
  lineCounter = 2000;
  const state: State = {
    suggestions: seedSuggestions(),
    plannedPos: seedPlannedPos(),
    approvals: new Map<string, MockRecord>([
      [
        APPROVAL_PENDING_ID,
        approvalRow({
          id: APPROVAL_PENDING_ID,
          plannedPoId: PPO_PENDING_ID,
          status: "PENDING",
          value: "6.00",
          decidedBy: null,
          decidedAt: null,
          decisionReason: null,
        }),
      ],
      [
        APPROVAL_APPROVED_ID,
        approvalRow({
          id: APPROVAL_APPROVED_ID,
          plannedPoId: PPO_APPROVED_ID,
          status: "APPROVED",
          value: "49.95",
          decidedBy: "MSBUK1",
          decidedAt: "2026-12-15T09:50:00Z",
          decisionReason: "CHECKED",
        }),
      ],
    ]),
    reauthenticated: false,
    convertBodies: [],
    createBodies: [],
    patchBodies: [],
    patchIfMatch: [],
    submitBodies: [],
    decideBodies: [],
    cancelBodies: [],
    plannedCounter: 4,
    approvalCounter: 102,
  };

  const nextPlannedId = () => {
    state.plannedCounter += 1;
    return `00000000-0000-0000-0000-${String(1000 + state.plannedCounter).padStart(12, "0")}`;
  };
  const nextPlannedNumber = () =>
    `PPO-2026-${String(state.plannedCounter).padStart(4, "0")}`;

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1", "") || "/";
    const method = request.method();

    if (path === "/auth/session" || path === "/auth/preferences") {
      return json(route, {
        status: "authenticated",
        user: wireUser(authUser(permissions)),
      });
    }
    if (path === "/auth/sign-out") {
      return route.fulfill({ status: 204, body: "" });
    }
    if (path === "/auth/reauthenticate" && method === "POST") {
      state.reauthenticated = true;
      return json(route, { reauthenticated_until: "2026-12-15T11:00:00Z" });
    }
    if (path === "/health") {
      return json(route, { status: "ok" });
    }

    // --- Suggestions + convert (feature 19) ---
    if (path === "/planning/suggestions" && method === "GET") {
      let rows = state.suggestions;
      const status = url.searchParams.get("status");
      const warehouseId = url.searchParams.get("warehouse_id");
      const supplierId = url.searchParams.get("supplier_id");
      const noSupplier = url.searchParams.get("no_supplier");
      if (status) rows = rows.filter((r) => r.status === status);
      if (warehouseId) rows = rows.filter((r) => r.warehouse_id === warehouseId);
      if (supplierId) rows = rows.filter((r) => r.supplier_id === supplierId);
      if (noSupplier !== null) {
        rows = rows.filter((r) => String(r.no_supplier) === noSupplier);
      }
      return json(route, pageEnvelope(rows, url));
    }
    if (path === "/planning/suggestions/generate" && method === "POST") {
      return json(route, {
        horizon_as_at: "2026-12-15",
        open: 3,
        suppressed: 1,
        deleted_stale: 0,
        skipped_no_rop: 0,
      });
    }
    if (path === "/planning/suggestions/convert" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.convertBodies.push(body);
      const ids = (body.suggestion_ids as string[]) ?? [];
      const ineligible: Array<{ suggestion_id: string; reason: string }> = [];
      for (const id of ids) {
        const row = state.suggestions.find((r) => r.id === id);
        if (!row) {
          ineligible.push({ suggestion_id: id, reason: "not_found" });
        } else if (row.status !== "OPEN" && row.status !== "REVIEWED") {
          ineligible.push({
            suggestion_id: id,
            reason: `status_${String(row.status).toLowerCase()}`,
          });
        } else if (!row.supplier_id) {
          ineligible.push({ suggestion_id: id, reason: "no_supplier" });
        } else if (
          row.recommended_qty === null ||
          Number(row.recommended_qty) <= 0
        ) {
          ineligible.push({
            suggestion_id: id,
            reason: "missing_recommended_qty",
          });
        }
      }
      if (ineligible.length > 0) {
        return json(
          route,
          errorBody(
            "One or more suggestions cannot be converted; no planned purchase orders were created.",
            "unprocessable",
            {
              field: "suggestion_ids",
              ineligible_suggestion_ids: ineligible.map((i) => i.suggestion_id),
              ineligible,
            },
          ),
          422,
        );
      }
      const groups = new Map<string, MockRecord[]>();
      for (const id of ids) {
        const row = state.suggestions.find((r) => r.id === id);
        if (!row) continue;
        const key = `${String(row.supplier_id)}|${String(row.warehouse_id)}`;
        const group = groups.get(key) ?? [];
        group.push(row);
        groups.set(key, group);
      }
      const created: MockRecord[] = [];
      for (const groupRows of groups.values()) {
        const first = groupRows[0] as MockRecord;
        const id = nextPlannedId();
        const number = nextPlannedNumber();
        const newRow = plannedRow({
          id,
          number,
          status: "DRAFT",
          version: 1,
          supplierId: String(first.supplier_id),
          warehouseId: String(first.warehouse_id),
          requestedDate: null,
          approvalId: null,
          releasedPoId: null,
          line: plannedLine(
            String(first.product_id),
            String(first.recommended_qty),
            "2027-01-08",
            "4.5000",
            String(first.id),
          ),
        });
        newRow.lines = groupRows.map((suggestion, index) => ({
          ...plannedLine(
            String(suggestion.product_id),
            String(suggestion.recommended_qty),
            "2027-01-08",
            "4.5000",
            String(suggestion.id),
          ),
          line_number: index + 1,
        }));
        state.plannedPos = [newRow, ...state.plannedPos];
        for (const suggestion of groupRows) {
          suggestion.status = "CONVERTED";
          suggestion.version = Number(suggestion.version) + 1;
        }
        created.push({
          id,
          document_number: number,
          supplier_id: first.supplier_id,
          warehouse_id: first.warehouse_id,
          line_count: groupRows.length,
          suggestion_ids: groupRows.map((r) => r.id),
        });
      }
      return json(route, { planned_purchase_orders: created }, 201);
    }
    const reviewMatch = path.match(/^\/planning\/suggestions\/([^/]+)\/review$/);
    if (reviewMatch && method === "POST") {
      const row = state.suggestions.find((r) => r.id === reviewMatch[1]);
      if (!row) return json(route, errorBody("Suggestion not found.", "not_found"), 404);
      row.status = "REVIEWED";
      row.version = Number(row.version) + 1;
      return json(route, row, 200, `"${row.version}"`);
    }

    // --- Planned purchase orders (feature 19) ---
    if (path === "/planning/planned-pos" && method === "GET") {
      let rows = state.plannedPos;
      const supplierId = url.searchParams.get("supplier_id");
      const warehouseId = url.searchParams.get("warehouse_id");
      const status = url.searchParams.get("status");
      if (supplierId) rows = rows.filter((r) => r.supplier_id === supplierId);
      if (warehouseId) rows = rows.filter((r) => r.warehouse_id === warehouseId);
      if (status) rows = rows.filter((r) => r.status === status);
      return json(route, pageEnvelope(rows, url));
    }
    if (path === "/planning/planned-pos" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBodies.push(body);
      const id = nextPlannedId();
      const number = nextPlannedNumber();
      const bodyLines = (body.lines as MockRecord[]) ?? [];
      const row = plannedRow({
        id,
        number,
        status: "DRAFT",
        version: 1,
        supplierId: String(body.supplier_id),
        warehouseId: String(body.warehouse_id),
        requestedDate: (body.requested_date as string | null) ?? null,
        approvalId: null,
        releasedPoId: null,
        line: plannedLine(
          String(bodyLines[0]?.product_id ?? PRODUCT_ID),
          String(bodyLines[0]?.quantity ?? "0"),
          null,
          null,
        ),
      });
      row.notes = (body.notes as string | null) ?? null;
      row.lines = bodyLines.map((line, index) => ({
        id: nextLineId(),
        line_number: index + 1,
        product_id: line.product_id,
        quantity: line.quantity,
        required_date: line.required_date ?? null,
        ...estimateOf(line),
        notes: line.notes ?? null,
        source_suggestion_id: line.source_suggestion_id ?? null,
      }));
      state.plannedPos = [row, ...state.plannedPos];
      return json(route, row, 201, '"1"');
    }
    const plannedMatch = path.match(
      /^\/planning\/planned-pos\/([^/]+)(?:\/(submit|decide|cancel|release))?$/,
    );
    if (plannedMatch) {
      const row = state.plannedPos.find((r) => r.id === plannedMatch[1]);
      const action = plannedMatch[2] ?? null;
      if (!row) {
        return json(route, errorBody("Planned purchase order not found.", "not_found"), 404);
      }
      if (method === "GET" && !action) {
        return json(route, row, 200, `"${row.version}"`);
      }
      if (method === "PATCH" && !action) {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.patchBodies.push(body);
        state.patchIfMatch.push(request.headers()["if-match"]);
        const approval = approvalForPlanned(state, row.approval_id as string | null);
        if (row.status !== "DRAFT") {
          return json(
            route,
            errorBody(
              `A planned purchase order at status ${String(row.status)} cannot be edited.`,
              "conflict",
            ),
            409,
          );
        }
        if (approval?.status === "PENDING") {
          return json(
            route,
            errorBody(
              "A planned purchase order with a pending approval cannot be edited.",
              "conflict",
            ),
            409,
          );
        }
        if (body.supplier_id !== undefined) row.supplier_id = body.supplier_id;
        if (body.warehouse_id !== undefined) row.warehouse_id = body.warehouse_id;
        if (body.notes !== undefined) row.notes = body.notes;
        if (body.requested_date !== undefined) {
          row.requested_date = body.requested_date;
        }
        if (Array.isArray(body.lines)) {
          row.lines = (body.lines as MockRecord[]).map((line, index) => ({
            id: nextLineId(),
            line_number: index + 1,
            product_id: line.product_id,
            quantity: line.quantity,
            required_date: line.required_date ?? null,
            ...estimateOf(line),
            notes: line.notes ?? null,
            source_suggestion_id: line.source_suggestion_id ?? null,
          }));
        }
        row.version = Number(row.version) + 1;
        return json(route, row, 200, `"${row.version}"`);
      }
      if (method === "POST" && action === "submit") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.submitBodies.push(body);
        state.approvalCounter += 1;
        const approvalId = `00000000-0000-0000-0000-${String(1000 + state.approvalCounter).padStart(12, "0")}`;
        const approval = approvalRow({
          id: approvalId,
          plannedPoId: String(row.id),
          status: "PENDING",
          value: plannedValue(row),
          decidedBy: null,
          decidedAt: null,
          decisionReason: null,
        });
        approval.reason = body.reason;
        state.approvals.set(approvalId, approval);
        row.approval_id = approvalId;
        row.version = Number(row.version) + 1;
        return json(route, row, 200, `"${row.version}"`);
      }
      if (method === "POST" && action === "decide") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.decideBodies.push(body);
        if (!state.reauthenticated) {
          return json(
            route,
            errorBody(
              "Re-authentication is required for this action.",
              "reauthentication_required",
            ),
            403,
          );
        }
        const approval = approvalForPlanned(state, row.approval_id as string | null);
        if (approval) {
          approval.status = body.decision;
          approval.decided_by = "MSBUK1";
          approval.decided_at = "2026-12-15T10:05:00Z";
          approval.decision_reason = body.reason;
        }
        if (body.decision === "APPROVED") {
          row.status = "APPROVED";
        }
        row.version = Number(row.version) + 1;
        return json(route, row, 200, `"${row.version}"`);
      }
      if (method === "POST" && action === "cancel") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.cancelBodies.push(body);
        const approval = approvalForPlanned(state, row.approval_id as string | null);
        if (approval?.status === "PENDING") {
          return json(
            route,
            errorBody(
              "A planned purchase order with a pending approval cannot be cancelled.",
              "conflict",
            ),
            409,
          );
        }
        row.status = "CANCELLED";
        row.cancel_reason = body.reason;
        row.cancelled_at = "2026-12-15T10:10:00Z";
        row.cancelled_by = "MSBUK1";
        row.version = Number(row.version) + 1;
        return json(route, row, 200, `"${row.version}"`);
      }
      if (method === "POST" && action === "release") {
        if (row.status === "ORDERED") {
          return json(route, RELEASED_PO, 200, '"1"');
        }
        if (row.status !== "APPROVED") {
          return json(
            route,
            errorBody(
              `A planned purchase order at status ${String(row.status)} cannot be released; only APPROVED planned purchase orders can be released.`,
              "unprocessable",
            ),
            422,
          );
        }
        row.status = "ORDERED";
        row.released_po_id = PO_ID;
        row.version = Number(row.version) + 1;
        return json(route, RELEASED_PO, 200, '"1"');
      }
    }

    // --- Approval record lookup (feature 03) ---
    const approvalMatch = path.match(/^\/admin\/approvals\/([^/]+)$/);
    if (approvalMatch && method === "GET") {
      const record = state.approvals.get(approvalMatch[1] as string);
      if (!record) return json(route, errorBody("Approval not found.", "not_found"), 404);
      return json(route, record);
    }

    // --- Released PO lookup (feature 09) ---
    if (path === `/purchase-orders/${PO_ID}` && method === "GET") {
      return json(route, RELEASED_PO, 200, '"1"');
    }

    // --- Master data shared by the pickers ---
    if (path === "/products" && method === "GET") {
      return json(route, pageEnvelope(PRODUCTS, url));
    }
    if (path === "/warehouses" && method === "GET") {
      return json(route, pageEnvelope(WAREHOUSES, url));
    }
    if (path === "/suppliers" && method === "GET") {
      return json(route, pageEnvelope(SUPPLIERS, url));
    }
    if (method === "GET") {
      return json(route, pageEnvelope([], url));
    }
    return json(route, errorBody("Not mocked in planned-pos spec.", "not_found"), 404);
  });

  return state;
}

async function pickFirstPickerRow(page: Page) {
  await page.locator(".picker-table tbody tr").first().click();
}

test("suggestions convert excludes ineligible rows and converts the eligible group", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/planning/suggestions");

  await expect(
    page.getByRole("heading", { name: "Reorder suggestions" }),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: `Select ${SUGGESTION_3_ID}` }),
  ).toBeDisabled();
  await expect(
    page.getByRole("checkbox", { name: `Select ${SUGGESTION_4_ID}` }),
  ).toBeDisabled();
  await expect(
    page.getByRole("checkbox", { name: `Select ${SUGGESTION_5_ID}` }),
  ).toBeDisabled();
  await expect(
    page.getByRole("checkbox", { name: `Select ${SUGGESTION_1_ID}` }),
  ).toBeEnabled();

  // Toggle-all picks only the two eligible same-group suggestions.
  await page.getByRole("checkbox", { name: "Select all rows" }).check();
  await expect(page.getByTestId("suggestion-convert-bar")).toContainText(
    "Selected 2",
  );

  await page
    .getByTestId("suggestion-convert-bar")
    .getByRole("button", { name: "Convert" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Convert suggestions" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText(
    "one draft planned PO per supplier and warehouse",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Convert" })
    .click();

  await expect(
    page.getByText(/Converted: created 1 planned PO \(PPO-2026-0005\)/).first(),
  ).toBeVisible();
  await expect(page.getByTestId(`suggestion-status-${SUGGESTION_1_ID}`)).toContainText(
    "Converted",
  );
  await expect(page.getByTestId(`suggestion-status-${SUGGESTION_2_ID}`)).toContainText(
    "Converted",
  );
  const ids = (state.convertBodies[0]?.suggestion_ids as string[]) ?? [];
  expect(ids).toHaveLength(2);
  expect(ids).toContain(SUGGESTION_1_ID);
  expect(ids).toContain(SUGGESTION_2_ID);
});

test("planned PO list renders rows with status pills and links to the detail", async ({ page }) => {
  await setup(page);
  await page.goto("/planning/planned-pos");

  await expect(
    page.getByRole("heading", { name: "Planned purchase orders" }),
  ).toBeVisible();
  await expect(page.getByTestId("horizon-banner")).toContainText(
    "Past actuals immutable",
  );
  await expect(page.getByTestId(`planned-po-link-${PPO_DRAFT_ID}`)).toContainText(
    "PPO-2026-0001",
  );
  await expect(page.getByTestId(`planned-po-status-${PPO_DRAFT_ID}`)).toContainText(
    "Draft",
  );
  await expect(
    page.getByTestId(`planned-po-status-${PPO_APPROVED_ID}`),
  ).toContainText("Approved");
  await expect(page.getByText("NW-001").first()).toBeVisible();

  await page.getByTestId(`planned-po-link-${PPO_DRAFT_ID}`).click();
  await expect(page).toHaveURL(new RegExp(`/planning/planned-pos/${PPO_DRAFT_ID}$`));
  await expect(
    page.getByRole("heading", { name: "PPO-2026-0001" }),
  ).toBeVisible();
});

test("manual create posts decimal-string lines and lands on the new DRAFT", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/planning/planned-pos");
  await page.getByRole("link", { name: "New planned PO" }).click();
  await expect(
    page.getByRole("heading", { name: "New planned PO" }),
  ).toBeVisible();

  await page.getByTestId("planned-po-supplier-display").click();
  await expect(page.getByRole("heading", { name: "Select supplier" })).toBeVisible();
  await pickFirstPickerRow(page);

  await page.getByTestId("planned-po-warehouse-display").click();
  await expect(page.getByRole("heading", { name: "Select warehouse" })).toBeVisible();
  await pickFirstPickerRow(page);

  await page.locator("#planned-po-requested-date").fill("2027-02-01");

  await page.locator("#planned-po-line-0-product").click();
  await expect(page.getByRole("heading", { name: "Select product" })).toBeVisible();
  await pickFirstPickerRow(page);

  await page.locator("#planned-po-line-0-quantity").fill("12.5000");
  await page.locator("#planned-po-line-0-required-date").fill("2027-02-05");
  await page.locator("#planned-po-line-0-estimated-cost").fill("4.5000");
  await page.locator("#planned-po-line-0-note").fill("FIRST ORDER");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText("Planned PO created.").first()).toBeVisible();
  await expect(page).toHaveURL(/\/planning\/planned-pos\/00000000-0000-0000-0000-000000001005$/);
  expect(state.createBodies[0]).toMatchObject({
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    requested_date: "2027-02-01",
    notes: null,
    lines: [
      {
        product_id: PRODUCT_ID,
        quantity: "12.5000",
        required_date: "2027-02-05",
        estimated_unit_cost: "4.5000",
        notes: "FIRST ORDER",
      },
    ],
  });
});

test("DRAFT edit saves with a PATCH carrying the loaded ETag", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/planning/planned-pos/${PPO_DRAFT_ID}`);
  await expect(
    page.getByRole("heading", { name: "PPO-2026-0001" }),
  ).toBeVisible();

  await page.locator("#planned-po-line-0-quantity").fill("25.5000");
  await page.locator("#planned-po-notes").fill("UPDATED NOTE");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText("Planned PO saved.").first()).toBeVisible();
  expect(state.patchIfMatch[0]).toBe('"2"');
  expect(state.patchBodies[0]).toMatchObject({
    supplier_id: SUPPLIER_ID,
    warehouse_id: WAREHOUSE_ID,
    notes: "UPDATED NOTE",
    lines: [{ product_id: PRODUCT_ID, quantity: "25.5000" }],
  });
});

test("planned line columns never overlap on a draft (issue 111)", async ({ page }) => {
  await setup(page);
  await page.goto(`/planning/planned-pos/${PPO_DRAFT_ID}`);
  await expect(page.locator("#planned-po-line-0-product")).toHaveValue(/FG-001-01/);
  for (const density of ["comfy", "compact"]) {
    await page
      .locator("html")
      .evaluate((root, value) => root.setAttribute("data-density", value), density);
    expect(await overlappingCells(page.locator(".doc-table"))).toEqual([]);
  }
});

test("submit blocks a short reason client-side, then shows the PENDING state", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/planning/planned-pos/${PPO_DRAFT_ID}`);
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(
    page.getByRole("heading", { name: "Submit for approval" }),
  ).toBeVisible();

  await page.locator("#planned-po-submit-reason").fill("ab");
  await expect(page.getByTestId("planned-po-submit-reason-hint")).toContainText(
    "at least 3 characters",
  );
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Submit" }),
  ).toBeDisabled();

  await page.locator("#planned-po-submit-reason").fill("READY TO ORDER");
  await page.getByRole("dialog").getByRole("button", { name: "Submit" }).click();

  await expect(page.getByText("Submitted for approval.").first()).toBeVisible();
  await expect(page.getByTestId("planned-po-pending-banner")).toBeVisible();
  await expect(page.getByTestId("planned-po-approval-status")).toContainText("Pending");
  await expect(page.locator("#planned-po-line-0-quantity")).toHaveCount(0);
  await expect(page.getByTestId("planned-po-supplier-display")).toBeDisabled();
  expect(state.submitBodies[0]).toMatchObject({ reason: "READY TO ORDER" });
});

test("approve goes through the re-authentication dialog and flips to APPROVED", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/planning/planned-pos/${PPO_PENDING_ID}`);
  await expect(page.getByTestId("planned-po-approval-status")).toContainText("Pending");
  await expect(page.locator("#planned-po-line-0-quantity")).toHaveCount(0);
  await expect(page.getByTestId("planned-po-supplier-display")).toBeDisabled();

  await page.getByRole("button", { name: "Approve" }).click();
  await expect(
    page.getByRole("heading", { name: "Decide planned PO" }),
  ).toBeVisible();
  await page.locator("#planned-po-decision-reason").fill("CHECKED AND APPROVED");
  await page
    .getByRole("button", { name: "Record decision" })
    .click();

  await expect(
    page.getByRole("heading", { name: "Re-authenticate" }),
  ).toBeVisible();
  await page.locator("#reauth-password").fill("secret-password");
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(
    page.getByText("Re-authenticated. Record the decision again.").first(),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Record decision" })
    .click();
  await expect(page.getByText("Approval decision recorded.").first()).toBeVisible();
  await expect(page.getByTestId("planned-po-detail-status")).toContainText("Approved");
  await expect(page.getByTestId("planned-po-approval-status")).toContainText("Approved");
  await expect(page.getByRole("button", { name: "Release" })).toBeVisible();
  expect(state.decideBodies).toHaveLength(2);
  expect(state.decideBodies[1]).toMatchObject({
    decision: "APPROVED",
    reason: "CHECKED AND APPROVED",
  });
});

test("release confirms with a preview, then shows ORDERED and the PO link", async ({ page }) => {
  await setup(page);
  await page.goto(`/planning/planned-pos/${PPO_APPROVED_ID}`);
  await expect(page.getByTestId("planned-po-approved-banner")).toBeVisible();

  await page.getByRole("button", { name: "Release" }).click();
  await expect(
    page.getByRole("heading", { name: "Release planned PO" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("ACME-002");
  await expect(page.getByRole("dialog")).toContainText("FG-001-02");
  await expect(page.getByRole("dialog")).toContainText(
    "PO number will be assigned when it is entered",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Release" })
    .click();

  await expect(page.getByText("Released onto PO-2026-0042.").first()).toBeVisible();
  await expect(page.getByTestId("planned-po-detail-status")).toContainText("Ordered");
  const link = page.getByTestId("planned-po-released-link");
  await expect(link).toContainText("PO-2026-0042");
  await expect(link).toHaveAttribute("href", new RegExp(`/purchasing/purchase-orders/${PO_ID}$`));
});

test("cancel requires a reason and lands on the CANCELLED banner", async ({ page }) => {
  const state = await setup(page);
  await page.goto(`/planning/planned-pos/${PPO_DRAFT_ID}`);

  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByRole("heading", { name: "Cancel planned PO" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Cancel planned PO" }),
  ).toBeDisabled();

  await page.getByRole("dialog").locator("input").fill("NO LONGER NEEDED");
  await page.getByRole("button", { name: "Cancel planned PO" }).click();

  await expect(page.getByText("Planned PO cancelled.").first()).toBeVisible();
  await expect(page.getByTestId("planned-po-detail-status")).toContainText("Cancelled");
  await expect(page.getByTestId("planned-po-cancelled-banner")).toContainText(
    "NO LONGER NEEDED",
  );
  expect(state.cancelBodies[0]).toMatchObject({ reason: "NO LONGER NEEDED" });
});

test("planned-pos route denies a session without the planned PO view scope", async ({ page }) => {
  await setup(page, [
    ...BASE_PERMISSIONS,
    "planning:suggestion:view",
    "planning:suggestion:review",
  ]);
  await page.goto("/planning/planned-pos");

  await expect(page).toHaveURL(/\/denied/);
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
});

test("a blank estimate is found on save and shows where it came from (SIT-04)", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto(`/planning/planned-pos/${PPO_DRAFT_ID}`);
  const cost = page.locator("#planned-po-line-0-estimated-cost");
  await cost.fill("");
  await expect(page.getByText("Looked up on save")).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(cost).toHaveValue("4.1000");
  const source = page.getByTestId("planned-po-line-0-price-source");
  await expect(source).toHaveText("Supplier item");
  const lines = state.patchBodies[0]?.lines as MockRecord[];
  expect(lines[0]).toMatchObject({ estimated_unit_cost: null });
  expect(lines[0]).toHaveProperty("id");

  // Typing a price replaces it.
  await cost.fill("3.95");
  await expect(source).toHaveText("Typed");
});
