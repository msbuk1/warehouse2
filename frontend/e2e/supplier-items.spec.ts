import { expect, test, type Page, type Route } from "@playwright/test";

import { mockIncoterms } from "./incoterms";

/** Supplier items (feature 41): SIT-01, SIT-02, SIT-06 and SIT-07 on screen. */

const ITEM_ID = "00000000-0000-0000-0000-000000004101";
const NEW_ITEM_ID = "00000000-0000-0000-0000-000000004102";
const SUPPLIER_ID = "00000000-0000-0000-0000-000000004201";
const PRODUCT_ID = "00000000-0000-0000-0000-000000004301";

const VIEW = ["dashboard:view", "catalog:product:view", "partners:supplier:view"];
const EDIT = [...VIEW, "catalog:product:edit"];
const EDIT_PRICE = [...EDIT, "catalog:supplier-price:edit"];

const STAMPS = {
  version: 3,
  created_by: "MSBUK1",
  updated_by: "MSBUK1",
  created_at: "2026-12-28T09:00:00Z",
  updated_at: "2026-12-28T09:00:00Z",
};

const ITEM = {
  ...STAMPS,
  id: ITEM_ID,
  product_id: PRODUCT_ID,
  product_sku: "BRG-6204",
  product_description: "Ball bearing 6204",
  supplier_id: SUPPLIER_ID,
  supplier_code: "SUP-001",
  supplier_name: "Acme Bearings Ltd",
  supplier_part_number: "AB-6204" as string | null,
  lead_time_days: 5 as number | null,
  unit_cost: "4.5000" as string | null,
  currency_code: "GBP",
  moq: null as string | null,
  order_multiple: null as string | null,
  incoterm_code: null as string | null,
  incoterm_version: null as string | null,
  incoterm_location: null as string | null,
  is_default: true,
  is_active: true,
  repeated_part_number_skus: [] as string[],
};

const SUPPLIER = {
  ...STAMPS,
  id: SUPPLIER_ID,
  code: "SUP-001",
  name: "Acme Bearings Ltd",
  is_active: true,
  currency: "GBP",
  payment_term_id: null,
  lead_time_days: null,
  has_bank_details: false,
  account_number_masked: null,
};

const PRODUCT = {
  ...STAMPS,
  id: PRODUCT_ID,
  sku: "BRG-6204",
  description: "Ball bearing 6204",
  is_active: true,
};

interface Capture {
  listQueries: URLSearchParams[];
  pickerSearches: string[];
  post: Record<string, unknown> | null;
  patch: Record<string, unknown> | null;
  supplierPatch: Record<string, unknown> | null;
  ifMatch: string | null;
}

function json(route: Route, body: unknown, status = 200, etag?: string) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: etag ? { ETag: etag } : undefined,
    body: JSON.stringify(body),
  });
}

function pageOf(rows: unknown[], total = rows.length) {
  return {
    data: rows,
    pagination: { page: 1, page_size: 20, total, pages: Math.ceil(total / 20) },
  };
}

async function mockApi(
  page: Page,
  permissions: string[],
  options: { item?: Partial<typeof ITEM>; savedSkus?: string[] } = {},
): Promise<Capture> {
  const capture: Capture = {
    listQueries: [],
    pickerSearches: [],
    post: null,
    patch: null,
    supplierPatch: null,
    ifMatch: null,
  };
  let item = { ...ITEM, ...options.item };
  const session = {
    status: "authenticated",
    user: {
      id: "00000000-0000-0000-0000-000000000001",
      login: "MSBUK1",
      display_name: "MSBUK1",
      role: "ADMINISTRATOR",
      roles: ["ADMINISTRATOR"],
      permissions,
      explicit_permissions: [],
      location_scope: null,
      theme: "standard",
      theme_mode: "light",
      density: "comfy",
      break_glass: [],
      reauthenticated_until: null,
    },
  };
  await page.route("**/api/v1/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/v1", "");
    const method = request.method();
    if (path === "/auth/session" || path === "/auth/preferences") {
      return json(route, session);
    }
    if (path === "/supplier-items" && method === "GET") {
      capture.listQueries.push(url.searchParams);
      const search = url.searchParams.get("search");
      return json(route, search === "none" ? pageOf([]) : pageOf([item], 24));
    }
    if (path === "/supplier-items" && method === "POST") {
      capture.post = request.postDataJSON() as Record<string, unknown>;
      item = {
        ...item,
        id: NEW_ITEM_ID,
        repeated_part_number_skus: options.savedSkus ?? [],
      };
      return json(route, item, 201, '"1"');
    }
    if (path.startsWith("/supplier-items/")) {
      if (method === "PATCH") {
        capture.patch = request.postDataJSON() as Record<string, unknown>;
        capture.ifMatch = request.headers()["if-match"] ?? null;
        item = { ...item, ...capture.patch, version: item.version + 1 };
      }
      return json(route, item, 200, `"${item.version}"`);
    }
    if (path === "/suppliers" || path === "/products") {
      capture.pickerSearches.push(url.searchParams.get("search") ?? "");
      return json(route, pageOf([path === "/suppliers" ? SUPPLIER : PRODUCT], 80));
    }
    if (path === `/suppliers/${SUPPLIER_ID}`) {
      if (method === "PATCH") {
        capture.supplierPatch = request.postDataJSON() as Record<string, unknown>;
      }
      return json(route, SUPPLIER, 200, '"3"');
    }
    return json(route, pageOf([]));
  });
  await mockIncoterms(page);
  return capture;
}

test("SIT_01 supplier items are listed, searched and paged", async ({ page }) => {
  const capture = await mockApi(page, VIEW);
  await page.goto("/master-data/supplier-items");

  const row = page.getByRole("row", { name: /SUP-001/ });
  await expect(row).toContainText("AB-6204");
  await expect(row).toContainText("BRG-6204");
  await expect(row).toContainText("4.5000 GBP");
  await expect(page.getByTestId("supplier-item-list-read-only")).toBeVisible();

  await page.getByRole("button", { name: "Next" }).click();
  await expect.poll(() => capture.listQueries.at(-1)?.get("page")).toBe("2");

  await page.getByLabel("Search", { exact: true }).fill("none");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("No matching supplier items")).toBeVisible();
  expect(capture.listQueries.at(-1)?.get("page")).toBe("1");
});

test("SIT_01 a new supplier item warns when its part number is repeated", async ({
  page,
}) => {
  const capture = await mockApi(page, EDIT_PRICE, { savedSkus: ["BRG-6204-BULK"] });
  await page.goto("/master-data/supplier-items/new");

  await page.getByRole("button", { name: "Browse suppliers" }).click();
  const picker = page.getByRole("dialog", { name: "Select supplier" });
  await picker.getByLabel("Search suppliers").fill("acme");
  await expect.poll(() => capture.pickerSearches.at(-1)).toBe("acme");
  await expect(picker.getByText(/Showing the first 50 of 80/)).toBeVisible();
  await picker.getByText("Acme Bearings Ltd").click();

  await page.getByRole("button", { name: "Browse products" }).click();
  await page
    .getByRole("dialog", { name: "Select product" })
    .getByText("Ball bearing 6204")
    .click();
  await page.getByLabel("Supplier part number").fill(" AB-6204 ");
  await page.getByLabel("Agreed price").fill("4.5");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByTestId("repeated-part-number")).toContainText(
    "BRG-6204-BULK",
  );
  expect(capture.post).toEqual({
    supplier_id: SUPPLIER_ID,
    product_id: PRODUCT_ID,
    supplier_part_number: "AB-6204",
    lead_time_days: null,
    unit_cost: "4.5",
    moq: null,
    order_multiple: null,
    is_default: false,
    incoterm_code: null,
    incoterm_version: null,
    incoterm_location: null,
  });
});

test("SIT_02 emptied fields are cleared, not sent as zero", async ({ page }) => {
  const capture = await mockApi(page, EDIT_PRICE);
  await page.goto(`/master-data/supplier-items/${ITEM_ID}`);

  await expect(page.getByLabel("Supplier part number")).toHaveValue("AB-6204");
  await expect(page.getByLabel("Currency")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Browse products" })).toBeDisabled();
  await page.getByLabel("Supplier part number").fill("");
  await page.getByLabel("Agreed price").fill("");
  await page.getByLabel("Lead time, days").fill("");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page).toHaveURL(/\/master-data\/supplier-items$/);
  expect(capture.ifMatch).toBe('"3"');
  expect(capture.patch).toMatchObject({
    supplier_part_number: null,
    unit_cost: null,
    lead_time_days: null,
  });
});

test("SIT_07 the agreed price is read only without its permission", async ({
  page,
}) => {
  const capture = await mockApi(page, EDIT);
  await page.goto(`/master-data/supplier-items/${ITEM_ID}`);

  const price = page.getByLabel("Agreed price");
  await expect(price).toHaveValue("4.5000");
  await expect(price).not.toBeEditable();
  await expect(
    page.getByText("Read only · catalog:supplier-price:edit required"),
  ).toBeVisible();
  await page.getByLabel("Lead time, days").fill("7");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => capture.patch).not.toBeNull();
  expect(capture.patch).toMatchObject({ lead_time_days: 7 });
  expect(capture.patch).not.toHaveProperty("unit_cost");
});

test("SIT_01 the supplier page lists its products and adds one", async ({
  page,
}) => {
  const capture = await mockApi(page, [...EDIT, "partners:supplier:edit"]);
  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);

  const section = page.getByRole("region", { name: "Products" });
  await expect(section.getByRole("link", { name: "BRG-6204" })).toBeVisible();
  await expect(section).toContainText("AB-6204");
  expect(capture.listQueries[0]?.get("supplier_id")).toBe(SUPPLIER_ID);

  await section.getByRole("link", { name: "Add product" }).click();
  await expect(page.getByTestId("supplier-item-supplier")).toHaveValue(
    "SUP-001 · Acme Bearings Ltd",
  );
});

test("SIT_06 supplier item terms are picked from the active rules", async ({
  page,
}) => {
  const capture = await mockApi(page, EDIT);
  await page.goto(`/master-data/supplier-items/${ITEM_ID}`);

  const terms = page.getByLabel("Delivery terms", { exact: true });
  const place = page.getByLabel("Named place");
  await expect(terms.locator("option")).toHaveCount(11); // Ten active rules and blank.
  await expect(terms.locator("option", { hasText: "FAS" })).toHaveCount(0);
  await expect(place).toBeDisabled();

  await terms.selectOption({ label: "DAP 2020 · Delivered at Place" });
  await expect(page.getByText("These delivery terms need a place")).toBeVisible();
  await place.fill(" Crewe ");
  await expect(page.getByText("These delivery terms need a place")).toBeHidden();
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => capture.patch).not.toBeNull();
  expect(capture.patch).toMatchObject({
    incoterm_code: "DAP",
    incoterm_version: "2020",
    incoterm_location: "Crewe",
  });
});

test("SIT_06 a record keeps a deactivated rule, and its terms can be cleared", async ({
  page,
}) => {
  const capture = await mockApi(page, EDIT, {
    item: {
      incoterm_code: "FAS",
      incoterm_version: "2020",
      incoterm_location: "Port of Felixstowe",
    },
  });
  await page.goto(`/master-data/supplier-items/${ITEM_ID}`);

  const terms = page.getByLabel("Delivery terms", { exact: true });
  await expect(terms).toHaveValue("FAS-2020");
  await expect(terms.locator("option:checked")).toContainText("Free Alongside Ship");
  await terms.selectOption("");
  await expect(page.getByLabel("Named place")).toHaveValue("");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => capture.patch).not.toBeNull();
  expect(capture.patch).toMatchObject({
    incoterm_code: null,
    incoterm_version: null,
    incoterm_location: null,
  });
});

test("SIT_06 terms are left alone when the list can't be read", async ({ page }) => {
  const capture = await mockApi(
    page,
    EDIT.filter((code) => code !== "partners:supplier:view"),
    {
      item: {
        incoterm_code: "DAP",
        incoterm_version: "2020",
        incoterm_location: "Crewe",
      },
    },
  );
  await page.goto(`/master-data/supplier-items/${ITEM_ID}`);

  const terms = page.getByLabel("Delivery terms", { exact: true });
  await expect(terms).toBeDisabled();
  await expect(terms).toHaveValue("DAP-2020");
  await page.getByLabel("Lead time, days").fill("9");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => capture.patch).not.toBeNull();
  expect(capture.patch).not.toHaveProperty("incoterm_code");
});

test("SIT_06 a supplier's own terms are saved on the supplier form", async ({
  page,
}) => {
  const capture = await mockApi(page, [...EDIT, "partners:supplier:edit"]);
  await page.goto(`/master-data/suppliers/${SUPPLIER_ID}`);

  await page
    .getByLabel("Delivery terms", { exact: true })
    .selectOption({ label: "FCA 2020 · Free Carrier" });
  await page.getByLabel("Named place").fill("Leeds");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(() => capture.supplierPatch).not.toBeNull();
  expect(capture.supplierPatch).toMatchObject({
    incoterm_code: "FCA",
    incoterm_version: "2020",
    incoterm_location: "Leeds",
  });
});

test("SIT_06 rules are deactivated and activated, never edited", async ({ page }) => {
  await mockApi(page, [...VIEW, "partners:supplier:edit"]);
  const capture = await mockIncoterms(page);
  await page.goto("/master-data/delivery-terms");

  await expect(page.getByRole("row")).toHaveCount(12);
  await expect(page.getByRole("row", { name: /DPU/ })).toContainText("Yes");
  await expect(page.getByRole("row", { name: /FOB/ })).toContainText(
    "Sea and inland waterway",
  );

  await page.getByRole("button", { name: "Deactivate FOB 2020" }).click();
  const dialog = page.getByRole("dialog", { name: "Deactivate delivery term" });
  await expect(dialog).toContainText("Records that use it keep it");
  await dialog.getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByRole("button", { name: "Activate FOB 2020" })).toBeVisible();

  await page.getByRole("button", { name: "Activate FOB 2020" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Activate" }).click();
  await expect(page.getByRole("button", { name: "Deactivate FOB 2020" })).toBeVisible();
  expect(capture.patches).toEqual([
    { path: "/incoterms/FOB/2020", body: { is_active: false }, ifMatch: '"1"' },
    { path: "/incoterms/FOB/2020", body: { is_active: true }, ifMatch: '"2"' },
  ]);
});

test("SIT_06 a refused change is explained and the list is read again", async ({
  page,
}) => {
  await mockApi(page, [...VIEW, "partners:supplier:edit"]);
  const capture = await mockIncoterms(page, { refuseChange: true });
  await page.goto("/master-data/delivery-terms");

  await page.getByRole("button", { name: "Deactivate FOB 2020" }).click();
  const readsBefore = capture.reads;
  await page.getByRole("dialog").getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect.poll(() => capture.reads).toBeGreaterThan(readsBefore);
});

test("SIT_06 the list is read only without the supplier edit permission", async ({
  page,
}) => {
  await mockApi(page, VIEW);
  await page.goto("/master-data/delivery-terms");

  await expect(page.getByTestId("delivery-terms-read-only")).toBeVisible();
  await expect(page.getByRole("button", { name: /activate/i })).toHaveCount(0);
});
