import { HydrationBoundary } from "@tanstack/react-query";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { SessionChatFallback } from "@/components/chat/thread-chat";
import { SessionView } from "@/components/session/session-view";
import { PageHeader } from "@/components/shell/app-shell";
import { requireServerUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { getThreadMessages } from "@/lib/project-chat/messages.server";
import { dehydratedState, prefetch } from "@/lib/queries.server";
import { PANE_WIDTH_COOKIE, paneCookieName, parsePaneState, parsePaneWidth } from "@/lib/workspace-pane";

async function SessionData({ id, children }: { id: string; children: React.ReactNode }) {
  await prefetch.session(id);
  return <HydrationBoundary state={dehydratedState()}>{children}</HydrationBoundary>;
}

export default async function SessionPage({ params }: PageProps<"/sessions/[id]">) {
  const [user, { id }, cookieStore] = await Promise.all([requireServerUser(), params, cookies()]);

  const thread = await prisma.thread.findFirst({
    where: { projectId: id, path: "", project: { userId: user.id } },
    select: { id: true },
  });
  if (!thread) {
    notFound();
  }

  return (
    <Suspense
      fallback={
        <>
          <PageHeader />
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto">
            <SessionChatFallback projectId={id} />
          </div>
        </>
      }
    >
      <SessionData id={id}>
        <SessionView
          key={id}
          sessionId={id}
          initialMessages={getThreadMessages(thread.id)}
          // The right pane as it was left in this session, like the left sidebar's cookie.
          pane={parsePaneState(cookieStore.get(paneCookieName(id))?.value)}
          paneWidth={parsePaneWidth(cookieStore.get(PANE_WIDTH_COOKIE)?.value)}
        />
      </SessionData>
    </Suspense>
  );
}
