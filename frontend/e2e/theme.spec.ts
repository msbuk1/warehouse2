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
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#ff8a50");

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#e85d1f");

  await dialog.getByRole("button", { name: "DARK", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#ff8a50");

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
    "--primary-text",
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
    "--chrome-bg",
    "--chrome-ink",
    "--chrome-ink-dim",
    "--chrome-ink-faint",
    "--chrome-line",
    "--chrome-line-strong",
    "--chrome-hover-bg",
    "--chrome-hover-ink",
    "--glow",
    "--scanline",
    "--backdrop",
  ] as const;

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  expect(await readTokens(page, tokens)).toEqual({
    "--screen": "#f4f1ea",
    "--screen-deep": "#ece7dc",
    "--screen-soft": "#ffffff",
    "--ink": "#14202b",
    "--ink-bright": "#0a141d",
    "--ink-dim": "#4f5a64",
    "--ink-faint": "#5c6670",
    "--line": "#d8d2c4",
    "--line-strong": "#7c7669",
    "--reverse-bg": "#14202b",
    "--reverse-ink": "#ffffff",
    "--primary": "#e85d1f",
    "--primary-foreground": "#14202b",
    "--primary-text": "#ad4510",
    "--destructive": "#b53327",
    "--warning": "#8f5a13",
    "--success": "#1b6e53",
    "--info": "#2e5e8c",
    "--priority-high": "#b53327",
    "--priority-medium": "#8f5a13",
    "--priority-low": "#1b6e53",
    "--ring": "#2e5e8c",
    "--chart-1": "#2e5e8c",
    "--chart-2": "#1f7a5c",
    "--chart-3": "#a86d1a",
    "--chart-4": "#c0392b",
    "--chart-5": "#d45719",
    "--chrome-bg": "#14202b",
    "--chrome-ink": "#f4f1ea",
    "--chrome-ink-dim": "#c2ccd6",
    "--chrome-ink-faint": "#9eabb8",
    "--chrome-line": "#33414f",
    "--chrome-line-strong": "#6b7a88",
    "--chrome-hover-bg": "#e85d1f",
    "--chrome-hover-ink": "#14202b",
    "--glow": "none",
    "--scanline": "transparent",
    "--backdrop": "rgba(11, 18, 25, 0.45)",
  });
  await expect
    .poll(() =>
      page
        .locator(".chart-bar-1")
        .first()
        .evaluate((element) => getComputedStyle(element).fill),
    )
    .toBe("rgb(46, 94, 140)");
  expect(
    await page.evaluate(() => {
      const frame = [".topbar", ".sidebar", ".statusbar"].map((selector) => [
        selector,
        getComputedStyle(document.querySelector(selector) as Element).backgroundColor,
      ]);
      const modal = document.querySelector("dialog.dialog") as HTMLElement;
      const modalTitle = document.querySelector("dialog.dialog .dialog-title") as HTMLElement;
      return {
        frame: Object.fromEntries(frame),
        dialogBackground: getComputedStyle(modal).backgroundColor,
        dialogColor: getComputedStyle(modal).color,
        dialogTitleColor: getComputedStyle(modalTitle).color,
      };
    }),
  ).toEqual({
    frame: {
      ".topbar": "rgb(20, 32, 43)",
      ".sidebar": "rgb(20, 32, 43)",
      ".statusbar": "rgb(20, 32, 43)",
    },
    dialogBackground: "rgb(255, 255, 255)",
    dialogColor: "rgb(20, 32, 43)",
    dialogTitleColor: "rgb(10, 20, 29)",
  });
  expect(
    await page.evaluate(() => {
      const probe = document.createElement("button");
      probe.className = "btn btn-primary";
      probe.textContent = "PROBE";
      document.body.appendChild(probe);
      const styles = getComputedStyle(probe);
      const colors = { background: styles.backgroundColor, color: styles.color };
      probe.remove();
      return colors;
    }),
  ).toEqual({ background: "rgb(232, 93, 31)", color: "rgb(20, 32, 43)" });

  await dialog.getByRole("button", { name: "DARK", exact: true }).click();
  expect(await readTokens(page, tokens)).toEqual({
    "--screen": "#121b24",
    "--screen-deep": "#0b1219",
    "--screen-soft": "#1b2734",
    "--ink": "#f2eee5",
    "--ink-bright": "#ffffff",
    "--ink-dim": "#c2cad2",
    "--ink-faint": "#9fabb6",
    "--line": "#35424f",
    "--line-strong": "#8193a2",
    "--reverse-bg": "#f4f1ea",
    "--reverse-ink": "#14202b",
    "--primary": "#ff8a50",
    "--primary-foreground": "#0b1219",
    "--primary-text": "#ff8a50",
    "--destructive": "#f0796c",
    "--warning": "#e3b25c",
    "--success": "#5bc49a",
    "--info": "#78a9da",
    "--priority-high": "#f0796c",
    "--priority-medium": "#e3b25c",
    "--priority-low": "#5bc49a",
    "--ring": "#78a9da",
    "--chart-1": "#6fa3d6",
    "--chart-2": "#4fbb93",
    "--chart-3": "#dfa94e",
    "--chart-4": "#ee7468",
    "--chart-5": "#ff8f5c",
    "--chrome-bg": "#0e1720",
    "--chrome-ink": "#f4f1ea",
    "--chrome-ink-dim": "#c2ccd6",
    "--chrome-ink-faint": "#9eabb8",
    "--chrome-line": "#33414f",
    "--chrome-line-strong": "#6b7a88",
    "--chrome-hover-bg": "#ff8a50",
    "--chrome-hover-ink": "#0b1219",
    "--glow": "none",
    "--scanline": "transparent",
    "--backdrop": "rgba(4, 8, 12, 0.68)",
  });
  await expect
    .poll(() =>
      page
        .locator(".chart-bar-1")
        .first()
        .evaluate((element) => getComputedStyle(element).fill),
    )
    .toBe("rgb(111, 163, 214)");
  expect(
    await page.evaluate(() => {
      const frame = [".topbar", ".sidebar", ".statusbar"].map((selector) => [
        selector,
        getComputedStyle(document.querySelector(selector) as Element).backgroundColor,
      ]);
      const modal = document.querySelector("dialog.dialog") as HTMLElement;
      const modalTitle = document.querySelector("dialog.dialog .dialog-title") as HTMLElement;
      return {
        frame: Object.fromEntries(frame),
        dialogBackground: getComputedStyle(modal).backgroundColor,
        dialogColor: getComputedStyle(modal).color,
        dialogTitleColor: getComputedStyle(modalTitle).color,
      };
    }),
  ).toEqual({
    frame: {
      ".topbar": "rgb(14, 23, 32)",
      ".sidebar": "rgb(14, 23, 32)",
      ".statusbar": "rgb(14, 23, 32)",
    },
    dialogBackground: "rgb(27, 39, 52)",
    dialogColor: "rgb(242, 238, 229)",
    dialogTitleColor: "rgb(255, 255, 255)",
  });
  expect(
    await page.evaluate(() => {
      const probe = document.createElement("button");
      probe.className = "btn btn-primary";
      probe.textContent = "PROBE";
      document.body.appendChild(probe);
      const styles = getComputedStyle(probe);
      const colors = { background: styles.backgroundColor, color: styles.color };
      probe.remove();
      return colors;
    }),
  ).toEqual({ background: "rgb(255, 138, 80)", color: "rgb(11, 18, 25)" });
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
