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
    density: user.density,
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

const THEMES = [
  { label: "Light", theme: "standard", mode: "light" },
  { label: "Dark", theme: "standard", mode: "dark" },
  { label: "Light, colour blind", theme: "colour-blind", mode: "light" },
  { label: "Dark, colour blind", theme: "colour-blind", mode: "dark" },
] as const;

/** Text and background pairs every theme must keep readable (WCAG AA, 4.5:1). */
const TEXT_PAIRS = [
  ["--ink", "--screen"],
  ["--ink", "--screen-soft"],
  ["--ink", "--hover"],
  ["--ink-dim", "--screen"],
  ["--ink-dim", "--screen-soft"],
  ["--ink-faint", "--screen-soft"],
  ["--primary-text", "--screen-soft"],
  ["--primary-foreground", "--primary"],
  ["--reverse-ink", "--reverse-bg"],
  ["--info-ink", "--info-soft"],
  ["--success-ink", "--success-soft"],
  ["--warning-ink", "--warning-soft"],
  ["--danger-ink", "--danger-soft"],
  ["--nav-ink", "--nav-bg"],
] as const;

async function openDisplayDialog(page: Page) {
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Display" })).toBeVisible();
  return dialog;
}

/** Contrast ratio of two colours as the browser paints them. */
async function contrastOf(page: Page, pairs: readonly (readonly [string, string])[]) {
  return page.evaluate((items) => {
    const context = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    })!;
    const luminance = (colour: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue] = [...context.getImageData(0, 0, 1, 1).data]
        .slice(0, 3)
        .map((channel) => channel / 255)
        .map((value) =>
          value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
        );
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
    };
    const styles = getComputedStyle(document.documentElement);
    return items.map(([text, background]) => {
      const values = [text, background].map((item) =>
        item.startsWith("--") ? styles.getPropertyValue(item).trim() : item,
      );
      if (values.some((value) => !value)) return { pair: `${text} on ${background}`, ratio: 0 };
      const [low, high] = values.map(luminance).sort((a, b) => a - b);
      return { pair: `${text} on ${background}`, ratio: (high! + 0.05) / (low! + 0.05) };
    });
  }, pairs);
}

test("display dialog offers four ready-made themes and remembers the choice", async ({ page }) => {
  await mockApp(page);
  await page.goto("/");
  const dialog = await openDisplayDialog(page);
  await expect(dialog.locator(".theme-option")).toHaveCount(4);

  for (const option of THEMES) {
    const button = dialog.getByRole("button", { name: option.label, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.locator(".theme-option[aria-pressed='true']")).toHaveCount(1);
    await expect(page.locator("html")).toHaveAttribute("data-theme", option.theme);
    if (option.mode === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
    else await expect(page.locator("html")).not.toHaveClass(/dark/);
    const cookies = await page.evaluate(() => document.cookie);
    expect(cookies).toContain(`theme=${option.theme}`);
    expect(cookies).toContain(`theme-mode=${option.mode}`);
  }

  await dialog.getByRole("button", { name: "Reset to default" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "standard");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator("html")).toHaveAttribute("data-density", "comfy");
});

test("spacing and light or dark switch from the top bar and are saved to the user", async ({
  page,
}) => {
  await mockApp(page);
  await page.goto("/");
  const saved = page.waitForRequest(
    (request) => request.url().endsWith("/auth/preferences") && request.method() !== "GET",
  );
  const heightOf = () =>
    page.locator(".kpi").first().evaluate((node) => node.getBoundingClientRect().height);
  const comfy = await heightOf();
  await page.getByRole("button", { name: "Switch to compact spacing" }).click();
  expect((await saved).postDataJSON()).toEqual({
    theme: "standard",
    theme_mode: "light",
    density: "compact",
  });
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  expect(await heightOf()).toBeLessThan(comfy);

  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("button", { name: "Switch to comfy spacing" })).toBeVisible();
});

test("UI-02 every theme keeps text readable", async ({ page }) => {
  await mockApp(page);
  await page.goto("/");
  const dialog = await openDisplayDialog(page);
  for (const option of THEMES) {
    await dialog.getByRole("button", { name: option.label, exact: true }).click();
    const weak = (await contrastOf(page, TEXT_PAIRS)).filter((item) => item.ratio < 4.5);
    expect(weak, option.label).toEqual([]);
  }
});

test("danger hover keeps readable text in every theme", async ({ page }) => {
  await mockApp(page);
  await page.goto("/");
  await page.evaluate(() => {
    const probe = document.createElement("button");
    probe.className = "btn btn-danger";
    probe.textContent = "Probe";
    probe.dataset.themeProbe = "danger";
    probe.style.cssText = "position:fixed;top:80px;left:300px;z-index:200;transition:none";
    document.body.appendChild(probe);
  });
  const probe = page.locator("[data-theme-probe='danger']");
  for (const option of THEMES) {
    const dialog = await openDisplayDialog(page);
    await dialog.getByRole("button", { name: option.label, exact: true }).click();
    await dialog.getByRole("button", { name: "Close display settings" }).click();
    await probe.hover();
    const colours = await probe.evaluate((node) => {
      const styles = getComputedStyle(node);
      return [styles.color, styles.backgroundColor] as const;
    });
    const [result] = await contrastOf(page, [colours]);
    expect(result!.ratio, option.label).toBeGreaterThanOrEqual(4.5);
  }
});
