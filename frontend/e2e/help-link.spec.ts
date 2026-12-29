import { expect, test, type Page } from "@playwright/test";

const HELP = "https://help.example.com/manual/";

function user(permissions: string[]) {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    login: "ADMIN",
    display_name: "Admin User",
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
  };
}

const EDITOR = ["identity:self", "accounting:settings:view", "accounting:settings:edit"];

async function mockApp(page: Page, helpUrl: string | null, permissions = EDITOR) {
  const settings = { help_url: helpUrl, version: 1 };
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/v1/labels/text/*", (route) =>
    route.fulfill({ json: { language: "en", texts: {} } }),
  );
  await page.route("**/api/v1/auth/session", (route) =>
    route.fulfill({ json: { status: "authenticated", user: user(permissions) } }),
  );
  await page.route("**/api/v1/company-settings", async (route) => {
    if (route.request().method() === "PATCH") {
      expect(route.request().headers()["if-match"]).toBe(`"${settings.version}"`);
      const wanted = (route.request().postDataJSON() as { help_url: string | null }).help_url;
      if (wanted !== null && !wanted.startsWith("https://")) {
        await route.fulfill({
          status: 422,
          json: { error: { code: "unprocessable", message: "Refused.", details: { field: "help_url" } } },
        });
        return;
      }
      settings.help_url = wanted;
      settings.version += 1;
    }
    await route.fulfill({ json: settings, headers: { ETag: `"${settings.version}"` } });
  });
  await page.context().route(`${HELP}**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Manual</title>" }),
  );
}

const helpIcon = (page: Page) => page.getByRole("link", { name: "Help, opens in a new tab" });

test("UI-08 the help icon and F1 open the help site in a new tab", async ({ page }) => {
  await mockApp(page, HELP);
  await page.goto("/profile");
  await expect(helpIcon(page)).toBeVisible();

  const icon = await helpIcon(page).boundingBox();
  const menu = await page.getByRole("button", { name: /Admin User/ }).boundingBox();
  expect(icon!.x + icon!.width).toBeLessThanOrEqual(menu!.x);

  const [byIcon] = await Promise.all([page.waitForEvent("popup"), helpIcon(page).click()]);
  await expect(byIcon).toHaveURL(HELP);
  await byIcon.close();

  const [byKey] = await Promise.all([page.waitForEvent("popup"), page.keyboard.press("F1")]);
  await expect(byKey).toHaveURL(HELP);
  await expect(page).toHaveURL(/\/profile$/);
});

test("UI-08 without an address there is no icon and F1 is left alone", async ({ page }) => {
  await mockApp(page, null);
  await page.goto("/system/settings");
  await expect(page.getByLabel("Help address")).toHaveValue("");
  await expect(helpIcon(page)).toHaveCount(0);

  await page.evaluate(() => {
    window.addEventListener("keydown", (event) => {
      document.title = `${event.key} ${event.defaultPrevented ? "taken" : "left alone"}`;
    });
  });
  await page.keyboard.press("F1");
  await expect(page).toHaveTitle("F1 left alone");
  expect(page.context().pages()).toHaveLength(1);
});

test("UI-08 the icon follows the address saved in Settings", async ({ page }) => {
  await mockApp(page, null);
  await page.goto("/system/settings");
  const address = page.getByLabel("Help address");
  const save = page.getByRole("button", { name: "Save help address" });

  await address.fill("help.example.com");
  await save.click();
  await expect(page.getByText("Enter a full web address starting with https://.")).toBeVisible();
  await expect(address).toHaveValue("help.example.com");
  await expect(helpIcon(page)).toHaveCount(0);

  await address.fill(HELP);
  await save.click();
  await expect(helpIcon(page)).toHaveAttribute("href", HELP);

  await address.fill("");
  await save.click();
  await expect(helpIcon(page)).toHaveCount(0);
});

test("UI-08 a user who cannot edit settings sees the address but cannot change it", async ({
  page,
}) => {
  await mockApp(page, HELP, ["identity:self", "accounting:settings:view"]);
  await page.goto("/system/settings");
  await expect(page.getByLabel("Help address")).toHaveValue(HELP);
  await expect(page.getByLabel("Help address")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save help address" })).toHaveCount(0);
});
