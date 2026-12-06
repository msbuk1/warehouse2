import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthFrame } from "@/features/auth/auth-frame";
import { SignInForm } from "@/features/auth/sign-in-form";

export const Route = createFileRoute("/login")({
  beforeLoad: async ({ context }) => {
    const session = await context.auth.getSession();
    if (session?.status === "authenticated") {
      throw redirect({ to: "/" });
    }
    if (session?.status === "mfa_required") {
      throw redirect({ to: "/mfa" });
    }
  },
  component: LoginPage,
});

function LoginPage() {
  return (
    <AuthFrame
      eyebrow="IDENTITY"
      title="SIGN IN"
      subtitle="WAREHOUSE 2 · SINGLE COMPANY · GBP"
      note="DENY BY DEFAULT. THE SERVER CREATES A HTTPONLY SESSION AND REQUIRES MFA FOR ADMIN AND FINANCE."
    >
      <SignInForm />
    </AuthFrame>
  );
}
