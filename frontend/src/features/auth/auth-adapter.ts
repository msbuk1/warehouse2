import type { Theme, ThemeMode } from "@/lib/theme";

export type AuthPermission = string;

export interface AuthUser {
  id: string;
  login: string;
  displayName: string;
  role: string;
  permissions: AuthPermission[];
  theme: Theme | null;
  themeMode: ThemeMode | null;
}

export interface AuthenticatedSession {
  status: "authenticated";
  user: AuthUser;
}

export interface MfaRequiredSession {
  status: "mfa_required";
  challengeId: string;
  login: string;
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

export class AuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

/**
 * Feature 03 replaces the local stub with the identity endpoints. Routes,
 * guards and screens depend only on this interface.
 */
export interface AuthAdapter {
  getSession(): Promise<AuthSession | null>;
  signIn(input: SignInInput): Promise<AuthSession>;
  verifyMfa(challengeId: string, code: string): Promise<AuthenticatedSession>;
  signOut(): Promise<void>;
  expireSession(): Promise<void>;
  updateThemePreference(theme: Theme, themeMode: ThemeMode): Promise<void>;
  hasPermission(session: AuthSession | null, scope: string): boolean;
  hasAnyPermission(session: AuthSession | null, scopes: string[]): boolean;
}

export function isAuthenticated(
  session: AuthSession | null,
): session is AuthenticatedSession {
  return session?.status === "authenticated";
}
