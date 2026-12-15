import { HydrationBoundary } from "@tanstack/react-query";
import { cookies } from "next/headers";

import { AppShell, type SignedInUser } from "@/components/shell/app-shell";
import { dehydratedState, prefetch } from "@/lib/queries.server";

export async function Workspace({
  user,
  children,
}: {
  user: SignedInUser;
  children: React.ReactNode;
}) {
  const [cookieStore] = await Promise.all([cookies(), prefetch.sessions(user.id)]);
  const { name, email, emailVerified, image } = user;

  return (
    <HydrationBoundary state={dehydratedState()}>
      <AppShell
        sidebarOpen={cookieStore.get("sidebar_state")?.value !== "false"}
        user={{ id: user.id, name, email, emailVerified, image }}
      >
        {children}
      </AppShell>
    </HydrationBoundary>
  );
}
