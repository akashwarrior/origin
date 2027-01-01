import { HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';

import { SessionView } from '@/components/session/session-view';
import { requireServerUser } from '@/lib/auth';
import prisma from '@/lib/prisma';
import { getChatSnapshot } from '@/lib/project-chat/messages.server';
import { prefetch } from '@/lib/queries.server';
import {
  PANE_WIDTH_COOKIE,
  paneCookieName,
  parsePaneState,
  parsePaneWidth,
} from '@/lib/workspace-pane';

export const metadata: Metadata = { title: 'Session' };

export default async function SessionPage({
  params,
}: PageProps<'/sessions/[id]'>) {
  const [user, { id }, cookieStore] = await Promise.all([
    requireServerUser(),
    params,
    cookies(),
  ]);

  const thread = await prisma.thread.findFirst({
    where: { projectId: id, path: '', project: { userId: user.id } },
    select: {
      id: true,
      kind: true,
      path: true,
      title: true,
      branchLabel: true,
    },
  });

  if (!thread) {
    notFound();
  }

  return (
    <HydrationBoundary state={prefetch.agentSession(user.id, id)}>
      <SessionView
        key={id}
        sessionId={id}
        initialSnapshot={getChatSnapshot(thread)}
        pane={parsePaneState(cookieStore.get(paneCookieName(id))?.value)}
        paneWidth={parsePaneWidth(cookieStore.get(PANE_WIDTH_COOKIE)?.value)}
      />
    </HydrationBoundary>
  );
}
