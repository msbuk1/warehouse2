import { expect, test, type Page, type Route } from "@playwright/test";

/** Data load centre (feature 23, stage 1; DL-01, DL-04, X-14).
 *
 * Everything is mocked in the assistant-provider spec style: no live
 * backend. The spec covers the load centre opening for an imports:run
 * user, definitions and template links from the API, a small upload and
 * validate flow, and the entry/route being denied without the permission.
 */

const SESSION_ID = "11111111-1111-1111-1111-111111111111";
const FILE_ID = "22222222-2222-2222-2222-222222222222";

const USER = {
  id: "33333333-3333-3333-3333-333333333333",
  login: "loader",
  display_name: "Load User",
  role: "USER",
  roles: ["USER"],
  permissions: ["dashboard:view", "imports:run"],
  explicit_permissions: [],
  location_scope: null,
  theme: "standard",
  theme_mode: "light",
  density: "comfy",
  language: null as string | null,
  break_glass: [],
  reauthenticated_until: null,
};

const DEFINITIONS = [
  {
    key: "uoms",
    label: "Units of measure",
    columns: [
      { name: "code", required: true, description: "The unit code" },
      { name: "name", required: true, description: "The unit name" },
    ],
    dependencies: [],
    version: "1",
    natural_key_columns: ["code"],
  },
];

let uploadedFile: Record<string, unknown> | null = null;

function validatedFile(): Record<string, unknown> {
  return {
    ...(uploadedFile ?? {}),
    status: "VALIDATED",
    revision: 2,
    cleanliness: {
      score: "90.0",
      missing: 1,
      invalid: 0,
      inconsistent: 0,
      scored_cell_count: 10,
    },
    issues: [],
    execution_plan: {
      definition_key: "uoms",
      mode: "CREATE",
      operations: [
        {
          source_row: 2,
          operation: "create",
          natural_key: ["EA"],
          values: { code: "EA", name: "Each" },
          before: {},
          after: {},
          references: {},
        },
      ],
    },
    valid_row_count: 1,
    error_count: 0,
    warning_count: 0,
    skip_count: 0,
  };
}

async function mockLoadCentre(page: Page, permissions: string[] = USER.permissions) {
  uploadedFile = null;
  const user = { ...USER, permissions };

  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ json: { status: "authenticated", user } }),
  );
  await page.route("**/api/v1/labels/text/*", (route) =>
    route.fulfill({ json: { language: "en", texts: {} } }),
  );
  // One dispatcher by pathname: separate glob routes for /imports and
  // /imports/sessions overlap, and the later one would swallow the other.
  await page.route("**/api/v1/imports**", (route: Route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname.endsWith("/imports/definitions")) {
      return route.fulfill({ json: DEFINITIONS });
    }
    if (pathname.endsWith("/imports/mapping-profiles")) {
      return route.fulfill({ json: [] });
    }
    if (pathname.endsWith("/validate")) {
      uploadedFile = validatedFile();
      return route.fulfill({ json: uploadedFile });
    }
    if (pathname.endsWith("/files")) {
      uploadedFile = {
        id: FILE_ID,
        session_id: SESSION_ID,
        definition_key: "uoms",
        mode: "CREATE",
        position: 0,
        file_name: "uoms.csv",
        source_checksum: "abc123",
        load_spec_checksum: "def456",
        load_spec: null,
        mapping_profile_id: null,
        mapping: {},
        recipes: [],
        resolved_aliases: {},
        column_profile: {},
        cleanliness: {},
        issues: [],
        execution_plan: null,
        plan_checksum: null,
        revision: 1,
        status: "UPLOADED",
        import_batch_id: null,
        job_id: null,
        job_status: null,
        job_progress: null,
        valid_row_count: 0,
        error_count: 0,
        warning_count: 0,
        skip_count: 0,
      };
      return route.fulfill({ status: 201, json: uploadedFile });
    }
    if (pathname.endsWith(`/imports/sessions/${SESSION_ID}`)) {
      return route.fulfill({
        json: {
          id: SESSION_ID,
          owner: "loader",
          status: "DRAFT",
          files: uploadedFile ? [uploadedFile] : [],
        },
      });
    }
    if (pathname.endsWith("/imports/sessions")) {
      if (request.method() === "POST") {
        return route.fulfill({
          status: 201,
          json: { id: SESSION_ID, owner: "loader", status: "DRAFT", files: [] },
        });
      }
      return route.fulfill({
        json: uploadedFile
          ? [{ id: SESSION_ID, owner: "loader", status: "DRAFT", files: [uploadedFile] }]
          : [],
      });
    }
    if (pathname.endsWith("/imports")) {
      return route.fulfill({
        json: {
          data: [],
          pagination: { page: 1, page_size: 20, total: 0, pages: 0 },
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
}

async function openSystemGroup(page: Page) {
  const openNav = page.getByRole("button", { name: "Open navigation" });
  if (await openNav.isVisible()) {
    await openNav.click();
  }
  await page.getByRole("button", { name: /System/ }).click();
}

test("DL-01 load centre lists definitions and template links for an imports:run user", async ({
  page,
}) => {
  await mockLoadCentre(page);
  await page.goto("/system/data-load");

  await expect(
    page.getByRole("heading", { name: "Data load", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /Units of measure/ }),
  ).toBeVisible();
  const template = page.getByTestId("import-template-uoms");
  await expect(template).toBeVisible();
  await expect(template).toHaveAttribute(
    "href",
    "/api/v1/imports/definitions/uoms/template.csv",
  );

  // The sidebar entry is under System for imports:run holders.
  await openSystemGroup(page);
  await expect(
    page.getByRole("link", { name: "Data load" }),
  ).toBeVisible();
});

test("DL-01 upload a tiny CSV and validate it", async ({ page }) => {
  await mockLoadCentre(page);
  await page.goto("/system/data-load");

  await page.locator('input[type="file"]').setInputFiles({
    name: "uoms.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("code,name\nEA,Each\n"),
  });
  await page.getByRole("button", { name: "Start load" }).click();

  const fileRegion = page.getByRole("region", { name: "uoms.csv" });
  await expect(fileRegion).toBeVisible();
  await fileRegion.getByRole("button", { name: /^Validate$/ }).click();

  await expect(fileRegion.getByText("Validated", { exact: true })).toBeVisible();
  await expect(page.getByTestId("import-cleanliness-score")).toHaveText("90.0%");
});

test("X-14 the load centre is denied without imports:run", async ({ page }) => {
  await mockLoadCentre(page, ["dashboard:view"]);
  await page.goto("/system/data-load");

  await expect(page).toHaveURL(/\/denied/);

  // The entry is filtered out of the navigation entirely, so it is absent
  // whether or not the System group is opened.
  await expect(
    page.getByRole("link", { name: "Data load" }),
  ).toHaveCount(0);
});
