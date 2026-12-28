import { HydrationBoundary } from "@tanstack/react-query";
import { cookies } from "next/headers";
import { Suspense } from "react";

import { AppShell, type SignedInUser } from "@/components/shell/app-shell";
import { SessionList, SessionListSkeleton } from "@/components/shell/app-sidebar";
import { dehydratedState, prefetch } from "@/lib/queries.server";

async function RecentSessions({ userId }: { userId: string }) {
  await prefetch.sessions(userId);
  return (
    <HydrationBoundary state={dehydratedState()}>
      <SessionList />
    </HydrationBoundary>
  );
}

export async function Workspace({ user, children }: { user: SignedInUser; children: React.ReactNode }) {
  const cookieStore = await cookies();
  const { name, email, image } = user;

  return (
    <AppShell
      sidebarOpen={cookieStore.get("sidebar_state")?.value !== "false"}
      user={{ id: user.id, name, email, image }}
      sessions={
        <Suspense fallback={<SessionListSkeleton />}>
          <RecentSessions userId={user.id} />
        </Suspense>
      }
    >
      {children}
    </AppShell>
  );
}
