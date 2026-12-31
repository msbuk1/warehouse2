import { expect, test, type Page } from "@playwright/test";

const USER = {
  id: "33333333-3333-3333-3333-333333333333",
  login: "admin",
  display_name: "Admin User",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  permissions: ["dashboard:view", "identity:self", "labels:manage"],
  explicit_permissions: [],
  location_scope: null,
  theme: "standard",
  theme_mode: "light",
  density: "comfy",
  language: null as string | null,
  break_glass: [],
  reauthenticated_until: null,
};

interface Label {
  key: string;
  english: string;
  placeholders: string[];
}

const LABELS: Label[] = [
  { key: "layout.user-profile", english: "User profile", placeholders: [] },
  { key: "sales.count-lines", english: "{count} lines", placeholders: ["count"] },
];

/** A small stand-in for the label API: company text by language and key. */
async function mockLabels(
  page: Page,
  options: { language?: string; permissions?: string[]; texts?: Record<string, Record<string, string>> } = {},
) {
  const user = {
    ...USER,
    language: options.language ?? null,
    permissions: options.permissions ?? USER.permissions,
  };
  const texts: Record<string, Record<string, string>> = options.texts ?? {};
  const languages = [
    { code: "en", name: "English", is_active: true, version: 1 },
    { code: "fr", name: "Français", is_active: true, version: 1 },
  ];
  const present = ({ key, english, placeholders }: Label, language: string) => {
    const own = texts[language]?.[key];
    const now = texts.en?.[key] ?? english;
    const fallback = language === "en" ? english : now;
    return {
      key,
      english: now,
      built_in_english: english,
      placeholders,
      area: key.split(".")[0],
      kind: "text",
      used_in: ["src/features/sales/sales-order-form-page.tsx"],
      screens: ["Sales order form"],
      screen_count: 1,
      group: null as string | null,
      max_length: 200,
      text: own ?? fallback,
      default_text: fallback,
      is_changed: own !== undefined,
      is_translated: language === "en" || own !== undefined,
      needs_review: false,
      version: own === undefined ? null : 1,
      updated_at: null,
      updated_by: own === undefined ? null : "admin",
    };
  };
  const session = () => ({ json: { status: "authenticated", user } });

  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/v1/auth/session", (route) => route.fulfill(session()));
  await page.route("**/api/v1/auth/preferences", (route) => {
    Object.assign(user, route.request().postDataJSON());
    return route.fulfill(session());
  });
  await page.route("**/api/v1/labels/languages", (route) => {
    if (route.request().method() === "POST") {
      const added = { ...route.request().postDataJSON(), is_active: true, version: 1 };
      languages.push(added);
      return route.fulfill({ status: 201, json: added });
    }
    return route.fulfill({ json: languages });
  });
  await page.route("**/api/v1/labels/text/*", (route) => {
    const language = route.request().url().split("/").pop() ?? "en";
    return route.fulfill({
      json: { language, texts: { ...texts.en, ...(texts[language] ?? {}) } },
    });
  });
  await page.route("**/api/v1/labels?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const language = query.get("language") ?? "en";
    const data = LABELS.map((label) => present(label, language)).filter(
      (row) =>
        (query.get("state") !== "changed" || row.is_changed) &&
        (query.get("state") !== "untranslated" || !row.is_translated) &&
        (!query.has("area") || row.area === query.get("area")),
    );
    if (query.has("screen")) {
      for (const row of data) {
        row.group = row.area === "sales" ? "shared" : "page";
        row.screen_count = row.area === "sales" ? 4 : 1;
      }
    }
    return route.fulfill({
      json: { data, pagination: { page: 1, page_size: 25, total: data.length } },
    });
  });
  await page.route("**/api/v1/labels/filters", (route) =>
    route.fulfill({
      json: {
        screens: [
          { id: "sales/sales-order-form-page", name: "Sales order form", area: "Sales" },
          { id: "status-words", name: "Status words", area: null },
        ],
        areas: [
          { code: "layout", name: "Menu and top bar" },
          { code: "sales", name: "Sales" },
        ],
        kinds: ["button", "text"],
      },
    }),
  );
  await page.route("**/api/v1/labels/*/texts/*", (route) => {
    const [key, , language] = route.request().url().split("/").slice(-3);
    const label = LABELS.find((item) => item.key === key);
    if (!label) return route.fulfill({ status: 404, json: {} });
    texts[language] ??= {};
    if (route.request().method() === "DELETE") {
      delete texts[language][key];
    } else {
      const { text } = route.request().postDataJSON() as { text: string };
      const missing = label.placeholders.filter((name) => !text.includes(`{${name}}`));
      if (missing.length > 0) {
        return route.fulfill({
          status: 422,
          json: {
            error: { code: "unprocessable", message: `Keep {${missing[0]}}.`, details: null },
          },
        });
      }
      texts[language][key] = text;
    }
    return route.fulfill({ json: present(label, language) });
  });
  return texts;
}

test("UI-04 company text replaces built-in English and is plain text", async ({ page }) => {
  await mockLabels(page, { texts: { en: { "layout.user-profile": "<b>My</b> settings" } } });
  await page.goto("/profile");
  await page.getByRole("button", { name: /Admin User/ }).click();
  await expect(page.getByRole("menuitem", { name: "<b>My</b> settings" })).toBeVisible();
});

test("UI-05 a label is changed, then reset to its default", async ({ page }) => {
  const texts = await mockLabels(page);
  await page.goto("/system/labels");
  await expect(page.getByRole("heading", { name: "Custom labels" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset to default" })).toHaveCount(0);

  const row = page.getByRole("row", { name: /layout\.user-profile/ });
  await row.getByRole("textbox").fill("My settings");
  await row.getByRole("button", { name: /^Save/ }).click();
  await expect(row.getByText("Changed", { exact: true })).toBeVisible();
  expect(texts.en["layout.user-profile"]).toBe("My settings");
  await expect(page.getByRole("button", { name: "Reload now" })).toBeVisible();

  await row.getByRole("button", { name: "Reset to default" }).click();
  await expect(row.getByRole("textbox")).toHaveValue("User profile");
  await expect(row.getByRole("button", { name: "Reset to default" })).toHaveCount(0);
});

test("UI-07 a label that loses its placeholder is refused", async ({ page }) => {
  await mockLabels(page);
  await page.goto("/system/labels");
  const row = page.getByRole("row", { name: /sales\.count-lines/ });
  await expect(row.getByText("Keep: {count}")).toBeVisible();
  await row.getByRole("textbox").fill("lines");
  await row.getByRole("button", { name: /^Save/ }).click();
  await expect(row.getByRole("alert")).toHaveText("Keep {count}.");
  await expect(row.getByRole("textbox")).toHaveValue("lines");
});

test("a new language opens on the labels it still needs", async ({ page }) => {
  await mockLabels(page);
  await page.goto("/system/labels");
  await page.getByLabel("Add a language").selectOption({ label: "Deutsch" });
  await page.getByRole("button", { name: "Add language" }).click();
  await expect(page.getByRole("combobox", { name: /^Language/ })).toHaveValue("de");
  await expect(page.getByLabel("Show")).toHaveValue("untranslated");
  const row = page.getByRole("row", { name: /layout\.user-profile/ });
  await expect(row.getByText("Not translated")).toBeVisible();
});

test("UI-08 labels are filtered by screen, area and type", async ({ page }) => {
  await mockLabels(page);
  await page.goto("/system/labels");
  await expect(page.getByText("Used on: Sales order form").first()).toBeVisible();

  const asked = page.waitForRequest(/screen=sales%2Fsales-order-form-page/);
  await page.getByRole("combobox", { name: "Screen", exact: true }).selectOption("Sales order form");
  await asked;
  const own = page.getByRole("region", { name: "On the page itself" });
  await expect(own.getByText("layout.user-profile")).toBeVisible();
  await expect(own.getByText("A change also shows on")).toHaveCount(0);
  const shared = page.getByRole("region", { name: "Shared labels" });
  await expect(shared.getByText("A change also shows on 3 other screens")).toBeVisible();

  // The filters work together.
  const both = page.waitForRequest(/screen=sales.*area=sales.*kind=text/);
  await page.getByRole("combobox", { name: "Area", exact: true }).selectOption("Sales");
  await page.getByRole("combobox", { name: "Type", exact: true }).selectOption("Other text");
  await both;
  await expect(own).toHaveCount(0);
  await expect(shared.getByText("sales.count-lines")).toBeVisible();
});

test("a user picks a language and the page reloads in it", async ({ page }) => {
  await mockLabels(page, { texts: { fr: { "layout.user-profile": "Profil utilisateur" } } });
  await page.goto("/profile");
  await page.getByLabel("Language for screens").selectOption("fr");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await page.getByRole("button", { name: /Admin User/ }).click();
  await expect(page.getByRole("menuitem", { name: "Profil utilisateur" })).toBeVisible();
});

test("the Labels screen needs the labels permission", async ({ page }) => {
  await mockLabels(page, { permissions: ["dashboard:view", "identity:self"] });
  await page.goto("/system/labels");
  await expect(page).toHaveURL(/\/denied/);
});

test("a slow label server does not hold up the first screen", async ({ page }) => {
  await mockLabels(page, { texts: { en: { "profile.user-profile": "My settings" } } });
  await page.route("**/api/v1/labels/text/*", () => undefined); // never answers
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "User profile" })).toBeVisible({ timeout: 3500 });

  await page.unroute("**/api/v1/labels/text/*");
  await mockLabels(page, { texts: { en: { "profile.user-profile": "My settings" } } });
  await page.reload();
  await expect(page.getByRole("heading", { name: "My settings" })).toBeVisible();

  // The text last received is shown while the server is slow.
  await page.route("**/api/v1/labels/text/*", () => undefined);
  await page.reload();
  await expect(page.getByRole("heading", { name: "My settings" })).toBeVisible({ timeout: 3500 });
});

test("screens stay in English when the labels cannot be loaded", async ({ page }) => {
  await mockLabels(page);
  await page.route("**/api/v1/labels/text/*", (route) => route.abort());
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "User profile" })).toBeVisible();
});

const CHECKED = {
  language: "fr",
  is_saved: false,
  counts: { added: 1, kept: 1, invalid: 1, blank: 2 },
  entries: [
    {
      key: "sales.count-lines",
      english: "{count} lines",
      text: "lignes",
      current_text: null,
      outcome: "invalid",
      reason: "Keep {count}.",
    },
    {
      key: "common.save",
      english: "Save",
      text: "Enregistrer",
      current_text: "Sauver",
      outcome: "kept",
      reason: "Your own text is kept.",
    },
    {
      key: "layout.user-profile",
      english: "User profile",
      text: "Profil utilisateur",
      current_text: null,
      outcome: "added",
      reason: null,
    },
  ],
  entries_total: 3,
};

test("translation files are exported for a language other than English", async ({ page }) => {
  await mockLabels(page);
  await page.route("**/api/v1/labels/translations/fr?*", (route) =>
    route.fulfill({
      contentType: "application/x-xliff+xml",
      body: new URL(route.request().url()).searchParams.get("scope") ?? "",
    }),
  );
  await page.goto("/system/labels");
  await expect(page.getByRole("button", { name: "Export file" })).toHaveCount(0);
  await page.getByRole("combobox", { name: /^Language/ }).selectOption("fr");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export file" }).click();
  expect((await download).suggestedFilename()).toBe("warehouse2-labels-fr.xlf");
});

test("UI-07 an import is checked first and replaces own text only when asked", async ({ page }) => {
  await mockLabels(page);
  const saves: string[] = [];
  await page.route("**/api/v1/labels/translations/fr/check", (route) => {
    expect(route.request().postData()).toBe("<xliff/>");
    return route.fulfill({ json: CHECKED });
  });
  await page.route("**/api/v1/labels/translations/fr?*", (route) => {
    saves.push(new URL(route.request().url()).search);
    return route.fulfill({
      json: { ...CHECKED, is_saved: true, counts: { added: 1, replaced: 1, invalid: 1, blank: 2 } },
    });
  });
  await page.goto("/system/labels");
  await page.getByRole("combobox", { name: /^Language/ }).selectOption("fr");
  await page.getByLabel("Choose a translated file").setInputFiles({
    name: "french.xlf",
    mimeType: "application/x-xliff+xml",
    buffer: Buffer.from("<xliff/>"),
  });

  await expect(page.getByText(/Ready to save: 1\. Problems: 1\./)).toBeVisible();
  await expect(page.getByRole("cell", { name: "Not usable Keep {count}." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save 1 translation", exact: true })).toBeVisible();
  expect(saves).toEqual([]);

  await page.getByLabel("Also replace 1 label that already has your own text").check();
  await page.getByRole("button", { name: "Save 2 translations" }).click();
  await expect(page.getByText(/^french\.xlf Saved: 2\./)).toBeVisible();
  expect(saves).toEqual(["?replace_existing=true"]);
});

test("a file that cannot be used says why", async ({ page }) => {
  await mockLabels(page);
  await page.route("**/api/v1/labels/translations/fr/check", (route) =>
    route.fulfill({
      status: 422,
      json: { error: { code: "unprocessable", message: "This is not an XLIFF file.", details: null } },
    }),
  );
  await page.goto("/system/labels");
  await page.getByRole("combobox", { name: /^Language/ }).selectOption("fr");
  await page.getByLabel("Choose a translated file").setInputFiles({
    name: "notes.xlf",
    mimeType: "text/plain",
    buffer: Buffer.from("notes"),
  });
  await expect(page.getByRole("alert")).toHaveText("This is not an XLIFF file.");
  await expect(page.getByRole("button", { name: /^Save \d/ })).toHaveCount(0);
});
