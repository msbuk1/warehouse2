import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";
const PRODUCT_2_ID = "00000000-0000-0000-0000-000000000302";
const PRODUCT_3_ID = "00000000-0000-0000-0000-000000000303";
const PRODUCT_4_ID = "00000000-0000-0000-0000-000000000304";
const PRODUCT_INACTIVE_ID = "00000000-0000-0000-0000-000000000305";
const CUSTOMER_ID = "00000000-0000-0000-0000-000000000401";
const CUSTOMER_2_ID = "00000000-0000-0000-0000-000000000402";
const CATEGORY_ID = "00000000-0000-0000-0000-000000000501";
const CATEGORY_2_ID = "00000000-0000-0000-0000-000000000502";
const TYPE_ID = "00000000-0000-0000-0000-000000000601";
const TYPE_2_ID = "00000000-0000-0000-0000-000000000602";
const PRICE_LIST_ID = "00000000-0000-0000-0000-000000000701";
const NEW_PRICE_LIST_ID = "00000000-0000-0000-0000-000000000702";
const CUSTOMER_STRUCTURE_ID = "00000000-0000-0000-0000-000000000801";
const NEW_CUSTOMER_STRUCTURE_ID = "00000000-0000-0000-0000-000000000802";
const DISCOUNT_ID = "00000000-0000-0000-0000-000000000901";
const NEW_DISCOUNT_ID = "00000000-0000-0000-0000-000000000902";

const VIEW_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "partners:customer:view",
  "sales:pricing:view",
];

const EDIT_PERMISSIONS = [...VIEW_PERMISSIONS, "sales:pricing:edit"];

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
  breakGlass: [] as never[],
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
    density: user.density,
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

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function errorBody(
  message: string,
  code = "conflict",
  details: Record<string, unknown> | null = null,
) {
  return {
    error: {
      code,
      message,
      details,
      request_id: "test-req",
    },
  };
}

type MockRecord = Record<string, unknown>;

function product(
  id: string,
  sku: string,
  description: string,
  categoryId: string,
  categoryCode: string,
  categoryName: string,
  typeId: string,
  typeCode: string,
  typeName: string,
  retailPrice: string,
  isActive: boolean,
) {
  return {
    id,
    sku,
    description,
    category_id: categoryId,
    category_code: categoryCode,
    category_name: categoryName,
    type_id: typeId,
    type_code: typeCode,
    type_name: typeName,
    uom_id: "00000000-0000-0000-0000-000000000101",
    retail_price: retailPrice,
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
    is_active: isActive,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-02T09:00:00Z",
    updated_at: "2026-01-03T14:22:00Z",
  };
}

const PRODUCTS = [
  product(
    PRODUCT_ID,
    "FG-001-01",
    "Industrial Bearing 6204",
    CATEGORY_ID,
    "BEA",
    "Bearings",
    TYPE_ID,
    "FIN",
    "Finished",
    "6.9500",
    true,
  ),
  product(
    PRODUCT_2_ID,
    "FG-001-02",
    "Industrial Bearing 6205",
    CATEGORY_ID,
    "BEA",
    "Bearings",
    TYPE_ID,
    "FIN",
    "Finished",
    "7.5000",
    true,
  ),
  product(
    PRODUCT_3_ID,
    "FG-002-01",
    "Hydraulic Seal Kit",
    CATEGORY_2_ID,
    "HYD",
    "Hydraulics",
    TYPE_2_ID,
    "COMP",
    "Components",
    "12.2500",
    true,
  ),
  product(
    PRODUCT_4_ID,
    "FG-002-02",
    "Pump Assembly",
    CATEGORY_2_ID,
    "HYD",
    "Hydraulics",
    TYPE_ID,
    "FIN",
    "Finished",
    "45.0000",
    true,
  ),
  product(
    PRODUCT_INACTIVE_ID,
    "FG-003-01",
    "Discontinued Bearing",
    CATEGORY_ID,
    "BEA",
    "Bearings",
    TYPE_ID,
    "FIN",
    "Finished",
    "1.0000",
    false,
  ),
];

const CUSTOMERS = [
  {
    id: CUSTOMER_ID,
    code: "CUST-001",
    name: "Acme Distribution",
    is_active: true,
    payment_term_id: null,
    credit_limit: "5000.00",
    currency: "GBP",
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    customer_group_id: null,
    credit_hold: false,
    email: null,
    phone: null,
    address_line1: null,
    address_line2: null,
    city: null,
    county: null,
    postcode: null,
    country_code: null,
    has_bank_details: false,
    account_number_masked: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: CUSTOMER_2_ID,
    code: "CUST-002",
    name: "Beta Supplies",
    is_active: true,
    payment_term_id: null,
    credit_limit: "5000.00",
    currency: "GBP",
    vat_registration_number: null,
    tax_status: null,
    vat_code_id: null,
    customer_group_id: null,
    credit_hold: false,
    email: null,
    phone: null,
    address_line1: null,
    address_line2: null,
    city: null,
    county: null,
    postcode: null,
    country_code: null,
    has_bank_details: false,
    account_number_masked: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const CATEGORIES = [
  {
    id: CATEGORY_ID,
    code: "BEA",
    name: "Bearings",
    description: "Rolling and plain bearings",
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: CATEGORY_2_ID,
    code: "HYD",
    name: "Hydraulics",
    description: "Hydraulic components",
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const PRODUCT_TYPES = [
  {
    id: TYPE_ID,
    code: "FIN",
    name: "Finished",
    requires_refrigeration: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: TYPE_2_ID,
    code: "COMP",
    name: "Components",
    requires_refrigeration: false,
    is_active: true,
    version: 1,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

interface MockPriceListBreak {
  id: string;
  min_qty: string;
  unit_price: string;
}

interface MockPriceListProduct {
  id: string;
  product_id: string;
  product_code: string | null;
  product_name: string | null;
  product_rrp: string | null;
  unit_price: string;
  breaks: MockPriceListBreak[];
}

interface MockPriceListRange {
  id: string;
  valid_from: string | null;
  valid_to: string | null;
  products: MockPriceListProduct[];
}

interface MockPriceList {
  id: string;
  name: string;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  is_active: boolean;
  ranges: MockPriceListRange[];
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

interface MockDiscount {
  id: string;
  scope_type: string;
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  product_type_id: string | null;
  product_type_name: string | null;
  category_id: string | null;
  category_name: string | null;
  discount_pct: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

interface SaveRejection {
  status: number;
  message: string;
  details?: Record<string, unknown> | null;
}

interface PricingMockState {
  priceLists: MockPriceList[];
  discounts: MockDiscount[];
  priceListPostBodies: MockRecord[];
  priceListIdempotencyKeys: Array<string | undefined>;
  priceListPatchCalls: Array<{
    id: string;
    body: MockRecord;
    ifMatch: string | undefined;
  }>;
  priceListDeactivations: Array<{
    id: string;
    ifMatch: string | undefined;
  }>;
  rangeProductsRequests: Array<{
    priceListId: string;
    rangeId: string;
    page: number;
    pageSize: number;
    search: string | null;
    filter: string | null;
  }>;
  productPricePatches: Array<{
    listId: string;
    rangeId: string;
    rowId: string;
    body: MockRecord;
    ifMatch: string | undefined;
  }>;
  breakUpdates: Array<{
    listId: string;
    rangeId: string;
    rowId: string;
    body: MockRecord;
    ifMatch: string | undefined;
  }>;
  productAddRequests: Array<{
    listId: string;
    rangeId: string;
    body: MockRecord;
    ifMatch: string | undefined;
  }>;
  productDeleteRequests: Array<{
    listId: string;
    rangeId: string;
    rowId: string;
    ifMatch: string | undefined;
  }>;
  rangeCreateRequests: Array<{
    listId: string;
    body: MockRecord;
    ifMatch: string | undefined;
  }>;
  rangeUpdateRequests: Array<{
    listId: string;
    rangeId: string;
    body: MockRecord;
    ifMatch: string | undefined;
  }>;
  rangeDeleteRequests: Array<{
    listId: string;
    rangeId: string;
    ifMatch: string | undefined;
  }>;
  listRequests: Array<{
    kind: string;
    customerId: string | null;
    search: string | null;
    isActive: string | null;
  }>;
  customerPriceEndpointRequests: number;
  productRequestPages: number[];
  productActiveFilterRequests: number;
  previewBody: MockRecord | null;
  discountPostBody: MockRecord | null;
  rejectNextSave: SaveRejection | null;
  forceEtagConflict: boolean;
}

function newPricingState(): PricingMockState {
  return {
    priceLists: [
      {
        id: PRICE_LIST_ID,
        name: "Group Default",
        customer_id: null,
        customer_code: null,
        customer_name: null,
        is_active: true,
        ranges: [
          {
            id: "seed-range-1",
            valid_from: "2026-01-01",
            valid_to: "2026-06-30",
            products: [
              {
                id: "seed-product-1",
                product_id: PRODUCT_ID,
                product_code: "FG-001-01",
                product_name: "Industrial Bearing 6204",
                product_rrp: "6.9500",
                unit_price: "6.95",
                breaks: [
                  {
                    id: "seed-break-1",
                    min_qty: "10",
                    unit_price: "6.50",
                  },
                ],
              },
              {
                id: "seed-product-2",
                product_id: PRODUCT_2_ID,
                product_code: "FG-001-02",
                product_name: "Industrial Bearing 6205",
                product_rrp: "7.5000",
                unit_price: "7.50",
                breaks: [],
              },
            ],
          },
          {
            id: "seed-range-2",
            valid_from: "2026-07-01",
            valid_to: null,
            products: [
              {
                id: "seed-product-3",
                product_id: PRODUCT_ID,
                product_code: "FG-001-01",
                product_name: "Industrial Bearing 6204",
                product_rrp: "6.9500",
                unit_price: "7.10",
                breaks: [],
              },
            ],
          },
        ],
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: CUSTOMER_STRUCTURE_ID,
        name: "CUST-002 customer prices",
        customer_id: CUSTOMER_2_ID,
        customer_code: "CUST-002",
        customer_name: "Beta Supplies",
        is_active: true,
        ranges: [
          {
            id: "cust-range-1",
            valid_from: "2026-01-01",
            valid_to: null,
            products: [
              {
                id: "cust-product-1",
                product_id: PRODUCT_ID,
                product_code: "FG-001-01",
                product_name: "Industrial Bearing 6204",
                product_rrp: "6.9500",
                unit_price: "5.25",
                breaks: [
                  {
                    id: "cust-break-1",
                    min_qty: "50",
                    unit_price: "5.00",
                  },
                ],
              },
            ],
          },
        ],
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    discounts: [
      {
        id: DISCOUNT_ID,
        scope_type: "CATEGORY",
        product_id: null,
        product_code: null,
        product_name: null,
        product_type_id: null,
        product_type_name: null,
        category_id: CATEGORY_ID,
        category_name: "Bearings",
        discount_pct: "5",
        valid_from: null,
        valid_to: null,
        is_active: true,
      },
    ],
    priceListPostBodies: [],
    priceListIdempotencyKeys: [],
    priceListPatchCalls: [],
    priceListDeactivations: [],
    rangeProductsRequests: [],
    productPricePatches: [],
    breakUpdates: [],
    productAddRequests: [],
    productDeleteRequests: [],
    rangeCreateRequests: [],
    rangeUpdateRequests: [],
    rangeDeleteRequests: [],
    listRequests: [],
    customerPriceEndpointRequests: 0,
    productRequestPages: [],
    productActiveFilterRequests: 0,
    previewBody: null,
    discountPostBody: null,
    rejectNextSave: null,
    forceEtagConflict: false,
  };
}

function pageEnvelope<T>(data: T[], page = 1, pageSize = 20) {
  return {
    data,
    pagination: {
      page,
      page_size: pageSize,
      total: data.length,
      pages: 1,
    },
  };
}

async function mockCatalogs(page: Page, state: PricingMockState) {
  await page.route("**/api/v1/products**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/products") {
      const activeParam = url.searchParams.get("is_active");
      if (activeParam === "true") {
        state.productActiveFilterRequests += 1;
      }
      let rows = PRODUCTS;
      if (activeParam === "true") {
        rows = rows.filter((row) => row.is_active);
      } else if (activeParam === "false") {
        rows = rows.filter((row) => !row.is_active);
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      state.productRequestPages.push(pageNumber);
      const chunkSize = 3;
      const pages = Math.max(1, Math.ceil(rows.length / chunkSize));
      const data = rows.slice(
        (pageNumber - 1) * chunkSize,
        pageNumber * chunkSize,
      );
      return json(route, {
        data,
        pagination: {
          page: pageNumber,
          page_size: chunkSize,
          total: rows.length,
          pages,
        },
      });
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/products\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record = PRODUCTS.find((row) => row.id === id) ?? PRODUCTS[0];
      return json(route, record, 200, '"1"');
    }
    return route.fallback();
  });

  await page.route("**/api/v1/customers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/customers") {
      return json(route, pageEnvelope(CUSTOMERS, 1, 100));
    }
    return route.fallback();
  });

  await page.route("**/api/v1/product-categories**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/product-categories"
    ) {
      const activeParam = url.searchParams.get("is_active");
      const rows =
        activeParam === "true"
          ? CATEGORIES.filter((row) => row.is_active)
          : CATEGORIES;
      return json(route, pageEnvelope(rows, 1, 100));
    }
    return route.fallback();
  });

  await page.route("**/api/v1/product-types**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/v1/product-types"
    ) {
      const activeParam = url.searchParams.get("is_active");
      const rows =
        activeParam === "true"
          ? PRODUCT_TYPES.filter((row) => row.is_active)
          : PRODUCT_TYPES;
      return json(route, pageEnvelope(rows, 1, 100));
    }
    return route.fallback();
  });
}

async function mockPricing(page: Page, state: PricingMockState) {
  let idCounter = 100;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}-${idCounter}`;
  };

  const buildRanges = (inputs: unknown): MockPriceListRange[] => {
    if (!Array.isArray(inputs)) {
      return [];
    }
    return (inputs as MockRecord[]).map((rangeInput) => ({
      id: nextId("range"),
      valid_from: (rangeInput.valid_from as string | null) ?? null,
      valid_to: (rangeInput.valid_to as string | null) ?? null,
      products: Array.isArray(rangeInput.products)
        ? (rangeInput.products as MockRecord[]).map((productInput) => {
            const productId = String(productInput.product_id ?? "");
            const master = PRODUCTS.find((row) => row.id === productId);
            return {
              id: nextId("product"),
              product_id: productId,
              product_code: master?.sku ?? null,
              product_name: master?.description ?? null,
              product_rrp: master?.retail_price ?? null,
              unit_price: String(productInput.unit_price ?? "0"),
              breaks: Array.isArray(productInput.breaks)
                ? (productInput.breaks as MockRecord[]).map((breakInput) => ({
                    id: nextId("break"),
                    min_qty: String(breakInput.min_qty ?? ""),
                    unit_price: String(breakInput.unit_price ?? "0"),
                  }))
                : [],
            };
          })
        : [],
    }));
  };

  const maybeReject = (route: Route) => {
    if (state.rejectNextSave) {
      const rejection = state.rejectNextSave;
      state.rejectNextSave = null;
      return json(
        route,
        errorBody(rejection.message, "conflict", rejection.details ?? null),
        rejection.status,
      );
    }
    return null;
  };

  const rangeSummary = (range: MockPriceListRange) => ({
    id: range.id,
    valid_from: range.valid_from,
    valid_to: range.valid_to,
    products: [] as MockPriceListProduct[],
    product_count: range.products.length,
    break_count: range.products.reduce(
      (total, row) => total + row.breaks.length,
      0,
    ),
  });

  const summaryRecord = (record: MockPriceList) => ({
    ...record,
    ranges: record.ranges.map(rangeSummary),
  });

  const bumpRecord = (record: MockPriceList) => {
    record.version += 1;
    record.updated_at = "2026-12-17T12:00:00Z";
  };

  const forceConflict = (route: Route) => {
    if (!state.forceEtagConflict) {
      return null;
    }
    return json(
      route,
      errorBody("If-Match does not match the current version (3)."),
      409,
    );
  };

  await page.route("**/api/v1/pricing/preview", async (route) => {
    if (route.request().method() === "POST") {
      state.previewBody = route.request().postDataJSON() as MockRecord;
      return json(route, {
        unit_price: "5.50",
        discount_pct: "10",
        line_total: "550.00",
        source: "GROUP_DEFAULT_PRICE_LIST",
        matched_min_qty: "100",
        price_list_id: PRICE_LIST_ID,
        price_list_name: "Group Default",
      });
    }
    return route.fallback();
  });

  await page.route("**/api/v1/price-lists**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (request.method() === "GET" && url.pathname === "/api/v1/price-lists") {
      const kind = (url.searchParams.get("kind") ?? "GENERAL").toUpperCase();
      const customerId = url.searchParams.get("customer_id");
      const search = url.searchParams.get("search");
      const isActive = url.searchParams.get("is_active");
      state.listRequests.push({ kind, customerId, search, isActive });
      let rows = state.priceLists;
      if (kind === "GENERAL") {
        rows = rows.filter((row) => row.customer_id === null);
      } else if (kind === "CUSTOMER") {
        rows = rows.filter((row) => row.customer_id !== null);
      }
      if (customerId) {
        rows = rows.filter((row) => row.customer_id === customerId);
      }
      if (search) {
        const needle = search.toLowerCase();
        rows = rows.filter((row) =>
          `${row.name} ${row.customer_code ?? ""} ${row.customer_name ?? ""}`
            .toLowerCase()
            .includes(needle),
        );
      }
      if (isActive === "true") {
        rows = rows.filter((row) => row.is_active);
      } else if (isActive === "false") {
        rows = rows.filter((row) => !row.is_active);
      }
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("page_size") ?? "20");
      const data = rows.slice(
        (pageNumber - 1) * pageSize,
        pageNumber * pageSize,
      );
      return json(route, {
        data,
        pagination: {
          page: pageNumber,
          page_size: pageSize,
          total: rows.length,
          pages: Math.max(1, Math.ceil(rows.length / pageSize)),
        },
      });
    }

    if (request.method() === "POST" && url.pathname === "/api/v1/price-lists") {
      const body = request.postDataJSON() as MockRecord;
      state.priceListPostBodies.push(body);
      state.priceListIdempotencyKeys.push(request.headers()["idempotency-key"]);
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const customerId =
        typeof body.customer_id === "string" ? body.customer_id : null;
      if (customerId) {
        const existing = state.priceLists.find(
          (row) => row.customer_id === customerId,
        );
        if (existing) {
          const customer = CUSTOMERS.find((row) => row.id === customerId);
          return json(
            route,
            errorBody(
              `A price structure already exists for customer '${customer?.code ?? ""}'.`,
              "conflict",
              { field: "customer_id", reason: "customer_price_list_exists" },
            ),
            409,
          );
        }
      }
      const customer = customerId
        ? CUSTOMERS.find((row) => row.id === customerId)
        : undefined;
      const providedName =
        typeof body.name === "string" ? body.name.trim() : "";
      const created: MockPriceList = {
        id: customerId ? NEW_CUSTOMER_STRUCTURE_ID : NEW_PRICE_LIST_ID,
        name:
          providedName ||
          (customer ? `${customer.code} customer prices` : ""),
        customer_id: customerId,
        customer_code: customer?.code ?? null,
        customer_name: customer?.name ?? null,
        is_active: Boolean(body.is_active ?? true),
        ranges: buildRanges(body.ranges),
        version: 1,
        created_by: "MSBUK1",
        updated_by: "MSBUK1",
        created_at: "2026-12-17T09:00:00Z",
        updated_at: "2026-12-17T09:00:00Z",
      };
      state.priceLists.push(created);
      return json(route, created, 201, '"1"');
    }

    const rangesMatch = url.pathname.match(
      /^\/api\/v1\/price-lists\/([^/]+)\/ranges$/,
    );
    if (request.method() === "POST" && rangesMatch) {
      const body = request.postDataJSON() as MockRecord;
      state.rangeCreateRequests.push({
        listId: rangesMatch[1],
        body,
        ifMatch: request.headers()["if-match"],
      });
      const conflict = forceConflict(route);
      if (conflict) {
        return conflict;
      }
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find((row) => row.id === rangesMatch[1]);
      if (!record) {
        return json(route, errorBody("Price list not found.", "not_found"), 404);
      }
      const newRange: MockPriceListRange = {
        id: nextId("range"),
        valid_from: (body.valid_from as string | null) ?? null,
        valid_to: (body.valid_to as string | null) ?? null,
        products: [],
      };
      record.ranges.push(newRange);
      bumpRecord(record);
      return json(route, rangeSummary(newRange), 201, `"${record.version}"`);
    }

    const rangeMatch = url.pathname.match(
      /^\/api\/v1\/price-lists\/([^/]+)\/ranges\/([^/]+)$/,
    );
    if (request.method() === "PATCH" && rangeMatch) {
      const body = request.postDataJSON() as MockRecord;
      state.rangeUpdateRequests.push({
        listId: rangeMatch[1],
        rangeId: rangeMatch[2],
        body,
        ifMatch: request.headers()["if-match"],
      });
      const conflict = forceConflict(route);
      if (conflict) {
        return conflict;
      }
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find((row) => row.id === rangeMatch[1]);
      if (!record) {
        return json(route, errorBody("Price list not found.", "not_found"), 404);
      }
      const range = record.ranges.find((row) => row.id === rangeMatch[2]);
      if (!range) {
        return json(
          route,
          errorBody("Price list range not found.", "not_found"),
          404,
        );
      }
      if ("valid_from" in body) {
        range.valid_from = (body.valid_from as string | null) ?? null;
      }
      if ("valid_to" in body) {
        range.valid_to = (body.valid_to as string | null) ?? null;
      }
      bumpRecord(record);
      return json(route, rangeSummary(range), 200, `"${record.version}"`);
    }
    if (request.method() === "DELETE" && rangeMatch) {
      state.rangeDeleteRequests.push({
        listId: rangeMatch[1],
        rangeId: rangeMatch[2],
        ifMatch: request.headers()["if-match"],
      });
      const conflict = forceConflict(route);
      if (conflict) {
        return conflict;
      }
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find((row) => row.id === rangeMatch[1]);
      if (!record) {
        return json(route, errorBody("Price list not found.", "not_found"), 404);
      }
      const index = record.ranges.findIndex((row) => row.id === rangeMatch[2]);
      if (index < 0) {
        return json(
          route,
          errorBody("Price list range not found.", "not_found"),
          404,
        );
      }
      record.ranges.splice(index, 1);
      bumpRecord(record);
      return route.fulfill({
        status: 204,
        headers: { ETag: `"${record.version}"` },
        body: "",
      });
    }

    const productsMatch = url.pathname.match(
      /^\/api\/v1\/price-lists\/([^/]+)\/ranges\/([^/]+)\/products$/,
    );
    if (productsMatch) {
      const listId = productsMatch[1];
      const rangeId = productsMatch[2];
      const record = state.priceLists.find((row) => row.id === listId);
      if (!record) {
        return json(route, errorBody("Price list not found.", "not_found"), 404);
      }
      const range = record.ranges.find((row) => row.id === rangeId);
      if (!range) {
        return json(
          route,
          errorBody("Price list range not found.", "not_found"),
          404,
        );
      }
      if (request.method() === "GET") {
        const pageNumber = Number(url.searchParams.get("page") ?? "1");
        const pageSize = Number(url.searchParams.get("page_size") ?? "50");
        const search = url.searchParams.get("search");
        const filter = url.searchParams.get("filter");
        state.rangeProductsRequests.push({
          priceListId: listId,
          rangeId,
          page: pageNumber,
          pageSize,
          search,
          filter,
        });
        let rows = [...range.products].sort(
          (first, second) =>
            (first.product_code ?? "").localeCompare(
              second.product_code ?? "",
            ) || first.id.localeCompare(second.id),
        );
        if (search) {
          const needle = search.toLowerCase();
          rows = rows.filter((row) =>
            `${row.product_code ?? ""} ${row.product_name ?? ""}`
              .toLowerCase()
              .includes(needle),
          );
        }
        if (filter === "has_breaks:true") {
          rows = rows.filter((row) => row.breaks.length > 0);
        } else if (filter === "has_breaks:false") {
          rows = rows.filter((row) => row.breaks.length === 0);
        }
        const data = rows.slice(
          (pageNumber - 1) * pageSize,
          pageNumber * pageSize,
        );
        return json(route, {
          data,
          pagination: {
            page: pageNumber,
            page_size: pageSize,
            total: rows.length,
            pages: Math.max(1, Math.ceil(rows.length / pageSize)),
          },
        });
      }
      if (request.method() === "POST") {
        const body = request.postDataJSON() as MockRecord;
        state.productAddRequests.push({
          listId,
          rangeId,
          body,
          ifMatch: request.headers()["if-match"],
        });
        const conflict = forceConflict(route);
        if (conflict) {
          return conflict;
        }
        const rejected = maybeReject(route);
        if (rejected) {
          return rejected;
        }
        const inputs = Array.isArray(body.products)
          ? (body.products as MockRecord[])
          : [];
        const existingIds = new Set(
          range.products.map((row) => row.product_id),
        );
        const added: MockPriceListProduct[] = [];
        const skipped: string[] = [];
        for (const input of inputs) {
          const productId = String(input.product_id ?? "");
          if (existingIds.has(productId)) {
            skipped.push(productId);
            continue;
          }
          const master = PRODUCTS.find((row) => row.id === productId);
          const row: MockPriceListProduct = {
            id: nextId("product"),
            product_id: productId,
            product_code: master?.sku ?? null,
            product_name: master?.description ?? null,
            product_rrp: master?.retail_price ?? null,
            unit_price: String(input.unit_price ?? "0"),
            breaks: Array.isArray(input.breaks)
              ? (input.breaks as MockRecord[]).map((breakInput) => ({
                  id: nextId("break"),
                  min_qty: String(breakInput.min_qty ?? ""),
                  unit_price: String(breakInput.unit_price ?? "0"),
                }))
              : [],
          };
          existingIds.add(productId);
          range.products.push(row);
          added.push(row);
        }
        if (added.length > 0) {
          bumpRecord(record);
        }
        return json(
          route,
          { added, skipped_product_ids: skipped },
          201,
          `"${record.version}"`,
        );
      }
    }

    const breaksMatch = url.pathname.match(
      /^\/api\/v1\/price-lists\/([^/]+)\/ranges\/([^/]+)\/products\/([^/]+)\/breaks$/,
    );
    if (request.method() === "PUT" && breaksMatch) {
      const listId = breaksMatch[1];
      const rangeId = breaksMatch[2];
      const rowId = breaksMatch[3];
      const body = request.postDataJSON() as MockRecord;
      state.breakUpdates.push({
        listId,
        rangeId,
        rowId,
        body,
        ifMatch: request.headers()["if-match"],
      });
      const conflict = forceConflict(route);
      if (conflict) {
        return conflict;
      }
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find((row) => row.id === listId);
      const range = record?.ranges.find((row) => row.id === rangeId);
      const productRow = range?.products.find((row) => row.id === rowId);
      if (!record || !range || !productRow) {
        return json(
          route,
          errorBody("Price list product not found.", "not_found"),
          404,
        );
      }
      const inputs = Array.isArray(body.breaks)
        ? (body.breaks as MockRecord[])
        : [];
      productRow.breaks = inputs.map((breakInput) => ({
        id: nextId("break"),
        min_qty: String(breakInput.min_qty ?? ""),
        unit_price: String(breakInput.unit_price ?? "0"),
      }));
      bumpRecord(record);
      return json(route, productRow, 200, `"${record.version}"`);
    }

    const productMatch = url.pathname.match(
      /^\/api\/v1\/price-lists\/([^/]+)\/ranges\/([^/]+)\/products\/([^/]+)$/,
    );
    if (request.method() === "PATCH" && productMatch) {
      const listId = productMatch[1];
      const rangeId = productMatch[2];
      const rowId = productMatch[3];
      const body = request.postDataJSON() as MockRecord;
      state.productPricePatches.push({
        listId,
        rangeId,
        rowId,
        body,
        ifMatch: request.headers()["if-match"],
      });
      const conflict = forceConflict(route);
      if (conflict) {
        return conflict;
      }
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find((row) => row.id === listId);
      const range = record?.ranges.find((row) => row.id === rangeId);
      const productRow = range?.products.find((row) => row.id === rowId);
      if (!record || !range || !productRow) {
        return json(
          route,
          errorBody("Price list product not found.", "not_found"),
          404,
        );
      }
      productRow.unit_price = String(body.unit_price ?? productRow.unit_price);
      bumpRecord(record);
      return json(route, productRow, 200, `"${record.version}"`);
    }
    if (request.method() === "DELETE" && productMatch) {
      const listId = productMatch[1];
      const rangeId = productMatch[2];
      const rowId = productMatch[3];
      state.productDeleteRequests.push({
        listId,
        rangeId,
        rowId,
        ifMatch: request.headers()["if-match"],
      });
      const conflict = forceConflict(route);
      if (conflict) {
        return conflict;
      }
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find((row) => row.id === listId);
      const range = record?.ranges.find((row) => row.id === rangeId);
      if (!record || !range) {
        return json(
          route,
          errorBody("Price list range not found.", "not_found"),
          404,
        );
      }
      const index = range.products.findIndex((row) => row.id === rowId);
      if (index < 0) {
        return json(
          route,
          errorBody("Price list product not found.", "not_found"),
          404,
        );
      }
      range.products.splice(index, 1);
      bumpRecord(record);
      return route.fulfill({
        status: 204,
        headers: { ETag: `"${record.version}"` },
        body: "",
      });
    }

    const deactivateMatch = url.pathname.match(
      /^\/api\/v1\/price-lists\/([^/]+)\/deactivate$/,
    );
    if (request.method() === "POST" && deactivateMatch) {
      state.priceListDeactivations.push({
        id: deactivateMatch[1],
        ifMatch: request.headers()["if-match"],
      });
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find(
        (row) => row.id === deactivateMatch[1],
      );
      if (!record) {
        return json(route, errorBody("Price list not found.", "not_found"), 404);
      }
      record.is_active = false;
      record.version += 1;
      record.updated_at = "2026-12-17T10:00:00Z";
      return json(route, record, 200, `"${record.version}"`);
    }

    const detailMatch = url.pathname.match(
      /^\/api\/v1\/price-lists\/([^/]+)$/,
    );
    if (request.method() === "GET" && detailMatch) {
      const record = state.priceLists.find((row) => row.id === detailMatch[1]);
      if (!record) {
        return json(route, errorBody("Price list not found.", "not_found"), 404);
      }
      const wantsSummary =
        url.searchParams.get("include_products") === "false";
      return json(
        route,
        wantsSummary ? summaryRecord(record) : record,
        200,
        `"${record.version}"`,
      );
    }
    if (request.method() === "PATCH" && detailMatch) {
      const body = request.postDataJSON() as MockRecord;
      state.priceListPatchCalls.push({
        id: detailMatch[1],
        body,
        ifMatch: request.headers()["if-match"],
      });
      if (state.forceEtagConflict) {
        return json(
          route,
          errorBody("If-Match does not match the current version (3)."),
          409,
        );
      }
      const rejected = maybeReject(route);
      if (rejected) {
        return rejected;
      }
      const record = state.priceLists.find((row) => row.id === detailMatch[1]);
      if (!record) {
        return json(route, errorBody("Price list not found.", "not_found"), 404);
      }
      if (typeof body.name === "string") {
        record.name = body.name.trim() || record.name;
      }
      if (typeof body.is_active === "boolean") {
        record.is_active = body.is_active;
      }
      if (Array.isArray(body.ranges)) {
        record.ranges = buildRanges(body.ranges);
      }
      record.version += 1;
      record.updated_at = "2026-12-17T11:00:00Z";
      const wantsSummary =
        url.searchParams.get("include_products") === "false";
      return json(
        route,
        wantsSummary ? summaryRecord(record) : record,
        200,
        `"${record.version}"`,
      );
    }
    return route.fallback();
  });

  await page.route("**/api/v1/customer-prices**", async (route) => {
    state.customerPriceEndpointRequests += 1;
    return json(route, errorBody("Not found.", "not_found"), 404);
  });

  await page.route("**/api/v1/discounts**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/discounts") {
      return json(route, pageEnvelope(state.discounts));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/discounts") {
      const body = request.postDataJSON() as MockRecord;
      state.discountPostBody = body;
      const created: MockDiscount = {
        id: NEW_DISCOUNT_ID,
        scope_type: String(body.scope_type ?? "PRODUCT"),
        product_id: (body.product_id as string | null) ?? null,
        product_code: body.product_id ? "FG-001-01" : null,
        product_name: body.product_id ? "Industrial Bearing 6204" : null,
        product_type_id: (body.product_type_id as string | null) ?? null,
        product_type_name: body.product_type_id ? "Finished" : null,
        category_id: (body.category_id as string | null) ?? null,
        category_name: body.category_id ? "Bearings" : null,
        discount_pct: String(body.discount_pct ?? "0"),
        valid_from: (body.valid_from as string | null) ?? null,
        valid_to: (body.valid_to as string | null) ?? null,
        is_active: Boolean(body.is_active ?? true),
      };
      state.discounts = [...state.discounts, created];
      return json(route, created, 201, '"1"');
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/discounts\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      const record =
        state.discounts.find((row) => row.id === id) ?? state.discounts[0];
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      const id = url.pathname.split("/").pop();
      const record =
        state.discounts.find((row) => row.id === id) ?? state.discounts[0];
      const body = request.postDataJSON() as MockRecord;
      return json(route, { ...record, ...body }, 200, '"2"');
    }
    if (request.method() === "POST" && url.pathname.endsWith("/deactivate")) {
      return json(route, { ...state.discounts[0], is_active: false });
    }
    return route.fallback();
  });
}

async function setupPricing(page: Page, permissions = EDIT_PERMISSIONS) {
  const state = newPricingState();
  await mockSession(page, permissions);
  await mockCatalogs(page, state);
  await mockPricing(page, state);
  return state;
}

async function pickRow(
  page: Page,
  browseLabel: string,
  searchPlaceholder: string,
  searchText: string,
  rowText: string,
) {
  await page.getByRole("button", { name: browseLabel }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder(searchPlaceholder).fill(searchText);
  await dialog.getByRole("row").filter({ hasText: rowText }).first().click();
}

test("general price list saves effective ranges, then adds products, edits base price and saves breaks in the grid", async ({
  page,
}) => {
  const state = await setupPricing(page);
  await page.goto("/sales/price-lists/new");
  await expect(
    page.getByRole("heading", { name: "New price list" }),
  ).toBeVisible();
  await page.locator("#price-list-name").fill("Trade List");

  await page.getByTestId("price-list-add-range").click();
  await page.getByTestId("price-list-range-0-valid-from").fill("2026-01-01");
  await page.getByTestId("price-list-range-0-valid-to").fill("2026-06-30");
  await page.getByTestId("price-list-add-range").click();
  await page.getByTestId("price-list-range-1-valid-from").fill("2026-07-01");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(() => state.priceListPostBodies.length).toBe(1);
  const body = state.priceListPostBodies[0];
  expect(body).toMatchObject({
    name: "Trade List",
    customer_id: null,
    is_active: true,
  });
  expect(state.priceListIdempotencyKeys[0]).toBeTruthy();
  const ranges = body.ranges as MockRecord[];
  expect(ranges).toHaveLength(2);
  expect(ranges[0]).toMatchObject({
    valid_from: "2026-01-01",
    valid_to: "2026-06-30",
    products: [],
  });
  expect(ranges[1]).toMatchObject({
    valid_from: "2026-07-01",
    valid_to: null,
    products: [],
  });

  await expect(page).toHaveURL(
    new RegExp(`/sales/price-lists/${NEW_PRICE_LIST_ID}$`),
  );
  const range0 = page.getByTestId("price-list-range-0");
  await expect(range0.getByTestId("price-list-range-0-grid")).toBeVisible();
  await expect(range0).toContainText("No products in this range");

  await range0.getByTestId("price-list-range-0-add-products").click();
  let dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Add products to range" }),
  ).toBeVisible();
  await dialog.getByLabel("Filter products").fill("FG-001");
  await dialog
    .getByRole("checkbox", { name: /Select FG-001-01 /i })
    .check();
  await dialog
    .getByRole("checkbox", { name: /Select FG-001-02 /i })
    .check();
  await expect(dialog.getByTestId("price-list-add-count")).toHaveText(
    "Will add 2 products",
  );
  await dialog.getByTestId("price-list-add-confirm").click();
  await expect(dialog).toHaveCount(0);

  await expect.poll(() => state.productAddRequests.length).toBe(1);
  expect(state.productAddRequests[0].ifMatch).toBe('"1"');
  expect(state.productAddRequests[0].body).toMatchObject({
    products: [
      { product_id: PRODUCT_ID, unit_price: "6.9500", breaks: [] },
      { product_id: PRODUCT_2_ID, unit_price: "7.5000", breaks: [] },
    ],
  });
  await expect(range0.getByLabel("Base price for FG-001-01")).toHaveValue(
    "6.9500",
  );
  await expect(range0.getByLabel("Base price for FG-001-02")).toHaveValue(
    "7.5000",
  );

  await range0.getByLabel("Base price for FG-001-01").fill("6.50");
  await range0.getByLabel("Base price for FG-001-01").press("Enter");
  await expect.poll(() => state.productPricePatches.length).toBe(1);
  expect(state.productPricePatches[0].body).toEqual({ unit_price: "6.50" });
  expect(state.productPricePatches[0].ifMatch).toBe('"2"');
  await expect(range0.getByLabel("Base price for FG-001-01")).toHaveValue(
    "6.50",
  );

  await range0
    .getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (No breaks)",
    })
    .click();
  dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Quantity breaks" }),
  ).toBeVisible();
  await expect(dialog.getByTestId("price-list-breaks-empty")).toBeVisible();
  await dialog.getByTestId("price-list-breaks-add").click();
  await dialog.getByTestId("price-list-break-0-min-qty").fill("10");
  await dialog.getByTestId("price-list-break-0-unit-price").fill("6.00");
  await dialog.getByTestId("price-list-breaks-add").click();
  await dialog.getByTestId("price-list-break-1-min-qty").fill("50");
  await dialog.getByTestId("price-list-break-1-unit-price").fill("5.50");
  await dialog.getByTestId("price-list-breaks-save").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.breakUpdates.length).toBe(1);
  expect(state.breakUpdates[0].body).toEqual({
    breaks: [
      { min_qty: "10", unit_price: "6.00" },
      { min_qty: "50", unit_price: "5.50" },
    ],
  });
  expect(state.breakUpdates[0].ifMatch).toBe('"3"');
  await expect(
    range0.getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (2 breaks)",
    }),
  ).toBeVisible();

  await page.getByTestId("price-list-range-1-toggle").click();
  const range1 = page.getByTestId("price-list-range-1");
  await expect(range1.getByTestId("price-list-range-1-grid")).toBeVisible();
  await range1.getByTestId("price-list-range-1-add-products").click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Filter products").fill("FG-001-02");
  await dialog
    .getByRole("checkbox", { name: /Select FG-001-02 /i })
    .check();
  await dialog.getByTestId("price-list-add-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.productAddRequests.length).toBe(2);
  expect(state.productAddRequests[1].body).toMatchObject({
    products: [{ product_id: PRODUCT_2_ID, unit_price: "7.5000", breaks: [] }],
  });
  await expect(range1.getByLabel("Base price for FG-001-02")).toHaveValue(
    "7.5000",
  );
});

test("editing a price list expands ranges, handles stale ETag, edits cells and breaks and removes a product", async ({
  page,
}) => {
  const state = await setupPricing(page);
  await page.goto(`/sales/price-lists/${PRICE_LIST_ID}`);
  await expect(page.locator("#price-list-name")).toHaveValue("Group Default");
  const range0 = page.getByTestId("price-list-range-0");
  const range1 = page.getByTestId("price-list-range-1");
  await expect(range0.getByTestId("price-list-range-0-grid")).toBeVisible();
  await expect(range1.getByTestId("price-list-range-1-grid")).toHaveCount(0);
  await expect(range1).toContainText("1 product");
  await range1.getByTestId("price-list-range-1-toggle").click();
  await expect(range1.getByTestId("price-list-range-1-grid")).toBeVisible();
  await expect(range1.getByLabel("Base price for FG-001-01")).toHaveValue(
    "7.10",
  );
  await expect(range0.getByLabel("Base price for FG-001-01")).toHaveValue(
    "6.95",
  );
  await expect(
    range0.getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (1 break)",
    }),
  ).toBeVisible();

  state.forceEtagConflict = true;
  await page.locator("#price-list-name").fill("Changed Name");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("price-list-conflict")).toBeVisible();
  await expect(page.getByTestId("price-list-conflict")).toContainText(
    "The price list changed since this form was loaded. It is now at version 3. Your edits are still here.",
  );
  await expect.poll(() => state.priceListPatchCalls.length).toBe(1);
  const conflictPatch = state.priceListPatchCalls[0];
  expect(conflictPatch.id).toBe(PRICE_LIST_ID);
  expect(conflictPatch.ifMatch).toBe('"1"');
  expect(conflictPatch.body).toEqual({
    name: "Changed Name",
    is_active: true,
  });
  expect(conflictPatch.body).not.toHaveProperty("ranges");

  await page.getByRole("button", { name: "Reload record" }).click();
  await expect(page.getByTestId("price-list-conflict")).toHaveCount(0);
  await expect(page.locator("#price-list-name")).toHaveValue("Group Default");
  state.forceEtagConflict = false;

  await range0.getByLabel("Base price for FG-001-01").fill("6.80");
  await range0.getByLabel("Base price for FG-001-01").press("Enter");
  await expect.poll(() => state.productPricePatches.length).toBe(1);
  expect(state.productPricePatches[0]).toMatchObject({
    rowId: "seed-product-1",
    ifMatch: '"1"',
    body: { unit_price: "6.80" },
  });
  await expect(range0.getByLabel("Base price for FG-001-01")).toHaveValue(
    "6.80",
  );

  await range0
    .getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (1 break)",
    })
    .click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("price-list-break-0-min-qty")).toHaveValue(
    "10",
  );
  await expect(
    dialog.getByTestId("price-list-break-0-unit-price"),
  ).toHaveValue("6.50");
  await dialog.getByTestId("price-list-break-0-unit-price").fill("6.40");
  await dialog.getByTestId("price-list-breaks-add").click();
  await dialog.getByTestId("price-list-break-1-min-qty").fill("25");
  await dialog.getByTestId("price-list-break-1-unit-price").fill("6.20");
  await dialog.getByTestId("price-list-breaks-save").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.breakUpdates.length).toBe(1);
  expect(state.breakUpdates[0].body).toEqual({
    breaks: [
      { min_qty: "10", unit_price: "6.40" },
      { min_qty: "25", unit_price: "6.20" },
    ],
  });
  expect(state.breakUpdates[0].ifMatch).toBe('"2"');
  await expect(
    range0.getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (2 breaks)",
    }),
  ).toBeVisible();

  await range0
    .getByRole("button", { name: "Remove FG-001-02 from range 1" })
    .click();
  dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Remove product" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Remove product" }).click();
  await expect.poll(() => state.productDeleteRequests.length).toBe(1);
  expect(state.productDeleteRequests[0]).toMatchObject({
    rowId: "seed-product-2",
    ifMatch: '"3"',
  });
  await expect(dialog).toHaveCount(0);
  await expect(range0.getByText("FG-001-02")).toHaveCount(0);
  await expect(range0).toContainText("1 product · 2 breaks");

  await page.goto("/sales/price-lists");
  await expect(
    page.getByRole("row", { name: /Group Default/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Deactivate" }).first().click();
  const confirm = page.getByRole("dialog");
  await confirm.getByRole("button", { name: "Deactivate" }).click();
  await expect.poll(() => state.priceListDeactivations.length).toBe(1);
  expect(state.priceListDeactivations[0].id).toBe(PRICE_LIST_ID);
  await expect(
    page.getByRole("row", { name: /Group Default/ }),
  ).toContainText("Inactive");
});

test("overlapping ranges and invalid cells or breaks block client-side and server rejection shows an error", async ({
  page,
}) => {
  const state = await setupPricing(page);
  await page.goto("/sales/price-lists/new");
  await page.locator("#price-list-name").fill("Checked List");
  await page.getByTestId("price-list-add-range").click();
  await page.getByTestId("price-list-range-0-valid-from").fill("2026-01-01");
  await page.getByTestId("price-list-range-0-valid-to").fill("2026-06-30");
  await page.getByTestId("price-list-add-range").click();
  await page.getByTestId("price-list-range-1-valid-from").fill("2026-06-01");
  await page.getByTestId("price-list-range-1-valid-to").fill("2026-12-31");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("price-list-ranges-error")).toContainText(
    "Effective ranges must not overlap.",
  );
  expect(state.priceListPostBodies).toHaveLength(0);

  await page.getByTestId("price-list-range-1-valid-from").fill("2026-07-01");
  state.rejectNextSave = {
    status: 409,
    message: "Price-list ranges must not overlap.",
    details: { field: "ranges", reason: "overlapping_ranges" },
  };
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.priceListPostBodies.length).toBe(1);
  await expect(page.getByTestId("price-list-form-error")).toContainText(
    "Price-list ranges must not overlap.",
  );

  await page.goto(`/sales/price-lists/${PRICE_LIST_ID}`);
  const range0 = page.getByTestId("price-list-range-0");
  await expect(range0.getByLabel("Base price for FG-001-01")).toBeVisible();
  await range0.getByLabel("Base price for FG-001-01").fill("-1");
  await range0.getByLabel("Base price for FG-001-01").press("Enter");
  await expect(
    range0.getByText("Base price must be a number of 0 or more."),
  ).toBeVisible();
  expect(state.productPricePatches).toHaveLength(0);

  await range0
    .getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (1 break)",
    })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("price-list-break-0-min-qty").fill("1");
  await dialog.getByTestId("price-list-breaks-save").click();
  await expect(
    dialog.getByText("Min qty must be greater than 1."),
  ).toBeVisible();
  expect(state.breakUpdates).toHaveLength(0);

  await dialog.getByTestId("price-list-break-0-min-qty").fill("10");
  await dialog.getByTestId("price-list-breaks-add").click();
  await dialog.getByTestId("price-list-break-1-min-qty").fill("10.0");
  await dialog.getByTestId("price-list-break-1-unit-price").fill("5.50");
  await dialog.getByTestId("price-list-breaks-save").click();
  await expect(dialog.getByText("Duplicate min qty break.")).toBeVisible();
  expect(state.breakUpdates).toHaveLength(0);

  state.rejectNextSave = {
    status: 409,
    message: "Quantity breaks conflict with existing data.",
  };
  await dialog.getByTestId("price-list-break-1-min-qty").fill("20");
  await dialog.getByTestId("price-list-breaks-save").click();
  await expect.poll(() => state.breakUpdates.length).toBe(1);
  await expect(dialog.getByTestId("price-list-breaks-error")).toContainText(
    "Quantity breaks conflict with existing data.",
  );
});

test("bulk add by category and product type adds only active products with RRP prices and server reports skipped duplicates", async ({
  page,
}) => {
  const state = await setupPricing(page);
  await page.goto(`/sales/customer-prices/${CUSTOMER_STRUCTURE_ID}`);
  const range0 = page.getByTestId("price-list-range-0");
  await expect(range0.getByLabel("Base price for FG-001-01")).toHaveValue(
    "5.25",
  );

  await range0.getByTestId("price-list-range-0-add-products").click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Category", exact: true }).click();
  await dialog
    .getByRole("checkbox", { name: "Select category BEA Bearings" })
    .check();
  await expect(dialog.getByTestId("price-list-add-count")).toHaveText(
    "Will add 2 products",
  );
  await dialog.getByTestId("price-list-add-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.productAddRequests.length).toBe(1);
  const categoryAdd = state.productAddRequests[0].body as {
    products: MockRecord[];
  };
  expect(categoryAdd.products.map((row) => row.product_id)).toEqual([
    PRODUCT_ID,
    PRODUCT_2_ID,
  ]);
  expect(categoryAdd.products.map((row) => row.unit_price)).toEqual([
    "6.9500",
    "7.5000",
  ]);
  await expect(range0.getByLabel("Base price for FG-001-02")).toHaveValue(
    "7.5000",
  );

  await range0.getByTestId("price-list-range-0-add-products").click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Product type", exact: true })
    .click();
  await dialog
    .getByRole("checkbox", { name: "Select product type FIN Finished" })
    .check();
  await expect(dialog.getByTestId("price-list-add-count")).toHaveText(
    "Will add 3 products",
  );
  await dialog.getByTestId("price-list-add-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.productAddRequests.length).toBe(2);
  const typeAdd = state.productAddRequests[1].body as {
    products: MockRecord[];
  };
  expect(typeAdd.products.map((row) => row.product_id)).toEqual([
    PRODUCT_ID,
    PRODUCT_2_ID,
    PRODUCT_4_ID,
  ]);
  expect(typeAdd.products.map((row) => row.unit_price)).toEqual([
    "6.9500",
    "7.5000",
    "45.0000",
  ]);
  await expect(range0.getByLabel("Base price for FG-002-02")).toHaveValue(
    "45.0000",
  );
  await expect(range0.getByText("Discontinued Bearing")).toHaveCount(0);
  await expect(range0).toContainText("3 products · 1 break");
  expect(state.productRequestPages).toContain(1);
  expect(state.productRequestPages).toContain(2);
  expect(state.productActiveFilterRequests).toBeGreaterThan(0);
});

test("customer price structures list, create in two steps and edit the grid with kind CUSTOMER", async ({
  page,
}) => {
  const state = await setupPricing(page);
  await page.goto("/sales/customer-prices");
  await expect(
    page.getByRole("link", { name: "New customer prices" }),
  ).toBeVisible();
  await expect(
    page.getByRole("row", { name: /CUST-002 · Beta Supplies/i }),
  ).toContainText("CUST-002 customer prices");
  await expect(
    page.getByRole("row", { name: /CUST-002 · Beta Supplies/i }),
  ).toContainText("From 2026-01-01");
  expect(state.listRequests.some((request) => request.kind === "CUSTOMER")).toBe(
    true,
  );

  await page.getByRole("link", { name: "New customer prices" }).click();
  await expect(
    page.getByRole("heading", { name: "New customer prices" }),
  ).toBeVisible();
  await pickRow(
    page,
    "Browse customers",
    "SEARCH CODE OR NAME",
    "CUST-002",
    "Beta Supplies",
  );
  await expect(
    page.getByTestId("customer-price-customer-display"),
  ).toHaveValue("CUST-002 · Beta Supplies");
  await page.getByTestId("price-list-add-range").click();
  await page.getByTestId("price-list-range-0-valid-from").fill("2026-01-01");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.priceListPostBodies.length).toBe(1);
  await expect(page.getByTestId("price-list-form-error")).toContainText(
    "already exists for customer",
  );
  expect(page.url()).toContain("/sales/customer-prices/new");

  await page.getByRole("button", { name: "Browse customers" }).click();
  const customerDialog = page.getByRole("dialog");
  await customerDialog
    .getByRole("row")
    .filter({ hasText: "Acme Distribution" })
    .first()
    .click();
  await expect(
    page.getByTestId("customer-price-customer-display"),
  ).toHaveValue("CUST-001 · Acme Distribution");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.priceListPostBodies.length).toBe(2);
  const customerCreate = state.priceListPostBodies[1];
  expect(customerCreate).toMatchObject({
    name: null,
    customer_id: CUSTOMER_ID,
    is_active: true,
  });
  const customerRanges = customerCreate.ranges as MockRecord[];
  expect(customerRanges).toHaveLength(1);
  expect(customerRanges[0]).toMatchObject({
    valid_from: "2026-01-01",
    valid_to: null,
    products: [],
  });

  await expect(page).toHaveURL(
    new RegExp(`/sales/customer-prices/${NEW_CUSTOMER_STRUCTURE_ID}$`),
  );
  const newRange0 = page.getByTestId("price-list-range-0");
  await expect(newRange0.getByTestId("price-list-range-0-grid")).toBeVisible();
  await newRange0.getByTestId("price-list-range-0-add-products").click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Filter products").fill("FG-001-01");
  await dialog
    .getByRole("checkbox", { name: /Select FG-001-01 /i })
    .check();
  await dialog.getByTestId("price-list-add-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(newRange0.getByLabel("Base price for FG-001-01")).toHaveValue(
    "6.9500",
  );

  await page.goto("/sales/customer-prices");
  await expect(
    page.getByRole("row", { name: /CUST-001 · Acme Distribution/i }),
  ).toContainText("CUST-001 customer prices");

  await page.goto(`/sales/customer-prices/${CUSTOMER_STRUCTURE_ID}`);
  await expect(
    page.getByTestId("customer-price-customer-display"),
  ).toHaveValue("CUST-002 · Beta Supplies");
  const editRange0 = page.getByTestId("price-list-range-0");
  await expect(editRange0.getByLabel("Base price for FG-001-01")).toHaveValue(
    "5.25",
  );
  await editRange0
    .getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (1 break)",
    })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("price-list-break-0-min-qty")).toHaveValue(
    "50",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await editRange0.getByLabel("Base price for FG-001-01").fill("5.20");
  await editRange0.getByLabel("Base price for FG-001-01").press("Enter");
  await expect.poll(() => state.productPricePatches.length).toBe(1);
  const patch = state.productPricePatches[0];
  expect(patch).toMatchObject({
    listId: CUSTOMER_STRUCTURE_ID,
    rowId: "cust-product-1",
    ifMatch: '"1"',
  });
  expect(patch.body).toEqual({ unit_price: "5.20" });
  await expect(
    editRange0.getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (1 break)",
    }),
  ).toBeVisible();
  expect(state.customerPriceEndpointRequests).toBe(0);
});

test("range grid is server paged and searched, keeps whole-range totals and edits breaks in a pop-out modal", async ({
  page,
}) => {
  const state = await setupPricing(page);
  const seedList = state.priceLists.find((row) => row.id === PRICE_LIST_ID);
  expect(seedList).toBeTruthy();
  const seedRange = seedList!.ranges[0];
  for (let index = 1; index <= 25; index += 1) {
    const label = String(index).padStart(2, "0");
    seedRange.products.push({
      id: `seed-grid-${label}`,
      product_id: PRODUCT_ID,
      product_code: `ZZ-GRID-${label}`,
      product_name: `Grid Product ${index}`,
      product_rrp: "10.0000",
      unit_price: "9.0000",
      breaks: [],
    });
  }

  await page.goto(`/sales/price-lists/${PRICE_LIST_ID}`);
  await expect(page.getByText(/2 ranges · 28 products/)).toBeVisible();
  const range0 = page.getByTestId("price-list-range-0");
  await expect(range0).toContainText(/27 products/);
  await expect(range0.locator("tbody tr")).toHaveCount(20);
  await expect.poll(() => state.rangeProductsRequests.length).toBeGreaterThan(0);
  const firstRequest = state.rangeProductsRequests.find(
    (request) =>
      request.priceListId === PRICE_LIST_ID &&
      request.rangeId === "seed-range-1",
  );
  expect(firstRequest).toMatchObject({
    page: 1,
    pageSize: 20,
    search: null,
  });
  await expect(
    range0.getByRole("row").filter({ hasText: "ZZ-GRID-18" }),
  ).toBeVisible();
  await expect(
    range0.getByRole("row").filter({ hasText: "ZZ-GRID-19" }),
  ).toHaveCount(0);

  await range0.getByRole("button", { name: "Next" }).click();
  await expect
    .poll(() =>
      state.rangeProductsRequests.some(
        (request) =>
          request.rangeId === "seed-range-1" && request.page === 2,
      ),
    )
    .toBe(true);
  await expect(range0.locator("tbody tr")).toHaveCount(7);
  await expect(
    range0.getByRole("row").filter({ hasText: "ZZ-GRID-25" }),
  ).toBeVisible();
  await expect(
    range0.getByRole("row").filter({ hasText: "ZZ-GRID-18" }),
  ).toHaveCount(0);

  await range0.getByTestId("price-list-range-0-search").fill("GRID-25");
  await range0.getByTestId("price-list-range-0-search-apply").click();
  await expect
    .poll(() =>
      state.rangeProductsRequests.some(
        (request) =>
          request.rangeId === "seed-range-1" && request.search === "GRID-25",
      ),
    )
    .toBe(true);
  await expect(range0.locator("tbody tr")).toHaveCount(1);
  await expect(range0.getByText("ZZ-GRID-25")).toBeVisible();
  await expect(range0).toContainText(/27 products/);

  await range0.getByLabel("Base price for ZZ-GRID-25").fill("8.75");
  await range0.getByLabel("Base price for ZZ-GRID-25").press("Enter");
  await expect.poll(() => state.productPricePatches.length).toBe(1);
  expect(state.productPricePatches[0]).toMatchObject({
    rowId: "seed-grid-25",
    ifMatch: '"1"',
    body: { unit_price: "8.75" },
  });
  await expect(range0.getByLabel("Base price for ZZ-GRID-25")).toHaveValue(
    "8.75",
  );

  await range0.getByTestId("price-list-range-0-search-reset").click();
  await expect(range0.locator("tbody tr")).toHaveCount(20);
  await expect(
    range0.getByRole("row").filter({ hasText: "FG-001-01" }),
  ).toBeVisible();

  await range0
    .getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (1 break)",
    })
    .click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("price-list-break-0-min-qty")).toHaveValue(
    "10",
  );
  await expect(
    dialog.getByTestId("price-list-break-0-unit-price"),
  ).toHaveValue("6.50");
  await dialog.getByTestId("price-list-break-0-unit-price").fill("6.40");
  await dialog.getByTestId("price-list-breaks-add").click();
  await dialog.getByTestId("price-list-break-1-min-qty").fill("25");
  await dialog.getByTestId("price-list-break-1-unit-price").fill("6.20");
  await dialog.getByTestId("price-list-breaks-add").click();
  await dialog.getByTestId("price-list-break-2-min-qty").fill("100");
  await dialog.getByTestId("price-list-break-2-unit-price").fill("5.90");
  await dialog.getByTestId("price-list-break-2-remove").click();
  await expect(dialog.getByTestId("price-list-break-row-2")).toHaveCount(0);
  await dialog.getByTestId("price-list-breaks-save").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.breakUpdates.length).toBe(1);
  expect(state.breakUpdates[0].body).toEqual({
    breaks: [
      { min_qty: "10", unit_price: "6.40" },
      { min_qty: "25", unit_price: "6.20" },
    ],
  });
  expect(state.breakUpdates[0].ifMatch).toBe('"2"');
  await expect(
    range0.getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (2 breaks)",
    }),
  ).toBeVisible();

  await range0
    .getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (2 breaks)",
    })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Remove break 1" }).click();
  await dialog.getByRole("button", { name: "Remove break 1" }).click();
  await expect(dialog.getByTestId("price-list-breaks-empty")).toBeVisible();
  await dialog.getByTestId("price-list-breaks-save").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.breakUpdates.length).toBe(2);
  expect(state.breakUpdates[1].body).toEqual({ breaks: [] });
  expect(state.breakUpdates[1].ifMatch).toBe('"3"');
  await expect(
    range0.getByRole("button", {
      name: "Edit quantity breaks for FG-001-01 (No breaks)",
    }),
  ).toBeVisible();
});

test("pricing preview shows source, readable price list name and break without GUIDs", async ({
  page,
}) => {
  const state = await setupPricing(page);
  await page.goto("/sales/customer-prices/new");
  await pickRow(
    page,
    "Browse preview product",
    "SEARCH SKU OR DESCRIPTION",
    "FG-001-01",
    "Industrial Bearing 6204",
  );
  await expect(
    page.getByTestId("pricing-preview-product-display"),
  ).toHaveValue("FG-001-01 · Industrial Bearing 6204");
  await page.getByTestId("pricing-preview-quantity").fill("100");
  await page.getByRole("button", { name: "Resolve" }).click();

  await expect(page.getByTestId("pricing-preview-source")).toHaveText(
    "Group default list",
  );
  await expect(page.getByTestId("pricing-preview-list-name")).toHaveText(
    "Group Default",
  );
  await expect(page.getByTestId("pricing-preview-line-total")).toHaveText(
    "£550.00",
  );
  await expect(page.getByTestId("pricing-preview-matched-break")).toHaveText(
    "100",
  );
  await expect(page.getByTestId("pricing-preview-resolved-list")).toContainText(
    "Price list · Group Default · Break min qty 100",
  );
  await expect(page.getByText(PRICE_LIST_ID)).toHaveCount(0);

  expect(state.previewBody).toMatchObject({
    product_id: PRODUCT_ID,
    customer_id: null,
    quantity: "100",
    header_price_list_id: null,
    line_override_price: null,
    line_override_discount_pct: null,
  });
  expect(typeof state.previewBody?.document_date).toBe("string");
  expect(state.previewBody?.document_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test("discount scope switch swaps the picker and posts null scope targets", async ({
  page,
}) => {
  const state = await setupPricing(page);
  await page.goto("/sales/discounts/new");

  await expect(page.getByTestId("discount-product-display")).toBeVisible();
  await pickRow(
    page,
    "Browse discount products",
    "SEARCH SKU OR DESCRIPTION",
    "FG-001-01",
    "Industrial Bearing 6204",
  );
  await expect(page.getByTestId("discount-product-display")).toHaveValue(
    "FG-001-01 · Industrial Bearing 6204",
  );

  await page.getByTestId("discount-scope-select").selectOption("CATEGORY");
  await expect(page.getByTestId("discount-product-display")).toHaveCount(0);
  await expect(page.getByTestId("discount-category-display")).toBeVisible();
  await pickRow(
    page,
    "Browse categories",
    "SEARCH CODE, NAME OR DESCRIPTION",
    "BEA",
    "Bearings",
  );
  await expect(page.getByTestId("discount-category-display")).toHaveValue(
    "BEA · Bearings",
  );

  await page.locator("#discount-pct").fill("12.5");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(() => state.discountPostBody).not.toBeNull();
  expect(state.discountPostBody).toMatchObject({
    scope_type: "CATEGORY",
    product_id: null,
    product_type_id: null,
    category_id: CATEGORY_ID,
    discount_pct: "12.5",
    is_active: true,
  });
  await expect(page).toHaveURL(/\/sales\/discounts$/);
  await expect(page.getByText("12.5%")).toBeVisible();
});

test("pricing screens are denied without sales:pricing:view", async ({
  page,
}) => {
  await setupPricing(page, [
    "dashboard:view",
    "catalog:product:view",
    "partners:customer:view",
  ]);
  await page.goto("/sales/price-lists");
  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("sales:pricing:view")).toBeVisible();

  await page.goto("/sales/customer-prices");
  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("sales:pricing:view")).toBeVisible();

  await page.goto("/sales/discounts");
  await expect(page.getByText("No permission")).toBeVisible();
  await expect(page.getByText("sales:pricing:view")).toBeVisible();
});
