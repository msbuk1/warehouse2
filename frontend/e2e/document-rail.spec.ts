import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const JOURNAL_1_ID = "00000000-0000-0000-0000-000000002001";
const JOURNAL_2_ID = "00000000-0000-0000-0000-000000002002";

const PERMISSIONS = ["dashboard:view", "accounting:journal:view"];

const BASE_USER = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  explicitPermissions: [] as string[],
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
    break_glass: [],
    reauthenticated_until: null,
  };
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function journalOut(id: string, journalNumber: string) {
  return {
    id,
    journal_number: journalNumber,
    document_date: "2026-04-01",
    accounting_date: "2026-04-01",
    description: "Opening accrual",
    status: "POSTED",
    is_closing: false,
    closing_fiscal_year_id: null,
    reverses_id: null,
    reversed_by_id: null,
    total_debit: "100.00",
    total_credit: "100.00",
    source_type: null,
    source_id: null,
    created_at: "2026-04-01T09:00:00Z",
    lines: [
      {
        id: "00000000-0000-0000-0000-000000002101",
        line_number: 1,
        account_id: "00000000-0000-0000-0000-000000001002",
        account_code: "1100",
        account_name: "Cash at Bank",
        debit: "100.00",
        credit: "0.00",
        description: "Receipt",
        dimensions: [],
      },
      {
        id: "00000000-0000-0000-0000-000000002102",
        line_number: 2,
        account_id: "00000000-0000-0000-0000-000000001004",
        account_code: "4100",
        account_name: "Sales Revenue",
        debit: "0.00",
        credit: "100.00",
        description: "Sale",
        dimensions: [],
      },
    ],
  };
}

async function mockApi(page: Page) {
  const body = JSON.stringify({
    status: "authenticated",
    user: wireUser(authUser(PERMISSIONS)),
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

  await page.route("**/api/v1/journals/**", async (route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    const path = new URL(route.request().url()).pathname;
    if (/^\/api\/v1\/journals\/[^/]+\/scheduled-reversal$/.test(path)) {
      return json(route, null);
    }
    const match = /^\/api\/v1\/journals\/([^/]+)$/.exec(path);
    if (match) {
      if (match[1] === JOURNAL_1_ID) {
        return json(route, journalOut(JOURNAL_1_ID, "JE-2026-001"));
      }
      if (match[1] === JOURNAL_2_ID) {
        return json(route, journalOut(JOURNAL_2_ID, "JE-2026-002"));
      }
      return json(
        route,
        {
          error: {
            code: "not_found",
            message: "Journal not found.",
            details: null,
            request_id: "test-request",
          },
        },
        404,
      );
    }
    return route.fallback();
  });
}

test.beforeEach(async ({ page }) => {
  // Clear the persisted preference once per test document; the marker survives
  // reloads so persistence assertions still observe the toggled state.
  await page.addInitScript(() => {
    const marker = "__w2_doc_rail_test_cleaned__";
    if (window.localStorage.getItem(marker) !== "1") {
      window.localStorage.removeItem("w2.document-rail");
      window.localStorage.setItem(marker, "1");
    }
  });
});

test("document rail hides, widens the document and persists across reloads and navigation", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/finance/journals/${JOURNAL_1_ID}`);

  const layout = page.locator(".document-layout");
  const main = layout.locator(":scope > .stack");
  const rail = layout.locator(":scope > .rail");
  const toggle = page.getByTestId("doc-rail-toggle");

  await expect(page.getByRole("heading", { name: "JE-2026-001" })).toBeVisible();
  await expect(rail).toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("type", "button");
  await expect(toggle).toHaveText("[ HIDE PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("html")).toHaveAttribute(
    "data-document-rail",
    "shown",
  );

  const viewportWidth = page.viewportSize()?.width ?? 0;
  const mainBefore = await main.boundingBox();
  expect(mainBefore).not.toBeNull();

  await toggle.click();
  await expect(rail).toBeHidden();
  await expect(toggle).toHaveText("[ SHOW PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("html")).toHaveAttribute(
    "data-document-rail",
    "hidden",
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.localStorage.getItem("w2.document-rail")),
    )
    .toBe("hidden");

  const mainAfter = await main.boundingBox();
  expect(mainAfter).not.toBeNull();
  if (viewportWidth > 1100) {
    expect(mainAfter!.width).toBeGreaterThan(mainBefore!.width + 100);
  } else {
    // At narrow widths the rail already stacks below; hiding keeps the main
    // column at full width.
    expect(mainAfter!.width).toBeGreaterThanOrEqual(mainBefore!.width - 1);
  }
  const columnCount = await layout.evaluate(
    (element) =>
      getComputedStyle(element)
        .gridTemplateColumns.trim()
        .split(/\s+/)
        .filter(Boolean).length,
  );
  expect(columnCount).toBe(1);

  await page.reload();
  await expect(page.getByRole("heading", { name: "JE-2026-001" })).toBeVisible();
  await expect(rail).toBeHidden();
  await expect(toggle).toHaveText("[ SHOW PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("html")).toHaveAttribute(
    "data-document-rail",
    "hidden",
  );

  await page.goto(`/finance/journals/${JOURNAL_2_ID}`);
  await expect(page.getByRole("heading", { name: "JE-2026-002" })).toBeVisible();
  await expect(rail).toBeHidden();
  await expect(toggle).toHaveText("[ SHOW PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();
  await expect(rail).toBeVisible();
  await expect(toggle).toHaveText("[ HIDE PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(() =>
      page.evaluate(() => window.localStorage.getItem("w2.document-rail")),
    )
    .toBe("shown");

  await page.reload();
  await expect(page.getByRole("heading", { name: "JE-2026-002" })).toBeVisible();
  await expect(rail).toBeVisible();
  await expect(toggle).toHaveText("[ HIDE PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test("narrow viewport can hide and restore the stacked document rail", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto(`/finance/journals/${JOURNAL_1_ID}`);

  const layout = page.locator(".document-layout");
  const main = layout.locator(":scope > .stack");
  const rail = layout.locator(":scope > .rail");
  const toggle = page.getByTestId("doc-rail-toggle");

  await expect(page.getByRole("heading", { name: "JE-2026-001" })).toBeVisible();
  await expect(rail).toBeVisible();
  const mainBefore = await main.boundingBox();
  expect(mainBefore).not.toBeNull();

  await toggle.click();
  await expect(rail).toBeHidden();
  await expect(toggle).toHaveText("[ SHOW PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const mainAfter = await main.boundingBox();
  expect(mainAfter).not.toBeNull();
  expect(mainAfter!.width).toBeGreaterThanOrEqual(mainBefore!.width - 1);
  const columnCount = await layout.evaluate(
    (element) =>
      getComputedStyle(element)
        .gridTemplateColumns.trim()
        .split(/\s+/)
        .filter(Boolean).length,
  );
  expect(columnCount).toBe(1);

  await toggle.click();
  await expect(rail).toBeVisible();
  await expect(toggle).toHaveText("[ HIDE PANEL ]");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});
