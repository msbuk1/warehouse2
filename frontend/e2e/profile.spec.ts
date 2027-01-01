import { expect, test, type Page } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const ADMIN_USER: AuthUser = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  permissions: ["dashboard:view", "identity:self"],
  explicitPermissions: [],
  locationScope: null,
  theme: "standard",
  themeMode: "light",
  density: "comfy",
  assistantContext: "",
  breakGlass: [],
  reauthenticatedUntil: null,
};

const DASHBOARD_PAYLOAD = {
  sections: {
    cash_at_bank: { total: "12345.00", per_account: [], note: "GL balance." },
    ar_overdue: {
      current: "100.00",
      days_1_30: "750.00",
      days_31_60: "0.00",
      days_61_90: "0.00",
      days_91_120: "0.00",
      over_120: "0.00",
      total: "850.00",
      total_overdue: "750.00",
    },
    ap_due_30d: {
      amount: "300.00",
      current: "100.00",
      days_1_30: "200.00",
      null_due_count: 0,
    },
    aged_summary: {
      current: "100.00",
      days_1_30: "750.00",
      days_31_60: "0.00",
      days_61_90: "0.00",
      days_91_120: "0.00",
      over_120: "0.00",
      total: "850.00",
    },
    stock_valuation: { total: "185058.80", negative_total: "0.00" },
    stock_by_category: [{ category_name: "DRIVES", value: "85250.00" }],
    receipts_by_week: [{ week_start: "2026-12-15", quantity: "710" }],
    reorder_watch: [],
    open_orders: { purchase_orders_open: 7, sales_orders_open: 3 },
  },
  meta: {
    financial_included: true,
    operational_included: true,
    generated_at: "2026-12-15T10:00:00Z",
    as_of: "2026-12-15",
  },
};

/**
 * Stateful preferences mock (AST-09): the session route always reports the
 * last saved assistant_context, like the real account would after a reload.
 */
async function mockApp(page: Page) {
  const stored: { assistantContext: string; preferenceCalls: number } = {
    assistantContext: "",
    preferenceCalls: 0,
  };
  const sessionBody = () =>
    JSON.stringify({
      status: "authenticated",
      user: {
        id: ADMIN_USER.id,
        login: ADMIN_USER.login,
        display_name: ADMIN_USER.displayName,
        role: ADMIN_USER.role,
        roles: ADMIN_USER.roles,
        permissions: ADMIN_USER.permissions,
        explicit_permissions: ADMIN_USER.explicitPermissions,
        location_scope: ADMIN_USER.locationScope,
        theme: ADMIN_USER.theme,
        theme_mode: ADMIN_USER.themeMode,
        density: ADMIN_USER.density,
        assistant_context: stored.assistantContext,
        break_glass: [],
        reauthenticated_until: null,
      },
    });
  await page.route("**/api/v1/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "ok" }),
    }),
  );
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: sessionBody(),
    }),
  );
  await page.route("**/api/v1/auth/preferences", (route) => {
    stored.preferenceCalls += 1;
    const body = route.request().postDataJSON() as { assistant_context?: string };
    if (typeof body.assistant_context === "string") {
      stored.assistantContext = body.assistant_context;
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: sessionBody(),
    });
  });
  await page.route("**/api/v1/auth/sign-out", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
  await page.route("**/api/v1/reports/dashboard", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(DASHBOARD_PAYLOAD),
    }),
  );
  return stored;
}

async function openProfile(page: Page) {
  await page.getByRole("button", { name: "User menu for MSBUK1" }).click();
  await page.getByRole("menuitem", { name: "User profile" }).click();
  await expect(page.getByRole("heading", { name: "User profile" })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Assistant preferences" }),
  ).toBeVisible();
}

test("AST-09 assistant preferences save to the account and persist after reload", async ({
  page,
}) => {
  const stored = await mockApp(page);
  await page.goto("/");
  await openProfile(page);

  const field = page.getByLabel("Your preferences for the assistant");
  await expect(field).toHaveValue("");
  await expect(page.getByText("0 / 1000")).toBeVisible();

  await field.fill("Prefer short answers and name the warehouse.");
  await page.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByText("Assistant preferences saved.")).toBeVisible();
  expect(stored.preferenceCalls).toBe(1);
  expect(stored.assistantContext).toBe("Prefer short answers and name the warehouse.");

  await page.reload();
  await openProfile(page);
  await expect(page.getByLabel("Your preferences for the assistant")).toHaveValue(
    "Prefer short answers and name the warehouse.",
  );
});

test("AST-09 assistant preferences over the limit are refused in plain words", async ({
  page,
}) => {
  const stored = await mockApp(page);
  await page.goto("/");
  await openProfile(page);

  const field = page.getByLabel("Your preferences for the assistant");
  await field.fill("a".repeat(1001));
  await expect(page.getByText("1001 / 1000")).toBeVisible();
  await expect(
    page.getByText("Too long — keep it to 1,000 characters or fewer."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save preferences" })).toBeDisabled();
  expect(stored.preferenceCalls).toBe(0);
  expect(stored.assistantContext).toBe("");
});
