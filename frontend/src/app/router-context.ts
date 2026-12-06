import type { AuthAdapter } from "@/features/auth/auth-adapter";

export interface RouterContext {
  auth: AuthAdapter;
}
