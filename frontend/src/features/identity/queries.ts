import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  getAuthSession,
  getUser,
  listApprovals,
  listApprovalThresholds,
  listAudit,
  listBreakGlass,
  listPermissions,
  listRoles,
  listUsers,
  type AuditListParams,
  type UserListParams,
} from "@/lib/api/identity";

export const identityKeys = {
  session: ["identity", "session"] as const,
  users: (params: UserListParams) => ["identity", "users", params] as const,
  user: (id: string) => ["identity", "user", id] as const,
  roles: ["identity", "roles"] as const,
  permissions: ["identity", "permissions"] as const,
  thresholds: ["identity", "thresholds"] as const,
  approvals: (status: string, inbox: boolean) =>
    ["identity", "approvals", status, inbox] as const,
  audit: (params: AuditListParams) => ["identity", "audit", params] as const,
  breakGlass: ["identity", "break-glass"] as const,
};

export function usersQueryOptions(params: UserListParams) {
  return {
    queryKey: identityKeys.users(params),
    queryFn: ({ signal }: { signal: AbortSignal }) => listUsers(params, signal),
  };
}

export function userQueryOptions(userId: string) {
  return {
    queryKey: identityKeys.user(userId),
    queryFn: ({ signal }: { signal: AbortSignal }) => getUser(userId, signal),
  };
}

export function rolesQueryOptions() {
  return {
    queryKey: identityKeys.roles,
    queryFn: ({ signal }: { signal: AbortSignal }) => listRoles(signal),
  };
}

export function permissionsQueryOptions() {
  return {
    queryKey: identityKeys.permissions,
    queryFn: ({ signal }: { signal: AbortSignal }) => listPermissions(signal),
  };
}

export function thresholdsQueryOptions() {
  return {
    queryKey: identityKeys.thresholds,
    queryFn: ({ signal }: { signal: AbortSignal }) => listApprovalThresholds(signal),
  };
}

export function approvalsQueryOptions(status: string, inbox: boolean) {
  return {
    queryKey: identityKeys.approvals(status, inbox),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      listApprovals({ status, inbox }, signal),
  };
}

export function auditQueryOptions(params: AuditListParams) {
  return {
    queryKey: identityKeys.audit(params),
    queryFn: ({ signal }: { signal: AbortSignal }) => listAudit(params, signal),
  };
}

export function breakGlassQueryOptions() {
  return {
    queryKey: identityKeys.breakGlass,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      listBreakGlass({ includeExpired: true }, signal),
  };
}

export function useSessionQuery() {
  return useQuery({
    queryKey: identityKeys.session,
    queryFn: ({ signal }) => getAuthSession(signal),
    retry: false,
  });
}

export function useInvalidateIdentity() {
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: ["identity"] });
}

export { useMutation, useQuery, useQueryClient };
