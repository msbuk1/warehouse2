import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const SALES_DEF_ID = "00000000-0000-0000-0000-000000000401";
const HANDLING_DEF_ID = "00000000-0000-0000-0000-000000000402";
const PURCHASE_DEF_ID = "00000000-0000-0000-0000-000000000403";
const NEW_DEF_ID = "00000000-0000-0000-0000-000000000404";

const VAT_ID = "00000000-0000-0000-0000-000000000501";
const PRODUCT_ID = "00000000-0000-0000-0000-000000000301";

const REV_ID = "00000000-0000-0000-0000-000000001201";
const REV2_ID = "00000000-0000-0000-0000-000000001202";
const EXP_ID = "00000000-0000-0000-0000-000000001203";
const HEADER_ID = "00000000-0000-0000-0000-000000001200";

const RULE_ID = "00000000-0000-0000-0000-000000002201";

const FULL_PERMISSIONS = [
  "dashboard:view",
  "catalog:product:view",
  "accounting:vat:view",
  "accounting:determination:view",
  "accounting:determination:edit",
  "charges:definition:view",
  "charges:definition:edit",
  "charges:override",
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

function account(
  id: string,
  code: string,
  name: string,
  accountType: string,
  flags: { is_header?: boolean; is_control?: boolean } = {},
) {
  return {
    id,
    code,
    name,
    account_type: accountType,
    parent_id: null,
    is_header: flags.is_header ?? false,
    is_control: flags.is_control ?? false,
    is_system: true,
    is_active: true,
    description: null,
  };
}

const ACCOUNTS = [
  account(HEADER_ID, "1000", "Assets", "ASSET", { is_header: true }),
  account(REV_ID, "4100", "Sales Revenue", "REVENUE"),
  account(REV2_ID, "4110", "Other Sales Revenue", "REVENUE"),
  account(EXP_ID, "6200", "Freight In", "EXPENSE"),
];

const VAT_CODE = {
  id: VAT_ID,
  code: "STD",
  name: "Standard",
  category: "standard",
  output_account_id: null,
  input_account_id: null,
  is_active: true,
  applies_to: "BOTH",
  rates: [
    {
      id: "00000000-0000-0000-0000-000000000502",
      rate_pct: "20.0000",
      valid_from: null,
      valid_to: null,
    },
  ],
};

const PRODUCT = {
  id: PRODUCT_ID,
  sku: "FG-001-01",
  description: "Industrial Bearing 6204",
  category_id: "00000000-0000-0000-0000-000000000601",
  category_code: "BEA",
  category_name: "Bearings",
  type_id: "00000000-0000-0000-0000-000000000701",
  type_code: "FIN",
  type_name: "Finished",
  uom_id: "00000000-0000-0000-0000-000000000801",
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
  is_active: true,
  version: 3,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-01-02T09:00:00Z",
  updated_at: "2026-01-03T14:22:00Z",
};

interface MockChargeDefinition {
  id: string;
  code: string;
  description: string | null;
  side: string;
  basis: string;
  applies_per: string;
  rate: string;
  vat_code_id: string | null;
  account_role: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

function chargeDefinition(
  overrides: Partial<MockChargeDefinition>,
): MockChargeDefinition {
  return {
    id: SALES_DEF_ID,
    code: "FRTOUT",
    description: "Outbound freight",
    side: "SALES",
    basis: "WEIGHT",
    applies_per: "SHIPMENT",
    rate: "1.2500",
    vat_code_id: VAT_ID,
    account_role: "SALES_REVENUE",
    valid_from: "2026-01-01",
    valid_to: null,
    is_active: true,
    version: 2,
    created_by: "MSBUK1",
    updated_by: "MSBUK1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

interface ChargesMockState {
  definitions: MockChargeDefinition[];
  effectiveChanged: boolean;
  createBody: Record<string, unknown> | null;
  patchBody: Record<string, unknown> | null;
  deactivateId: string | null;
  calculateBody: Record<string, unknown> | null;
  ruleCreateBody: Record<string, unknown> | null;
}

function newChargesState(): ChargesMockState {
  return {
    definitions: [
      chargeDefinition({}),
      chargeDefinition({
        id: HANDLING_DEF_ID,
        code: "HANDLING",
        description: "Handling fee",
        basis: "FLAT",
        applies_per: "ORDER",
        rate: "5.0000",
      }),
      chargeDefinition({
        id: PURCHASE_DEF_ID,
        code: "FR-IN",
        description: "Inbound freight",
        side: "PURCHASE",
        basis: "FLAT",
        applies_per: "ORDER",
        rate: "25.0000",
        vat_code_id: null,
        account_role: "FREIGHT_IN",
      }),
    ],
    effectiveChanged: false,
    createBody: null,
    patchBody: null,
    deactivateId: null,
    calculateBody: null,
    ruleCreateBody: null,
  };
}

async function mockShared(page: Page) {
  await page.route("**/api/v1/accounts**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/accounts") {
      return json(route, JSON.parse(pagePayload(ACCOUNTS)));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/vat-codes**", async (route) => {
    if (route.request().method() === "GET") {
      return json(route, JSON.parse(pagePayload([VAT_CODE])));
    }
    return route.fallback();
  });
  await page.route("**/api/v1/products**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/v1/products") {
      return json(route, JSON.parse(pagePayload([PRODUCT])));
    }
    return route.fallback();
  });
}

async function mockCharges(page: Page, state: ChargesMockState) {
  await page.route("**/api/v1/charge-definitions**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (request.method() === "POST" && path === "/api/v1/charge-definitions/calculate") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.calculateBody = body;
      const definition = state.definitions.find(
        (row) => row.id === body.definition_id,
      );
      return json(route, {
        definition_id: body.definition_id,
        basis_quantity: definition?.basis === "FLAT" ? "1.0000" : "15.0000",
        amount: definition?.basis === "FLAT" ? "5.00" : "18.75",
        vat_code_id: definition?.vat_code_id ?? null,
        vat_rate_pct: definition?.vat_code_id ? "20.0000" : null,
        account_id: REV_ID,
        account_code: "4100",
        account_name: "Sales Revenue",
        account_role: definition?.account_role ?? "SALES_REVENUE",
        source: "RULE_CHARGE_DEFINITION",
        rule_id: RULE_ID,
        trace: [],
      });
    }

    if (request.method() === "GET" && path === "/api/v1/charge-definitions") {
      const side = url.searchParams.get("side");
      const isActive = url.searchParams.get("is_active");
      let rows = state.definitions;
      if (side) {
        rows = rows.filter((row) => row.side === side);
      }
      if (isActive === "true") {
        rows = rows.filter((row) => row.is_active);
      } else if (isActive === "false") {
        rows = rows.filter((row) => !row.is_active);
      }
      return json(route, JSON.parse(pagePayload(rows)));
    }

    if (request.method() === "POST" && path === "/api/v1/charge-definitions") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.createBody = body;
      const created = chargeDefinition({
        id: NEW_DEF_ID,
        code: body.code as string,
        description: (body.description as string | null | undefined) ?? null,
        side: body.side as string,
        basis: body.basis as string,
        applies_per: body.applies_per as string,
        rate: body.rate as string,
        vat_code_id: (body.vat_code_id as string | null | undefined) ?? null,
        account_role: body.account_role as string,
        valid_from: (body.valid_from as string | null | undefined) ?? null,
        valid_to: (body.valid_to as string | null | undefined) ?? null,
        is_active: (body.is_active as boolean | undefined) ?? true,
        version: 1,
      });
      state.definitions = [...state.definitions, created];
      return json(route, created, 201, '"1"');
    }

    const effectiveMatch = path.match(
      /^\/api\/v1\/charge-definitions\/([^/]+)\/effective-account$/,
    );
    if (request.method() === "GET" && effectiveMatch) {
      const definition = state.definitions.find(
        (row) => row.id === effectiveMatch[1],
      );
      const base = {
        role: definition?.account_role ?? "SALES_REVENUE",
        transaction_type:
          definition?.side === "PURCHASE" ? "PURCHASE_INVOICE" : "SALES_INVOICE",
        trace: [],
      };
      if (definition?.side === "PURCHASE") {
        return json(route, {
          ...base,
          account_id: EXP_ID,
          code: "6200",
          name: "Freight In",
          source: "RULE_CHARGE_DEFINITION",
          rule_id: RULE_ID,
        });
      }
      return json(route, {
        ...base,
        account_id: state.effectiveChanged ? REV2_ID : REV_ID,
        code: state.effectiveChanged ? "4110" : "4100",
        name: state.effectiveChanged
          ? "Other Sales Revenue"
          : "Sales Revenue",
        source: "RULE_CHARGE_DEFINITION",
        rule_id: RULE_ID,
      });
    }

    const deactivateMatch = path.match(
      /^\/api\/v1\/charge-definitions\/([^/]+)\/deactivate$/,
    );
    if (request.method() === "POST" && deactivateMatch) {
      state.deactivateId = deactivateMatch[1];
      const definition = state.definitions.find(
        (row) => row.id === deactivateMatch[1],
      );
      if (definition) {
        definition.is_active = false;
      }
      return json(route, definition, 200, '"3"');
    }

    const itemMatch = path.match(/^\/api\/v1\/charge-definitions\/([^/]+)$/);
    if (itemMatch) {
      const definition = state.definitions.find(
        (row) => row.id === itemMatch[1],
      );
      if (!definition) {
        return json(
          route,
          {
            error: {
              code: "not_found",
              message: "Charge definition not found.",
              details: null,
              request_id: "test-404",
            },
          },
          404,
        );
      }
      if (request.method() === "GET") {
        return json(route, definition, 200, `"${definition.version}"`);
      }
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Record<string, unknown>;
        state.patchBody = body;
        const updated: MockChargeDefinition = {
          ...definition,
          description:
            (body.description as string | null | undefined) ??
            definition.description,
          side: (body.side as string | undefined) ?? definition.side,
          basis: (body.basis as string | undefined) ?? definition.basis,
          applies_per:
            (body.applies_per as string | undefined) ?? definition.applies_per,
          rate: (body.rate as string | undefined) ?? definition.rate,
          vat_code_id:
            "vat_code_id" in body
              ? (body.vat_code_id as string | null)
              : definition.vat_code_id,
          account_role:
            (body.account_role as string | undefined) ??
            definition.account_role,
          valid_from:
            (body.valid_from as string | null | undefined) ??
            definition.valid_from,
          valid_to:
            (body.valid_to as string | null | undefined) ??
            definition.valid_to,
          is_active:
            (body.is_active as boolean | undefined) ?? definition.is_active,
          version: definition.version + 1,
        };
        state.definitions = state.definitions.map((row) =>
          row.id === updated.id ? updated : row,
        );
        return json(route, updated, 200, `"${updated.version}"`);
      }
    }
    return route.fallback();
  });

  await page.route("**/api/v1/account-determination/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "POST" &&
      url.pathname === "/api/v1/account-determination/rules"
    ) {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.ruleCreateBody = body;
      state.effectiveChanged = true;
      const accountRow = ACCOUNTS.find((row) => row.id === body.account_id);
      return json(
        route,
        {
          id: RULE_ID,
          transaction_type: body.transaction_type,
          role: body.role,
          warehouse_id: null,
          product_category_id: null,
          product_id: null,
          supplier_id: null,
          customer_id: null,
          customer_group_id: null,
          country: null,
          charge_definition_id: body.charge_definition_id ?? null,
          account_id: body.account_id,
          account_code: accountRow?.code ?? "4100",
          account_name: accountRow?.name ?? "Sales Revenue",
          priority: 0,
          valid_from: null,
          valid_to: null,
          notes: null,
          is_active: true,
          version: 1,
          created_by: "MSBUK1",
          updated_by: "MSBUK1",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
        201,
        '"1"',
      );
    }
    return route.fallback();
  });
}

test("charge definitions list renders definitions with terms and status", async ({
  page,
}) => {
  const state = newChargesState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockShared(page);
  await mockCharges(page, state);

  await page.goto("/finance/charges");

  await expect(
    page.getByRole("heading", { name: "CHARGES", exact: true }),
  ).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText("FRTOUT")).toBeVisible();
  await expect(table.getByText("Outbound freight")).toBeVisible();
  await expect(table.getByText("WEIGHT", { exact: true })).toBeVisible();
  await expect(table.getByText("SHIPMENT")).toBeVisible();
  await expect(table.getByText("1.25")).toBeVisible();
  await expect(table.getByText("STD").first()).toBeVisible();
  await expect(table.getByText("SALES_REVENUE").first()).toBeVisible();
  await expect(table.getByText("FR-IN")).toBeVisible();
  await expect(table.getByText("PURCHASE", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "[ NEW CHARGE ]" }),
  ).toBeVisible();
});

test("charge form constrains applies-per and account role by side", async ({
  page,
}) => {
  const state = newChargesState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockShared(page);
  await mockCharges(page, state);

  await page.goto("/finance/charges/new");

  await expect(
    page.getByRole("heading", { name: "NEW CHARGE" }),
  ).toBeVisible();

  const appliesOptions = () =>
    page
      .locator("#charge-applies-per option")
      .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim()));
  const roleOptions = () =>
    page
      .locator("#charge-account-role option")
      .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim()));

  await expect.poll(appliesOptions).toEqual(["ORDER", "SHIPMENT"]);
  await expect.poll(roleOptions).toEqual(["SALES_REVENUE"]);

  await page.locator("#charge-side").selectOption("PURCHASE");

  await expect.poll(appliesOptions).toEqual(["ORDER", "RECEIPT"]);
  await expect.poll(roleOptions).toEqual([
    "PURCHASE_EXPENSE",
    "FREIGHT_IN",
  ]);

  await page.locator("#charge-side").selectOption("SALES");
  await expect.poll(appliesOptions).toEqual(["ORDER", "SHIPMENT"]);
});

test("creating a charge definition posts the constrained payload", async ({
  page,
}) => {
  const state = newChargesState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockShared(page);
  await mockCharges(page, state);

  await page.goto("/finance/charges/new");

  await page.locator("#charge-code").fill("newchg");
  await page.locator("#charge-description").fill("New handling charge");
  await page.locator("#charge-basis").selectOption("FLAT");
  await page.locator("#charge-rate").fill("7.50");

  await page.getByRole("button", { name: "[ SAVE ]" }).click();

  await expect.poll(() => state.createBody).not.toBeNull();
  expect(state.createBody).toMatchObject({
    code: "NEWCHG",
    description: "New handling charge",
    side: "SALES",
    basis: "FLAT",
    applies_per: "ORDER",
    rate: "7.50",
    vat_code_id: null,
    account_role: "SALES_REVENUE",
    is_active: true,
  });

  await expect(
    page.getByRole("heading", { name: "NEWCHG" }),
  ).toBeVisible();
});

test("effective account panel shows account and source, CHANGE posts a charge-definition rule", async ({
  page,
}) => {
  const state = newChargesState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockShared(page);
  await mockCharges(page, state);

  await page.goto(`/finance/charges/${SALES_DEF_ID}`);

  const panel = page.getByTestId("charge-effective-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("4100 — Sales Revenue");
  await expect(panel).toContainText("SET HERE");

  await panel.getByRole("button", { name: "[ CHANGE ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "SELECT SALES_REVENUE ACCOUNT" }),
  ).toBeVisible();

  // Header and EXPENSE accounts are never eligible for SALES_REVENUE.
  await dialog.getByPlaceholder("SEARCH CODE OR NAME").fill("6200");
  await expect(dialog.getByText("NO ELIGIBLE ACCOUNTS")).toBeVisible();

  await dialog.getByPlaceholder("SEARCH CODE OR NAME").fill("4110");
  await dialog
    .getByRole("row")
    .filter({ hasText: "Other Sales Revenue" })
    .click();

  await expect.poll(() => state.ruleCreateBody).not.toBeNull();
  expect(state.ruleCreateBody).toMatchObject({
    transaction_type: "SALES_INVOICE",
    role: "SALES_REVENUE",
    charge_definition_id: SALES_DEF_ID,
    account_id: REV2_ID,
  });

  await expect(panel).toContainText("4110 — Other Sales Revenue");
});

test("deactivating a charge definition requires confirmation and flips status", async ({
  page,
}) => {
  const state = newChargesState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockShared(page);
  await mockCharges(page, state);

  await page.goto("/finance/charges");

  await page.getByTestId("charge-deactivate-FR-IN").click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "DEACTIVATE CHARGE DEFINITION" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "[ DEACTIVATE ]" }).click();

  await expect.poll(() => state.deactivateId).toBe(PURCHASE_DEF_ID);

  const row = page
    .locator(".data-table tr")
    .filter({ hasText: "FR-IN" })
    .first();
  await expect(row).toContainText("INACTIVE");
});

async function addPreviewCharge(page: Page, code: string) {
  const panel = page.getByTestId("document-charges-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "[ ADD CHARGE ]" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "SELECT CHARGE DEFINITION" }),
  ).toBeVisible();
  await dialog.getByPlaceholder("SEARCH CODE OR DESCRIPTION").fill(code);
  await dialog.getByRole("row").filter({ hasText: code }).click();
  return panel;
}

test("preview calculation shows the server basis quantity and amount", async ({
  page,
}) => {
  const state = newChargesState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockShared(page);
  await mockCharges(page, state);

  await page.goto(`/finance/charges/${SALES_DEF_ID}`);

  await page
    .getByRole("button", { name: "Browse line 1 product" })
    .click();
  const productDialog = page.getByRole("dialog");
  await expect(
    productDialog.getByRole("heading", { name: "SELECT PRODUCT" }),
  ).toBeVisible();
  await productDialog
    .getByPlaceholder("SEARCH SKU OR DESCRIPTION")
    .fill("FG-001-01");
  await productDialog
    .getByRole("row")
    .filter({ hasText: "FG-001-01" })
    .click();
  await expect(
    page.getByTestId("charge-preview-product-1-display"),
  ).toHaveValue("FG-001-01 · Industrial Bearing 6204");

  await page.getByTestId("charge-preview-qty-1").fill("100");

  const panel = await addPreviewCharge(page, "FRTOUT");

  await expect.poll(() => state.calculateBody).not.toBeNull();
  expect(state.calculateBody).toMatchObject({
    definition_id: SALES_DEF_ID,
    lines: [{ product_id: PRODUCT_ID, quantity_stock: "100" }],
  });

  const row = panel.locator("tr").filter({ hasText: "FRTOUT" }).first();
  await expect(row).toContainText("15");
  await expect(row).toContainText("£18.75");
  await expect(row).toContainText("STD 20%");
  await expect(row).toContainText("4100 — Sales Revenue");
  await expect(panel.getByTestId("charges-panel-total")).toContainText(
    "£18.75",
  );
});

test("preview panel override requires a reason and replaces the amount", async ({
  page,
}) => {
  const state = newChargesState();
  await mockSession(page, FULL_PERMISSIONS);
  await mockShared(page);
  await mockCharges(page, state);

  await page.goto(`/finance/charges/${SALES_DEF_ID}`);

  await page
    .getByRole("button", { name: "Browse line 1 product" })
    .click();
  const productDialog = page.getByRole("dialog");
  await productDialog
    .getByPlaceholder("SEARCH SKU OR DESCRIPTION")
    .fill("FG-001-01");
  await productDialog
    .getByRole("row")
    .filter({ hasText: "FG-001-01" })
    .click();
  await page.getByTestId("charge-preview-qty-1").fill("100");

  const panel = await addPreviewCharge(page, "FRTOUT");
  const row = panel.locator("tr").filter({ hasText: "FRTOUT" }).first();
  await expect(row).toContainText("£18.75");

  await row.getByRole("button", { name: "[ OVERRIDE ]" }).click();
  const overrideDialog = page.getByRole("dialog");
  await expect(
    overrideDialog.getByRole("heading", { name: "OVERRIDE CHARGE" }),
  ).toBeVisible();

  const confirm = overrideDialog.getByTestId("charge-override-confirm");
  await expect(confirm).toBeDisabled();
  await expect(overrideDialog.getByText("A REASON IS REQUIRED.").first()).toBeVisible();

  await overrideDialog.locator("#charge-override-amount").fill("20.00");
  await overrideDialog
    .locator("#charge-override-reason")
    .fill("Agreed freight with carrier");
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(row).toContainText("£20.00");
  await expect(row).toContainText("OVERRIDDEN");
  await expect(row).toContainText("Agreed freight with carrier");
  await expect(panel.getByTestId("charges-panel-total")).toContainText(
    "£20.00",
  );

  // ORDER-per charges carry the billed-once hint (display only).
  const handlingPanel = await addPreviewCharge(page, "HANDLING");
  const handlingRow = handlingPanel
    .locator("tr")
    .filter({ hasText: "HANDLING" })
    .first();
  await expect(handlingRow).toContainText("BILLED ONCE");
});
