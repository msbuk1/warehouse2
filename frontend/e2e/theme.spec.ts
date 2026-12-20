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
  theme: "cobalt",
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
  await page.getByRole("button", { name: /COBALT/ }).click();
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

const TOKEN_NAMES = [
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
  "--backdrop",
] as const;

const COBALT_LIGHT = {
  "--screen": "#f4f4f4",
  "--screen-deep": "#e0e0e0",
  "--screen-soft": "#ffffff",
  "--ink": "#161616",
  "--ink-bright": "#000000",
  "--ink-dim": "#393939",
  "--ink-faint": "#525252",
  "--line": "#c6c6c6",
  "--line-strong": "#6f6f6f",
  "--reverse-bg": "#161616",
  "--reverse-ink": "#ffffff",
  "--primary": "#0043ce",
  "--primary-foreground": "#ffffff",
  "--primary-text": "#0043ce",
  "--destructive": "#a2191f",
  "--warning": "#684e00",
  "--success": "#0e6027",
  "--info": "#00539a",
  "--priority-high": "#a2191f",
  "--priority-medium": "#684e00",
  "--priority-low": "#0e6027",
  "--ring": "#0f62fe",
  "--chart-1": "#0043ce",
  "--chart-2": "#947100",
  "--chart-3": "#2f4a0b",
  "--chart-4": "#0081a1",
  "--chart-5": "#711e6c",
  "--backdrop": "rgba(0, 0, 0, 0.55)",
  "--chrome-bg": "#001d6c",
  "--chrome-ink": "#f4f4f4",
  "--chrome-ink-dim": "#c6c6c6",
  "--chrome-ink-faint": "#a8a8a8",
  "--chrome-line": "#525252",
  "--chrome-line-strong": "#8d8d8d",
  "--chrome-hover-bg": "#78a9ff",
  "--chrome-hover-ink": "#001141",
  "--glow": "none",
};

const COBALT_DARK = {
  "--screen": "#161616",
  "--screen-deep": "#000000",
  "--screen-soft": "#262626",
  "--ink": "#f4f4f4",
  "--ink-bright": "#ffffff",
  "--ink-dim": "#c6c6c6",
  "--ink-faint": "#a8a8a8",
  "--line": "#393939",
  "--line-strong": "#8d8d8d",
  "--reverse-bg": "#f4f4f4",
  "--reverse-ink": "#161616",
  "--primary": "#78a9ff",
  "--primary-foreground": "#001141",
  "--primary-text": "#78a9ff",
  "--destructive": "#ff8389",
  "--warning": "#f1c21b",
  "--success": "#42be65",
  "--info": "#33b1ff",
  "--priority-high": "#ff8389",
  "--priority-medium": "#f1c21b",
  "--priority-low": "#42be65",
  "--ring": "#78a9ff",
  "--chart-1": "#a6c8ff",
  "--chart-2": "#42be65",
  "--chart-3": "#f1c21b",
  "--chart-4": "#ff7eb6",
  "--chart-5": "#be95ff",
  "--backdrop": "rgba(0, 0, 0, 0.72)",
  "--chrome-bg": "#001141",
  "--chrome-ink": "#f4f4f4",
  "--chrome-ink-dim": "#c6c6c6",
  "--chrome-ink-faint": "#a8a8a8",
  "--chrome-line": "#525252",
  "--chrome-line-strong": "#8d8d8d",
  "--chrome-hover-bg": "#78a9ff",
  "--chrome-hover-ink": "#001141",
  "--glow": "none",
};

const PETROL_LIGHT = {
  "--screen": "#f7f3f2",
  "--screen-deep": "#e5e0df",
  "--screen-soft": "#ffffff",
  "--ink": "#171414",
  "--ink-bright": "#000000",
  "--ink-dim": "#3c3838",
  "--ink-faint": "#565151",
  "--line": "#cac5c4",
  "--line-strong": "#726e6e",
  "--reverse-bg": "#022b30",
  "--reverse-ink": "#ffffff",
  "--primary": "#005d5d",
  "--primary-foreground": "#ffffff",
  "--primary-text": "#005d5d",
  "--destructive": "#a2191f",
  "--warning": "#684e00",
  "--success": "#0e6027",
  "--info": "#00539a",
  "--priority-high": "#a2191f",
  "--priority-medium": "#684e00",
  "--priority-low": "#0e6027",
  "--ring": "#007d79",
  "--chart-1": "#005d5d",
  "--chart-2": "#8a3ffc",
  "--chart-3": "#c05600",
  "--chart-4": "#2672de",
  "--chart-5": "#b04abd",
  "--backdrop": "rgba(8, 26, 28, 0.58)",
  "--chrome-bg": "#022b30",
  "--chrome-ink": "#f7f3f2",
  "--chrome-ink-dim": "#cac5c4",
  "--chrome-ink-faint": "#ada8a8",
  "--chrome-line": "#3c3838",
  "--chrome-line-strong": "#8f8b8b",
  "--chrome-hover-bg": "#3ddbd9",
  "--chrome-hover-ink": "#081a1c",
  "--glow": "none",
};

const PETROL_DARK = {
  "--screen": "#171414",
  "--screen-deep": "#000000",
  "--screen-soft": "#272525",
  "--ink": "#f7f3f2",
  "--ink-bright": "#ffffff",
  "--ink-dim": "#cac5c4",
  "--ink-faint": "#ada8a8",
  "--line": "#3c3838",
  "--line-strong": "#8f8b8b",
  "--reverse-bg": "#f7f3f2",
  "--reverse-ink": "#171414",
  "--primary": "#3ddbd9",
  "--primary-foreground": "#081a1c",
  "--primary-text": "#3ddbd9",
  "--destructive": "#ff8389",
  "--warning": "#f1c21b",
  "--success": "#42be65",
  "--info": "#33b1ff",
  "--priority-high": "#ff8389",
  "--priority-medium": "#f1c21b",
  "--priority-low": "#42be65",
  "--ring": "#3ddbd9",
  "--chart-1": "#3ddbd9",
  "--chart-2": "#a6c8ff",
  "--chart-3": "#f1c21b",
  "--chart-4": "#ff7eb6",
  "--chart-5": "#be95ff",
  "--backdrop": "rgba(0, 0, 0, 0.72)",
  "--chrome-bg": "#081a1c",
  "--chrome-ink": "#f7f3f2",
  "--chrome-ink-dim": "#cac5c4",
  "--chrome-ink-faint": "#ada8a8",
  "--chrome-line": "#3c3838",
  "--chrome-line-strong": "#8f8b8b",
  "--chrome-hover-bg": "#3ddbd9",
  "--chrome-hover-ink": "#081a1c",
  "--glow": "none",
};

interface ThemeExpectation {
  label: string;
  value: string;
  light: typeof COBALT_LIGHT;
  dark: typeof COBALT_DARK;
  chartLight: string;
  chartDark: string;
  chromeLight: string;
  chromeDark: string;
  dialog: {
    light: { background: string; color: string; title: string };
    dark: { background: string; color: string; title: string };
  };
  primaryButton: {
    light: { background: string; color: string };
    dark: { background: string; color: string };
  };
}

const THEME_EXPECTATIONS: ThemeExpectation[] = [
  {
    label: "COBALT",
    value: "cobalt",
    light: COBALT_LIGHT,
    dark: COBALT_DARK,
    chartLight: "rgb(0, 67, 206)",
    chartDark: "rgb(166, 200, 255)",
    chromeLight: "rgb(0, 29, 108)",
    chromeDark: "rgb(0, 17, 65)",
    dialog: {
      light: {
        background: "rgb(255, 255, 255)",
        color: "rgb(22, 22, 22)",
        title: "rgb(0, 0, 0)",
      },
      dark: {
        background: "rgb(38, 38, 38)",
        color: "rgb(244, 244, 244)",
        title: "rgb(255, 255, 255)",
      },
    },
    primaryButton: {
      light: { background: "rgb(0, 67, 206)", color: "rgb(255, 255, 255)" },
      dark: { background: "rgb(120, 169, 255)", color: "rgb(0, 17, 65)" },
    },
  },
  {
    label: "PETROL",
    value: "petrol",
    light: PETROL_LIGHT,
    dark: PETROL_DARK,
    chartLight: "rgb(0, 93, 93)",
    chartDark: "rgb(61, 219, 217)",
    chromeLight: "rgb(2, 43, 48)",
    chromeDark: "rgb(8, 26, 28)",
    dialog: {
      light: {
        background: "rgb(255, 255, 255)",
        color: "rgb(23, 20, 20)",
        title: "rgb(0, 0, 0)",
      },
      dark: {
        background: "rgb(39, 37, 37)",
        color: "rgb(247, 243, 242)",
        title: "rgb(255, 255, 255)",
      },
    },
    primaryButton: {
      light: { background: "rgb(0, 93, 93)", color: "rgb(255, 255, 255)" },
      dark: { background: "rgb(61, 219, 217)", color: "rgb(8, 26, 28)" },
    },
  },
];

async function expectThemeState(
  page: Page,
  expectation: ThemeExpectation,
  mode: "light" | "dark",
) {
  expect(await readTokens(page, TOKEN_NAMES)).toEqual(expectation[mode]);
  await expect
    .poll(() =>
      page
        .locator(".chart-bar-1")
        .first()
        .evaluate((element) => getComputedStyle(element).fill),
    )
    .toBe(mode === "light" ? expectation.chartLight : expectation.chartDark);
  const chrome = mode === "light" ? expectation.chromeLight : expectation.chromeDark;
  const dialogColors = expectation.dialog[mode];
  expect(
    await page.evaluate(() => {
      const frame = [".topbar", ".sidebar", ".statusbar"].map((selector) => [
        selector,
        getComputedStyle(document.querySelector(selector) as Element)
          .backgroundColor,
      ]);
      const modal = document.querySelector("dialog.dialog") as HTMLElement;
      const modalTitle = document.querySelector(
        "dialog.dialog .dialog-title",
      ) as HTMLElement;
      return {
        frame: Object.fromEntries(frame),
        dialogBackground: getComputedStyle(modal).backgroundColor,
        dialogColor: getComputedStyle(modal).color,
        dialogTitleColor: getComputedStyle(modalTitle).color,
      };
    }),
  ).toEqual({
    frame: {
      ".topbar": chrome,
      ".sidebar": chrome,
      ".statusbar": chrome,
    },
    dialogBackground: dialogColors.background,
    dialogColor: dialogColors.color,
    dialogTitleColor: dialogColors.title,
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
  ).toEqual(expectation.primaryButton[mode]);
}

test("theme dialog exposes COBALT and PETROL and switches light/dark", async ({
  page,
}) => {
  const dialog = await openThemeDialog(page);
  await expect(dialog.getByText("TWO PALETTES - LIGHT AND DARK")).toBeVisible();
  await expect(dialog.locator(".theme-option")).toHaveCount(2);
  const cobalt = dialog.getByRole("button", { name: "COBALT", exact: true });
  const petrol = dialog.getByRole("button", { name: "PETROL", exact: true });
  await expect(cobalt).toBeVisible();
  await expect(petrol).toBeVisible();
  await expect(cobalt).toHaveAttribute("aria-pressed", "true");
  await expect(cobalt).toContainText("[ ACTIVE ]");
  await expect(petrol).toHaveAttribute("aria-pressed", "false");

  await petrol.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "petrol");
  await expect(petrol).toHaveAttribute("aria-pressed", "true");
  await expect(cobalt).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#3ddbd9");

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#005d5d");
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme=petrol");
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme-mode=light");

  await cobalt.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#0043ce");

  await dialog.getByRole("button", { name: "DARK", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await readTokens(page, ["--primary"]))["--primary"]).toBe("#78a9ff");
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme-mode=dark");

  await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
  await dialog.getByRole("button", { name: "[ CLOSE ]" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "cobalt");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("COBALT and PETROL resolve the documented tokens in light and dark modes", async ({
  page,
}) => {
  const dialog = await openThemeDialog(page);

  for (const expectation of THEME_EXPECTATIONS) {
    await dialog
      .getByRole("button", { name: expectation.label, exact: true })
      .click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      expectation.value,
    );

    await dialog.getByRole("button", { name: "LIGHT", exact: true }).click();
    await expectThemeState(page, expectation, "light");

    await dialog.getByRole("button", { name: "DARK", exact: true }).click();
    await expectThemeState(page, expectation, "dark");
  }
});

test("danger hover keeps readable text in COBALT and PETROL light and dark", async ({
  page,
}) => {
  await mockApp(page);
  await page.goto("/");

  await page.evaluate(() => {
    const probe = document.createElement("button");
    probe.className = "btn btn-danger";
    probe.textContent = "PROBE";
    probe.dataset.themeProbe = "danger";
    probe.style.position = "fixed";
    probe.style.top = "80px";
    probe.style.left = "20px";
    probe.style.zIndex = "200";
    document.body.appendChild(probe);
  });
  const probe = page.locator("[data-theme-probe='danger']");

  // COBALT dark (default): destructive #ff8389, primary-foreground #001141.
  await expect(page.locator("html")).toHaveClass(/dark/);
  await probe.hover();
  await expect(probe).toHaveCSS("background-color", "rgb(255, 131, 137)");
  await expect(probe).toHaveCSS("color", "rgb(0, 17, 65)");

  await page.getByRole("button", { name: /COBALT/ }).click();
  await page.getByRole("button", { name: "LIGHT", exact: true }).click();
  await page.getByRole("button", { name: "[ CLOSE ]" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await probe.hover();
  await expect(probe).toHaveCSS("background-color", "rgb(162, 25, 31)");
  await expect(probe).toHaveCSS("color", "rgb(255, 255, 255)");

  // PETROL: same destructive values, different dark foreground.
  await page.getByRole("button", { name: /COBALT/ }).click();
  await page.getByRole("button", { name: "PETROL", exact: true }).click();
  await page.getByRole("button", { name: "DARK", exact: true }).click();
  await page.getByRole("button", { name: "[ CLOSE ]" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "petrol");
  await probe.hover();
  await expect(probe).toHaveCSS("background-color", "rgb(255, 131, 137)");
  await expect(probe).toHaveCSS("color", "rgb(8, 26, 28)");

  await page.getByRole("button", { name: /PETROL/ }).click();
  await page.getByRole("button", { name: "LIGHT", exact: true }).click();
  await page.getByRole("button", { name: "[ CLOSE ]" }).click();
  await probe.hover();
  await expect(probe).toHaveCSS("background-color", "rgb(162, 25, 31)");
  await expect(probe).toHaveCSS("color", "rgb(255, 255, 255)");
});
