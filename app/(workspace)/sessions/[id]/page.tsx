import { HydrationBoundary } from "@tanstack/react-query";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";

import { SessionView } from "@/components/session/session-view";
import { requireServerUser } from "@/lib/auth";
import { getThreadMessages } from "@/lib/project-chat/messages.server";
import { mainThread } from "@/lib/project-chat/threads.server";
import { getOwnedProject } from "@/lib/projects/access.server";
import { dehydratedState, prefetch } from "@/lib/queries.server";
import {
  PANE_WIDTH_COOKIE,
  paneCookieName,
  parsePaneState,
  parsePaneWidth,
} from "@/lib/workspace-pane";

export default async function SessionPage({
  params,
}: PageProps<"/sessions/[id]">) {
  const [user, { id }, cookieStore] = await Promise.all([
    requireServerUser(),
    params,
    cookies(),
  ]);

  const project = await getOwnedProject(id, user.id);
  if (!project) {
    notFound();
  }
  await prefetch.session(project.id);

  return (
    <HydrationBoundary state={dehydratedState()}>
      <SessionView
        key={project.id}
        sessionId={project.id}
        initialMessages={mainThread(project.id).then((thread) =>
          getThreadMessages(thread.id),
        )}
        // The right pane as it was left in this session, like the left sidebar's cookie.
        pane={parsePaneState(
          cookieStore.get(paneCookieName(project.id))?.value,
        )}
        paneWidth={parsePaneWidth(cookieStore.get(PANE_WIDTH_COOKIE)?.value)}
      />
    </HydrationBoundary>
  );
}
