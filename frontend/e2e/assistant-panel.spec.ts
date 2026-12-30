import { expect, test, type Page } from "@playwright/test";

/** Assistant panel (feature 48, slice 2c): slide-out panel, conversation
 * list and owner-scoped history, all mocked — no live backend and no
 * provider. Covers the permission/configured gating, focus contract,
 * cursor pages, latest-first history with older loading, virtualisation,
 * confirmed delete with the X-10 Idempotency-Key, and the plain
 * not-configured / error states. */

const USER = {
  id: "33333333-3333-3333-3333-333333333333",
  login: "admin",
  display_name: "Admin User",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  permissions: [
    "dashboard:view",
    "accounting:settings:view",
    "assistant:use",
  ],
  explicit_permissions: [],
  location_scope: null,
  theme: "standard",
  theme_mode: "light",
  density: "comfy",
  language: null as string | null,
  break_glass: [],
  reauthenticated_until: null,
};

const CAPABILITIES = {
  configured: true,
  cloud_model: true,
  model: "qwen3.5:9b",
  tool_choice: "auto",
};

const UUID_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function errorEnvelope(status: number, code: string, errorCode: string | null) {
  return {
    status,
    json: {
      error: {
        code,
        message: "Test failure.",
        details: errorCode ? { error_code: errorCode } : null,
        request_id: "test-request-id",
      },
    },
  };
}

function conversation(index: number) {
  return {
    id: `conv-${index}`,
    title: null,
    created_at: `2026-12-${String(((index - 1) % 28) + 1).padStart(2, "0")}T10:00:00Z`,
    updated_at: `2026-12-${String(((index - 1) % 28) + 1).padStart(2, "0")}T10:00:00Z`,
  };
}

function conversationsPage(cursor: string | null, deleted: Set<string>) {
  const all = Array.from({ length: 25 }, (_, i) => conversation(i + 1)).filter(
    (row) => !deleted.has(row.id),
  );
  if (!cursor) {
    return { data: all.slice(0, 20), next_cursor: "c20" };
  }
  return { data: all.slice(20), next_cursor: null };
}

function storedMessage(
  id: string,
  role: string,
  content: string,
  conversationId: string,
) {
  return {
    id,
    conversation_id: conversationId,
    turn_id: "turn-1",
    role,
    content,
    model: null,
    stats: null,
    recovery: null,
    created_at: "2026-12-30T10:00:00Z",
  };
}

/** Newest first: three rows in the first page, one older row behind the
 * cursor — the shape the server returns. */
function messagesPage(conversationId: string, cursor: string | null) {
  if (cursor) {
    return {
      data: [
        storedMessage("m0", "user", "The oldest question", conversationId),
      ],
      next_cursor: null,
    };
  }
  return {
    data: [
      storedMessage("m3", "assistant", "Here is the answer.", conversationId),
      storedMessage("m2", "user", "What is low stock?", conversationId),
      storedMessage("m1", "user", "Hello", conversationId),
    ],
    next_cursor: "older",
  };
}

/** Fifty rows in one page, to prove the list virtualises instead of
 * mounting every message at once. */
function manyMessagesPage(conversationId: string) {
  return {
    data: Array.from({ length: 50 }, (_, i) =>
      storedMessage(
        `many-${i}`,
        i % 2 === 0 ? "user" : "assistant",
        `Message number ${i} with its own line of text.`,
        conversationId,
      ),
    ),
    next_cursor: null,
  };
}

interface MockOptions {
  permissions?: string[];
  /** Initial mode; the test can flip `state` later for mid-session changes. */
  capabilities?: "configured" | "not-configured";
  conversations?: "ok" | "error";
  messages?: "normal" | "many";
}

interface MockState {
  deleteKeys: (string | null)[];
  deleted: Set<string>;
  /** Mutable so a test can switch the answer mid-session (e.g. the feature
   * being switched off while the panel is already open). */
  capabilitiesMode: "configured" | "not-configured";
  conversationsMode: "ok" | "error";
}

/** Stands in for the assistant endpoints plus the shell's own calls. */
async function mockPanel(page: Page, options: MockOptions = {}) {
  const user = { ...USER, permissions: options.permissions ?? USER.permissions };
  const state: MockState = {
    deleteKeys: [],
    deleted: new Set(),
    capabilitiesMode: options.capabilities ?? "configured",
    conversationsMode: options.conversations ?? "ok",
  };

  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ json: { status: "authenticated", user } }),
  );
  await page.route("**/api/v1/labels/text/*", (route) =>
    route.fulfill({ json: { language: "en", texts: {} } }),
  );
  // The settings screen behind the panel loads these; mocking them keeps
  // the screenshot background free of unrelated error states.
  await page.route("**/api/v1/accounting-settings**", (route) =>
    route.fulfill({
      json: {
        fiscal_year_start_month: 4,
        ap_cutoff_days: 5,
        grni_account_id: null,
        vat_clearing_account_id: null,
        year_end_clearing_account_id: null,
        payment_run_sun: null,
        originating_sort_code: null,
        originating_account_number: null,
      },
    }),
  );
  await page.route("**/api/v1/company-settings", (route) =>
    route.fulfill({ json: { help_url: null, version: 1 } }),
  );
  await page.route("**/api/v1/assistant/capabilities", (route) => {
    if (state.capabilitiesMode === "not-configured") {
      return route.fulfill(
        errorEnvelope(503, "service_unavailable", "NOT_CONFIGURED"),
      );
    }
    return route.fulfill({ json: CAPABILITIES });
  });
  await page.route(
    "**/api/v1/assistant/conversations/*/messages*",
    (route) => {
      const path = new URL(route.request().url()).pathname.split("/");
      const conversationId = path.at(-2) ?? "conv-1";
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      const body =
        options.messages === "many"
          ? manyMessagesPage(conversationId)
          : messagesPage(conversationId, cursor);
      return route.fulfill({ json: body });
    },
  );
  await page.route("**/api/v1/assistant/conversations*", (route) => {
    if (state.conversationsMode === "error") {
      return route.fulfill(errorEnvelope(500, "internal_error", null));
    }
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    return route.fulfill({
      json: conversationsPage(cursor, state.deleted),
    });
  });
  // Registered after the list route so its more specific pattern wins for
  // `/conversations/{id}` (Playwright matches later routes first).
  await page.route("**/api/v1/assistant/conversations/*", (route) => {
    if (route.request().method() !== "DELETE") {
      return route.fulfill({ status: 404, json: {} });
    }
    state.deleteKeys.push(route.request().headers()["idempotency-key"] ?? null);
    state.deleted.add(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    return route.fulfill({ status: 204, body: "" });
  });

  return state;
}

const openButton = (page: Page) =>
  page.getByRole("button", { name: "Open assistant" });

const panel = (page: Page) => page.locator("#assistant-panel");

async function openPanel(page: Page) {
  await openButton(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(
    panel(page).getByRole("heading", { name: "AI assistant" }),
  ).toBeVisible();
}

async function openHistory(page: Page) {
  await openPanel(page);
  await panel(page)
    .getByRole("button", { name: "Conversations", exact: true })
    .click();
}

test("the assistant button is hidden without assistant:use", async ({
  page,
}) => {
  await mockPanel(page, {
    permissions: ["dashboard:view", "accounting:settings:view"],
  });
  await page.goto("/system/settings");
  await expect(openButton(page)).toHaveCount(0);
});

test("the assistant button is absent while the assistant is not configured", async ({
  page,
}) => {
  await mockPanel(page, { capabilities: "not-configured" });
  await page.goto("/system/settings");
  await expect(openButton(page)).toHaveCount(0);
});

test("the panel opens on its heading and Escape returns to the button", async ({
  page,
}) => {
  await mockPanel(page);
  await page.goto("/system/settings");
  await openButton(page).click();
  const panelEl = panel(page);
  await expect(
    panelEl.getByRole("heading", { name: "AI assistant" }),
  ).toBeFocused();
  await expect(panelEl.getByText("Model: qwen3.5:9b")).toBeVisible();
  await expect(
    panelEl.getByText(
      "Ask a question to start a new conversation.",
    ),
  ).toBeVisible();
  await expect(
    panelEl.getByText(
      "The assistant only reads data you are allowed to see. It cannot change anything.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Close assistant" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );

  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(openButton(page)).toBeFocused();
});

test("conversations page at 20 with load more and a dated fallback title", async ({
  page,
}) => {
  await mockPanel(page);
  await page.goto("/system/settings");
  await openHistory(page);
  const rows = panel(page).locator(".assistant-conversation-row");
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText("Conversation from 2026-12-01");
  await panel(page)
    .getByRole("button", { name: "Load more", exact: true })
    .click();
  await expect(rows).toHaveCount(25);
  await expect(
    panel(page).getByRole("button", { name: "Load more", exact: true }),
  ).toHaveCount(0);
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/02-assistant-panel-history.png`,
      fullPage: true,
    });
});

test("resuming a conversation shows history oldest first with older loading", async ({
  page,
}) => {
  await mockPanel(page);
  await page.goto("/system/settings");
  await openHistory(page);
  await panel(page)
    .locator(".assistant-conversation-open")
    .first()
    .click();
  const messages = panel(page).locator(".assistant-message");
  await expect(messages).toHaveCount(3);
  await expect(messages.first()).toContainText("Hello");
  await expect(messages.last()).toContainText("Here is the answer.");

  await panel(page)
    .getByRole("button", { name: "Load older messages", exact: true })
    .click();
  await expect(messages).toHaveCount(4);
  await expect(messages.first()).toContainText("The oldest question");
  await expect(
    panel(page).getByRole("button", { name: "Load older messages", exact: true }),
  ).toHaveCount(0);
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/01-assistant-panel-thread.png`,
      fullPage: true,
    });
});

test("the message list virtualises instead of mounting every row", async ({
  page,
}) => {
  await mockPanel(page, { messages: "many" });
  await page.goto("/system/settings");
  await openHistory(page);
  await panel(page)
    .locator(".assistant-conversation-open")
    .first()
    .click();
  await expect(
    panel(page).locator(".assistant-message").first(),
  ).toBeVisible();
  const mounted = await panel(page).locator(".assistant-message").count();
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(50);
});

test("deleting a conversation asks first and sends an idempotency key", async ({
  page,
}) => {
  const state = await mockPanel(page);
  await page.goto("/system/settings");
  await openHistory(page);
  const rows = panel(page).locator(".assistant-conversation-row");
  await expect(rows).toHaveCount(20);

  await rows
    .first()
    .getByRole("button", { name: "Delete conversation", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Delete this conversation?");
  await expect(dialog).toContainText(
    "The messages in this conversation are removed for good. This cannot be undone.",
  );
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // The list refetches without the deleted row; the first row moves on.
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText("Conversation from 2026-12-02");
  expect(state.deleteKeys).toHaveLength(1);
  expect(state.deleteKeys[0]).toMatch(UUID_KEY);
});

test("a feature switched off mid-session says so in plain words", async ({
  page,
}) => {
  const state = await mockPanel(page);
  await page.goto("/system/settings");
  await expect(openButton(page)).toBeVisible();
  // The feature is switched off while the page is open; the panel re-asks
  // when it opens.
  state.capabilitiesMode = "not-configured";
  await openButton(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(
    panel(page).getByText(
      "The assistant isn't set up yet. An admin can configure it in Settings.",
    ),
  ).toBeVisible();
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
});

test("a failed conversation list shows a plain error and Retry recovers", async ({
  page,
}) => {
  const state = await mockPanel(page);
  await page.goto("/system/settings");
  await openPanel(page);
  state.conversationsMode = "error";
  await panel(page)
    .getByRole("button", { name: "Conversations", exact: true })
    .click();
  const alert = panel(page).getByRole("alert");
  await expect(alert).toContainText("Test failure.");
  state.conversationsMode = "ok";
  await panel(page).getByRole("button", { name: "Retry", exact: true }).click();
  await expect(panel(page).locator(".assistant-conversation-row")).toHaveCount(
    20,
  );
  await expect(alert).toHaveCount(0);
});

test("the panel reads in all four themes and both spacings", async ({
  page,
}) => {
  await mockPanel(page);
  await page.goto("/system/settings");
  await openPanel(page);

  const combinations = [
    { theme: "standard", dark: false },
    { theme: "standard", dark: true },
    { theme: "colour-blind", dark: false },
    { theme: "colour-blind", dark: true },
  ] as const;
  for (const { theme, dark } of combinations) {
    for (const density of ["comfy", "compact"] as const) {
      await page
        .locator("html")
        .evaluate(
          (root, arg) => {
            root.setAttribute("data-theme", arg.theme);
            root.classList.toggle("dark", arg.dark);
            root.setAttribute("data-density", arg.density);
          },
          { theme, dark, density },
        );
      await expect(panel(page)).toBeVisible();
      await expect(
        panel(page).getByRole("heading", { name: "AI assistant" }),
      ).toBeVisible();
    }
  }
});
