import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const SUPPLIER_ID = "12345678-1234-4234-8234-123456789abc";
const ATTACHMENT_PDF_ID = "00000000-0000-0000-0000-000000000701";
const ATTACHMENT_PNG_ID = "00000000-0000-0000-0000-000000000702";
const UPLOADED_ID = "00000000-0000-0000-0000-000000000703";
const SUPERSEDING_ID = "00000000-0000-0000-0000-000000000704";

const PERMISSIONS = [
  "dashboard:view",
  "documents:attachment:view",
  "documents:attachment:upload",
  "partners:supplier:view",
  "partners:supplier:edit",
];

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
  breakGlass: [],
  reauthenticatedUntil: null,
};

function attachment(overrides: Record<string, unknown>) {
  return {
    id: ATTACHMENT_PDF_ID,
    sha256: "a".repeat(64),
    original_filename: "invoice-signed.pdf",
    mime_type: "application/pdf",
    byte_size: 2048,
    record_type: "supplier",
    record_id: SUPPLIER_ID,
    status: "ACTIVE",
    supersedes_id: null,
    supersede_reason: null,
    uploader_id: "00000000-0000-0000-0000-000000000001",
    uploader: "MSBUK1",
    created_at: "2026-01-02T09:00:00Z",
    updated_at: "2026-01-02T09:00:00Z",
    ...overrides,
  };
}

const PDF_ATTACHMENT = attachment({});
const SUPERSEDED_ATTACHMENT = attachment({
  id: ATTACHMENT_PNG_ID,
  original_filename: "delivery-scan.png",
  mime_type: "image/png",
  byte_size: 512,
  status: "SUPERSEDED",
  supersede_reason: "WRONG SCAN",
});

const UPLOADED_ATTACHMENT = attachment({
  id: UPLOADED_ID,
  original_filename: "uploaded-note.pdf",
  byte_size: 128,
});

const SUPERSEDING_ATTACHMENT = attachment({
  id: SUPERSEDING_ID,
  original_filename: "corrected.pdf",
  byte_size: 256,
  supersedes_id: ATTACHMENT_PDF_ID,
  supersede_reason: "WRONG FILE SCANNED",
});

interface Captured {
  searchUrls: string[];
  uploadBody: string | null;
  uploadIdempotencyKey: string | undefined;
  supersedeBody: string | null;
  supersedeIdempotencyKey: string | undefined;
}

function emptyCapture(): Captured {
  return {
    searchUrls: [],
    uploadBody: null,
    uploadIdempotencyKey: undefined,
    supersedeBody: null,
    supersedeIdempotencyKey: undefined,
  };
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

async function mockSession(page: Page, permissions: string[]) {
  const user: AuthUser = { ...BASE_USER, permissions };
  const body = JSON.stringify({
    status: "authenticated",
    user: wireUser(user),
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
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function pagePayload<T>(data: T[]) {
  return {
    data,
    pagination: { page: 1, page_size: 20, total: data.length, pages: 1 },
  };
}

interface AttachmentMockOptions {
  searchRecords?: unknown[];
  recordRecords?: unknown[];
  captured: Captured;
}

async function mockAttachments(page: Page, options: AttachmentMockOptions) {
  const searchRecords = options.searchRecords ?? [
    PDF_ATTACHMENT,
    SUPERSEDED_ATTACHMENT,
  ];
  const recordRecords = options.recordRecords ?? searchRecords;
  const all = [PDF_ATTACHMENT, SUPERSEDED_ATTACHMENT];

  await page.route("**/api/v1/records/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/records\/[^/]+\/[^/]+\/attachments$/.test(url.pathname)
    ) {
      return json(route, pagePayload(recordRecords));
    }
    return route.fallback();
  });

  await page.route("**/api/v1/attachments**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/v1/attachments") {
      options.captured.searchUrls.push(request.url());
      return json(route, pagePayload(searchRecords));
    }
    if (request.method() === "POST" && url.pathname === "/api/v1/attachments") {
      options.captured.uploadBody = request.postData() ?? "";
      options.captured.uploadIdempotencyKey =
        request.headers()["idempotency-key"];
      return json(route, UPLOADED_ATTACHMENT, 201);
    }
    if (
      request.method() === "POST" &&
      /^\/api\/v1\/attachments\/[^/]+\/supersede$/.test(url.pathname)
    ) {
      options.captured.supersedeBody = request.postData() ?? "";
      options.captured.supersedeIdempotencyKey =
        request.headers()["idempotency-key"];
      return json(route, SUPERSEDING_ATTACHMENT, 201);
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/attachments\/[^/]+\/content$/.test(url.pathname)
    ) {
      return route.fulfill({
        status: 200,
        contentType: "application/pdf",
        body: Buffer.from("%PDF-1.4 mock attachment"),
      });
    }
    if (
      request.method() === "GET" &&
      /^\/api\/v1\/attachments\/[^/]+$/.test(url.pathname)
    ) {
      const id = url.pathname.split("/").pop();
      return json(route, all.find((row) => row.id === id) ?? PDF_ATTACHMENT);
    }
    return route.fallback();
  });
}

test("files screen renders mocked rows and filters send params", async ({
  page,
}) => {
  const captured = emptyCapture();
  await mockSession(page, PERMISSIONS);
  await mockAttachments(page, { captured });

  await page.goto("/files");

  await expect(page.getByRole("heading", { name: "Files", exact: true })).toBeVisible();
  const table = page.locator(".data-table");
  await expect(table.getByText(/invoice-signed\.pdf/)).toBeVisible();
  await expect(table.getByText(/Attached/).first()).toBeVisible();
  await expect(table.getByText("Supplier · 12345678", { exact: true }).first()).toBeVisible();
  await expect(table.getByText("2.0 KB")).toBeVisible();
  await expect(table.getByText("Superseded")).toBeVisible();

  await page.locator("#files-filename").fill("invoice");
  await page.locator("#files-record-type").selectOption("supplier");
  await page.getByRole("button", { name: "Apply" }).click();

  await expect
    .poll(() =>
      captured.searchUrls.some(
        (url) =>
          url.includes("filename=invoice") &&
          url.includes("record_type=supplier"),
      ),
    )
    .toBe(true);
});

test("record dialog panel uploads and supersedes with a mandatory reason", async ({
  page,
}) => {
  const captured = emptyCapture();
  await mockSession(page, PERMISSIONS);
  await mockAttachments(page, { captured });

  await page.goto("/files");
  await page.getByRole("button", { name: "Open", exact: true }).first().click();

  const recordDialog = page.getByRole("dialog").first();
  await expect(
    recordDialog.getByRole("heading", { name: "Attachments", exact: true }).first(),
  ).toBeVisible();
  await expect(recordDialog.getByText(/invoice-signed\.pdf/)).toBeVisible();
  await expect(recordDialog.getByText(/delivery-scan\.png/)).toBeVisible();

  await page.locator("#attachment-file-input").setInputFiles({
    name: "uploaded-note.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 uploaded"),
  });

  await expect.poll(() => captured.uploadBody).not.toBeNull();
  expect(captured.uploadBody).toContain('name="record_type"');
  expect(captured.uploadBody).toContain("supplier");
  expect(captured.uploadBody).toContain('name="record_id"');
  expect(captured.uploadBody).toContain(SUPPLIER_ID);
  expect(captured.uploadBody).toContain("uploaded-note.pdf");
  expect(captured.uploadIdempotencyKey).toBeTruthy();

  await recordDialog.getByRole("button", { name: "Supersede", exact: true }).first().click();

  const supersedeDialog = page.getByRole("dialog").last();
  await expect(
    supersedeDialog.getByRole("heading", { name: "Supersede file" }),
  ).toBeVisible();
  const submit = supersedeDialog.getByRole("button", {
    name: "Supersede",
    exact: true,
  });
  await expect(submit).toBeDisabled();

  await supersedeDialog.locator("#supersede-file-input").setInputFiles({
    name: "corrected.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 corrected"),
  });
  await expect(submit).toBeDisabled();

  await supersedeDialog.locator("#supersede-reason").fill("WRONG FILE SCANNED");
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect.poll(() => captured.supersedeBody).not.toBeNull();
  expect(captured.supersedeBody).toContain('name="reason"');
  expect(captured.supersedeBody).toContain("WRONG FILE SCANNED");
  expect(captured.supersedeBody).toContain("corrected.pdf");
  expect(captured.supersedeIdempotencyKey).toBeTruthy();
});

test("preview opens for a PDF row", async ({ page }) => {
  const captured = emptyCapture();
  await mockSession(page, PERMISSIONS);
  await mockAttachments(page, { captured });

  await page.goto("/files");
  await page.getByRole("button", { name: "Open", exact: true }).first().click();

  const recordDialog = page.getByRole("dialog").first();
  await recordDialog.getByRole("button", { name: "Preview" }).first().click();

  const frame = page.locator("iframe[title='invoice-signed.pdf']");
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("src", /^blob:/);
});

test("files screen renders its empty state", async ({ page }) => {
  const captured = emptyCapture();
  await mockSession(page, PERMISSIONS);
  await mockAttachments(page, { captured, searchRecords: [], recordRecords: [] });

  await page.goto("/files");

  await expect(page.getByRole("heading", { name: "Files", exact: true })).toBeVisible();
  await expect(page.getByText("No files", { exact: true })).toBeVisible();
  await expect(page.getByText("0 records")).toBeVisible();
});

test("panel renders its empty state for a record with no files", async ({
  page,
}) => {
  const captured = emptyCapture();
  await mockSession(page, PERMISSIONS);
  await mockAttachments(page, {
    captured,
    searchRecords: [PDF_ATTACHMENT],
    recordRecords: [],
  });

  await page.goto("/files");
  await page.getByRole("button", { name: "Open", exact: true }).first().click();

  await expect(page.getByText("NO FILES ATTACHED")).toBeVisible();
});

test("user without attachment view sees the denied screen", async ({ page }) => {
  await mockSession(page, ["dashboard:view"]);

  await page.goto("/files");
  await page.waitForURL(/\/denied/);

  await expect(
    page.getByRole("heading", { name: "Access denied" }),
  ).toBeVisible();
  await expect(page.getByText("documents:attachment:view")).toBeVisible();
});
