import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthFrame } from "@/features/auth/auth-frame";
import { SignInForm } from "@/features/auth/sign-in-form";

export const Route = createFileRoute("/login")({
  beforeLoad: ({ context }) => {
    const session = context.session;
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
      eyebrow="Identity"
      title="Sign in"
      subtitle="Warehouse 2 · Single company · GBP"
      note="Deny by default. The server creates an HttpOnly session and requires MFA for admin and finance."
    >
      <SignInForm />
    </AuthFrame>
  );
}
