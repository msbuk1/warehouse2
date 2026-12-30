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
const BATCH_ID = "55555555-5555-5555-5555-555555555555";
const DOCUMENT_ID = "66666666-6666-6666-6666-666666666666";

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
    kind: "MASTER",
    document_group_column: null,
  },
];

const TRANSACTIONAL_DEFINITION = {
  key: "stock-adjustments",
  label: "Stock adjustments",
  columns: [
    { name: "warehouse_code", required: true, description: "The warehouse code" },
    { name: "reason", required: true, description: "The adjustment reason" },
  ],
  dependencies: [],
  version: "1",
  natural_key_columns: [],
  kind: "TRANSACTIONAL",
  document_group_column: "warehouse_code",
};

const TRANSACTIONAL_BATCH: Record<string, unknown> = {
  id: BATCH_ID,
  definition_key: "stock-adjustments",
  mode: "CREATE",
  file_name: "adjustments.csv",
  checksum: "abc123",
  load_spec_checksum: "def456",
  definition_version: "1",
  load_spec: null,
  approved_plan: null,
  approved_plan_checksum: null,
  status: "COMMITTED",
  dry_run: false,
  row_count: 3,
  valid_row_count: 2,
  error_count: 1,
  errors: [],
  summary: {
    documents: [
      {
        group_key: "WH1 breakdown",
        outcome: "COMMITTED",
        document_type: "ADJUST",
        document_id: null,
        document_number: "ADJ-2026-001",
        source_rows: [2, 3],
        issues: [],
        reversal_outcome: null,
      },
    ],
    documents_committed: 1,
    documents_skipped: 1,
    documents_failed: 0,
    all_or_nothing: false,
  },
  actor: "loader",
  started_at: "2026-12-30T10:00:00Z",
  finished_at: "2026-12-30T10:01:00Z",
  created_at: "2026-12-30T10:00:00Z",
  updated_at: "2026-12-30T10:01:00Z",
};

const BATCH_DOCUMENTS = [
  {
    id: DOCUMENT_ID,
    batch_id: BATCH_ID,
    definition_key: "stock-adjustments",
    document_group_key: "WH1 breakdown",
    document_type: "ADJUST",
    document_id: null,
    document_number: "ADJ-2026-001",
    outcome: "COMMITTED",
    issues: [
      {
        kind: "INVALID_VALUE",
        severity: "error",
        stage: "validation",
        source_row: 3,
        field: "product_sku",
        message: "Unknown product SKU",
      },
    ],
    reversal_outcome: null,
    rows: [
      {
        id: "77777777-7777-7777-7777-777777777777",
        batch_id: BATCH_ID,
        document_result_id: DOCUMENT_ID,
        document_group_key: "WH1 breakdown",
        source_row: 2,
        outcome: "COMMITTED",
        issues: [],
      },
      {
        id: "88888888-8888-8888-8888-888888888888",
        batch_id: BATCH_ID,
        document_result_id: DOCUMENT_ID,
        document_group_key: "WH1 breakdown",
        source_row: 3,
        outcome: "SKIPPED",
        issues: [
          {
            kind: "INVALID_VALUE",
            severity: "error",
            stage: "validation",
            source_row: 3,
            field: "product_sku",
            message: "Unknown product SKU",
          },
        ],
      },
    ],
  },
];

let uploadedFile: Record<string, unknown> | null = null;
let lastUploadUrl: string | null = null;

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

interface MockOptions {
  definitions?: Record<string, unknown>[];
  batches?: Record<string, unknown>[];
  documents?: Record<string, unknown>[];
}

async function mockLoadCentre(
  page: Page,
  permissions: string[] = USER.permissions,
  options: MockOptions = {},
) {
  uploadedFile = null;
  lastUploadUrl = null;
  const definitions = options.definitions ?? DEFINITIONS;
  const batches = options.batches ?? [];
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
      return route.fulfill({ json: definitions });
    }
    if (pathname.endsWith(`/imports/${BATCH_ID}/documents`)) {
      return route.fulfill({ json: options.documents ?? [] });
    }
    if (pathname.endsWith(`/imports/${BATCH_ID}`)) {
      const batch = batches.find((item) => item.id === BATCH_ID);
      return batch
        ? route.fulfill({ json: batch })
        : route.fulfill({ status: 404, json: {} });
    }
    if (pathname.endsWith("/imports/mapping-profiles")) {
      return route.fulfill({ json: [] });
    }
    if (pathname.endsWith("/validate")) {
      uploadedFile = validatedFile();
      return route.fulfill({ json: uploadedFile });
    }
    if (pathname.endsWith("/files")) {
      lastUploadUrl = request.url();
      const uploadParams = new URL(request.url()).searchParams;
      uploadedFile = {
        id: FILE_ID,
        session_id: SESSION_ID,
        definition_key: uploadParams.get("definition") ?? "uoms",
        mode: uploadParams.get("mode") ?? "CREATE",
        position: 0,
        file_name: uploadParams.get("file_name") ?? "uoms.csv",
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
          data: batches,
          pagination: { page: 1, page_size: 20, total: batches.length, pages: 0 },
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

test("DL-07 transactional definitions are grouped under their own heading", async ({
  page,
}) => {
  await mockLoadCentre(page, undefined, {
    definitions: [...DEFINITIONS, TRANSACTIONAL_DEFINITION],
  });
  await page.goto("/system/data-load");

  await expect(
    page.getByRole("heading", { name: "Master change", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Transactional", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /Stock adjustments/ }),
  ).toBeVisible();
});

test("DL-07 all or nothing appears only for transactional kinds and is sent on upload", async ({
  page,
}) => {
  await mockLoadCentre(page, undefined, {
    definitions: [...DEFINITIONS, TRANSACTIONAL_DEFINITION],
  });
  await page.goto("/system/data-load");

  const kindSelect = page.locator("#import-new-definition");
  await expect(kindSelect).toHaveValue("uoms");
  await expect(page.getByLabel("All or nothing")).toHaveCount(0);
  await expect(page.locator("#import-new-mode-label")).toBeVisible();

  await kindSelect.selectOption("stock-adjustments");
  const toggle = page.getByLabel("All or nothing");
  await expect(toggle).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(page.locator("#import-new-mode-label")).toHaveCount(0);
  await expect(
    page.getByText(/valid documents are committed/),
  ).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({
    name: "adjustments.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("warehouse_code,reason\nWH1,breakdown\n"),
  });
  await toggle.check();
  await page.getByRole("button", { name: "Start load" }).click();

  await expect(
    page.getByRole("region", { name: "adjustments.csv" }),
  ).toBeVisible();
  await expect.poll(() => lastUploadUrl).toContain("definition=stock-adjustments");
  await expect.poll(() => lastUploadUrl).toContain("mode=CREATE");
  await expect.poll(() => lastUploadUrl).toContain("all_or_nothing=true");
});

test("DL-07 batch detail renders persisted document results", async ({ page }) => {
  await mockLoadCentre(page, undefined, {
    definitions: [...DEFINITIONS, TRANSACTIONAL_DEFINITION],
    batches: [TRANSACTIONAL_BATCH],
    documents: BATCH_DOCUMENTS,
  });
  await page.goto("/system/data-load");

  await page
    .getByRole("button", { name: "View batch adjustments.csv" })
    .click();

  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
  const documents = page.getByTestId("import-batch-documents");
  await expect(documents.getByText("WH1 breakdown")).toBeVisible();
  await expect(documents.getByText("Document ADJ-2026-001")).toBeVisible();
  await expect(documents.getByText("Committed", { exact: true })).toBeVisible();
  await expect(documents.getByText("1 issue")).toBeVisible();
  await expect(documents.getByText(/Unknown product SKU/)).toBeVisible();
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
