import type { Density, DisplayPreferences, Theme, ThemeMode } from "@/lib/theme";

export type AuthPermission = string;

export interface BreakGlassAccess {
  assignmentId: string;
  roleCode: string;
  expiresAt: string;
  reason: string | null;
}

export interface AuthUser {
  id: string;
  login: string;
  displayName: string;
  role: string;
  roles: string[];
  permissions: AuthPermission[];
  explicitPermissions: AuthPermission[];
  locationScope: string[] | null;
  theme: Theme | null;
  themeMode: ThemeMode | null;
  density: Density | null;
  /** The record inspector switch; the server sends false without the Reporting role. */
  inspectorEnabled?: boolean;
  /** Null means English. */
  language?: string | null;
  /** AST-09: the user's assistant preference text; blank by default. */
  assistantContext?: string;
  breakGlass: BreakGlassAccess[];
  reauthenticatedUntil: string | null;
}

export interface AuthenticatedSession {
  status: "authenticated";
  user: AuthUser;
}

export interface MfaRequiredSession {
  status: "mfa_required";
  challengeId: string;
  login: string;
  enrollmentRequired: boolean;
  otpauthUri: string | null;
}

export interface ExpiredSession {
  status: "expired";
  user: AuthUser | null;
}

export type AuthSession =
  | AuthenticatedSession
  | MfaRequiredSession
  | ExpiredSession;

export interface SignInInput {
  login: string;
  password: string;
}

export interface ReauthenticateInput {
  password: string;
  code?: string;
}

export class AuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

/**
 * The seam between the SPA and the identity API. Routes, guards and screens
 * depend only on this interface; the implementation is the real API adapter.
 */
export interface AuthAdapter {
  getSession(): Promise<AuthSession | null>;
  signIn(input: SignInInput): Promise<AuthSession>;
  verifyMfa(challengeId: string, code: string): Promise<AuthenticatedSession>;
  signOut(): Promise<void>;
  expireSession(): Promise<void>;
  reauthenticate(input: ReauthenticateInput): Promise<void>;
  updateDisplayPreferences(preferences: DisplayPreferences): Promise<void>;
  setInspectorEnabled(enabled: boolean): Promise<void>;
  updateLanguage(language: string): Promise<void>;
  updateAssistantContext(context: string): Promise<void>;
  hasPermission(session: AuthSession | null, scope: string): boolean;
  hasAnyPermission(session: AuthSession | null, scopes: string[]): boolean;
}

export function isAuthenticated(
  session: AuthSession | null,
): session is AuthenticatedSession {
  return session?.status === "authenticated";
}
