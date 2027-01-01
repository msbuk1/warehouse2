import { apiMutation, apiRequest } from "./client";
import type { components } from "./schema";

/**
 * Post-build amendment (feature 48, AST-09): `assistant_context` is the
 * user's editable assistant preference text on both schemas; the generated
 * schema is stale for this field, so it is modelled here.
 */
type AuthUserRecord = components["schemas"]["AuthUserOut"] & {
  assistant_context?: string | null;
};
type DisplayPreferenceInput = components["schemas"]["DisplayPreferenceRequest"] & {
  assistant_context?: string | null;
};
type SessionRecord =
  | components["schemas"]["AuthenticatedSessionOut"]
  | components["schemas"]["MfaRequiredSessionOut"]
  | components["schemas"]["AnonymousSessionOut"]
  | components["schemas"]["ExpiredSessionOut"];
/**
 * Post-build amendment (feature 03): `email` is nullable, unique
 * case-insensitive and format-validated server-side; it is used for
 * alerts/notifications only — login remains the identifier. The generated
 * schema is stale for this field, so it is modelled here.
 */
export type UserRecord = components["schemas"]["UserOut"] & {
  email: string | null;
};
export type UserCreateInput = components["schemas"]["UserCreateRequest"] & {
  email?: string | null;
};
export type UserUpdateInput = components["schemas"]["UserUpdateRequest"] & {
  email?: string | null;
  /** Backend clears the email only when this flag is set (mirrors location scope). */
  clear_email?: boolean;
};
type RoleRecord = components["schemas"]["RoleOut"];
type PermissionRecord = components["schemas"]["PermissionOut"];
type ApprovalRecord = components["schemas"]["ApprovalOut"];
type ApprovalThresholdRecord = components["schemas"]["ApprovalThresholdOut"];
type BreakGlassRecord = components["schemas"]["BreakGlassOut"];
type AuditEventRecord = components["schemas"]["AuditEventOut"];
type ReauthenticatedRecord = components["schemas"]["ReauthenticatedOut"];

export type {
  ApprovalRecord,
  ApprovalThresholdRecord,
  AuditEventRecord,
  AuthUserRecord,
  BreakGlassRecord,
  PermissionRecord,
  ReauthenticatedRecord,
  RoleRecord,
  SessionRecord,
};

export interface PageResponse<T> {
  data: T[];
  pagination: { page: number; page_size: number; total: number; pages: number };
}

type UserPage = PageResponse<UserRecord>;
type ApprovalPage = components["schemas"]["Page_ApprovalOut_"];
type AuditPage = components["schemas"]["Page_AuditEventOut_"];

const BASE = "/api/v1";

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function getAuthSession(signal?: AbortSignal): Promise<SessionRecord> {
  return apiRequest<SessionRecord>(`${BASE}/auth/session`, { signal });
}

export function signInRequest(
  input: { login: string; password: string },
  signal?: AbortSignal,
): Promise<SessionRecord> {
  return apiRequest<SessionRecord>(`${BASE}/auth/sign-in`, {
    method: "POST",
    body: input,
    signal,
  });
}

export function verifyMfaRequest(
  challengeId: string,
  code: string,
): Promise<components["schemas"]["AuthenticatedSessionOut"]> {
  return apiRequest<components["schemas"]["AuthenticatedSessionOut"]>(
    `${BASE}/auth/mfa/verify`,
    {
      method: "POST",
      body: { challenge_id: challengeId, code },
    },
  );
}

export function signOutRequest(): Promise<void> {
  return apiRequest<void>(`${BASE}/auth/sign-out`, { method: "POST" });
}

export function reauthenticateRequest(input: {
  password: string;
  code?: string;
}): Promise<ReauthenticatedRecord> {
  return apiRequest<ReauthenticatedRecord>(`${BASE}/auth/reauthenticate`, {
    method: "POST",
    body: input,
  });
}

export function updatePreferencesRequest(
  preferences: DisplayPreferenceInput,
): Promise<components["schemas"]["AuthenticatedSessionOut"]> {
  return apiRequest<components["schemas"]["AuthenticatedSessionOut"]>(
    `${BASE}/auth/preferences`,
    {
      method: "PATCH",
      body: preferences,
    },
  );
}

export function enrolMfaRequest(): Promise<components["schemas"]["MfaEnrolmentOut"]> {
  return apiRequest<components["schemas"]["MfaEnrolmentOut"]>(`${BASE}/auth/mfa/enrol`, {
    method: "POST",
  });
}

export interface UserListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
}

export function listUsers(
  params: UserListParams = {},
  signal?: AbortSignal,
): Promise<UserPage> {
  return apiRequest<UserPage>(
    `${BASE}/admin/users${query({
      page: params.page,
      page_size: params.pageSize,
      search: params.search,
      is_active: params.isActive,
    })}`,
    { signal },
  );
}

export function getUser(userId: string, signal?: AbortSignal): Promise<UserRecord> {
  return apiRequest<UserRecord>(`${BASE}/admin/users/${userId}`, { signal });
}

export function createUser(body: UserCreateInput): Promise<UserRecord> {
  return apiMutation<UserRecord>(`${BASE}/admin/users`, { body });
}

export function updateUser(
  userId: string,
  body: UserUpdateInput,
): Promise<UserRecord> {
  return apiMutation<UserRecord>(`${BASE}/admin/users/${userId}`, {
    method: "PATCH",
    body,
  });
}

export function setUserRoles(
  userId: string,
  roleCodes: string[],
  reason?: string,
  sodOverrideReason?: string,
): Promise<UserRecord> {
  return apiMutation<UserRecord>(`${BASE}/admin/users/${userId}/roles`, {
    method: "PUT",
    body: {
      role_codes: roleCodes,
      reason,
      sod_override_reason: sodOverrideReason,
    },
  });
}

export function setUserPermissions(
  userId: string,
  permissionCodes: string[],
  reason: string,
  sodOverrideReason?: string,
): Promise<UserRecord> {
  return apiMutation<UserRecord>(`${BASE}/admin/users/${userId}/permissions`, {
    method: "PUT",
    body: {
      permission_codes: permissionCodes,
      reason,
      sod_override_reason: sodOverrideReason,
    },
  });
}

export function resetUserMfa(userId: string): Promise<void> {
  return apiMutation<void>(`${BASE}/admin/users/${userId}/mfa/reset`);
}

export function listRoles(signal?: AbortSignal): Promise<RoleRecord[]> {
  return apiRequest<RoleRecord[]>(`${BASE}/admin/roles`, { signal });
}

export function createRole(
  body: components["schemas"]["RoleCreateRequest"],
): Promise<RoleRecord> {
  return apiMutation<RoleRecord>(`${BASE}/admin/roles`, { body });
}

export function updateRole(
  roleId: string,
  body: components["schemas"]["RoleUpdateRequest"],
): Promise<RoleRecord> {
  return apiMutation<RoleRecord>(`${BASE}/admin/roles/${roleId}`, {
    method: "PATCH",
    body,
  });
}

export function setRolePermissions(
  roleId: string,
  permissionCodes: string[],
  sodOverrideReason?: string,
): Promise<RoleRecord> {
  return apiMutation<RoleRecord>(`${BASE}/admin/roles/${roleId}/permissions`, {
    method: "PUT",
    body: {
      permission_codes: permissionCodes,
      sod_override_reason: sodOverrideReason,
    },
  });
}

export function listPermissions(signal?: AbortSignal): Promise<PermissionRecord[]> {
  return apiRequest<PermissionRecord[]>(`${BASE}/admin/permissions`, { signal });
}

export function listApprovalThresholds(
  signal?: AbortSignal,
): Promise<ApprovalThresholdRecord[]> {
  return apiRequest<ApprovalThresholdRecord[]>(`${BASE}/admin/approval-thresholds`, {
    signal,
  });
}

export function setApprovalThreshold(
  documentType: string,
  body: components["schemas"]["ApprovalThresholdUpdateRequest"],
): Promise<ApprovalThresholdRecord> {
  return apiMutation<ApprovalThresholdRecord>(
    `${BASE}/admin/approval-thresholds/${documentType}`,
    { method: "PUT", body },
  );
}

export function listApprovals(
  params: { status?: string; inbox?: boolean; page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<ApprovalPage> {
  return apiRequest<ApprovalPage>(
    `${BASE}/admin/approvals${query({
      status: params.status,
      inbox: params.inbox,
      page: params.page,
      page_size: params.pageSize,
    })}`,
    { signal },
  );
}

export function decideApproval(
  approvalId: string,
  decision: "APPROVED" | "REJECTED",
  reason: string,
): Promise<ApprovalRecord> {
  return apiMutation<ApprovalRecord>(`${BASE}/admin/approvals/${approvalId}/decide`, {
    body: { decision, reason },
  });
}

export function listBreakGlass(
  params: { includeExpired?: boolean; userId?: string } = {},
  signal?: AbortSignal,
): Promise<BreakGlassRecord[]> {
  return apiRequest<BreakGlassRecord[]>(
    `${BASE}/admin/break-glass${query({
      include_expired: params.includeExpired,
      user_id: params.userId,
    })}`,
    { signal },
  );
}

export function grantBreakGlass(
  body: components["schemas"]["BreakGlassRequest"],
): Promise<BreakGlassRecord> {
  return apiMutation<BreakGlassRecord>(`${BASE}/admin/break-glass`, { body });
}

export function revokeBreakGlass(assignmentId: string): Promise<void> {
  return apiMutation<void>(`${BASE}/admin/break-glass/${assignmentId}`, {
    method: "DELETE",
  });
}

export interface AuditListParams {
  page?: number;
  pageSize?: number;
  actor?: string;
  action?: string;
  privileged?: boolean;
}

export function listAudit(
  params: AuditListParams = {},
  signal?: AbortSignal,
): Promise<AuditPage> {
  return apiRequest<AuditPage>(
    `${BASE}/audit${query({
      page: params.page,
      page_size: params.pageSize,
      actor: params.actor,
      action: params.action,
      privileged: params.privileged,
    })}`,
    { signal },
  );
}

export type IdentityUser = UserRecord;
export type IdentityPage<T> = PageResponse<T>;
