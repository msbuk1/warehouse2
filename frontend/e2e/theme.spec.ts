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
  theme: "as400",
  themeMode: "dark",
  breakGlass: [],
  reauthenticatedUntil: null,
};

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

async function mockApp(page: Page) {
  const sessionBody = JSON.stringify({
    status: "authenticated",
    user: wireUser(ADMIN_USER),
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
      body: sessionBody,
    }),
  );
  await page.route("**/api/v1/auth/preferences", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: sessionBody,
    }),
  );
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
}

async function openThemeDialog(page: Page) {
  await mockApp(page);
  await page.goto("/");
  await page.getByRole("button", { name: /AS\/400/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "THEME" })).toBeVisible();
  return dialog;
}

async function readTokens(page: Page, names: readonly string[]) {
  return page.evaluate((tokens) => {
    const styles = getComputedStyle(document.documentElement);
    return Object.fromEntries(
      tokens.map((token) => [
        token,
        styles
          .getPropertyValue(token)
          .trim()
          .replace(/\s+/g, " ")
          .toLowerCase(),
      ]),
    );
  }, names);
}

test("theme dialog exposes six palettes including MERIDIAN and switches light/dark", async ({
  page,
}) => {
  const dialog = await openThemeDialog(page);
  await expect(dialog.getByText("SIX PALETTES")).toBeVisible();
  await expect(dialog.getByText("LIGHT AND DARK")).toBeVisible();
  await expect(dialog.locator(".theme-option")).toHaveCount(6);
  for (const label of [
    "AS/400",
    "CLASSIC",
    "NORD",
    "GRUVBOX",
    "MERIDIAN",
    "SOLARIZED",
  ]) {
    await expect(
      dialog.getByRole("button", { name: label, exact: true }),
    ).toBeVisible();
  }

  await dialog.getByRole("button", { name: "MERIDIAN", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "meridian");
  await expect(
    dialog.getByRole("button", { name: "MERIDIAN", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#78a9ff");

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#0854a0");

  await dialog.getByRole("button", { name: "DARK", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#78a9ff");

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  await dialog.getByRole("button", { name: "[ CLOSE ]" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "meridian");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("MERIDIAN resolves the documented tokens in light and dark modes", async ({
  page,
}) => {
  const dialog = await openThemeDialog(page);
  await dialog.getByRole("button", { name: "MERIDIAN", exact: true }).click();
  const tokens = [
    "--screen",
    "--screen-deep",
    "--screen-soft",
    "--ink",
    "--ink-bright",
    "--ink-dim",
    "--ink-faint",
    "--line",
    "--line-strong",
    "--reverse-bg",
    "--reverse-ink",
    "--primary",
    "--primary-foreground",
    "--destructive",
    "--warning",
    "--success",
    "--info",
    "--priority-high",
    "--priority-medium",
    "--priority-low",
    "--ring",
    "--chart-1",
    "--chart-2",
    "--chart-3",
    "--chart-4",
    "--chart-5",
    "--glow",
    "--scanline",
    "--backdrop",
  ] as const;

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  expect(await readTokens(page, tokens)).toEqual({
    "--screen": "#edf0f3",
    "--screen-deep": "#dfe4e9",
    "--screen-soft": "#f8fafb",
    "--ink": "#1b2938",
    "--ink-bright": "#0a1622",
    "--ink-dim": "#41566a",
    "--ink-faint": "#50647a",
    "--line": "#c3ced8",
    "--line-strong": "#64798d",
    "--reverse-bg": "#143a63",
    "--reverse-ink": "#ffffff",
    "--primary": "#0854a0",
    "--primary-foreground": "#ffffff",
    "--destructive": "#bb0000",
    "--warning": "#7a591a",
    "--success": "#216e1f",
    "--info": "#00687d",
    "--priority-high": "#bb0000",
    "--priority-medium": "#7a591a",
    "--priority-low": "#216e1f",
    "--ring": "#0a6ed1",
    "--chart-1": "#0854a0",
    "--chart-2": "#007d79",
    "--chart-3": "#a15c00",
    "--chart-4": "#b21d38",
    "--chart-5": "#6929c4",
    "--glow": "none",
    "--scanline": "transparent",
    "--backdrop": "rgba(11, 27, 43, 0.45)",
  });
  await expect
    .poll(() =>
      page
        .locator(".chart-bar-1")
        .first()
        .evaluate((element) => getComputedStyle(element).fill),
    )
    .toBe("rgb(8, 84, 160)");

  await dialog.getByRole("button", { name: "DARK", exact: true }).click();
  expect(await readTokens(page, tokens)).toEqual({
    "--screen": "#141c24",
    "--screen-deep": "#0d141b",
    "--screen-soft": "#1d2833",
    "--ink": "#e3ebf2",
    "--ink-bright": "#ffffff",
    "--ink-dim": "#b2c1cf",
    "--ink-faint": "#94a7b9",
    "--line": "#33414f",
    "--line-strong": "#7f93a6",
    "--reverse-bg": "#e3ebf2",
    "--reverse-ink": "#0d141b",
    "--primary": "#78a9ff",
    "--primary-foreground": "#0b1622",
    "--destructive": "#ff8389",
    "--warning": "#f1c21b",
    "--success": "#42be65",
    "--info": "#3ddbd9",
    "--priority-high": "#ff8389",
    "--priority-medium": "#f1c21b",
    "--priority-low": "#42be65",
    "--ring": "#78a9ff",
    "--chart-1": "#78a9ff",
    "--chart-2": "#f1c21b",
    "--chart-3": "#3ddbd9",
    "--chart-4": "#ff7eb6",
    "--chart-5": "#a56eff",
    "--glow": "none",
    "--scanline": "transparent",
    "--backdrop": "rgba(2, 8, 14, 0.68)",
  });
  await expect
    .poll(() =>
      page
        .locator(".chart-bar-1")
        .first()
        .evaluate((element) => getComputedStyle(element).fill),
    )
    .toBe("rgb(120, 169, 255)");
});

test("Gruvbox refinements update action borders, meta ink and chart hues in light and dark", async ({
  page,
}) => {
  const dialog = await openThemeDialog(page);
  await dialog.getByRole("button", { name: "GRUVBOX", exact: true }).click();
  const tokens = [
    "--line-strong",
    "--ink-dim",
    "--ink-faint",
    "--chart-1",
    "--chart-2",
    "--chart-3",
    "--chart-4",
    "--chart-5",
    "--primary",
    "--destructive",
    "--warning",
    "--success",
    "--ring",
  ] as const;

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  expect(await readTokens(page, tokens)).toEqual({
    "--line-strong": "#7c6f64",
    "--ink-dim": "#504945",
    "--ink-faint": "#665c54",
    "--chart-1": "#076678",
    "--chart-2": "#9d0006",
    "--chart-3": "#427b58",
    "--chart-4": "#8f3f71",
    "--chart-5": "#b57614",
    "--primary": "#af3a03",
    "--destructive": "#9d0006",
    "--warning": "#7a4f00",
    "--success": "#666100",
    "--ring": "#af3a03",
  });
  await expect
    .poll(() =>
      page
        .locator(".theme-trigger")
        .evaluate((element) => getComputedStyle(element).borderTopColor),
    )
    .toBe("rgb(124, 111, 100)");
  await expect
    .poll(() =>
      page
        .locator(".chart-bar-1")
        .first()
        .evaluate((element) => getComputedStyle(element).fill),
    )
    .toBe("rgb(7, 102, 120)");

  await dialog.getByRole("button", { name: "DARK", exact: true }).click();
  expect(await readTokens(page, tokens)).toEqual({
    "--line-strong": "#928374",
    "--ink-dim": "#bdae93",
    "--ink-faint": "#a89984",
    "--chart-1": "#83a598",
    "--chart-2": "#fabd2f",
    "--chart-3": "#fe8019",
    "--chart-4": "#8ec07c",
    "--chart-5": "#fb4934",
    "--primary": "#fe8019",
    "--destructive": "#ff6f61",
    "--warning": "#fabd2f",
    "--success": "#b8bb26",
    "--ring": "#83a598",
  });
  await expect
    .poll(() =>
      page
        .locator(".theme-trigger")
        .evaluate((element) => getComputedStyle(element).borderTopColor),
    )
    .toBe("rgb(146, 131, 116)");
  await expect
    .poll(() =>
      page
        .locator(".chart-bar-1")
        .first()
        .evaluate((element) => getComputedStyle(element).fill),
    )
    .toBe("rgb(131, 165, 152)");
});
