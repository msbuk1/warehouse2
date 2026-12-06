import { stubAuth } from "./stub-auth";
import type { AuthAdapter } from "./auth-adapter";

/**
 * The single seam feature 03 replaces. Everything else depends on AuthAdapter.
 */
export const auth: AuthAdapter = stubAuth;

export type {
  AuthAdapter,
  AuthSession,
  AuthUser,
  AuthenticatedSession,
  AuthError as AuthErrorType,
} from "./auth-adapter";
export { AuthError, isAuthenticated } from "./auth-adapter";
