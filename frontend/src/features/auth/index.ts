import { apiAuth } from "./api-auth";
import type { AuthAdapter } from "./auth-adapter";

/**
 * The single seam for authentication. Everything else depends on AuthAdapter.
 */
export const auth: AuthAdapter = apiAuth;

export type {
  AuthAdapter,
  AuthSession,
  AuthUser,
  AuthenticatedSession,
  BreakGlassAccess,
  ReauthenticateInput,
} from "./auth-adapter";
export { AuthError, isAuthenticated } from "./auth-adapter";
