import type { Theme, ThemeMode } from "@/lib/theme";

import {
  AuthError,
  type AuthAdapter,
  type AuthSession,
  type AuthUser,
  type AuthenticatedSession,
  type SignInInput,
} from "./auth-adapter";

const STORAGE_KEY = "warehouse2.auth.stub";
const PREFS_KEY = "warehouse2.auth.theme-prefs";
const MFA_CODE = "123456";

interface StoredState {
  session: AuthSession | null;
}

interface ThemePreference {
  login: string;
  theme: Theme;
  themeMode: ThemeMode;
}

const ALL_PERMISSIONS = [
  "dashboard:view",
  "inventory:view",
  "purchasing:order:create",
  "purchasing:order:approve",
  "sales:order:create",
  "accounting:journal:post",
  "reports:view",
  "system:admin",
];

function makeUser(
  login: string,
  permissions: string[],
  options: {
    displayName?: string;
    role?: string;
    theme?: Theme | null;
    themeMode?: ThemeMode | null;
  } = {},
): AuthUser {
  return {
    id: `usr_${login.toLowerCase()}`,
    login,
    displayName: options.displayName ?? login,
    role: options.role ?? "ADMIN",
    permissions,
    theme: options.theme ?? "as400",
    themeMode: options.themeMode ?? "dark",
  };
}

const ADMIN_USER = makeUser("MSBUK1", ALL_PERMISSIONS, {
  displayName: "MSBUK1",
  role: "ADMIN",
});

const LIMITED_USER = makeUser("NOACCESS", ["reports:view"], {
  displayName: "NOACCESS",
  role: "VIEWER",
  theme: "nord",
  themeMode: "light",
});

function canUseStorage(): boolean {
  try {
    return typeof window !== "undefined" && Boolean(window.localStorage);
  } catch {
    return false;
  }
}

function seedState(): StoredState {
  // The stub opens signed in so the shell is reviewable without a backend.
  return { session: { status: "authenticated", user: ADMIN_USER } };
}

function readState(): StoredState {
  if (!canUseStorage()) {
    return seedState();
  }
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    const seeded = seedState();
    writeState(seeded);
    return seeded;
  }
  try {
    const parsed = JSON.parse(raw) as StoredState;
    return { session: parsed.session ?? null };
  } catch {
    return seedState();
  }
}

function writeState(state: StoredState) {
  if (!canUseStorage()) {
    return;
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function readPreferences(): ThemePreference | null {
  if (!canUseStorage()) {
    return null;
  }
  const raw = window.localStorage.getItem(PREFS_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as ThemePreference;
    return parsed.login ? parsed : null;
  } catch {
    return null;
  }
}

function writePreferences(preference: ThemePreference) {
  if (!canUseStorage()) {
    return;
  }
  window.localStorage.setItem(PREFS_KEY, JSON.stringify(preference));
}

function userForLogin(login: string): AuthUser {
  let base: AuthUser;
  if (login.toUpperCase() === LIMITED_USER.login) {
    base = LIMITED_USER;
  } else if (login.toUpperCase() === ADMIN_USER.login) {
    base = ADMIN_USER;
  } else {
    base = makeUser(login, ALL_PERMISSIONS, {
      displayName: login.toUpperCase(),
      role: "ADMIN",
    });
  }

  const preference = readPreferences();
  if (preference?.login === base.login) {
    return {
      ...base,
      theme: preference.theme,
      themeMode: preference.themeMode,
    };
  }
  return base;
}

const authAdapter: AuthAdapter = {
  async getSession() {
    return readState().session;
  },

  async signIn(input: SignInInput): Promise<AuthSession> {
    const login = input.login.trim();
    if (!login || !input.password) {
      throw new AuthError(
        "credentials_required",
        "LOGIN AND PASSWORD ARE REQUIRED.",
      );
    }

    const normalized = login.toUpperCase();
    if (normalized === "MSBUK1" || normalized === "ADMIN") {
      const session: AuthSession = {
        status: "mfa_required",
        challengeId: `challenge_${Date.now()}`,
        login: normalized,
      };
      writeState({ session });
      return session;
    }

    const session: AuthenticatedSession = {
      status: "authenticated",
      user: userForLogin(normalized),
    };
    writeState({ session });
    return session;
  },

  async verifyMfa(challengeId: string, code: string): Promise<AuthenticatedSession> {
    const session = readState().session;
    if (
      !session ||
      session.status !== "mfa_required" ||
      session.challengeId !== challengeId
    ) {
      throw new AuthError("challenge_expired", "MFA CHALLENGE EXPIRED.");
    }
    if (code.trim() !== MFA_CODE) {
      throw new AuthError(
        "mfa_code_rejected",
        "MFA CODE REJECTED. THE STUB ACCEPTS 123456.",
      );
    }
    const authenticated: AuthenticatedSession = {
      status: "authenticated",
      user: userForLogin(session.login),
    };
    writeState({ session: authenticated });
    return authenticated;
  },

  async signOut() {
    writeState({ session: null });
  },

  async expireSession() {
    const current = readState().session;
    const user = current?.status === "authenticated" ? current.user : null;
    writeState({ session: { status: "expired", user } });
  },

  async updateThemePreference(theme: Theme, themeMode: ThemeMode) {
    const current = readState().session;
    if (current?.status !== "authenticated") {
      return;
    }
    const user: AuthUser = { ...current.user, theme, themeMode };
    writeState({ session: { status: "authenticated", user } });
    writePreferences({ login: user.login, theme, themeMode });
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

export const stubAuth = authAdapter;
export const STUB_MFA_CODE = MFA_CODE;
export const STUB_ADMIN_LOGIN = ADMIN_USER.login;
export const STUB_LIMITED_LOGIN = LIMITED_USER.login;
