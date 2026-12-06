import { expect, test, type Page } from "@playwright/test";

const HEALTH_PAYLOAD = {
  status: "ok",
  service: "Warehouse 2 API",
  version: "9.9.9-mock",
  environment: "test",
};

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
}

async function mockHealth(page: Page) {
  await page.route("**/api/v1/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(HEALTH_PAYLOAD),
    }),
  );
}

async function openDrawerIfNeeded(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  if (width <= 980) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.locator("#sidebar")).toBeVisible();
  }
}

test.beforeEach(async ({ page }) => {
  await mockHealth(page);
});

test("shell renders the frame, navigation and page furniture", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");

  await expect(page).toHaveTitle(/Warehouse 2/);
  await expect(page.getByRole("heading", { name: "DASHBOARD" })).toBeVisible();
  await expect(page.locator("#sidebar")).toBeAttached();
  await expect(page.locator(".kpi")).toHaveCount(4);
  await expect(page.getByText("PURCHASE ORDER WORKLIST")).toBeVisible();
  await expect(page.getByText("SYSTEM LINK")).toBeVisible();

  const width = page.viewportSize()?.width ?? 0;
  const topbar = await page.locator(".topbar").boundingBox();
  expect(topbar).not.toBeNull();
  if (width > 980) {
    expect(Math.round(topbar?.height ?? 0)).toBe(58);
  } else {
    expect(topbar?.height ?? 0).toBeGreaterThanOrEqual(58);
  }

  const statusbar = await page.locator(".statusbar").boundingBox();
  expect(statusbar).not.toBeNull();
  expect(statusbar?.height ?? 0).toBeGreaterThanOrEqual(37);

  const shell = await page.locator(".shell").boundingBox();
  expect(shell).not.toBeNull();
  expect(shell?.width ?? 0).toBeLessThanOrEqual(1500);

  if (width > 980) {
    const sidebar = await page.locator("#sidebar").boundingBox();
    expect(sidebar).not.toBeNull();
    expect(Math.round(sidebar?.width ?? 0)).toBe(232);
  } else {
    await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
  }

  if (width > 1180) {
    await expect(page.getByRole("button", { name: /MSBUK1/ })).toBeVisible();
  } else {
    await expect(page.locator(".topbar-user")).toBeHidden();
  }

  expect(errors).toEqual([]);
});

test("navigation is a single-open accordion and starts closed", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");
  await openDrawerIfNeeded(page);

  const parents = page.locator(".nav-parent");
  await expect(parents).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) {
    await expect(parents.nth(index)).toHaveAttribute("aria-expanded", "false");
  }

  const overview = page.getByRole("button", { name: "OVERVIEW" });
  await expect(overview).toHaveAttribute("aria-expanded", "false");
  await expect(overview.locator(".nav-dot")).toBeVisible();

  const inventory = page.getByRole("button", { name: "INVENTORY" });
  await inventory.click();
  await expect(inventory).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#nav-panel-inventory")).toBeVisible();
  await expect(page.locator("#nav-panel-inventory")).toContainText("Products");

  const purchasing = page.getByRole("button", { name: "PURCHASING" });
  await purchasing.click();
  await expect(purchasing).toHaveAttribute("aria-expanded", "true");
  await expect(inventory).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#nav-panel-inventory")).toBeHidden();

  const stub = page.locator("#nav-panel-purchasing .nav-link.is-stub").first();
  await expect(stub).toHaveAttribute("aria-disabled", "true");
  await expect(stub).toHaveJSProperty("tagName", "SPAN");

  expect(errors).toEqual([]);
});

test("theme switch applies all palettes and persists across reload", async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto("/");

  await expect(page.locator("html")).toHaveAttribute("data-theme", "as400");
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByRole("button", { name: /AS\/400/ }).click();
  await expect(page.getByRole("heading", { name: "THEME" })).toBeVisible();

  for (const theme of ["CLASSIC", "NORD", "GRUVBOX", "SOLARIZED"] as const) {
    await page.getByRole("button", { name: theme, exact: true }).click();
  }
  await page.getByRole("button", { name: "NORD", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "nord");
  await expect(page.getByRole("button", { name: "NORD", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.getByRole("button", { name: "LIGHT", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme=nord");
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain("theme-mode=light");

  await page.getByRole("button", { name: "[ CLOSE ]" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "nord");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator(".topbar")).toBeVisible();

  expect(errors).toEqual([]);
});

test("generated client renders a mocked API response with loading and success states", async ({
  page,
}) => {
  const errors = watchConsole(page);
  await page.goto("/");

  const check = page.getByRole("button", { name: /CHECK API/ });
  await expect(page.getByText("NO CALL MADE")).toBeVisible();
  await check.click();

  await expect(page.getByText("API OK")).toBeVisible();
  await expect(page.getByText(HEALTH_PAYLOAD.service)).toBeVisible();
  await expect(page.getByText(HEALTH_PAYLOAD.version)).toBeVisible();
  await expect(page.getByText("TEST", { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

test("guards redirect signed-out users and show no permission for a missing scope", async ({
  page,
}) => {
  const errors = watchConsole(page);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "warehouse2.auth.stub",
      JSON.stringify({ session: null }),
    );
  });

  await page.goto("/");
  await page.waitForURL("**/login");
  await expect(page.getByRole("heading", { name: "SIGN IN" })).toBeVisible();

  await page.getByLabel("LOGIN").fill("NOACCESS");
  await page.getByLabel("PASSWORD").fill("demo");
  await page.getByRole("button", { name: "[ SIGN IN ]" }).click();

  await page.waitForURL(/\/denied/);
  await expect(page.getByRole("heading", { name: "ACCESS DENIED" })).toBeVisible();
  await expect(page.getByText("dashboard:view", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "NO PERMISSION" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("sign-in with MFA reaches the dashboard", async ({ page }) => {
  const errors = watchConsole(page);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "warehouse2.auth.stub",
      JSON.stringify({ session: null }),
    );
  });

  await page.goto("/");
  await page.waitForURL("**/login");
  await page.getByLabel("LOGIN").fill("MSBUK1");
  await page.getByLabel("PASSWORD").fill("demo");
  await page.getByRole("button", { name: "[ SIGN IN ]" }).click();

  await page.waitForURL("**/mfa");
  await expect(page.getByRole("heading", { name: "VERIFY" })).toBeVisible();
  await page.getByLabel("AUTHENTICATOR CODE").fill("123456");
  await page.getByRole("button", { name: "[ VERIFY ]" }).click();

  await expect(page.getByRole("heading", { name: "DASHBOARD" })).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) > 1180) {
    await expect(page.getByRole("button", { name: /MSBUK1/ })).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test("expired sessions land on the session-expired screen", async ({ page }) => {
  const errors = watchConsole(page);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "warehouse2.auth.stub",
      JSON.stringify({ session: { status: "expired", user: null } }),
    );
  });

  await page.goto("/");
  await page.waitForURL("**/session-expired");
  await expect(page.getByRole("heading", { name: "SESSION EXPIRED" })).toBeVisible();
  await expect(page.getByRole("button", { name: "[ SIGN IN AGAIN ]" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("drawer traps focus, makes main inert and closes with Escape", async ({ page }) => {
  test.skip(
    (page.viewportSize()?.width ?? 0) > 980,
    "The drawer only exists at 980px and below.",
  );
  const errors = watchConsole(page);
  await page.goto("/");

  const menu = page.getByRole("button", { name: "Open navigation" });
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#sidebar")).toBeVisible();
  await expect(page.locator("#main")).toHaveJSProperty("inert", true);
  await expect(page.getByRole("button", { name: "Close navigation" })).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  const focusStayedInside = await page.evaluate(() =>
    Boolean(document.getElementById("sidebar")?.contains(document.activeElement)),
  );
  expect(focusStayedInside).toBe(true);

  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
  await expect(page.locator("#main")).toHaveJSProperty("inert", false);

  expect(errors).toEqual([]);
});
