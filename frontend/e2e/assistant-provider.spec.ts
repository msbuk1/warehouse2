import { expect, test, type Page, type Route } from "@playwright/test";

/** Assistant provider Settings (feature 48, slice 1).
 *
 * Everything is mocked: no live backend and no provider. The spec covers the
 * configured/unconfigured states, the honest endpoint label, the masked key,
 * the four Test connection checks, typed plain errors, the re-authentication
 * gate, the X-10 Idempotency-Key contract and permission gating. */

const USER = {
  id: "33333333-3333-3333-3333-333333333333",
  login: "admin",
  display_name: "Admin User",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  permissions: ["dashboard:view", "accounting:settings:view", "assistant:admin"],
  explicit_permissions: [],
  location_scope: null,
  theme: "standard",
  theme_mode: "light",
  density: "comfy",
  language: null as string | null,
  break_glass: [],
  reauthenticated_until: null,
};

const PROVIDER_CLOUD = {
  source: "env",
  model: "deepseek/deepseek-v4.1-flash",
  base_url: "https://openrouter.ai/api/v1",
  api_key_set: true,
  api_key_masked: "********abcd",
  cloud_model: true,
  endpoint_label: "Cloud endpoint",
  tool_choice: "auto",
  max_tool_iterations: 8,
  request_timeout_seconds: 120,
  rate_limit_per_minute: 15,
  daily_token_budget: 0,
  company_daily_token_budget: 0,
  conversation_retention_days: 90,
};

const PROVIDER_LOCAL = {
  ...PROVIDER_CLOUD,
  model: "qwen3.5:9b",
  base_url: "http://localhost:11434/v1",
  api_key_set: false,
  api_key_masked: "",
  cloud_model: false,
  endpoint_label: "Local/private endpoint",
  tool_choice: "unsupported",
};

const ALL_PASS = {
  reachable: true,
  auth_ok: true,
  tool_calling: true,
  forced_summary: true,
  tool_choice: "auto",
  cloud_model: true,
  detail:
    "All checks passed: the service is reachable, the API key is accepted, " +
    "the tool_choice auto path works and the no-tools answer path works.",
  failures: [],
};

const UNREACHABLE = {
  reachable: false,
  auth_ok: false,
  tool_calling: false,
  forced_summary: false,
  tool_choice: "auto",
  cloud_model: true,
  detail: "3 of 4 checks did not pass.",
  failures: [
    {
      check: "reachability",
      error_code: "PROVIDER_UNREACHABLE",
      detail: "Can't reach the model service.",
    },
    {
      check: "authentication",
      error_code: null,
      detail: "Not checked because the model service could not be reached.",
    },
    {
      check: "tool_calling",
      error_code: null,
      detail: "Not checked because the model service could not be reached.",
    },
    {
      check: "forced_summary",
      error_code: null,
      detail: "Not checked because the model service could not be reached.",
    },
  ],
};

/** A typed failure whose `detail` still holds raw provider text, which must
 * never reach the screen: the code's own plain wording is shown instead. */
const RAW_PROVIDER_TEXT = {
  reachable: true,
  auth_ok: true,
  tool_calling: false,
  forced_summary: true,
  tool_choice: "auto",
  cloud_model: true,
  detail: "1 of 4 checks did not pass.",
  failures: [
    {
      check: "tool_calling",
      error_code: "MALFORMED_RESPONSE",
      detail: "<html>502 Bad Gateway — nginx/1.24.0 (upstream refused)</html>",
    },
  ],
};

const UUID_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type TestResponse =
  | { kind: "result"; body: Record<string, unknown> }
  | { kind: "status"; status: number; body: Record<string, unknown> };

interface MockOptions {
  permissions?: string[];
  provider?: Record<string, unknown> | "not-configured";
  /** Consumed in order per request; the last entry repeats. */
  testResponses?: TestResponse[];
  /** Delay before each test-connection answer, to observe the pending state. */
  testDelayMs?: number;
}

interface TestCall {
  idempotencyKey: string | null;
}

function errorEnvelope(
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> | null = null,
) {
  return {
    status,
    json: {
      error: { code, message, details, request_id: "test-request-id" },
    },
  };
}

/** Stands in for the assistant endpoints plus the shell's own calls. */
async function mockAssistant(page: Page, options: MockOptions = {}) {
  const user = {
    ...USER,
    permissions: options.permissions ?? USER.permissions,
  };
  const testCalls: TestCall[] = [];
  const plan = options.testResponses ?? [{ kind: "result", body: ALL_PASS }];

  const answer = async (route: Route) => {
    testCalls.push({
      idempotencyKey: route.request().headers()["idempotency-key"] ?? null,
    });
    const step = plan[Math.min(testCalls.length - 1, plan.length - 1)];
    if (options.testDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.testDelayMs));
    }
    return step.kind === "result"
      ? route.fulfill({ json: step.body })
      : route.fulfill({ status: step.status, json: step.body });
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
  await page.route("**/api/v1/assistant/admin/provider", (route) => {
    const provider = options.provider ?? PROVIDER_CLOUD;
    if (provider === "not-configured") {
      return route.fulfill(
        errorEnvelope(
          503,
          "service_unavailable",
          "The assistant isn't set up yet. An admin can configure it in Settings.",
          { error_code: "NOT_CONFIGURED" },
        ),
      );
    }
    return route.fulfill({ json: provider });
  });
  await page.route("**/api/v1/assistant/admin/test-connection", answer);
  return testCalls;
}

test("AST-02 Settings shows the active provider with a masked key", async ({
  page,
}) => {
  await mockAssistant(page);
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await expect(region).toBeVisible();
  await expect(region.getByText("Environment variables", { exact: true })).toBeVisible();
  await expect(region.getByTestId("assistant-api-key")).toHaveText(
    "********abcd",
  );
  await expect(region.getByTestId("assistant-model")).toHaveText(
    "deepseek/deepseek-v4.1-flash",
  );
  await expect(region.getByTestId("assistant-tool-choice")).toHaveText("auto");
  await expect(region.getByText("Cloud endpoint", { exact: true })).toBeVisible();
  await expect(
    region.getByText(
      "Questions, saved context, page context and permitted history are sent to the configured provider.",
    ),
  ).toBeVisible();
});

test("the endpoint label is honest for a local provider", async ({ page }) => {
  await mockAssistant(page, { provider: PROVIDER_LOCAL });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await expect(
    region.getByText("Local/private endpoint", { exact: true }),
  ).toBeVisible();
  await expect(region.getByTestId("assistant-api-key")).toHaveText("Not set");
  await expect(region.getByTestId("assistant-tool-choice")).toHaveText(
    "unsupported",
  );
  await expect(
    region.getByText("Nothing leaves the local or private network."),
  ).toBeVisible();
});

test("AST-01 the unconfigured state is clear, not an error", async ({
  page,
}) => {
  await mockAssistant(page, { provider: "not-configured" });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await expect(
    region.getByText("The assistant is not configured", { exact: true }),
  ).toBeVisible();
  await expect(
    region.getByText(
      "No provider call is made and nothing is sent anywhere. An administrator turns the assistant on in the server environment.",
    ),
  ).toBeVisible();
  await expect(region.getByRole("alert")).toHaveCount(0);
  await expect(
    region.getByRole("button", { name: "Test connection" }),
  ).toBeDisabled();
});

test("Test connection shows a pending state then per-check results", async ({
  page,
}) => {
  await mockAssistant(page, { testDelayMs: 700 });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await expect(region).toBeVisible();
  await region.getByRole("button", { name: "Test connection" }).click();
  await expect(
    region.getByRole("button", { name: /Testing the connection/ }),
  ).toBeDisabled();
  await expect(region.getByText("Passed", { exact: true })).toHaveCount(4);
  await expect(region.getByText(String(ALL_PASS.detail))).toBeVisible();
  await expect(
    region.getByRole("button", { name: "Test connection" }),
  ).toBeEnabled();
});

test("a failed run shows plain typed reasons and marks skipped checks", async ({
  page,
}) => {
  await mockAssistant(page, {
    testResponses: [{ kind: "result", body: UNREACHABLE }],
  });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await region.getByRole("button", { name: "Test connection" }).click();
  await expect(region.getByText("Failed", { exact: true })).toHaveCount(1);
  await expect(
    region.getByText(
      "Can't reach the model service. Check it is running and that the connection details are right.",
    ),
  ).toBeVisible();
  await expect(region.getByText("Not checked", { exact: true })).toHaveCount(3);
  await expect(
    region.getByText(
      "Not checked because the model service could not be reached.",
    ),
  ).toHaveCount(3);
});

test("raw provider text never reaches the screen", async ({ page }) => {
  await mockAssistant(page, {
    testResponses: [{ kind: "result", body: RAW_PROVIDER_TEXT }],
  });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await region.getByRole("button", { name: "Test connection" }).click();
  await expect(
    region.getByText(
      "The model service returned a response that could not be read.",
    ),
  ).toBeVisible();
  await expect(
    region.getByTestId("assistant-check-tool_calling"),
  ).not.toContainText("nginx");
  await expect(page.locator("body")).not.toContainText("upstream refused");
});

test("typed request errors render as plain messages", async ({ page }) => {
  await mockAssistant(page, {
    testResponses: [
      {
        kind: "status",
        status: 429,
        body: {
          error: {
            code: "rate_limited",
            message: "Too many requests just now.",
            details: null,
          },
        },
      },
      {
        kind: "status",
        status: 429,
        body: {
          error: {
            code: "budget_exhausted",
            message: "Daily AI budget reached.",
            details: null,
          },
        },
      },
    ],
  });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await region.getByRole("button", { name: "Test connection" }).click();
  await expect(
    region.getByText("Too many requests just now. Try again in a moment."),
  ).toBeVisible();
  await region.getByRole("button", { name: "Test connection" }).click();
  await expect(
    region.getByText("The daily AI budget is used up. Try again tomorrow."),
  ).toBeVisible();
});

test("a privileged action asks for re-authentication", async ({ page }) => {
  await mockAssistant(page, {
    testResponses: [
      {
        kind: "status",
        status: 403,
        body: {
          error: {
            code: "reauthentication_required",
            message: "Re-authenticate before performing this privileged action.",
            details: null,
          },
        },
      },
    ],
  });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await region.getByRole("button", { name: "Test connection" }).click();
  await expect(
    page.getByRole("heading", { name: "Re-authenticate" }),
  ).toBeVisible();
});

test("X-10 one Idempotency-Key per click, reused on retry, new on a new click", async ({
  page,
}) => {
  // The first attempt fails before it gets an answer; the client retries the
  // same click once, which must replay under the same key.
  const testCalls = await mockAssistant(page, {
    testResponses: [
      { kind: "status", status: 502, body: {} },
      { kind: "result", body: ALL_PASS },
    ],
  });
  await page.goto("/system/settings");
  const region = page.getByRole("region", { name: "AI assistant provider" });
  await region.getByRole("button", { name: "Test connection" }).click();
  await expect.poll(() => testCalls.length, { timeout: 15_000 }).toBe(2);
  expect(testCalls[0].idempotencyKey).toMatch(UUID_KEY);
  expect(testCalls[1].idempotencyKey).toBe(testCalls[0].idempotencyKey);
  await expect(region.getByText("Passed", { exact: true })).toHaveCount(4);
  await expect(
    region.getByRole("button", { name: "Test connection" }),
  ).toBeEnabled();

  await region.getByRole("button", { name: "Test connection" }).click();
  await expect.poll(() => testCalls.length, { timeout: 15_000 }).toBe(3);
  expect(testCalls[2].idempotencyKey).toMatch(UUID_KEY);
  expect(testCalls[2].idempotencyKey).not.toBe(testCalls[0].idempotencyKey);
});

test("the provider section is hidden without assistant:admin", async ({
  page,
}) => {
  await mockAssistant(page, {
    permissions: ["dashboard:view", "accounting:settings:view"],
  });
  await page.goto("/system/settings");
  await expect(
    page.getByRole("region", { name: "AI assistant provider" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "AI assistant provider" }),
  ).toHaveCount(0);
});
