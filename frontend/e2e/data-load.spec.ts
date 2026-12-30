import { expect, test, type Page, type Route } from "@playwright/test";

/** Guided data load centre (DL-01, DL-02, DL-07 and X-14).
 *
 * Every backend response is mocked. State changes in these routes mirror the
 * real API so the tests can assert the rendered step and persisted result.
 */

const SESSION_ID = "11111111-1111-1111-1111-111111111111";
const FILE_ID = "22222222-2222-2222-2222-222222222222";
const JOB_ID = "44444444-4444-4444-4444-444444444444";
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

const MASTER_DEFINITION = {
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
};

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

const DEFINITIONS = [MASTER_DEFINITION, TRANSACTIONAL_DEFINITION];

const SERVER_ISSUES = [
  {
    kind: "CUSTOM_SERVER_RULE",
    severity: "warning",
    stage: "validation",
    source_row: 3,
    field: "name",
    before: "Each",
    after: "Each revised",
    message: "The server warning wording is preserved.",
    target_entity: "uoms",
  },
  {
    kind: "MISSING_REQUIRED_VALUE",
    severity: "error",
    stage: "validation",
    source_row: 4,
    field: "code",
    before: null,
    after: null,
    message: "The server requires a unit code on this row.",
    target_entity: "uoms",
  },
];

const UPDATE_PLAN = {
  definition_key: "uoms",
  mode: "UPDATE",
  operations: [
    {
      source_row: 3,
      operation: "update",
      natural_key: ["EA"],
      values: { code: "EA", name: "Each revised" },
      before: { name: "Each" },
      after: { name: "Each revised" },
      references: {},
    },
  ],
};

const DOCUMENT_PLAN = {
  definition_key: "stock-adjustments",
  mode: "CREATE",
  operations: [],
  documents: [
    {
      group_key: "WH1 breakdown",
      source_rows: [2, 3],
      operations: [],
    },
  ],
};

type JsonObject = Record<string, unknown>;

function makeFile(overrides: JsonObject = {}): JsonObject {
  return {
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
    last_touched_at: "2026-12-30T10:00:00Z",
    created_at: "2026-12-30T10:00:00Z",
    updated_at: "2026-12-30T10:00:00Z",
    ...overrides,
  };
}

function validatedFile(overrides: JsonObject = {}): JsonObject {
  return makeFile({
    status: "VALIDATED",
    revision: 2,
    cleanliness: {
      score: "90.0",
      missing: 1,
      invalid: 0,
      inconsistent: 0,
      scored_cell_count: 10,
    },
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
    plan_checksum: "plan789",
    job_id: JOB_ID,
    job_status: "SUCCEEDED",
    job_progress: 100,
    valid_row_count: 1,
    error_count: 0,
    warning_count: 0,
    skip_count: 0,
    ...overrides,
  });
}

function failedFile(overrides: JsonObject = {}): JsonObject {
  return makeFile({
    status: "FAILED",
    mode: "UPDATE",
    revision: 2,
    cleanliness: {
      score: "75.0",
      missing: 1,
      invalid: 1,
      inconsistent: 0,
      scored_cell_count: 8,
    },
    issues: SERVER_ISSUES,
    execution_plan: UPDATE_PLAN,
    valid_row_count: 1,
    error_count: 1,
    warning_count: 1,
    skip_count: 1,
    ...overrides,
  });
}

function makeBatch(overrides: JsonObject = {}): JsonObject {
  return {
    id: BATCH_ID,
    definition_key: "uoms",
    mode: "CREATE",
    file_name: "uoms.csv",
    checksum: "abc123",
    load_spec_checksum: "def456",
    definition_version: "1",
    load_spec: null,
    approved_plan: validatedFile().execution_plan,
    approved_plan_checksum: "plan789",
    status: "COMMITTED",
    dry_run: false,
    row_count: 1,
    valid_row_count: 1,
    error_count: 0,
    errors: [],
    summary: { created_rows: 1, updated_rows: 0, skipped_rows: 0 },
    actor: "loader",
    started_at: "2026-12-30T10:00:00Z",
    finished_at: "2026-12-30T10:01:00Z",
    created_at: "2026-12-30T10:00:00Z",
    updated_at: "2026-12-30T10:01:00Z",
    ...overrides,
  };
}

const TRANSACTIONAL_BATCH = makeBatch({
  definition_key: "stock-adjustments",
  file_name: "adjustments.csv",
  row_count: 3,
  valid_row_count: 2,
  error_count: 1,
  approved_plan: DOCUMENT_PLAN,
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
});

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

interface MockOptions {
  definitions?: JsonObject[];
  initialFile?: JsonObject | null;
  initialSessionStatus?: string;
  batches?: JsonObject[];
  documents?: JsonObject[];
  asynchronousValidation?: boolean;
  validationResult?: JsonObject;
}

interface MockState {
  file: JsonObject | null;
  sessionStatus: string;
  batches: JsonObject[];
  uploadUrls: string[];
  uploadBodies: Array<string | null>;
  createSessionRequests: number;
  commitRequests: number;
  reversalRequests: number;
  validationRequests: number;
  sessionPollsDuringValidation: number;
}

async function mockLoadCentre(
  page: Page,
  permissions: string[] = USER.permissions,
  options: MockOptions = {},
): Promise<MockState> {
  const definitions = options.definitions ?? DEFINITIONS;
  const documents = options.documents ?? [];
  const user = { ...USER, permissions };
  const state: MockState = {
    file: options.initialFile ?? null,
    sessionStatus: options.initialSessionStatus ?? (options.initialFile ? "DRAFT" : "DRAFT"),
    batches: [...(options.batches ?? [])],
    uploadUrls: [],
    uploadBodies: [],
    createSessionRequests: 0,
    commitRequests: 0,
    reversalRequests: 0,
    validationRequests: 0,
    sessionPollsDuringValidation: 0,
  };

  const session = (): JsonObject => ({
    id: SESSION_ID,
    owner: "loader",
    status: state.sessionStatus,
    files: state.file ? [state.file] : [],
    created_at: "2026-12-30T10:00:00Z",
    updated_at: "2026-12-30T10:01:00Z",
  });

  /** The current file as the server returns it after a successful validation:
   * identity kept, results and status from the validated fixture. */
  const validatedNow = (): JsonObject =>
    validatedFile({
      id: state.file?.id ?? FILE_ID,
      session_id: state.file?.session_id ?? SESSION_ID,
      definition_key: state.file?.definition_key ?? "uoms",
      mode: state.file?.mode ?? "CREATE",
      position: state.file?.position ?? 0,
      file_name: state.file?.file_name ?? "uoms.csv",
      load_spec: state.file?.load_spec ?? null,
      mapping: state.file?.mapping ?? {},
      recipes: state.file?.recipes ?? [],
    });

  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ json: { status: "authenticated", user } }),
  );
  await page.route("**/api/v1/labels/text/*", (route) =>
    route.fulfill({ json: { language: "en", texts: {} } }),
  );

  // Dispatch by pathname because the imports collection and nested session
  // routes overlap. Playwright uses the most recently registered route first.
  await page.route("**/api/v1/imports**", (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;

    const templateMatch = pathname.match(
      /\/imports\/definitions\/([^/]+)\/template\.csv$/,
    );
    if (templateMatch) {
      const key = decodeURIComponent(templateMatch[1] ?? "");
      if (key === "uoms") {
        return route.fulfill({
          status: 200,
          contentType: "text/csv; charset=utf-8",
          headers: {
            "Content-Disposition": 'attachment; filename="import-template-uoms.csv"',
            "X-Content-Type-Options": "nosniff",
          },
          body: "code,name\nEA,Each\n",
        });
      }
      if (key === "stock-adjustments") {
        return route.fulfill({
          status: 200,
          contentType: "text/csv; charset=utf-8",
          headers: {
            "Content-Disposition":
              'attachment; filename="import-template-stock-adjustments.csv"',
            "X-Content-Type-Options": "nosniff",
          },
          body: "warehouse_code,reason\nWH1,breakdown\n",
        });
      }
      return route.fulfill({ status: 404, json: {} });
    }
    if (pathname.endsWith("/imports/definitions")) {
      return route.fulfill({ json: definitions });
    }
    if (pathname.endsWith(`/imports/${BATCH_ID}/documents`)) {
      return route.fulfill({ json: documents });
    }
    if (pathname.endsWith(`/imports/${BATCH_ID}/reverse`)) {
      state.reversalRequests += 1;
      return route.fulfill({
        json: {
          reversed: false,
          reason: "The document has progressed and cannot be reversed.",
          batch_id: BATCH_ID,
          reversed_rows: 0,
          reversed_at: null,
          reversed_documents: 0,
          refused_documents: 1,
          documents: [
            {
              group_key: "WH1 breakdown",
              outcome: "REVERSAL_REFUSED",
              document_number: "ADJ-2026-001",
              detail: {
                message: "The document has progressed and cannot be reversed.",
              },
            },
          ],
        },
      });
    }
    if (pathname.endsWith(`/imports/${BATCH_ID}`)) {
      const batch = state.batches.find((item) => item.id === BATCH_ID);
      return batch
        ? route.fulfill({ json: batch })
        : route.fulfill({ status: 404, json: {} });
    }
    if (pathname.endsWith("/imports/mapping-profiles")) {
      return route.fulfill({ json: [] });
    }
    if (pathname.endsWith(`/imports/sessions/${SESSION_ID}/commit`)) {
      state.commitRequests += 1;
      const batch = makeBatch({
        definition_key: state.file?.definition_key,
        mode: state.file?.mode,
        file_name: state.file?.file_name,
        approved_plan: state.file?.execution_plan,
        row_count: state.file?.valid_row_count,
        valid_row_count: state.file?.valid_row_count,
      });
      state.batches = [batch, ...state.batches.filter((item) => item.id !== BATCH_ID)];
      state.file = validatedFile({
        ...state.file,
        status: "COMMITTED",
        import_batch_id: BATCH_ID,
        job_status: "SUCCEEDED",
        job_progress: 100,
      });
      state.sessionStatus = "COMMITTED";
      return route.fulfill({
        json: {
          session: session(),
          batches: [batch],
          failed_file_id: null,
          blocked_file_ids: [],
          issues: [],
        },
      });
    }
    if (pathname.endsWith("/validate")) {
      state.validationRequests += 1;
      if (options.asynchronousValidation) {
        state.file = makeFile({
          ...state.file,
          status: "VALIDATING",
          job_id: JOB_ID,
          job_status: "QUEUED",
          job_progress: 0,
        });
        state.sessionPollsDuringValidation = 0;
        return route.fulfill({
          status: 202,
          headers: { Location: `/api/v1/jobs/${JOB_ID}` },
          json: {
            id: JOB_ID,
            job_type: "import.validate",
            status: "QUEUED",
            progress: 0,
            result: null,
            error: null,
            requested_by: "loader",
            started_at: null,
            finished_at: null,
            created_at: "2026-12-30T10:02:00Z",
            updated_at: "2026-12-30T10:02:00Z",
          },
        });
      }
      state.file = options.validationResult ?? validatedNow();
      return route.fulfill({ json: state.file });
    }
    if (pathname.endsWith("/files")) {
      state.uploadUrls.push(request.url());
      state.uploadBodies.push(request.postData());
      state.file = makeFile({
        definition_key: url.searchParams.get("definition") ?? "uoms",
        mode: url.searchParams.get("mode") ?? "CREATE",
        file_name: url.searchParams.get("file_name") ?? "uoms.csv",
        load_spec: url.searchParams.get("all_or_nothing")
          ? { all_or_nothing: url.searchParams.get("all_or_nothing") === "true" }
          : null,
      });
      return route.fulfill({ status: 201, json: state.file });
    }
    if (pathname.endsWith(`/imports/sessions/${SESSION_ID}`)) {
      if (state.file?.status === "VALIDATING" && options.asynchronousValidation) {
        state.sessionPollsDuringValidation += 1;
        if (state.sessionPollsDuringValidation === 1) {
          state.file = makeFile({
            ...state.file,
            status: "VALIDATING",
            job_status: "RUNNING",
            job_progress: 45,
          });
        } else {
          state.file = options.validationResult ?? validatedNow();
        }
      }
      return route.fulfill({ json: session() });
    }
    if (pathname.endsWith("/imports/sessions")) {
      if (request.method() === "POST") {
        state.createSessionRequests += 1;
        return route.fulfill({ status: 201, json: session() });
      }
      return route.fulfill({
        json: state.file || state.createSessionRequests > 0 ? [session()] : [],
      });
    }
    if (pathname.endsWith("/imports")) {
      return route.fulfill({
        json: {
          data: state.batches,
          pagination: {
            page: 1,
            page_size: 20,
            total: state.batches.length,
            pages: state.batches.length > 0 ? 1 : 0,
          },
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  return state;
}

function stepper(page: Page) {
  return page.getByRole("list", { name: /load progress|load steps|data load progress/i });
}

/** The definition dropdown on the Template step. Scoped because the load
 * history filter also carries a "Kind of file" label. Matched by accessible
 * name because the required mark sits in the visible label. */
function definitionSelect(page: Page) {
  return page
    .getByRole("region", { name: "Template", exact: true })
    .getByRole("combobox", { name: "Kind of file", exact: true });
}

async function expectCurrentStep(page: Page, name: string) {
  await expect(stepper(page)).toBeVisible();
  await expect(
    stepper(page).getByRole("listitem").filter({ hasText: name }),
  ).toHaveAttribute("aria-current", "step");
}

async function chooseDefinitionAndContinue(page: Page, definition = "uoms") {
  await definitionSelect(page).selectOption(definition);
  await page.getByRole("button", { name: /continue to upload/i }).click();
  await expectCurrentStep(page, "Upload");
}

async function uploadCsv(
  page: Page,
  name = "uoms.csv",
  content = "code,name\nEA,Each\n",
) {
  await page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(content),
  });
  await page
    .getByRole("button", { name: /^(Upload CSV|Upload file|Start load)$/i })
    .click();
}

async function openSystemGroup(page: Page) {
  const openNav = page.getByRole("button", { name: "Open navigation" });
  if (await openNav.isVisible()) {
    await openNav.click();
  }
  await page.getByRole("button", { name: /System/ }).click();
}

test("DL-01 a new load starts at Template and downloads the selected template", async ({
  page,
}) => {
  await mockLoadCentre(page);
  await page.goto("/system/data-load");

  await expect(
    page.getByRole("heading", { name: "Data load", exact: true }),
  ).toBeVisible();
  await expectCurrentStep(page, "Template");
  await expect(stepper(page).getByRole("listitem").first()).toContainText("Template");
  await expect(page.getByRole("region", { name: "Template", exact: true })).toBeVisible();
  for (const step of ["Upload", "Validate", "Fix", "Commit"]) {
    await expect(
      page.getByRole("region", { name: step, exact: true }),
    ).toHaveCount(0);
  }

  const definition = definitionSelect(page);
  await expect(definition).toHaveValue("");
  await expect(definition.locator('optgroup[label="Master change"]')).toHaveCount(1);
  await expect(definition.locator('optgroup[label="Transactional"]')).toHaveCount(1);

  const download = page.getByRole("link", { name: "Download template", exact: true });
  await expect(download).toBeDisabled();
  await definition.selectOption("uoms");
  await expect(download).toBeEnabled();
  await expect(download).toHaveAttribute(
    "href",
    "/api/v1/imports/definitions/uoms/template.csv",
  );

  const downloadPromise = page.waitForEvent("download");
  await download.click();
  const template = await downloadPromise;
  expect(template.suggestedFilename()).toBe("import-template-uoms.csv");
  const stream = await template.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  expect(Buffer.concat(chunks).toString("utf-8")).toBe("code,name\nEA,Each\n");

  await expect(page.getByRole("heading", { name: "Load history", exact: true })).toBeVisible();
  await openSystemGroup(page);
  await expect(page.getByRole("link", { name: "Data load" })).toBeVisible();
});

test("DL-01 upload and asynchronous validation show feedback, progress and real results", async ({
  page,
}) => {
  const state = await mockLoadCentre(page, undefined, {
    asynchronousValidation: true,
  });
  await page.goto("/system/data-load");
  await chooseDefinitionAndContinue(page);

  await uploadCsv(page);
  await expect.poll(() => state.createSessionRequests).toBe(1);
  await expect.poll(() => state.uploadUrls.length).toBe(1);
  expect(state.uploadBodies[0]).toBe("code,name\nEA,Each\n");
  await expectCurrentStep(page, "Validate");
  await expect(page.getByText("uoms.csv", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/uploaded/i).first()).toBeVisible();
  await expect(page.getByText("Revision 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Uploaded", { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: /^Validate$/ }).click();
  await expect(page.getByTestId("import-file-job-progress")).toContainText("45%");
  await expectCurrentStep(page, "Commit");
  await expect(page.getByText(/1 valid row/i).first()).toBeVisible();
  await expect(page.getByTestId("import-cleanliness-score")).toHaveText("90.0%");
  await expect(page.getByText("Missing cells", { exact: true }).locator("..")).toContainText("1");
  await expect(page.getByText("Invalid cells", { exact: true }).locator("..")).toContainText("0");
  await expect(page.getByText("Inconsistent cells", { exact: true }).locator("..")).toContainText("0");
  await expect(page.getByText("Scored cells", { exact: true }).locator("..")).toContainText("10");
  await expect(page.getByRole("button", { name: "Commit load", exact: true })).toBeEnabled();
  expect(state.validationRequests).toBe(1);
  expect(state.sessionPollsDuringValidation).toBeGreaterThanOrEqual(2);
});

test("DL-02 a failed file resumes at Fix with server issue wording and the plan diff", async ({
  page,
}) => {
  await mockLoadCentre(page, undefined, { initialFile: failedFile() });
  await page.goto("/system/data-load");

  await expectCurrentStep(page, "Fix");
  await expect(page.getByText("Failed", { exact: true }).first()).toBeVisible();
  const issues = page.getByRole("table", { name: "Issues found in this file." });
  await expect(issues).toBeVisible();
  const warningRow = issues.getByRole("row").filter({
    hasText: "The server warning wording is preserved.",
  });
  await expect(warningRow).toContainText("Custom server rule");
  await expect(warningRow).toContainText("Warning");
  await expect(warningRow).toContainText("name");
  await expect(warningRow).toContainText("Before: Each");
  await expect(warningRow).toContainText("After: Each revised");
  const errorRow = issues.getByRole("row").filter({
    hasText: "The server requires a unit code on this row.",
  });
  await expect(errorRow).toContainText("Missing required value");
  await expect(errorRow).toContainText("Error");
  await expect(errorRow).toContainText("code");

  const plan = page.getByTestId("import-plan-summary");
  await expect(plan).toBeVisible();
  await expect(plan).toContainText("Each revised");
  await expect(plan.getByRole("row").filter({ hasText: "Each revised" })).toContainText("Each");
  await expect(plan).toContainText("Update");
});

test("DL-02 a validated transactional file with issues reaches Fix and shows document counts", async ({
  page,
}) => {
  const file = validatedFile({
    definition_key: "stock-adjustments",
    file_name: "adjustments.csv",
    issues: [SERVER_ISSUES[0]],
    execution_plan: DOCUMENT_PLAN,
    valid_row_count: 2,
    warning_count: 1,
  });
  await mockLoadCentre(page, undefined, { initialFile: file });
  await page.goto("/system/data-load");

  await expectCurrentStep(page, "Fix");
  await expect(
    page.getByRole("table", { name: "Issues found in this file." }),
  ).toContainText("The server warning wording is preserved.");
  const documents = page.getByTestId("import-plan-documents");
  await expect(documents).toContainText("WH1 breakdown");
  const documentRow = documents.getByRole("row").filter({ hasText: "WH1 breakdown" });
  await expect(documentRow).toContainText("2");
  await expect(documentRow).toContainText("1");
  await page.getByRole("button", { name: /continue to commit/i }).click();
  await expectCurrentStep(page, "Commit");
});

test("DL-01 a resumed validated load requires commit confirmation and shows the committed batch", async ({
  page,
}) => {
  const state = await mockLoadCentre(page, undefined, {
    initialFile: validatedFile(),
  });
  await page.goto("/system/data-load");

  await expectCurrentStep(page, "Commit");
  await page.getByRole("button", { name: "Commit load", exact: true }).click();
  const confirmation = page.getByRole("dialog");
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText(/commit/i);
  expect(state.commitRequests).toBe(0);
  await confirmation.getByRole("button", { name: /commit/i }).click();

  await expect.poll(() => state.commitRequests).toBe(1);
  await expect(page.getByText("Committed", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(BATCH_ID, { exact: false })).toBeVisible();
  const viewBatch = page.getByRole("button", { name: "View batch detail", exact: true });
  await expect(viewBatch).toBeVisible();
  await viewBatch.click();
  await expect(page.getByRole("heading", { name: "Batch detail", exact: true })).toBeVisible();
  await expect(page.getByText("uoms.csv", { exact: true }).last()).toBeVisible();
});

test("DL-01 a resumed committed file stays done and links to its existing batch", async ({
  page,
}) => {
  const state = await mockLoadCentre(page, undefined, {
    initialFile: validatedFile({ status: "COMMITTED", import_batch_id: BATCH_ID }),
    initialSessionStatus: "COMMITTED",
    batches: [makeBatch()],
  });
  await page.goto("/system/data-load");

  await expect(page.getByText("Committed", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(BATCH_ID, { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Commit load", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "View batch detail", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Batch detail", exact: true })).toBeVisible();
  expect(state.commitRequests).toBe(0);
});

test("DL-07 all or nothing is transactional only and upload keeps CREATE mode", async ({
  page,
}) => {
  const state = await mockLoadCentre(page);
  await page.goto("/system/data-load");

  const definition = definitionSelect(page);
  await definition.selectOption("uoms");
  await expect(page.getByLabel("All or nothing")).toHaveCount(0);
  await expect(page.getByText("Mode", { exact: true }).first()).toBeVisible();

  await definition.selectOption("stock-adjustments");
  const toggle = page.getByLabel("All or nothing");
  await expect(toggle).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText(/valid documents are committed/)).toBeVisible();
  await expect(page.getByRole("group", { name: "Mode", exact: true })).toHaveCount(0);
  await toggle.check();
  await page.getByRole("button", { name: /continue to upload/i }).click();
  await uploadCsv(
    page,
    "adjustments.csv",
    "warehouse_code,reason\nWH1,breakdown\n",
  );

  await expectCurrentStep(page, "Validate");
  await expect.poll(() => state.uploadUrls.length).toBe(1);
  const uploadUrl = new URL(state.uploadUrls[0] ?? "http://invalid");
  expect(uploadUrl.searchParams.get("definition")).toBe("stock-adjustments");
  expect(uploadUrl.searchParams.get("mode")).toBe("CREATE");
  expect(uploadUrl.searchParams.get("all_or_nothing")).toBe("true");
});

test("DL-07 history shows document issues and confirms per-document reversal refusal", async ({
  page,
}) => {
  const state = await mockLoadCentre(page, undefined, {
    batches: [TRANSACTIONAL_BATCH],
    documents: BATCH_DOCUMENTS,
  });
  await page.goto("/system/data-load");

  await page.getByRole("button", { name: "View batch adjustments.csv" }).click();
  await expect(page.getByRole("heading", { name: "Documents", exact: true })).toBeVisible();
  const documents = page.getByTestId("import-batch-documents");
  await expect(documents.getByText("WH1 breakdown")).toBeVisible();
  await expect(documents.getByText("Document ADJ-2026-001")).toBeVisible();
  await expect(documents.getByText("Committed", { exact: true })).toBeVisible();
  await expect(documents.getByText("1 issue")).toBeVisible();
  await expect(documents).toContainText("Invalid value");
  await expect(documents).toContainText("Error");
  await expect(documents).toContainText("Unknown product SKU");

  await page.getByRole("button", { name: "Reverse batch", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Reverse this batch?" });
  await expect(confirmation).toBeVisible();
  expect(state.reversalRequests).toBe(0);
  await confirmation.getByRole("button", { name: "Reverse batch", exact: true }).click();

  await expect.poll(() => state.reversalRequests).toBe(1);
  const reversal = page.getByTestId("import-reversal-documents");
  await expect(reversal).toBeVisible();
  await expect(reversal).toContainText("WH1 breakdown");
  await expect(reversal).toContainText("Reversal refused");
  await expect(reversal).toContainText(
    "The document has progressed and cannot be reversed.",
  );
});

test("X-14 the load centre is denied without imports:run", async ({ page }) => {
  await mockLoadCentre(page, ["dashboard:view"]);
  await page.goto("/system/data-load");

  await expect(page).toHaveURL(/\/denied/);
  await expect(page.getByRole("link", { name: "Data load" })).toHaveCount(0);
});
