import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router";

import { AppShell } from "@/components/layout/app-shell";
import { isAuthenticated } from "@/features/auth";

export const Route = createFileRoute("/_app")({
  beforeLoad: ({ context }) => {
    // The root route denies every non-public path already. This narrows the
    // context for the shell and keeps the layout safe if that guard changes.
    if (!isAuthenticated(context.session)) {
      throw redirect({ to: "/login" });
    }
    return { session: context.session };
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

  return (
    <AppShell user={session.user} onSignOut={() => void onSignOut()}>
      <Outlet />
    </AppShell>
  );
}
