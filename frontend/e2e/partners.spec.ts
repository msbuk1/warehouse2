import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const SUPPLIER_ID = "00000000-0000-0000-0000-000000000701";
const SUPPLIER_NO_BANK_ID = "00000000-0000-0000-0000-000000000702";
const CUSTOMER_ID = "00000000-0000-0000-0000-000000000801";
const TERM_30_ID = "00000000-0000-0000-0000-000000000901";
const TERM_COD_ID = "00000000-0000-0000-0000-000000000902";
const GROUP_TRADE_ID = "00000000-0000-0000-0000-000000000a01";

const FULL_ACCOUNT_NUMBER = "12345678";

const VIEW_PERMISSIONS = [
  "dashboard:view",
  "partners:supplier:view",
  "partners:customer:view",
  "partners:customer-group:view",
  "partners:payment-term:view",
];

const EDIT_PERMISSIONS = [
  ...VIEW_PERMISSIONS,
  "partners:supplier:edit",
  "partners:customer:edit",
  "partners:customer-group:edit",
  "partners:payment-term:edit",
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

const PAYMENT_TERMS = [
  {
    id: TERM_30_ID,
    code: "30D",
    name: "Net 30",
    days: 30,
    valid_from: null,
    valid_to: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: TERM_COD_ID,
    code: "COD",
    name: "Cash on delivery",
    days: 1,
    valid_from: "2026-01-01",
    valid_to: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const CUSTOMER_GROUPS = [
  {
    id: GROUP_TRADE_ID,
    code: "TRADE",
    name: "Trade",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const SUPPLIER = {
  id: SUPPLIER_ID,
  code: "SUP-001",
  name: "Acme Bearings Ltd",
  is_active: true,
  payment_term_id: TERM_30_ID,
  vat_registration_number: "GB123456789",
  tax_status: "VAT REGISTERED",
  currency: "GBP",
  email: "ap@acme.example",
  phone: "01234 567890",
  lead_time_days: 7,
  has_bank_details: true,
  account_number_masked: "****5678",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

const SUPPLIER_NO_BANK = {
  ...SUPPLIER,
  id: SUPPLIER_NO_BANK_ID,
  code: "SUP-002",
  name: "No Bank Supplies",
  has_bank_details: false,
  account_number_masked: null,
};

const BANK_DETAILS = {
  supplier_id: SUPPLIER_ID,
  account_name: "Acme Bearings Ltd",
  account_number: FULL_ACCOUNT_NUMBER,
  sort_code: "12-34-56",
  iban: "GB29 NWBK 6016 1331 9268 19",
  swift_bic: "NWBKGB2L",
};

const CUSTOMER = {
  id: CUSTOMER_ID,
  code: "CUS-001",
  name: "Northwind Traders",
  is_active: true,
  payment_term_id: TERM_30_ID,
  credit_limit: "10000.00",
  currency: "GBP",
  vat_registration_number: "GB987654321",
  tax_status: "VAT REGISTERED",
  customer_group_id: GROUP_TRADE_ID,
  credit_hold: false,
  email: "orders@northwind.example",
  phone: "01999 000111",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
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
  // Feature 13: partner forms query company bank accounts for the
  // default-bank-account picker; an empty list keeps those selects blank.
  await page.route("**/api/v1/bank-accounts**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: pagePayload([]),
    }),
  );
}

function pagePayload<T>(data: T[]) {
  return JSON.stringify({
    data,
    pagination: { page: 1, page_size: 20, total: data.length, pages: 1 },
  });
}

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

async function mockPaymentTerms(page: Page) {
  await page.route("**/api/v1/payment-terms**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/payment-terms") {
      return json(route, JSON.parse(pagePayload(PAYMENT_TERMS)));
    }
    if (request.method() === "GET" && /^\/api\/v1\/payment-terms\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop();
      const record = PAYMENT_TERMS.find((row) => row.id === id) ?? PAYMENT_TERMS[0];
      return json(route, record, 200, '"1"');
    }
    return route.fallback();
  });
}

async function mockCustomerGroups(page: Page) {
  await page.route("**/api/v1/customer-groups**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/customer-groups") {
      return json(route, JSON.parse(pagePayload(CUSTOMER_GROUPS)));
    }
    if (request.method() === "GET" && /^\/api\/v1\/customer-groups\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop();
      const record = CUSTOMER_GROUPS.find((row) => row.id === id) ?? CUSTOMER_GROUPS[0];
      return json(route, record, 200, '"1"');
    }
    return route.fallback();
  });
}

interface SupplierMockCapture {
  bankGetCount: number;
  bankPatchBody: Record<string, unknown> | null;
  deactivateCount: number;
}

async function mockSuppliers(page: Page, capture: SupplierMockCapture) {
  const records = [{ ...SUPPLIER }, { ...SUPPLIER_NO_BANK }];
  await page.route("**/api/v1/suppliers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/suppliers") {
      return json(route, JSON.parse(pagePayload(records)));
    }
    if (
      request.method() === "GET" &&
      url.pathname === `/api/v1/suppliers/${SUPPLIER_ID}/bank-details`
    ) {
      capture.bankGetCount += 1;
      return json(route, BANK_DETAILS);
    }
    if (
      request.method() === "PATCH" &&
      url.pathname === `/api/v1/suppliers/${SUPPLIER_ID}/bank-details`
    ) {
      capture.bankPatchBody = request.postDataJSON() as Record<string, unknown>;
      const body = capture.bankPatchBody;
      return json(route, {
        ...BANK_DETAILS,
        account_name: body.account_name,
        account_number: body.account_number,
        sort_code: body.sort_code,
        iban: body.iban,
        swift_bic: body.swift_bic,
      });
    }
    if (
      request.method() === "POST" &&
      url.pathname === `/api/v1/suppliers/${SUPPLIER_ID}/deactivate`
    ) {
      capture.deactivateCount += 1;
      const record = records.find((row) => row.id === SUPPLIER_ID);
      if (record) {
        record.is_active = false;
      }
      return json(route, record ?? SUPPLIER);
    }
    if (request.method() === "GET" && /^\/api\/v1\/suppliers\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      return json(route, record, 200, '"1"');
    }
    if (request.method() === "PATCH") {
      const id = url.pathname.split("/").pop();
      const record = records.find((row) => row.id === id) ?? records[0];
      const body = request.postDataJSON() as Record<string, unknown>;
      return json(route, { ...record, ...body }, 200, '"2"');
    }
    return route.fallback();
  });
}

interface CustomerMockCapture {
  patchBody: Record<string, unknown> | null;
  patchCount: number;
  holdBody: Record<string, unknown> | null;
  holdCount: number;
  unholdBody: Record<string, unknown> | null;
  unholdCount: number;
}

async function mockCustomers(
  page: Page,
  options?: { creditLimit?: string; capture?: CustomerMockCapture },
) {
  const record = {
    ...CUSTOMER,
    credit_limit: options?.creditLimit ?? CUSTOMER.credit_limit,
  };
  await page.route("**/api/v1/customers**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/customers") {
      return json(route, JSON.parse(pagePayload([record])));
    }
    if (request.method() === "GET" && /^\/api\/v1\/customers\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/").pop();
      const found = id === CUSTOMER_ID ? record : record;
      return json(route, found, 200, '"1"');
    }
    if (
      request.method() === "POST" &&
      url.pathname === `/api/v1/customers/${CUSTOMER_ID}/hold`
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      if (options?.capture) {
        options.capture.holdBody = body;
        options.capture.holdCount += 1;
      }
      record.credit_hold = true;
      return json(route, record, 200, '"2"');
    }
    if (
      request.method() === "POST" &&
      url.pathname === `/api/v1/customers/${CUSTOMER_ID}/unhold`
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      if (options?.capture) {
        options.capture.unholdBody = body;
        options.capture.unholdCount += 1;
      }
      record.credit_hold = false;
      return json(route, record, 200, '"3"');
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      if (options?.capture) {
        options.capture.patchBody = body;
        options.capture.patchCount += 1;
      }
      return json(route, { ...record, ...body }, 200, '"2"');
    }
    return route.fallback();
  });
}

test("suppliers list renders masked bank cell without full numbers", async ({
  page,
}) => {
  const capture: SupplierMockCapture = {
    bankGetCount: 0,
    bankPatchBody: null,
    deactivateCount: 0,
  };
  await mockSession(page, EDIT_PERMISSIONS);
  await mockSuppliers(page, capture);
  await mockPaymentTerms(page);

  await page.goto("/master-data/suppliers");

  const table = page.locator(".data-table");
  await expect(table.getByText("SUP-001")).toBeVisible();
  await expect(table.getByText("****5678")).toBeVisible();
  await expect(table.getByText("No bank details on file")).toBeVisible();
  await expect(page.getByText(FULL_ACCOUNT_NUMBER)).toHaveCount(0);
});

test("bank reveal is absent without banking:view and present with it", async ({
  page,
}) => {
  const capture: SupplierMockCapture = {
    bankGetCount: 0,
    bankPatchBody: null,
    deactivateCount: 0,
  };
  await mockSession(page, EDIT_PERMISSIONS);
  await mockSuppliers(page, capture);
  await mockPaymentTerms(page);

  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(page.getByTestId("supplier-bank-masked")).toContainText("****5678");
  await expect(page.getByRole("button", { name: "Reveal", exact: true })).toHaveCount(0);
  await expect(page.getByText(FULL_ACCOUNT_NUMBER)).toHaveCount(0);
  expect(capture.bankGetCount).toBe(0);
});

test("bank reveal fetches full values and hide clears them", async ({ page }) => {
  const capture: SupplierMockCapture = {
    bankGetCount: 0,
    bankPatchBody: null,
    deactivateCount: 0,
  };
  await mockSession(page, [...EDIT_PERMISSIONS, "partners:banking:view"]);
  await mockSuppliers(page, capture);
  await mockPaymentTerms(page);

  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(page.getByText(FULL_ACCOUNT_NUMBER)).toHaveCount(0);

  await page.getByRole("button", { name: "Reveal", exact: true }).click();
  await expect(page.getByTestId("supplier-bank-revealed")).toBeVisible();
  await expect(page.getByTestId("supplier-bank-revealed")).toContainText(
    FULL_ACCOUNT_NUMBER,
  );
  await expect(page.getByTestId("supplier-bank-revealed")).toContainText("12-34-56");
  expect(capture.bankGetCount).toBe(1);

  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(page.getByTestId("supplier-bank-revealed")).toHaveCount(0);
  await expect(page.getByText(FULL_ACCOUNT_NUMBER)).toHaveCount(0);
});

test("bank edit dialog is gated by banking:edit and patches values", async ({
  page,
}) => {
  const capture: SupplierMockCapture = {
    bankGetCount: 0,
    bankPatchBody: null,
    deactivateCount: 0,
  };
  // Edit permission only (no banking:view): dialog opens blank and saves.
  await mockSession(page, [...EDIT_PERMISSIONS, "partners:banking:edit"]);
  await mockSuppliers(page, capture);
  await mockPaymentTerms(page);

  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(
    page.getByRole("button", { name: "Reveal", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Edit bank details" }).click();

  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Edit bank details" }),
  ).toBeVisible();
  await page.locator("#bank-account-name").fill("Acme Bearings Ltd");
  await page.locator("#bank-account-number").fill("87654321");
  await page.locator("#bank-sort-code").fill("20-00-00");
  await dialog.getByRole("button", { name: "Save bank details" }).click();

  await expect
    .poll(() => capture.bankPatchBody)
    .not.toBeNull();
  expect(capture.bankPatchBody).toMatchObject({
    account_name: "Acme Bearings Ltd",
    account_number: "87654321",
    sort_code: "20-00-00",
  });
  await expect(dialog).toBeHidden();
});

test("bank edit button is absent without banking:edit", async ({ page }) => {
  const capture: SupplierMockCapture = {
    bankGetCount: 0,
    bankPatchBody: null,
    deactivateCount: 0,
  };
  await mockSession(page, [...EDIT_PERMISSIONS, "partners:banking:view"]);
  await mockSuppliers(page, capture);
  await mockPaymentTerms(page);

  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);
  await expect(
    page.getByRole("button", { name: "Edit bank details" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reveal", exact: true })).toBeVisible();
});

test("customer form shows credit limit and hold commands", async ({ page }) => {
  const capture: CustomerMockCapture = {
    patchBody: null,
    patchCount: 0,
    holdBody: null,
    holdCount: 0,
    unholdBody: null,
    unholdCount: 0,
  };
  await mockSession(page, [...EDIT_PERMISSIONS, "partners:customer:hold"]);
  await mockCustomers(page, { capture });
  await mockPaymentTerms(page);
  await mockCustomerGroups(page);

  await page.goto("/master-data/customers");
  const table = page.locator(".data-table");
  await expect(table.getByText("£10,000.00")).toBeVisible();

  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  await expect(page.locator("#customer-credit-limit")).toHaveValue("10000.00");
  await expect(page.getByText("£10,000.00").first()).toBeVisible();
  await expect(
    page.getByText("Blocks new order acknowledgements"),
  ).toBeVisible();
  // Read-only hold status pill; no editable checkbox any more.
  await expect(page.getByTestId("customer-credit-hold-status")).toContainText(
    "Clear",
  );
  await expect(page.locator("#customer-credit-hold")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Place hold" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Lift hold" }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Place hold" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Place credit hold" }),
  ).toBeVisible();

  // Reasons under 3 characters are refused client-side (no POST).
  await dialog.locator("input").fill("ab");
  await dialog.getByRole("button", { name: "Place hold" }).click();
  await expect(dialog.getByText("A reason of at least 3 characters is required.")).toBeVisible();
  expect(capture.holdCount).toBe(0);

  await dialog.locator("input").fill("Overdue beyond terms.");
  await dialog.getByRole("button", { name: "Place hold" }).click();
  await expect.poll(() => capture.holdCount).toBe(1);
  expect(capture.holdBody).toMatchObject({ reason: "Overdue beyond terms." });
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("customer-credit-hold-status")).toContainText(
    "On hold",
  );
  await expect(
    page.getByRole("button", { name: "Lift hold" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Place hold" }),
  ).toHaveCount(0);

  // Saving the form never sends credit_hold in the PATCH body.
  await page.locator("#customer-name").fill("Northwind Traders Ltd");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => capture.patchBody).not.toBeNull();
  expect(capture.patchBody).not.toHaveProperty("credit_hold");
  await expect(page).toHaveURL(/\/master-data\/customers$/);
});

test("editing a customer with a 4dp credit limit shows 2dp and saves unchanged limit", async ({
  page,
}) => {
  const capture: CustomerMockCapture = {
    patchBody: null,
    patchCount: 0,
    holdBody: null,
    holdCount: 0,
    unholdBody: null,
    unholdCount: 0,
  };
  await mockSession(page, EDIT_PERMISSIONS);
  await mockCustomers(page, { creditLimit: "5000.0000", capture });
  await mockPaymentTerms(page);
  await mockCustomerGroups(page);

  await page.goto(`/master-data/customers/${CUSTOMER_ID}`);
  await expect(page.locator("#customer-credit-limit")).toHaveValue("5000.00");

  await page.locator("#customer-name").fill("Northwind Traders Ltd");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => capture.patchBody).not.toBeNull();
  expect(capture.patchBody).toMatchObject({
    name: "Northwind Traders Ltd",
    credit_limit: "5000.00",
  });
  expect(capture.patchBody).not.toHaveProperty("credit_hold");
  await expect(page).toHaveURL(/\/master-data\/customers$/);
});

test("supplier deactivate confirm flow posts and updates list", async ({
  page,
}) => {
  const capture: SupplierMockCapture = {
    bankGetCount: 0,
    bankPatchBody: null,
    deactivateCount: 0,
  };
  await mockSession(page, EDIT_PERMISSIONS);
  await mockSuppliers(page, capture);
  await mockPaymentTerms(page);

  await page.goto("/master-data/suppliers");
  await page
    .locator(".data-table")
    .getByRole("row")
    .filter({ hasText: "SUP-001" })
    .getByRole("button", { name: "[ DEACTIVATE ]" })
    .click();

  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "DEACTIVATE SUPPLIER" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "[ DEACTIVATE ]" }).click();

  await expect.poll(() => capture.deactivateCount).toBe(1);
  await expect(dialog).toBeHidden();
  await expect(
    page
      .locator(".data-table")
      .getByRole("row")
      .filter({ hasText: "SUP-001" })
      .getByText("Inactive", { exact: true }),
  ).toBeVisible();
});

test("payment terms and customer groups lists render", async ({ page }) => {
  await mockSession(page, EDIT_PERMISSIONS);
  await mockPaymentTerms(page);
  await mockCustomerGroups(page);

  await page.goto("/master-data/payment-terms");
  await expect(
    page.getByRole("heading", { name: "PAYMENT TERMS", exact: true }),
  ).toBeVisible();
  const termsTable = page.locator(".data-table");
  await expect(termsTable.getByText("30D", { exact: true })).toBeVisible();
  await expect(termsTable.getByText("Net 30")).toBeVisible();
  await expect(termsTable.getByText("30", { exact: true })).toBeVisible();

  await page.goto("/master-data/customer-groups");
  await expect(
    page.getByRole("heading", { name: "Customer groups", exact: true }),
  ).toBeVisible();
  const groupsTable = page.locator(".data-table");
  await expect(groupsTable.getByText("TRADE", { exact: true })).toBeVisible();
  await expect(groupsTable.getByText("Trade", { exact: true })).toBeVisible();
});

test("suppliers screen shows denied state without supplier view", async ({
  page,
}) => {
  const capture: SupplierMockCapture = {
    bankGetCount: 0,
    bankPatchBody: null,
    deactivateCount: 0,
  };
  await mockSession(page, ["dashboard:view"]);
  await mockSuppliers(page, capture);

  await page.goto("/master-data/suppliers");

  await expect(page.getByText("NO PERMISSION")).toBeVisible();
  await expect(page.getByText("partners:supplier:view")).toBeVisible();
});
