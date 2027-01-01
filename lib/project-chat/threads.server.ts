import 'server-only';
import { z } from 'zod';

import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { subagentName } from '@/ai/subagents';
import type { AgentRole } from '@/ai/tools';
import type { ThreadKind, ThreadStatus } from '@/generated/prisma/enums';
import { SIDE_CHAT_TITLE } from './protocol';

/**
 * A session's conversations are threads: the main chat (path ""), its subagents ("1", "1.2") and
 * side chats. Every message and run belongs to one.
 */

export const threadSelect = {
  id: true,
  projectId: true,
  kind: true,
  parentId: true,
  path: true,
  depth: true,
  title: true,
  effort: true,
  status: true,
  report: true,
  reportDeliveredAt: true,
  reportId: true,
  branchLabel: true,
} satisfies Prisma.ThreadSelect;

export type ThreadRef = Prisma.ThreadGetPayload<{
  select: typeof threadSelect;
}>;

export const isSubagent = (thread: Pick<ThreadRef, 'kind'>) =>
  thread.kind === 'EXPLORE' || thread.kind === 'WORKER';

/** "Subagent 1.2" for a subagent, "Side chat" for a side chat, "Main" for the session's chat. */
export function threadName(thread: Pick<ThreadRef, 'kind' | 'path'>) {
  if (isSubagent(thread)) {
    return subagentName(thread.path);
  }
  return thread.kind === 'SIDE' ? SIDE_CHAT_TITLE : 'Main';
}

export const SUBAGENT_KINDS = [
  'EXPLORE',
  'WORKER',
] as const satisfies ThreadKind[];
export const FINISHED_STATUSES = [
  'DONE',
  'STOPPED',
  'FAILED',
] as const satisfies ThreadStatus[];

const AGENT_ROLES: Record<ThreadKind, AgentRole> = {
  MAIN: 'main',
  SIDE: 'side',
  WORKER: 'worker',
  EXPLORE: 'explore',
};

export function agentRole(thread: Pick<ThreadRef, 'kind'>) {
  return AGENT_ROLES[thread.kind];
}

/** How a finished subagent's report reads to its parent. */
export function reportStatus(
  status: ThreadStatus,
): 'done' | 'stopped' | 'failed' {
  if (status === 'STOPPED') {
    return 'stopped';
  }
  return status === 'FAILED' ? 'failed' : 'done';
}

export const threadQuery = z.object({
  thread: z.string().min(1).max(100).optional(),
});

export async function requireThread(
  userId: string,
  projectId: string,
  threadId?: string,
): Promise<ThreadRef> {
  const thread = await prisma.thread.findFirst({
    where: {
      projectId,
      project: { userId },
      ...(threadId ? { id: threadId } : { path: '' }),
    },
    select: threadSelect,
  });
  if (!thread) {
    throw new HttpError(404, 'Thread not found');
  }
  return thread;
}

/** Every thread below `threadId`, deepest last. */
export async function descendantIds(
  threadId: string,
  db: Prisma.TransactionClient,
) {
  const found: string[] = [];
  let frontier = [threadId];
  while (frontier.length) {
    const children = await db.thread.findMany({
      where: { parentId: { in: frontier }, kind: { in: [...SUBAGENT_KINDS] } },
      select: { id: true },
    });
    frontier = children.map(child => child.id);
    found.push(...frontier);
  }
  return found;
}

export const ACTIVE_STATUSES: ThreadStatus[] = ['RUNNING', 'QUEUED'];
