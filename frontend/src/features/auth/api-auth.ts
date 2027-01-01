import { ApiError } from "@/lib/api/client";
import {
  getAuthSession,
  reauthenticateRequest,
  signInRequest,
  signOutRequest,
  updatePreferencesRequest,
  verifyMfaRequest,
  type AuthUserRecord,
  type SessionRecord,
} from "@/lib/api/identity";
import { t } from "@/lib/labels";
import type { DisplayPreferences } from "@/lib/theme";

import {
  AuthError,
  type AuthAdapter,
  type AuthSession,
  type AuthUser,
  type AuthenticatedSession,
  type SignInInput,
} from "./auth-adapter";

function toUser(record: AuthUserRecord): AuthUser {
  return {
    id: record.id,
    login: record.login,
    displayName: record.display_name,
    role: record.role,
    roles: record.roles,
    permissions: record.permissions,
    explicitPermissions: record.explicit_permissions,
    locationScope: record.location_scope,
    theme: record.theme,
    themeMode: record.theme_mode,
    density: record.density,
    inspectorEnabled: record.inspector_enabled,
    language: record.language ?? null,
    assistantContext: record.assistant_context ?? "",
    breakGlass: record.break_glass.map((grant) => ({
      assignmentId: grant.assignment_id,
      roleCode: grant.role_code,
      expiresAt: grant.expires_at,
      reason: grant.reason,
    })),
    reauthenticatedUntil: record.reauthenticated_until,
  };
}

function toSession(record: SessionRecord): AuthSession | null {
  if (record.status === "anonymous") {
    return null;
  }
  if (record.status === "expired") {
    return { status: "expired", user: null };
  }
  if (record.status === "mfa_required") {
    return {
      status: "mfa_required",
      challengeId: record.challenge_id,
      login: record.login,
      enrollmentRequired: record.enrollment_required,
      otpauthUri: record.otpauth_uri ?? null,
    };
  }
  return { status: "authenticated", user: toUser(record.user) };
}

function authError(error: unknown, fallback: string): AuthError {
  if (error instanceof AuthError) {
    return error;
  }
  if (error instanceof ApiError) {
    return new AuthError(error.code, error.message);
  }
  return new AuthError("request_failed", fallback);
}

const adapter: AuthAdapter = {
  async getSession() {
    try {
      return toSession(await getAuthSession());
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        return error.code === "session_expired"
          ? { status: "expired", user: null }
          : null;
      }
      throw error;
    }
  },

  async signIn(input: SignInInput): Promise<AuthSession> {
    try {
      const record = await signInRequest(input);
      const session = toSession(record);
      if (!session) {
        throw new AuthError("sign_in_failed", t("auth.sign-in-failed-try-again", "Sign-in failed. Try again."));
      }
      return session;
    } catch (error) {
      throw authError(error, t("auth.sign-in-failed-try-again", "Sign-in failed. Try again."));
    }
  },

  async verifyMfa(challengeId: string, code: string): Promise<AuthenticatedSession> {
    try {
      const record = await verifyMfaRequest(challengeId, code);
      return { status: "authenticated", user: toUser(record.user) };
    } catch (error) {
      throw authError(error, t("auth.mfa-verification-failed-try-again", "MFA verification failed. Try again."));
    }
  },

  async signOut() {
    try {
      await signOutRequest();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        return;
      }
      throw error;
    }
  },

  async expireSession() {
    await adapter.signOut();
  },

  async reauthenticate(input) {
    try {
      await reauthenticateRequest(input);
    } catch (error) {
      throw authError(error, t("auth.re-authentication-failed", "Re-authentication failed."));
    }
  },

  async updateDisplayPreferences({ theme, mode, density }: DisplayPreferences) {
    try {
      await updatePreferencesRequest({ theme, theme_mode: mode, density });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        return;
      }
      throw error;
    }
  },

  async setInspectorEnabled(enabled: boolean) {
    await updatePreferencesRequest({ inspector_enabled: enabled });
  },

  async updateLanguage(language: string) {
    await updatePreferencesRequest({ language });
  },

  async updateAssistantContext(context: string) {
    await updatePreferencesRequest({ assistant_context: context });
  },

  hasPermission(session: AuthSession | null, scope: string) {
    return (
      session?.status === "authenticated" &&
      session.user.permissions.includes(scope)
    );
  },

  hasAnyPermission(session: AuthSession | null, scopes: string[]) {
    return (
      session?.status === "authenticated" &&
      scopes.some((scope) => session.user.permissions.includes(scope))
    );
  },
};

export const apiAuth = adapter;
