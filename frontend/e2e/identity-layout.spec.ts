import { expect, test, type Page, type Route } from "@playwright/test";

import type { AuthUser } from "../src/features/auth/auth-adapter";

const ADMIN_PERMISSIONS = [
  "dashboard:view",
  "identity:self",
  "identity:users:view",
  "identity:users:manage",
  "identity:roles:view",
  "identity:roles:manage",
  "identity:permissions:view",
  "identity:grants:manage",
  "identity:mfa:reset",
];

const SESSION_USER: AuthUser = {
  id: "00000000-0000-0000-0000-000000000001",
  login: "MSBUK1",
  displayName: "MSBUK1",
  role: "ADMINISTRATOR",
  roles: ["ADMINISTRATOR"],
  permissions: ADMIN_PERMISSIONS,
  explicitPermissions: [],
  locationScope: null,
  theme: "standard",
  themeMode: "dark",
  density: "comfy",
  breakGlass: [],
  reauthenticatedUntil: null,
};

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

function authenticated(user: AuthUser) {
  return { status: "authenticated", user: wireUser(user) };
}

function pagePayload<T>(data: T[]) {
  return {
    data,
    pagination: { page: 1, page_size: 100, total: data.length, pages: 1 },
  };
}

function errorBody(message: string, code: string) {
  return {
    error: {
      code,
      message,
      details: null,
      request_id: "test-req",
    },
  };
}

type MockRecord = Record<string, unknown>;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface RoleFixture {
  id: string;
  code: string;
  name: string;
  description: string;
  requires_mfa: boolean;
  is_break_glass: boolean;
  is_system: boolean;
  permissions: string[];
  created_at: string;
  updated_at: string;
}

interface PermissionFixture {
  code: string;
  domain: string;
  name: string;
  description: string;
}

const ROLE_ADMIN_ID = "00000000-0000-0000-0000-000000000501";
const ROLE_SALES_ID = "00000000-0000-0000-0000-000000000502";
const ROLE_WAREHOUSE_ID = "00000000-0000-0000-0000-000000000503";
const ROLE_PURCHASING_ID = "00000000-0000-0000-0000-000000000504";
const ROLE_BREAK_GLASS_ID = "00000000-0000-0000-0000-000000000505";
const EDIT_USER_ID = "00000000-0000-0000-0000-000000000601";
const CREATED_USER_ID = "created-user-1";

const ROLE_FIXTURES: RoleFixture[] = [
  {
    id: ROLE_ADMIN_ID,
    code: "ADMINISTRATOR",
    name: "Administrator",
    description: "Full system administration",
    requires_mfa: true,
    is_break_glass: false,
    is_system: true,
    permissions: ["identity:roles:view", "identity:users:view"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: ROLE_SALES_ID,
    code: "SALES_CLERK",
    name: "Sales Clerk",
    description: "Sales order entry",
    requires_mfa: false,
    is_break_glass: false,
    is_system: false,
    permissions: ["sales:order:view"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: ROLE_WAREHOUSE_ID,
    code: "WAREHOUSE_OPERATOR",
    name: "Warehouse Operator",
    description: "Warehouse operations",
    requires_mfa: false,
    is_break_glass: false,
    is_system: false,
    permissions: ["catalog:product:view"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: ROLE_PURCHASING_ID,
    code: "PURCHASING_CLERK",
    name: "Purchasing Clerk",
    description: "Purchasing entry",
    requires_mfa: false,
    is_break_glass: false,
    is_system: false,
    permissions: ["purchasing:order:create"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: ROLE_BREAK_GLASS_ID,
    code: "BREAK_GLASS",
    name: "Break Glass",
    description: "Emergency access",
    requires_mfa: true,
    is_break_glass: true,
    is_system: true,
    permissions: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const PERMISSION_FIXTURES: PermissionFixture[] = [
  {
    code: "catalog:product:view",
    domain: "catalog",
    name: "View products",
    description: "View the product catalogue",
  },
  {
    code: "catalog:product:edit",
    domain: "catalog",
    name: "Edit products",
    description: "Maintain product master records",
  },
  {
    code: "finance:ledger:view",
    domain: "finance",
    name: "View ledger",
    description: "View journals and account balances",
  },
  {
    code: "finance:journal:post",
    domain: "finance",
    name: "Post journals",
    description: "Post manual accounting journals",
  },
  {
    code: "identity:roles:view",
    domain: "identity",
    name: "View roles",
    description: "View role bundles and their permission scopes",
  },
  {
    code: "identity:roles:manage",
    domain: "identity",
    name: "Manage roles",
    description: "Create and edit role bundles",
  },
  {
    code: "identity:users:view",
    domain: "identity",
    name: "View users",
    description: "View user accounts",
  },
  {
    code: "identity:users:manage",
    domain: "identity",
    name: "Manage users",
    description: "Create and edit user accounts",
  },
  {
    code: "purchasing:order:create",
    domain: "purchasing",
    name: "Create purchase order",
    description: "Raise a purchase order",
  },
  {
    code: "purchasing:order:approve",
    domain: "purchasing",
    name: "Approve purchase order",
    description: "Approve a purchase order for a supplier",
  },
  {
    code: "purchasing:supplier:view",
    domain: "purchasing",
    name: "View suppliers",
    description: "View supplier master records",
  },
  {
    code: "sales:order:view",
    domain: "sales",
    name: "View sales orders",
    description: "View the sales order worklist",
  },
  {
    code: "sales:invoice:view",
    domain: "sales",
    name: "View sales invoices",
    description: "View sales invoices and credit notes",
  },
];

function roleSummary(role: RoleFixture) {
  return {
    id: role.id,
    code: role.code,
    name: role.name,
    requires_mfa: role.requires_mfa,
    is_break_glass: role.is_break_glass,
  };
}

function userRecord(overrides: MockRecord = {}): MockRecord {
  return {
    id: EDIT_USER_ID,
    login: "EDITME",
    email: "edit@example.com",
    display_name: "Edit Me",
    is_active: true,
    mfa_required: false,
    mfa_enrolled: true,
    location_scope: null,
    theme: "standard",
    theme_mode: "dark",
    roles: [],
    permissions: [],
    explicit_permissions: [],
    break_glass: [],
    last_login_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

interface CapturedRequest {
  id?: string;
  body?: MockRecord;
}

interface IdentityState {
  roles: RoleFixture[];
  users: MockRecord[];
  permissions: PermissionFixture[];
  roleCreateBodies: MockRecord[];
  roleUpdateBodies: CapturedRequest[];
  rolePermissionBodies: CapturedRequest[];
  userCreateBodies: MockRecord[];
  userPatchBodies: CapturedRequest[];
  userRoleBodies: CapturedRequest[];
  userPermissionBodies: CapturedRequest[];
  mfaResetIds: string[];
  reauthRequests: number;
  failRoleSaveWithReauth: boolean;
  failUserRolesWithReauth: boolean;
  counters: { role: number; user: number };
}

async function setup(page: Page): Promise<IdentityState> {
  const state: IdentityState = {
    roles: clone(ROLE_FIXTURES),
    users: [],
    permissions: clone(PERMISSION_FIXTURES),
    roleCreateBodies: [],
    roleUpdateBodies: [],
    rolePermissionBodies: [],
    userCreateBodies: [],
    userPatchBodies: [],
    userRoleBodies: [],
    userPermissionBodies: [],
    mfaResetIds: [],
    reauthRequests: 0,
    failRoleSaveWithReauth: false,
    failUserRolesWithReauth: false,
    counters: { role: 900, user: 900 },
  };

  await page.route("**/api/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const fulfill = (body: unknown, status = 200, etag?: string) =>
      route.fulfill({
        status,
        contentType: "application/json",
        headers: etag ? { ETag: etag } : undefined,
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const bodyJson = (): MockRecord => {
      try {
        return (request.postDataJSON() ?? {}) as MockRecord;
      } catch {
        return {};
      }
    };

    if (
      (path === "/api/v1/auth/session" || path === "/api/v1/auth/preferences") &&
      method === "GET"
    ) {
      return fulfill(authenticated(SESSION_USER));
    }
    if (path === "/api/v1/auth/sign-out") return fulfill("", 204);
    if (path === "/api/v1/auth/reauthenticate" && method === "POST") {
      state.reauthRequests += 1;
      return fulfill({ reauthenticated_until: "2026-12-17T12:00:00Z" });
    }
    if (path === "/api/v1/health") return fulfill({ status: "ok" });

    // Permission catalogue
    if (path === "/api/v1/admin/permissions" && method === "GET") {
      return fulfill(state.permissions);
    }

    // Roles
    if (path === "/api/v1/admin/roles" && method === "GET") {
      return fulfill(state.roles);
    }
    if (path === "/api/v1/admin/roles" && method === "POST") {
      const body = bodyJson();
      state.roleCreateBodies.push(body);
      if (state.failRoleSaveWithReauth) {
        return fulfill(
          errorBody("ROLE SAVE REJECTED BY POLICY.", "reauthentication_required"),
          403,
        );
      }
      state.counters.role += 1;
      const created: RoleFixture = {
        id: `created-role-${state.counters.role}`,
        code: String(body.code ?? ""),
        name: String(body.name ?? ""),
        description: String(body.description ?? ""),
        requires_mfa: Boolean(body.requires_mfa),
        is_break_glass: false,
        is_system: false,
        permissions: Array.isArray(body.permission_codes)
          ? (body.permission_codes as string[])
          : [],
        created_at: "2026-12-17T09:00:00Z",
        updated_at: "2026-12-17T09:00:00Z",
      };
      state.roles.push(created);
      return fulfill(created, 201, '"1"');
    }
    const rolePermissions = path.match(
      /^\/api\/v1\/admin\/roles\/([^/]+)\/permissions$/,
    );
    if (rolePermissions && method === "PUT") {
      const body = bodyJson();
      state.rolePermissionBodies.push({ id: rolePermissions[1], body });
      if (state.failRoleSaveWithReauth) {
        return fulfill(
          errorBody("ROLE SAVE REJECTED BY POLICY.", "reauthentication_required"),
          403,
        );
      }
      const role = state.roles.find((row) => row.id === rolePermissions[1]);
      if (!role) return fulfill(errorBody("Role not found.", "not_found"), 404);
      role.permissions = Array.isArray(body.permission_codes)
        ? (body.permission_codes as string[])
        : [];
      return fulfill(role);
    }
    const roleUpdate = path.match(/^\/api\/v1\/admin\/roles\/([^/]+)$/);
    if (roleUpdate && method === "PATCH") {
      const body = bodyJson();
      state.roleUpdateBodies.push({ id: roleUpdate[1], body });
      if (state.failRoleSaveWithReauth) {
        return fulfill(
          errorBody("ROLE SAVE REJECTED BY POLICY.", "reauthentication_required"),
          403,
        );
      }
      const role = state.roles.find((row) => row.id === roleUpdate[1]);
      if (!role) return fulfill(errorBody("Role not found.", "not_found"), 404);
      if (typeof body.name === "string") role.name = body.name;
      if (typeof body.description === "string") {
        role.description = body.description;
      }
      if (typeof body.requires_mfa === "boolean") {
        role.requires_mfa = body.requires_mfa;
      }
      return fulfill(role);
    }

    // Users
    if (path === "/api/v1/admin/users" && method === "GET") {
      return fulfill(pagePayload(state.users));
    }
    if (path === "/api/v1/admin/users" && method === "POST") {
      const body = bodyJson();
      state.userCreateBodies.push(body);
      state.counters.user += 1;
      const roleCodes = Array.isArray(body.role_codes)
        ? (body.role_codes as string[])
        : [];
      const created: MockRecord = userRecord({
        id: CREATED_USER_ID,
        login: String(body.login ?? ""),
        display_name: String(body.display_name ?? ""),
        email: typeof body.email === "string" ? body.email : null,
        password: String(body.password ?? ""),
        mfa_required: Boolean(body.mfa_required),
        mfa_enrolled: false,
        location_scope: Array.isArray(body.location_scope)
          ? body.location_scope
          : null,
        roles: roleCodes
          .map((code) => state.roles.find((role) => role.code === code))
          .filter((role): role is RoleFixture => Boolean(role))
          .map(roleSummary),
        permissions: Array.isArray(body.permission_codes)
          ? (body.permission_codes as string[])
          : [],
        explicit_permissions: Array.isArray(body.permission_codes)
          ? (body.permission_codes as string[])
          : [],
      });
      state.users.push(created);
      return fulfill(created, 201, '"1"');
    }
    const userRoles = path.match(/^\/api\/v1\/admin\/users\/([^/]+)\/roles$/);
    if (userRoles && method === "PUT") {
      const body = bodyJson();
      state.userRoleBodies.push({ id: userRoles[1], body });
      if (state.failUserRolesWithReauth) {
        return fulfill(
          errorBody(
            "RE-AUTHENTICATION IS REQUIRED.",
            "reauthentication_required",
          ),
          403,
        );
      }
      const user = state.users.find((row) => row.id === userRoles[1]);
      if (!user) return fulfill(errorBody("User not found.", "not_found"), 404);
      const roleCodes = Array.isArray(body.role_codes)
        ? (body.role_codes as string[])
        : [];
      user.roles = roleCodes
        .map((code) => state.roles.find((role) => role.code === code))
        .filter((role): role is RoleFixture => Boolean(role))
        .map(roleSummary);
      return fulfill(user);
    }
    const userPermissions = path.match(
      /^\/api\/v1\/admin\/users\/([^/]+)\/permissions$/,
    );
    if (userPermissions && method === "PUT") {
      const body = bodyJson();
      state.userPermissionBodies.push({ id: userPermissions[1], body });
      const user = state.users.find((row) => row.id === userPermissions[1]);
      if (!user) return fulfill(errorBody("User not found.", "not_found"), 404);
      user.explicit_permissions = Array.isArray(body.permission_codes)
        ? (body.permission_codes as string[])
        : [];
      return fulfill(user);
    }
    const userMfaReset = path.match(
      /^\/api\/v1\/admin\/users\/([^/]+)\/mfa\/reset$/,
    );
    if (userMfaReset && method === "POST") {
      state.mfaResetIds.push(userMfaReset[1]);
      return fulfill("", 204);
    }
    const userDetail = path.match(/^\/api\/v1\/admin\/users\/([^/]+)$/);
    if (userDetail && method === "GET") {
      const user = state.users.find((row) => row.id === userDetail[1]);
      if (!user) return fulfill(errorBody("User not found.", "not_found"), 404);
      return fulfill(user, 200, '"1"');
    }
    if (userDetail && method === "PATCH") {
      const body = bodyJson();
      state.userPatchBodies.push({ id: userDetail[1], body });
      const user = state.users.find((row) => row.id === userDetail[1]);
      if (!user) return fulfill(errorBody("User not found.", "not_found"), 404);
      if (typeof body.display_name === "string") {
        user.display_name = body.display_name;
      }
      if (body.clear_email === true) {
        user.email = null;
      } else if (typeof body.email === "string") {
        user.email = body.email;
      }
      if (typeof body.is_active === "boolean") user.is_active = body.is_active;
      if (typeof body.mfa_required === "boolean") {
        user.mfa_required = body.mfa_required;
      }
      if (body.clear_location_scope === true) {
        user.location_scope = null;
      } else if (Array.isArray(body.location_scope)) {
        user.location_scope = body.location_scope;
      }
      return fulfill(user, 200, '"2"');
    }

    if (method === "GET") return fulfill(pagePayload([]));
    return fulfill({});
  });

  return state;
}

async function permissionColumnCount(page: Page, domain: string) {
  return page
    .getByTestId(`permission-domain-${domain}`)
    .locator(".permission-check-grid")
    .evaluate((grid) => {
      const lefts = new Set(
        Array.from(grid.children).map((child) =>
          Math.round(child.getBoundingClientRect().left),
        ),
      );
      return lefts.size;
    });
}

async function roleColumnCount(page: Page) {
  return page.getByTestId("user-role-grid").evaluate((grid) => {
    const lefts = new Set(
      Array.from(grid.children).map((child) =>
        Math.round(child.getBoundingClientRect().left),
      ),
    );
    return lefts.size;
  });
}

test("roles editor stacks full width with aligned CODE/NAME and responsive permission columns", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/admin/roles");
  await expect(page.getByRole("heading", { name: "Roles" })).toBeVisible();
  await page.getByRole("row", { name: /ADMINISTRATOR/ }).click();
  await expect(
    page.getByRole("heading", { name: "Edit ADMINISTRATOR" }),
  ).toBeVisible();
  await page
    .getByTestId("permission-section-select")
    .selectOption("ALL");

  const listPanel = page.locator('section[aria-labelledby="role-list-title"]');
  const editorPanel = page.locator(
    'section[aria-labelledby="role-editor-title"]',
  );

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(editorPanel).toBeVisible();
    const [listBox, editorBox] = await Promise.all([
      listPanel.boundingBox(),
      editorPanel.boundingBox(),
    ]);
    expect(listBox).not.toBeNull();
    expect(editorBox).not.toBeNull();
    if (listBox && editorBox) {
      expect(editorBox.y).toBeGreaterThanOrEqual(listBox.y + listBox.height - 1);
      expect(Math.abs(editorBox.x - listBox.x)).toBeLessThanOrEqual(1);
      if (viewport.width >= 1000) {
        expect(editorBox.width).toBeGreaterThan(600);
        expect(editorBox.width).toBeGreaterThan(360 * 2);
        expect(Math.abs(editorBox.width - listBox.width)).toBeLessThanOrEqual(2);
      } else {
        expect(editorBox.width).toBeGreaterThan(300);
      }
    }

    const codeInput = page.locator("#role-code");
    const nameInput = page.locator("#role-name");
    const codeLabel = page.locator('label[for="role-code"]');
    const nameLabel = page.locator('label[for="role-name"]');
    await expect(codeInput).toBeVisible();
    await expect(nameInput).toBeVisible();
    await expect(codeLabel).toBeVisible();
    await expect(nameLabel).toBeVisible();
    await codeInput.scrollIntoViewIfNeeded();
    const [codeBox, nameBox, codeLabelBox, nameLabelBox] = await Promise.all([
      codeInput.boundingBox(),
      nameInput.boundingBox(),
      codeLabel.boundingBox(),
      nameLabel.boundingBox(),
    ]);
    expect(codeBox).not.toBeNull();
    expect(nameBox).not.toBeNull();
    expect(codeLabelBox).not.toBeNull();
    expect(nameLabelBox).not.toBeNull();
    if (codeBox && nameBox && codeLabelBox && nameLabelBox) {
      if (viewport.width > 620) {
        expect(Math.abs(codeBox.y - nameBox.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(codeBox.width - nameBox.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(codeLabelBox.y - nameLabelBox.y)).toBeLessThanOrEqual(1);
        expect(codeBox.width).toBeGreaterThan(150);
      } else {
        expect(codeBox.width).toBeGreaterThan(150);
        expect(Math.abs(codeBox.width - nameBox.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(codeBox.x - nameBox.x)).toBeLessThanOrEqual(1);
        expect(codeLabelBox.y).toBeLessThan(codeBox.y);
        expect(nameLabelBox.y).toBeLessThan(nameBox.y);
      }
    }

    const expectedColumns =
      viewport.width <= 620 ? 1 : viewport.width <= 1100 ? 2 : 4;
    await expect
      .poll(() => permissionColumnCount(page, "identity"))
      .toBe(expectedColumns);
    if (viewport.width >= 1200) {
      expect(await permissionColumnCount(page, "identity")).toBeGreaterThanOrEqual(4);
    }

    const widths = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(widths.documentWidth).toBeLessThanOrEqual(widths.viewportWidth + 1);
  }
});

test("role permission search filters rows and per-domain select-all updates selection and save payload", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/admin/roles");
  await page.getByRole("row", { name: /ADMINISTRATOR/ }).click();
  await expect(
    page.getByRole("heading", { name: "Edit ADMINISTRATOR" }),
  ).toBeVisible();

  const picker = page.getByTestId("permission-picker");
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "2 selected",
  );
  await expect(page.getByText("2 scopes selected")).toBeVisible();

  const filter = picker.getByLabel("Filter permissions");
  await filter.fill("APPROVE PURCHASE");
  await expect(
    picker.getByRole("checkbox", {
      name: "purchasing:order:approve",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    picker.getByRole("checkbox", {
      name: "purchasing:order:create",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(picker.getByTestId("permission-domain-identity")).toHaveCount(0);
  await expect(picker.getByTestId("permission-picker-visible-count")).toHaveText(
    "Showing 1 of 13",
  );

  await filter.fill("SALES:INVOICE");
  await expect(
    picker.getByRole("checkbox", {
      name: "sales:invoice:view",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    picker.getByRole("checkbox", { name: "sales:order:view", exact: true }),
  ).toHaveCount(0);

  await filter.fill("manual accounting");
  await expect(
    picker.getByRole("checkbox", {
      name: "finance:journal:post",
      exact: true,
    }),
  ).toBeVisible();
  await expect(picker.getByTestId("permission-domain-finance")).toBeVisible();

  await filter.fill("FINANCE");
  await expect(picker.getByTestId("permission-domain-finance")).toBeVisible();
  await expect(picker.getByTestId("permission-domain-catalog")).toHaveCount(0);
  await expect(picker.getByRole("checkbox", { name: "finance:ledger:view", exact: true })).toBeVisible();
  await expect(picker.getByRole("checkbox", { name: "finance:journal:post", exact: true })).toBeVisible();

  await filter.fill("");
  await expect(picker.getByTestId("permission-domain-catalog")).toBeVisible();
  await expect(picker.getByTestId("permission-picker-visible-count")).toHaveText(
    "Showing 13 of 13",
  );

  const purchasingToggle = picker.getByTestId(
    "permission-domain-toggle-purchasing",
  );
  await expect(purchasingToggle).toHaveText("Select all");
  await expect(purchasingToggle).toHaveAccessibleName("Select all Purchasing permissions");
  await expect(picker.getByRole("heading", { name: "Purchasing", exact: true })).toBeVisible();
  await purchasingToggle.click();
  await expect(
    picker.getByRole("checkbox", {
      name: "purchasing:order:create",
      exact: true,
    }),
  ).toBeChecked();
  await expect(
    picker.getByRole("checkbox", {
      name: "purchasing:order:approve",
      exact: true,
    }),
  ).toBeChecked();
  await expect(
    picker.getByRole("checkbox", {
      name: "purchasing:supplier:view",
      exact: true,
    }),
  ).toBeChecked();
  await expect(
    picker.getByRole("checkbox", { name: "identity:roles:manage", exact: true }),
  ).not.toBeChecked();
  await expect(
    picker.getByTestId("permission-domain-count-purchasing"),
  ).toHaveText("3 / 3 selected");
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "5 selected",
  );
  await expect(page.getByText("5 scopes selected")).toBeVisible();
  await expect(purchasingToggle).toHaveText("Clear");

  await purchasingToggle.click();
  await expect(
    picker.getByRole("checkbox", {
      name: "purchasing:order:create",
      exact: true,
    }),
  ).not.toBeChecked();
  await expect(
    picker.getByRole("checkbox", { name: "identity:roles:view", exact: true }),
  ).toBeChecked();
  await expect(
    picker.getByRole("checkbox", { name: "identity:users:view", exact: true }),
  ).toBeChecked();
  await expect(
    picker.getByTestId("permission-domain-count-purchasing"),
  ).toHaveText("0 / 3 selected");
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "2 selected",
  );
  await expect(page.getByText("2 scopes selected")).toBeVisible();

  await picker.getByTestId("permission-domain-toggle-catalog").click();
  await picker
    .getByRole("checkbox", { name: "finance:journal:post", exact: true })
    .check();
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "5 selected",
  );

  await page.locator("#role-name").fill("Administrator Updated");
  await page.locator("#role-sod-override-reason").fill("SOD REVIEWED");
  await page.getByRole("button", { name: "Save role" }).click();

  await expect.poll(() => state.roleUpdateBodies.length).toBe(1);
  await expect.poll(() => state.rolePermissionBodies.length).toBe(1);
  expect(state.roleUpdateBodies[0].id).toBe(ROLE_ADMIN_ID);
  expect(state.roleUpdateBodies[0].body).toMatchObject({
    name: "Administrator Updated",
    description: "Full system administration",
    requires_mfa: true,
  });
  expect(state.rolePermissionBodies[0].id).toBe(ROLE_ADMIN_ID);
  const permissionBody = state.rolePermissionBodies[0].body ?? {};
  const savedCodes = (permissionBody.permission_codes as string[]).slice().sort();
  expect(savedCodes).toEqual(
    [
      "catalog:product:edit",
      "catalog:product:view",
      "finance:journal:post",
      "identity:roles:view",
      "identity:users:view",
    ].sort(),
  );
  expect(permissionBody.sod_override_reason).toBe("SOD REVIEWED");
  expect(state.reauthRequests).toBe(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Role saved.")).toBeVisible();
});

test("permission picker section dropdown defaults to the first domain, swaps sections and searches all sections", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/admin/roles");
  await page.getByRole("row", { name: /ADMINISTRATOR/ }).click();
  await expect(
    page.getByRole("heading", { name: "Edit ADMINISTRATOR" }),
  ).toBeVisible();

  const picker = page.getByTestId("permission-picker");
  const section = picker.getByTestId("permission-section-select");
  await expect(section).toHaveValue("catalog");
  await expect(picker.getByTestId("permission-domain-catalog")).toBeVisible();
  for (const hiddenDomain of ["finance", "identity", "purchasing", "sales"]) {
    await expect(
      picker.getByTestId(`permission-domain-${hiddenDomain}`),
    ).toHaveCount(0);
  }
  await expect(picker.getByTestId("permission-picker-visible-count")).toHaveText(
    "Showing 2 of 13",
  );
  await expect(section.locator("option")).toHaveText([
    "All sections · 13",
    "Catalog · 2",
    "Finance · 2",
    "Identity · 4",
    "Purchasing · 3",
    "Sales · 2",
  ]);

  await section.selectOption("finance");
  await expect(picker.getByTestId("permission-domain-finance")).toBeVisible();
  await expect(picker.getByTestId("permission-domain-catalog")).toHaveCount(0);
  await expect(picker.getByTestId("permission-picker-visible-count")).toHaveText(
    "Showing 2 of 13",
  );
  await expect(
    picker.getByTestId("permission-picker-selected-count"),
  ).toHaveText("2 selected");

  await section.selectOption("ALL");
  for (const domain of [
    "catalog",
    "finance",
    "identity",
    "purchasing",
    "sales",
  ]) {
    await expect(picker.getByTestId(`permission-domain-${domain}`)).toBeVisible();
  }
  await expect(picker.getByTestId("permission-picker-visible-count")).toHaveText(
    "Showing 13 of 13",
  );

  await section.selectOption("catalog");
  await expect(picker.getByTestId("permission-domain-catalog")).toBeVisible();
  const filter = picker.getByLabel("Filter permissions");
  await filter.fill("SALES:INVOICE");
  await expect(section).toHaveValue("ALL");
  await expect(
    picker.getByRole("checkbox", {
      name: "sales:invoice:view",
      exact: true,
    }),
  ).toBeVisible();
  await expect(picker.getByTestId("permission-domain-catalog")).toHaveCount(0);
  await expect(picker.getByTestId("permission-picker-visible-count")).toHaveText(
    "Showing 1 of 13",
  );

  await filter.fill("");
  await expect(picker.getByTestId("permission-domain-catalog")).toBeVisible();
  await expect(picker.getByTestId("permission-picker-visible-count")).toHaveText(
    "Showing 13 of 13",
  );
});

test("role sticky save bar shows the running scope count and stays in viewport after scrolling permissions", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/admin/roles");
  await page.getByRole("row", { name: /ADMINISTRATOR/ }).click();

  const bar = page.getByTestId("role-save-bar");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("Edit ADMINISTRATOR");
  await expect(page.getByTestId("role-save-count")).toHaveText(
    "2 scopes selected",
  );
  expect(await bar.evaluate((element) => getComputedStyle(element).position)).toBe(
    "sticky",
  );

  const picker = page.getByTestId("permission-picker");
  await picker.getByTestId("permission-section-select").selectOption("ALL");
  await picker.getByTestId("permission-domain-toggle-purchasing").click();
  await expect(page.getByTestId("role-save-count")).toHaveText(
    "5 scopes selected",
  );

  const lastCheckbox = picker.getByRole("checkbox", {
    name: "sales:invoice:view",
    exact: true,
  });
  await lastCheckbox.scrollIntoViewIfNeeded();
  await expect(lastCheckbox).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const box = await bar.boundingBox();
  expect(box).not.toBeNull();
  if (viewport && box) {
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  }
  await expect(bar).toBeInViewport();
  await expect(page.getByTestId("role-save-count")).toBeInViewport();
  const saveButton = page.getByRole("button", { name: "Save role" });
  await expect(saveButton).toBeInViewport();
  await expect(saveButton).toBeEnabled();
  await saveButton.click();

  await expect.poll(() => state.roleUpdateBodies.length).toBe(1);
  await expect.poll(() => state.rolePermissionBodies.length).toBe(1);
  const savedCodes = (
    state.rolePermissionBodies[0].body?.permission_codes as string[]
  )
    .slice()
    .sort();
  expect(savedCodes).toEqual(
    [
      "identity:roles:view",
      "identity:users:view",
      "purchasing:order:approve",
      "purchasing:order:create",
      "purchasing:supplier:view",
    ].sort(),
  );
  expect(state.reauthRequests).toBe(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Role saved.")).toBeVisible();
});

test("creating a role submits the create payload directly without a reauth dialog", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/admin/roles");
  await page.getByRole("button", { name: "New role" }).click();
  await expect(
    page.getByRole("heading", { name: "New role" }),
  ).toBeVisible();
  const saveBar = page.getByTestId("role-save-bar");
  await expect(saveBar).toContainText("New role");
  await expect(page.getByTestId("role-save-count")).toHaveText(
    "0 scopes selected",
  );

  await page.locator("#role-code").fill("AUDITOR");
  await page.locator("#role-name").fill("Auditor");
  await page.locator("#role-description").fill("Read only audit access");
  await page.getByRole("checkbox", { name: "Require MFA" }).check();
  await page
    .getByTestId("permission-domain-toggle-catalog")
    .click();
  await expect(page.getByTestId("role-save-count")).toHaveText(
    "2 scopes selected",
  );
  await page.getByRole("button", { name: "Save role" }).click();

  await expect.poll(() => state.roleCreateBodies.length).toBe(1);
  expect(state.roleCreateBodies[0]).toMatchObject({
    code: "AUDITOR",
    name: "Auditor",
    description: "Read only audit access",
    requires_mfa: true,
  });
  const codes = (state.roleCreateBodies[0].permission_codes as string[])
    .slice()
    .sort();
  expect(codes).toEqual(["catalog:product:edit", "catalog:product:view"]);
  expect(state.roleUpdateBodies).toHaveLength(0);
  expect(state.rolePermissionBodies).toHaveLength(0);
  expect(state.reauthRequests).toBe(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Role saved.")).toBeVisible();
});

test("role save errors show in the normal error banner instead of a reauth dialog", async ({
  page,
}) => {
  const state = await setup(page);
  state.failRoleSaveWithReauth = true;
  await page.goto("/admin/roles");
  await page.getByRole("button", { name: "New role" }).click();
  await page.locator("#role-code").fill("AUDITOR");
  await page.locator("#role-name").fill("Auditor");
  await page.locator("#role-description").fill("Read only audit access");
  await page.getByRole("button", { name: "Save role" }).click();

  await expect.poll(() => state.roleCreateBodies.length).toBe(1);
  await expect(page.getByRole("alert")).toContainText(
    "ROLE SAVE REJECTED BY POLICY.",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.reauthRequests).toBe(0);
  await expect(page.getByText("RE-AUTHENTICATE")).toHaveCount(0);
});

test("user form roles and direct permissions render as wide grouped grids with select-all and submit payload", async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto("/admin/users/new");
  await expect(page.getByRole("heading", { name: "New user" })).toBeVisible();
  await expect(page.getByTestId("user-role-grid")).toBeVisible();
  const picker = page.getByTestId("permission-picker");
  await expect(picker).toBeVisible();
  await picker.getByTestId("permission-section-select").selectOption("ALL");

  const detailsPanel = page.locator(
    'section[aria-labelledby="user-details-title"]',
  );
  const rolesPanel = page.locator(
    'section[aria-labelledby="user-roles-title"]',
  );
  const grantsPanel = page.locator(
    'section[aria-labelledby="user-grants-title"]',
  );
  const [detailsBox, rolesBox, grantsBox] = await Promise.all([
    detailsPanel.boundingBox(),
    rolesPanel.boundingBox(),
    grantsPanel.boundingBox(),
  ]);
  expect(detailsBox).not.toBeNull();
  expect(rolesBox).not.toBeNull();
  expect(grantsBox).not.toBeNull();
  if (detailsBox && rolesBox && grantsBox) {
    expect(rolesBox.y).toBeGreaterThanOrEqual(detailsBox.y + detailsBox.height - 1);
    expect(grantsBox.y).toBeGreaterThanOrEqual(rolesBox.y + rolesBox.height - 1);
    expect(Math.abs(rolesBox.x - detailsBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(grantsBox.x - detailsBox.x)).toBeLessThanOrEqual(1);
    const viewportWidth = page.viewportSize()?.width ?? 1440;
    if (viewportWidth >= 1000) {
      expect(rolesBox.width).toBeGreaterThan(600);
      expect(grantsBox.width).toBeGreaterThan(600);
      expect(Math.abs(grantsBox.width - detailsBox.width)).toBeLessThanOrEqual(2);
    }
  }

  const viewportWidth = page.viewportSize()?.width ?? 1440;
  const expectedColumns =
    viewportWidth <= 620 ? 1 : viewportWidth <= 1100 ? 2 : 4;
  await expect.poll(() => roleColumnCount(page)).toBe(expectedColumns);
  await expect
    .poll(() => permissionColumnCount(page, "identity"))
    .toBe(expectedColumns);

  // Break-glass roles stay out of the assignment grid.
  await expect(
    page.getByRole("checkbox", { name: /BREAK_GLASS/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", { name: /SALES_CLERK/ }),
  ).toBeVisible();

  await page.getByRole("checkbox", { name: /SALES_CLERK/ }).check();
  await picker.getByTestId("permission-domain-toggle-catalog").click();
  await expect(
    picker.getByRole("checkbox", { name: "catalog:product:view", exact: true }),
  ).toBeChecked();
  await expect(
    picker.getByRole("checkbox", { name: "catalog:product:edit", exact: true }),
  ).toBeChecked();
  await expect(
    picker.getByRole("checkbox", { name: "identity:roles:view", exact: true }),
  ).not.toBeChecked();
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "2 selected",
  );

  await picker
    .getByRole("checkbox", { name: "purchasing:order:create", exact: true })
    .check();
  await picker
    .getByRole("checkbox", { name: "purchasing:order:approve", exact: true })
    .check();
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "4 selected",
  );

  await page.locator("#user-login").fill("new.auditor");
  await page.locator("#user-display-name").fill("New Auditor");
  await page.locator("#user-password").fill("correct-horse-battery");
  await page.locator("#user-grant-reason").fill("ACCESS APPROVED");
  await expect(page.locator("#user-sod-override-reason")).toBeVisible();

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "A segregation-of-duties override reason is required",
  );
  expect(state.userCreateBodies).toHaveLength(0);

  await page
    .locator("#user-sod-override-reason")
    .fill("APPROVED DUAL DUTY");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.userCreateBodies.length).toBe(1);
  expect(state.userCreateBodies[0]).toMatchObject({
    login: "new.auditor",
    display_name: "New Auditor",
    grant_reason: "ACCESS APPROVED",
    sod_override_reason: "APPROVED DUAL DUTY",
  });
  expect(state.userCreateBodies[0].role_codes).toEqual(["SALES_CLERK"]);
  const createdPermissions = (
    state.userCreateBodies[0].permission_codes as string[]
  )
    .slice()
    .sort();
  expect(createdPermissions).toEqual(
    [
      "catalog:product:edit",
      "catalog:product:view",
      "purchasing:order:approve",
      "purchasing:order:create",
    ].sort(),
  );

  await expect.poll(() => state.userRoleBodies.length).toBe(1);
  expect(state.userRoleBodies[0].id).toBe(CREATED_USER_ID);
  expect(state.userRoleBodies[0].body).toMatchObject({
    role_codes: ["SALES_CLERK"],
    sod_override_reason: "APPROVED DUAL DUTY",
  });
  await expect(page).toHaveURL(/\/admin\/users$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.reauthRequests).toBe(0);
});

test("user edit form keeps role/permission payloads, MFA reset panel and reauth on user admin actions", async ({
  page,
}) => {
  const state = await setup(page);
  state.users.push(
    userRecord({
      roles: [roleSummary(state.roles.find((role) => role.id === ROLE_SALES_ID)!)],
      permissions: ["catalog:product:view"],
      explicit_permissions: ["catalog:product:view"],
    }),
  );
  await page.goto(`/admin/users/${EDIT_USER_ID}`);
  await expect(page.getByRole("heading", { name: "Edit user" })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: /SALES_CLERK/ }),
  ).toBeChecked();
  const picker = page.getByTestId("permission-picker");
  await expect(
    picker.getByRole("checkbox", { name: "catalog:product:view", exact: true }),
  ).toBeChecked();
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "1 selected",
  );
  await expect(page.getByText("MFA credential")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset MFA" })).toBeEnabled();
  await page.getByRole("button", { name: "Reset MFA" }).click();
  await expect.poll(() => state.mfaResetIds.length).toBe(1);
  expect(state.mfaResetIds[0]).toBe(EDIT_USER_ID);

  await page.getByRole("checkbox", { name: /WAREHOUSE_OPERATOR/ }).check();
  await picker.getByTestId("permission-domain-toggle-catalog").click();
  await picker.getByTestId("permission-section-select").selectOption("finance");
  await picker
    .getByRole("checkbox", { name: "finance:ledger:view", exact: true })
    .check();
  await expect(picker.getByTestId("permission-picker-selected-count")).toHaveText(
    "3 selected",
  );
  await page.locator("#user-grant-reason").fill("GRANT REVIEW");
  await page.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => state.userPatchBodies.length).toBe(1);
  await expect.poll(() => state.userRoleBodies.length).toBe(1);
  await expect.poll(() => state.userPermissionBodies.length).toBe(1);
  expect(state.userPatchBodies[0].id).toBe(EDIT_USER_ID);
  expect(state.userRoleBodies[0].body?.role_codes).toEqual([
    "SALES_CLERK",
    "WAREHOUSE_OPERATOR",
  ]);
  expect(state.userPermissionBodies[0].body).toMatchObject({
    reason: "GRANT REVIEW",
  });
  const savedPermissions = (
    state.userPermissionBodies[0].body?.permission_codes as string[]
  )
    .slice()
    .sort();
  expect(savedPermissions).toEqual(
    [
      "catalog:product:edit",
      "catalog:product:view",
      "finance:ledger:view",
    ].sort(),
  );
  await expect(page).toHaveURL(/\/admin\/users$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.reauthRequests).toBe(0);
});

test("user edit still opens the reauth dialog when user administration requires reauthentication", async ({
  page,
}) => {
  const state = await setup(page);
  state.failUserRolesWithReauth = true;
  state.users.push(
    userRecord({
      roles: [roleSummary(state.roles.find((role) => role.id === ROLE_SALES_ID)!)],
    }),
  );
  await page.goto(`/admin/users/${EDIT_USER_ID}`);
  await expect(page.getByRole("heading", { name: "Edit user" })).toBeVisible();
  await page.getByRole("checkbox", { name: /WAREHOUSE_OPERATOR/ }).check();
  await page.getByRole("button", { name: "Save" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "RE-AUTHENTICATE" }),
  ).toBeVisible();
  expect(state.reauthRequests).toBe(0);
});
