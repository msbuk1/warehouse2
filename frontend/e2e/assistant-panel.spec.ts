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
    "catalog:product:view",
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

/** An answer in the shape models actually send — emphasis, a heading,
 * lists, inline code, a table — plus hostile raw HTML, a remote image
 * and an unsafe link, for the AST-07 rendering contract. */
function markdownMessagesPage(conversationId: string, cursor: string | null) {
  if (cursor) {
    return {
      data: [
        storedMessage("m0", "user", "The oldest question", conversationId),
      ],
      next_cursor: null,
    };
  }
  const answer = [
    "I'm a **read-only Warehouse 2 assistant**.",
    "",
    "### What I can do",
    "",
    "- Search `reporting_products` and other approved views",
    "- Run [the docs](https://example.com/docs) reports",
    "",
    "1. First item",
    "2. Second item",
    "",
    "| View | Use |",
    "| --- | --- |",
    "| `reporting_products` | Stock |",
    "",
    '![Tracker image](https://example.com/tracker.png)',
    "",
    '<script>alert("xss")</script>',
    "",
    "[bad link](javascript:alert(1))",
  ].join("\n");
  return {
    data: [
      storedMessage("m3", "assistant", answer, conversationId),
      storedMessage("m2", "user", "what can you do **not bold**", conversationId),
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
  messages?: "normal" | "many" | "markdown";
  /** Sends inspector_enabled on the session user, which mounts the tab. */
  inspector?: boolean;
}

interface MockState {
  deleteKeys: (string | null)[];
  cancelKeys: (string | null)[];
  deleted: Set<string>;
  /** Mutable so a test can switch the answer mid-session (e.g. the feature
   * being switched off while the panel is already open). */
  capabilitiesMode: "configured" | "not-configured";
  conversationsMode: "ok" | "error";
}

/** Stands in for the assistant endpoints plus the shell's own calls. */
async function mockPanel(page: Page, options: MockOptions = {}) {
  const user = {
    ...USER,
    permissions: options.permissions ?? USER.permissions,
    inspector_enabled: options.inspector ?? false,
  };
  const state: MockState = {
    deleteKeys: [],
    cancelKeys: [],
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
          : options.messages === "markdown"
            ? markdownMessagesPage(conversationId, cursor)
            : messagesPage(conversationId, cursor);
      return route.fulfill({ json: body });
    },
  );
  await page.route("**/api/v1/assistant/chat/*/cancel", (route) => {
    state.cancelKeys.push(
      route.request().headers()["idempotency-key"] ?? null,
    );
    return route.fulfill({ json: { cancelled: true } });
  });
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

/** Horizontal edges of a bounding box, for docked/rail geometry asserts. */
const rightEdge = (box: { x: number; width: number } | null) =>
  (box?.x ?? 0) + (box?.width ?? 0);
const leftEdge = (box: { x: number; width: number } | null) => box?.x ?? 0;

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

test("assistant answers render as safe Markdown and your messages sit apart (AST-07)", async ({
  page,
}) => {
  await mockPanel(page, { messages: "markdown" });
  await page.goto("/system/settings");
  await openHistory(page);
  await panel(page)
    .locator(".assistant-conversation-open")
    .first()
    .click();

  const answer = panel(page).locator(".assistant-message-assistant");
  await expect(answer.locator("strong")).toContainText(
    "read-only Warehouse 2 assistant",
  );
  await expect(
    answer.getByRole("heading", { name: "What I can do" }),
  ).toBeVisible();
  await expect(answer.locator("li")).toHaveCount(4);
  await expect(
    answer.locator("ul").evaluate((el) => getComputedStyle(el).listStyleType),
  ).resolves.toBe("disc");
  await expect(
    answer.locator("ol").evaluate((el) => getComputedStyle(el).listStyleType),
  ).resolves.toBe("decimal");
  await expect(answer.locator("code").first()).toContainText(
    "reporting_products",
  );
  await expect(answer.locator("th")).toContainText(["View", "Use"]);

  // AST-07: raw HTML never becomes an element, remote images never load
  // (their alt text stays as plain words), and only web links are links.
  await expect(answer.locator("script, img")).toHaveCount(0);
  await expect(answer).toContainText("Tracker image");
  const docs = answer.getByRole("link", { name: "the docs" });
  await expect(docs).toHaveAttribute("href", "https://example.com/docs");
  await expect(docs).toHaveAttribute("target", "_blank");
  await expect(docs).toHaveAttribute("rel", /noopener/);
  await expect(answer.locator("a[href^=\"javascript:\"]")).toHaveCount(0);
  await expect(answer.getByText("bad link")).toBeVisible();

  // Your words stay exactly as typed, in a bubble on the right that no
  // answer can be mistaken for.
  const yours = panel(page).locator(".assistant-message-user").last();
  await expect(yours).toContainText("what can you do **not bold**");
  await expect(yours.locator("strong")).toHaveCount(0);
  const userBody = yours.locator(".assistant-message-body");
  const answerBody = answer.locator(".assistant-message-body");
  const [userBg, answerBg] = await Promise.all([
    userBody.evaluate((el) => getComputedStyle(el).backgroundColor),
    answerBody.evaluate((el) => getComputedStyle(el).backgroundColor),
  ]);
  expect(userBg).not.toBe(answerBg);
  expect(userBg).not.toBe("rgba(0, 0, 0, 0)");
  const align = await yours.evaluate(
    (el) => getComputedStyle(el).alignItems,
  );
  // Chrome serialises flex-end as its logical equivalent, flow-end.
  expect(["flex-end", "flow-end"]).toContain(align);

  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/03-assistant-markdown.png`,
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

declare global {
  interface Window {
    /** Bodies the page-side stream mock has seen for POST /assistant/chat. */
    __chatBodies: Record<string, unknown>[];
    /** Idempotency-Key of each chat attempt, in order. */
    __chatKeys: (string | null)[];
    /** Emits the `cancelled` terminal event into an open mock stream. */
    __emitCancelled?: () => void;
  }
}

interface StreamStep {
  event: string;
  data: Record<string, unknown>;
  delayMs?: number;
}

interface StreamPlan {
  steps: StreamStep[];
  /** Leave the stream open after the steps (the Stop test's slow turn). */
  holdOpen?: boolean;
}

/**
 * Page-side stand-in for `POST /assistant/chat`: answers with a real
 * `ReadableStream` of SSE frames so tokens arrive over time, records the
 * idempotency key and body of every attempt (the chat POST never reaches
 * Playwright's network layer because this patch short-circuits it), and
 * exposes `window.__emitCancelled` so a test can end a held-open stream
 * the way the server does after a cancel.
 *
 * `attempts` is consumed per send: a retry reuses the next plan (replay).
 */
async function mockChatStream(page: Page, attempts: StreamPlan[]) {
  await page.addInitScript((spec) => {
    const state = {
      attempt: 0,
      controller: null as ReadableStreamDefaultController<Uint8Array> | null,
    };
    window.__chatBodies = [];
    window.__chatKeys = [];
    window.__emitCancelled = () => {
      if (state.controller) {
        state.controller.enqueue(
          new TextEncoder().encode("event: cancelled\ndata: {}\n\n"),
        );
        state.controller.close();
        state.controller = null;
      }
    };
    const original = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.endsWith("/api/v1/assistant/chat")) {
        const headers = new Headers(init?.headers);
        window.__chatKeys.push(headers.get("Idempotency-Key"));
        window.__chatBodies.push(
          JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        );
        const plan =
          spec.attempts[Math.min(state.attempt, spec.attempts.length - 1)];
        state.attempt += 1;
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            state.controller = controller;
          },
        });
        void (async () => {
          for (const step of plan.steps) {
            if (step.delayMs) {
              await new Promise((resolve) => setTimeout(resolve, step.delayMs));
            }
            state.controller?.enqueue(
              encoder.encode(
                `event: ${step.event}\ndata: ${JSON.stringify(step.data)}\n\n`,
              ),
            );
          }
          if (!plan.holdOpen) {
            state.controller?.close();
            state.controller = null;
          }
        })();
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return original(input, init);
    }) as typeof fetch;
  }, { attempts });
}

const startedStep: StreamStep = {
  event: "turn_started",
  data: {
    turn_id: "turn-1",
    conversation_id: "conv-1",
    model: "qwen3.5:9b",
    cloud: false,
  },
};

const completeStep: StreamStep = {
  event: "message_complete",
  data: {
    message_id: "m-live-1",
    stats: {
      ttft_ms: 120,
      tokens_per_sec: 8.5,
      llm_calls: 1,
      prompt_tokens: 10,
      completion_tokens: 6,
    },
  },
};

async function sendFromComposer(page: Page, text: string) {
  await panel(page)
    .getByRole("textbox", { name: "Ask the assistant" })
    .fill(text);
  await panel(page)
    .getByRole("button", { name: "Send", exact: true })
    .click();
}

test("a turn streams tokens, tool steps and exactly one terminal state", async ({
  page,
}) => {
  await mockPanel(page);
  await mockChatStream(page, [
    {
      steps: [
        { ...startedStep, delayMs: 200 },
        { event: "token", data: { text: "Low stock " }, delayMs: 300 },
        { event: "token", data: { text: "means available " }, delayMs: 200 },
        {
          event: "tool_call",
          data: { tool: "run_report_query", label: "Run report query" },
          delayMs: 300,
        },
        {
          event: "tool_result",
          data: {
            tool: "run_report_query",
            retrieval_status: "ok",
            summary: "12 rows.",
          },
          delayMs: 300,
        },
        {
          event: "recovery",
          data: { kind: "hinted_retry", detail: "Retried once." },
          delayMs: 300,
        },
        {
          event: "token",
          data: { text: "below reorder point. Streamed reply text." },
          delayMs: 300,
        },
        { ...completeStep, delayMs: 300 },
      ],
    },
  ]);
  await page.goto("/system/settings");
  await openPanel(page);
  await sendFromComposer(page, "Which products are low stock?");

  const panelEl = panel(page);
  // While the turn runs: Stop replaces Send, the turn's model shows.
  await expect(
    panelEl.getByRole("button", { name: "Stop", exact: true }),
  ).toBeVisible();
  await expect(panelEl.getByText("Model: qwen3.5:9b")).toHaveCount(2);
  // Server-labelled tool steps and the recovery badge, never raw results.
  await expect(panelEl.getByText("Run report query")).toBeVisible();
  await expect(panelEl.getByText("12 rows.", { exact: true })).toBeVisible();
  await expect(panelEl.getByText("Answered after a retry")).toBeVisible();
  await expect(panelEl.getByText("Low stock means available below reorder point. Streamed reply text.")).toBeVisible();

  // Terminal: exactly one, then Send returns (enabled again once the box
  // has text — it is disabled while empty) and nothing shows an error.
  await expect(
    panelEl.getByRole("button", { name: "Stop", exact: true }),
  ).toHaveCount(0);
  await expect(
    panelEl.getByRole("button", { name: "Send", exact: true }),
  ).toHaveCount(1);
  await expect(panelEl.getByRole("alert")).toHaveCount(0);
  await expect(panelEl.getByText("Stopped")).toHaveCount(0);
  // The streamed answer renders exactly once — no duplicated copy when
  // the stored history refreshes.
  await expect(
    panelEl.getByText(
      "Low stock means available below reorder point. Streamed reply text.",
    ),
  ).toHaveCount(1);
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/03-assistant-panel-streaming.png`,
      fullPage: true,
    });
  expect((await page.evaluate(() => window.__chatKeys)).length).toBe(1);
});

test("Stop cancels the turn server-side and keeps the partial answer", async ({
  page,
}) => {
  const state = await mockPanel(page);
  await mockChatStream(page, [
    {
      steps: [
        startedStep,
        { event: "token", data: { text: "Working on it…" }, delayMs: 300 },
        { event: "token", data: { text: " Half an answer." }, delayMs: 400 },
      ],
      holdOpen: true,
    },
  ]);
  await page.goto("/system/settings");
  await openPanel(page);
  await sendFromComposer(page, "Tell me something slow");

  const panelEl = panel(page);
  // The token proves turn_started was processed, so the turn id exists and
  // Stop takes the cancel-route path rather than the local-abort path.
  await expect(panelEl.getByText("Working on it…")).toBeVisible();
  await expect(
    panelEl.getByText("Working on it… Half an answer."),
  ).toBeVisible();
  const cancelRequest = page.waitForRequest((request) =>
    request.url().includes("/assistant/chat/turn-1/cancel"),
  );
  await panelEl.getByRole("button", { name: "Stop", exact: true }).click();
  // The server would now push `cancelled` down the open stream; the mock
  // does it on the test's signal.
  await cancelRequest;
  await page.evaluate(() => window.__emitCancelled?.());
  await expect(panelEl.getByText("Stopped")).toBeVisible();
  await expect(
    panelEl.getByRole("button", { name: "Send", exact: true }),
  ).toHaveCount(1);
  await expect(panelEl.getByRole("alert")).toHaveCount(0);
  // The partial text stays on screen (what arrived is what is shown).
  await expect(panelEl.getByText("Working on it… Half an answer.")).toBeVisible();
  expect(state.cancelKeys).toHaveLength(1);
  expect(state.cancelKeys[0]).toMatch(UUID_KEY);
});

test("a dropped stream offers a retry that replays under the same key", async ({
  page,
}) => {
  await mockPanel(page);
  await mockChatStream(page, [
    {
      // Attempt 1: the connection drops after a partial answer — the
      // stream closes with no terminal event.
      steps: [
        startedStep,
        { event: "token", data: { text: "The reply was cut" }, delayMs: 300 },
      ],
    },
    {
      // Attempt 2: the same key replays the original outcome (AST-12).
      steps: [
        {
          event: "replay",
          data: {
            turn_id: "turn-1",
            conversation_id: "conv-1",
            answer: "Replayed answer.",
            outcome: "completed",
            stats: {},
          },
          delayMs: 200,
        },
        {
          ...completeStep,
          data: { ...completeStep.data, message_id: "m-replay-1" },
          delayMs: 200,
        },
      ],
    },
  ]);
  await page.goto("/system/settings");
  await openPanel(page);
  await sendFromComposer(page, "Ask that again");

  const panelEl = panel(page);
  await expect(panelEl.getByRole("alert")).toContainText(
    "The connection was lost before the reply finished. Retry the message.",
  );
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/04-assistant-panel-retry.png`,
      fullPage: true,
    });
  await expect(panelEl.getByText("The reply was cut")).toBeVisible();
  await panelEl.getByRole("button", { name: "Retry", exact: true }).click();

  await expect(panelEl.getByText("Replayed answer.")).toBeVisible();
  await expect(panelEl.getByRole("alert")).toHaveCount(0);
  await expect(panelEl.getByText("The reply was cut")).toHaveCount(0);
  await expect(
    panelEl.getByRole("button", { name: "Send", exact: true }),
  ).toHaveCount(1);
  // Same key, same body on the retry — never a second write.
  const attempts = await page.evaluate(() => ({
    keys: window.__chatKeys,
    bodies: window.__chatBodies,
  }));
  expect(attempts.keys).toHaveLength(2);
  expect(attempts.keys[0]).toMatch(UUID_KEY);
  expect(attempts.keys[1]).toBe(attempts.keys[0]);
  expect(attempts.bodies[1]).toEqual(attempts.bodies[0]);
});

test("the record on the page is sent as validated page context", async ({
  page,
}) => {
  await mockPanel(page);
  await mockChatStream(page, [{ steps: [startedStep, completeStep] }]);
  await page.goto(
    "/inventory/products/11111111-1111-1111-1111-111111111111",
  );
  await openPanel(page);
  await sendFromComposer(page, "How many are left?");

  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  const body = await page.evaluate(() => window.__chatBodies[0]);
  expect(body).toEqual({
    conversation_id: null,
    message: "How many are left?",
    page: {
      entity_type: "product",
      entity_id: "11111111-1111-1111-1111-111111111111",
    },
  });
});

test("a page with no record sends no page context", async ({ page }) => {
  await mockPanel(page);
  await mockChatStream(page, [{ steps: [startedStep, completeStep] }]);
  await page.goto("/system/settings");
  await openPanel(page);
  await sendFromComposer(page, "Summarise the ledger");

  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  const body = await page.evaluate(() => window.__chatBodies[0]);
  expect(body).toEqual({
    conversation_id: null,
    message: "Summarise the ledger",
  });
});

test("the panel docks beside main on desktop and overlays on mobile", async ({
  page,
}) => {
  await mockPanel(page, { inspector: true });
  await page.goto("/system/settings");
  await openPanel(page);
  // The inspector chunk loads lazily; wait for its tab before measuring.
  const inspectorTab = page.locator(".inspector-tab");
  await expect(inspectorTab).toBeVisible();

  const panelBox = await panel(page).boundingBox();
  const tabBox = await inspectorTab.boundingBox();
  const mainBox = await page.locator("#main").boundingBox();
  const sidebarBox = await page.locator("#sidebar").boundingBox();
  expect(panelBox).not.toBeNull();
  expect(mainBox).not.toBeNull();
  expect(sidebarBox).not.toBeNull();
  const viewportWidth = page.viewportSize()?.width ?? 0;
  const panelRight = rightEdge(panelBox);
  const mainRight = rightEdge(mainBox);

  if (viewportWidth > 980) {
    await expect(page.locator(".app-frame")).toHaveClass(/assistant-open/);
    await expect(panel(page)).toHaveCSS("position", /^(sticky|static)$/);
    // The inspector tab shifts to the panel's left edge instead of
    // covering the docked column.
    expect(tabBox).not.toBeNull();
    expect(rightEdge(tabBox)).toBeLessThanOrEqual(leftEdge(panelBox) + 2);
    // Docked: main ends where the panel begins (2px tolerance), and
    // nothing is covered. Sidebar width follows the auto-collapse
    // threshold: rail at narrow desktop widths, full 236px above 1280px.
    expect(panelBox?.x ?? -1).toBeGreaterThanOrEqual(mainRight - 2);
    expect(panelRight).toBeLessThanOrEqual(viewportWidth + 2);
    expect(Math.round(sidebarBox?.width ?? 0)).toBe(
      viewportWidth <= 1280 ? 68 : 236,
    );
    expect(rightEdge(sidebarBox)).toBeLessThanOrEqual(leftEdge(mainBox) + 2);
  } else {
    // Mobile keeps the slide-over: fixed to the right edge, over main.
    await expect(panel(page)).toHaveCSS("position", "fixed");
    expect(panelRight).toBeGreaterThanOrEqual(viewportWidth - 2);
    expect(panelBox?.x ?? viewportWidth).toBeLessThan(mainRight);
  }
});

test("the sidebar collapses to an icon rail on desktop and expands again", async ({
  page,
}) => {
  await mockPanel(page);
  await page.goto("/");
  const viewportWidth = page.viewportSize()?.width ?? 0;
  const sidebar = page.locator("#sidebar");

  if (viewportWidth <= 980) {
    // The rail toggle is desktop-only; the mobile drawer is unchanged.
    await expect(
      page.getByRole("button", { name: "Collapse navigation" }),
    ).toBeHidden();
    return;
  }

  const collapse = page.getByRole("button", { name: "Collapse navigation" });
  await expect(collapse).toBeVisible();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  expect(Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(236);

  await collapse.click();
  await expect(page.locator(".app-frame")).toHaveClass(/nav-collapsed/);
  const expand = page.getByRole("button", { name: "Expand navigation" });
  await expect(expand).toBeVisible();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  expect(Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(68);

  // The current page's group (Overview, on the dashboard) keeps its dot
  // on the group icon in the rail.
  const overviewParent = page.locator(".nav-parent").first();
  const dot = overviewParent.locator(".nav-dot");
  await expect(dot).toBeVisible();
  const dotBox = await dot.boundingBox();
  const parentBox = await overviewParent.boundingBox();
  expect(dotBox).not.toBeNull();
  expect(parentBox).not.toBeNull();
  expect(leftEdge(dotBox)).toBeGreaterThanOrEqual(leftEdge(parentBox));
  expect(rightEdge(dotBox)).toBeLessThanOrEqual(rightEdge(parentBox));

  // The choice survives a reload (localStorage), and rail items still
  // navigate: open the System group from its icon, follow Settings.
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Expand navigation" }),
  ).toBeVisible();
  // The brand becomes a home icon link in the rail head.
  const brand = page.getByRole("link", { name: "Warehouse 2 dashboard" });
  await expect(brand).toBeVisible();
  await expect(brand.locator(".sidebar-brand-icon svg")).toBeVisible();
  await page.getByRole("button", { name: "System", exact: true }).click();
  const settingsLink = page.getByRole("link", {
    name: "Settings",
    exact: true,
  });
  // Leaf items show their icon in the rail (name still the label).
  await expect(settingsLink.locator(".nav-link-icon svg")).toBeVisible();
  await settingsLink.click();
  await expect(page).toHaveURL(/\/system\/settings$/);

  // The rail brand icon navigates home.
  await brand.click();
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole("button", { name: "Expand navigation" }).click();
  await expect(page.locator(".app-frame")).not.toHaveClass(/nav-collapsed/);
  await expect(
    page.getByRole("button", { name: "Collapse navigation" }),
  ).toHaveAttribute("aria-expanded", "true");
  expect(Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(236);
});

test("opening the assistant auto-collapses the sidebar at narrow desktop widths and restores it on close", async ({
  page,
}) => {
  await mockPanel(page);
  await page.goto("/system/settings");
  const viewportWidth = page.viewportSize()?.width ?? 0;
  const sidebar = page.locator("#sidebar");
  const frame = page.locator(".app-frame");
  const width = async () =>
    Math.round((await sidebar.boundingBox())?.width ?? 0);

  if (viewportWidth <= 980) {
    // Mobile drawer widths are unaffected (covered by the docked test).
    return;
  }
  await expect(sidebar).toBeVisible();
  expect(await width()).toBe(236);

  if (viewportWidth > 1280) {
    // Wide desktop: opening the assistant leaves the sidebar as-is.
    await openPanel(page);
    await expect(frame).not.toHaveClass(/nav-collapsed/);
    expect(await width()).toBe(236);
    return;
  }

  // Narrow desktop (981-1280px): opening auto-collapses to the rail.
  await openPanel(page);
  await expect(frame).toHaveClass(/nav-collapsed/);
  expect(await width()).toBe(68);
  // Main keeps more than the full-sidebar docked width (236 + 480 taken).
  const mainWidth = (await page.locator("#main").boundingBox())?.width ?? 0;
  expect(mainWidth).toBeGreaterThan(viewportWidth - 236 - 480);
  // Auto-collapse is session-only: the persisted manual preference is
  // not overwritten.
  expect(
    await page.evaluate(() =>
      window.localStorage.getItem("w2.sidebar-collapsed"),
    ),
  ).not.toBe("collapsed");

  // A manual expand after auto-collapse is respected on close.
  await page.getByRole("button", { name: "Expand navigation" }).click();
  expect(await width()).toBe(236);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(frame).not.toHaveClass(/nav-collapsed/);
  expect(await width()).toBe(236);

  // Reopening auto-collapses again; a manual collapse then stays
  // collapsed when the panel closes.
  await openPanel(page);
  await expect(frame).toHaveClass(/nav-collapsed/);
  await page.getByRole("button", { name: "Expand navigation" }).click();
  await page.getByRole("button", { name: "Collapse navigation" }).click();
  expect(await width()).toBe(68);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(frame).toHaveClass(/nav-collapsed/);
  expect(await width()).toBe(68);
});

test("the inspector panel sits beside the docked assistant instead of covering it", async ({
  page,
}) => {
  await mockPanel(page, { inspector: true });
  // A record page, so the inspector tab opens its panel (not the query
  // dialog). The record data itself is irrelevant to the geometry.
  await page.goto(
    "/inventory/products/11111111-1111-1111-1111-1111-1111-1111-1111",
  );
  await openPanel(page);
  const viewportWidth = page.viewportSize()?.width ?? 0;
  if (viewportWidth <= 980) {
    // Mobile keeps the overlay stacking (assistant above inspector).
    return;
  }

  const tab = page.locator(".inspector-tab");
  await expect(tab).toBeVisible();
  await tab.click();
  const inspectorPanel = page.locator(".inspector-panel");
  await expect(inspectorPanel).toBeVisible();

  const assistantBox = await panel(page).boundingBox();
  const inspectorBox = await inspectorPanel.boundingBox();
  const tabBox = await tab.boundingBox();
  expect(assistantBox).not.toBeNull();
  expect(inspectorBox).not.toBeNull();
  expect(rightEdge(inspectorBox)).toBeLessThanOrEqual(leftEdge(assistantBox) + 2);
  // The expanded tab sits at the shifted panel's left edge too.
  expect(rightEdge(tabBox)).toBeLessThanOrEqual(leftEdge(inspectorBox) + 2);
});
