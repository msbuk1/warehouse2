import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router";

import { AppShell } from "@/components/layout/app-shell";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context }) => {
    const session = await context.auth.getSession();
    if (!session) {
      throw redirect({ to: "/login" });
    }
    if (session.status === "mfa_required") {
      throw redirect({ to: "/mfa" });
    }
    if (session.status === "expired") {
      throw redirect({ to: "/session-expired" });
    }
    return { session };
  },
  component: AppLayout,
});

function AppLayout() {
  const { auth, session } = Route.useRouteContext();
  const router = useRouter();

  const onSignOut = async () => {
    await auth.signOut();
    await router.navigate({ to: "/login" });
  };

  const onExpireSession = async () => {
    await auth.expireSession();
    await router.navigate({ to: "/session-expired" });
  };

  return (
    <AppShell
      user={session.user}
      onSignOut={() => void onSignOut()}
      onExpireSession={() => void onExpireSession()}
    >
      <Outlet />
    </AppShell>
  );
}
