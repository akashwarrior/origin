import 'server-only';

import { Inbox } from '@/ai/loop';
import type { Prisma } from '@/generated/prisma/client';
import type { ChatRunStatus } from '@/generated/prisma/enums';
import prisma from '@/lib/prisma';

const HEARTBEAT_MS = 5_000;
export const RUN_LEASE_MS = 90_000;

export const latestRunOrder = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.ChatRunOrderByWithRelationInput[];

export function canRetryRun(run: {
  status: ChatRunStatus;
  targetMessageId: string | null;
  submission: unknown;
}) {
  return Boolean(
    run.targetMessageId &&
    run.submission &&
    (run.status === 'FAILED' || run.status === 'STOPPED'),
  );
}

export function nextChatRunLease() {
  return new Date(Date.now() + RUN_LEASE_MS);
}

/** A run still working: running, with a lease some process keeps renewing. */
export const liveRun = () => ({
  status: 'RUNNING' as const,
  leaseExpiresAt: { gt: new Date() },
});

export interface ActiveRun {
  controller: AbortController;
  id?: string;
  /** Messages for the run's agent while it works: subagents' reports, follow-up briefs. */
  inbox: Inbox;
  startHeartbeat: (runId: string, expiresAt: Date) => void;
}

const local = globalThis as typeof globalThis & {
  activeRuns?: Map<string, ActiveRun>;
  recoveredAt?: Map<string, number>;
};

local.activeRuns ??= new Map();
local.recoveredAt ??= new Map();
const { activeRuns, recoveredAt } = local;

/** The run working on a thread in this process, if any. */
export function activeChatRun(threadId: string): ActiveRun | undefined {
  return activeRuns.get(threadId);
}

/** Claims the thread for a new run in this process, or returns null when one already works on it. */
export function registerChatRun(threadId: string) {
  if (activeRuns.has(threadId)) {
    return null;
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;

  const run: ActiveRun = {
    controller,
    inbox: new Inbox(),
    startHeartbeat(runId, expiresAt) {
      run.id = runId;
      const heartbeat = async () => {
        try {
          const nextExpiry = nextChatRunLease();
          const [active] = await prisma.chatRun.updateManyAndReturn({
            // An in-flight heartbeat must not shorten the lease issued during a handoff.
            where: {
              id: runId,
              ...liveRun(),
              AND: { leaseExpiresAt: expiresAt },
            },
            data: { leaseExpiresAt: nextExpiry },
            select: { stopRequestedAt: true },
          });
          if (!active) {
            controller.abort();
            return;
          }
          expiresAt = nextExpiry;
          if (active.stopRequestedAt) {
            controller.abort();
          }
        } catch {
          if (Date.now() >= expiresAt.getTime()) {
            controller.abort();
            return;
          }
        }
        if (!finished) {
          timer = setTimeout(heartbeat, HEARTBEAT_MS);
        }
      };
      timer = setTimeout(heartbeat, HEARTBEAT_MS);
    },
  };
  activeRuns.set(threadId, run);
  return {
    run,
    unregister() {
      finished = true;
      clearTimeout(timer);
      if (activeRuns.get(threadId) === run) {
        activeRuns.delete(threadId);
      }
    },
  };
}

/** Ends the running runs `where` matches: stopped if someone asked, failed with `error` otherwise. */
function endRuns(where: Prisma.ChatRunWhereInput, error: string) {
  const finishedAt = new Date();
  return prisma.$transaction(async tx => {
    // Lock in the same order as new turns and stops, before touching the run.
    const main = await tx.chatRun.findFirst({
      where: { AND: [where, { thread: { kind: 'MAIN' } }] },
      orderBy: latestRunOrder,
      select: {
        id: true,
        threadId: true,
        thread: { select: { projectId: true } },
      },
    });
    if (main) {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${main.thread.projectId} FOR UPDATE`;
    }
    await tx.chatRun.updateMany({
      where: { ...where, stopRequestedAt: { not: null } },
      data: {
        status: 'STOPPED',
        leaseExpiresAt: null,
        finishedAt,
        error: 'You stopped this run.',
      },
    });
    await tx.chatRun.updateMany({
      where,
      data: { status: 'FAILED', leaseExpiresAt: null, finishedAt, error },
    });
    if (!main) {
      return;
    }
    const latest = await tx.chatRun.findFirst({
      where: { threadId: main.threadId },
      orderBy: latestRunOrder,
      select: { id: true, status: true },
    });
    // A heartbeat may have renewed the lease, or a newer turn may already own the icon.
    if (
      latest?.id === main.id &&
      (latest.status === 'STOPPED' || latest.status === 'FAILED')
    ) {
      await tx.thread.updateMany({
        where: {
          id: main.threadId,
          status: 'RUNNING',
          runs: { none: liveRun() },
        },
        data: { status: 'IDLE' },
      });
      await tx.project.updateMany({
        where: {
          id: main.thread.projectId,
          status: { in: ['QUEUED', 'RUNNING'] },
        },
        data: {
          status: latest.status,
          unreadRunId: latest.status === 'FAILED' ? latest.id : null,
        },
      });
    }
  });
}

export function expiredRun(now = Date.now()): Prisma.ChatRunWhereInput {
  return {
    status: 'RUNNING',
    OR: [
      { leaseExpiresAt: { lte: new Date(now) } },
      {
        leaseExpiresAt: null,
        createdAt: { lte: new Date(now - RUN_LEASE_MS) },
      },
    ],
  };
}

const interrupted =
  'The worker stopped before confirming completion. Check workspace changes, running commands and any pushed branch or pull request before retrying.';

export async function expireInterruptedRun(id: string) {
  const where = { id, ...expiredRun() };
  if (await prisma.chatRun.findFirst({ where, select: { id: true } })) {
    await endRuns(where, interrupted);
  }
}

/** A completed check also lets the caller recover stranded threads. */
export async function recoverInterruptedRuns(projectId: string) {
  const now = Date.now();
  if (now - (recoveredAt.get(projectId) ?? 0) < 15_000) {
    return false;
  }
  recoveredAt.set(projectId, now);
  if (recoveredAt.size > 500) {
    for (const [id, at] of recoveredAt) {
      if (now - at >= 60_000) {
        recoveredAt.delete(id);
      }
    }
  }
  try {
    const where = { thread: { projectId }, ...expiredRun(now) };
    const expired = await prisma.chatRun.findFirst({
      where,
      select: { id: true },
    });
    if (expired) {
      await endRuns(where, interrupted);
    }
    return true;
  } catch (error) {
    recoveredAt.delete(projectId);
    throw error;
  }
}

export function getActiveChatRunId(
  threadId: string,
  db: Prisma.TransactionClient = prisma,
) {
  return db.chatRun.findFirst({
    where: { threadId, ...liveRun() },
    select: { id: true },
  });
}

/** Whether anything runs in the session: its chat or any subagent. */
export async function sessionBusy(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
) {
  return Boolean(
    await db.chatRun.findFirst({
      where: { thread: { projectId }, ...liveRun() },
      select: { id: true },
    }),
  );
}

export function settleFailedRun(runId: string, error: string) {
  return endRuns({ id: runId, ...liveRun() }, error);
}
