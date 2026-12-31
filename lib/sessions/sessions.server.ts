import 'server-only';
import { after } from 'next/server';

import { resolveCompactAt } from '@/ai/context/budget';
import { subagentName } from '@/ai/subagents';
import type { Prisma, Thread } from '@/generated/prisma/client';
import type { ThreadStatus } from '@/generated/prisma/enums';
import { isSubagent } from '@/lib/project-chat/threads.server';
import prisma from '@/lib/prisma';

import { capMachineSize } from './machines';
import { usesDaytona } from './machine-runtime';
import { syncFields, syncSandbox } from './sandbox-sync.server';
import type {
  PlanItem,
  SessionDetails,
  SessionSummary,
  SubagentSummary,
} from './session-types';

/** Reads for sessions, shared by the API routes and by server components that prefetch them. */

/** A subagent thread idle without a report is waiting on its own subagents. */
const SUBAGENT_STATUS = {
  RUNNING: 'running',
  QUEUED: 'queued',
  IDLE: 'waiting',
  DONE: 'done',
  STOPPED: 'stopped',
  FAILED: 'failed',
} as const satisfies Record<ThreadStatus, SubagentSummary['status']>;

const summarySelect = {
  unreadRunId: true,
  status: true,
  id: true,
  title: true,
  machineSystem: true,
  cpus: true,
  memoryGb: true,
  machineState: true,
  repository: true,
  branch: true,
  pinnedAt: true,
  updatedAt: true,
} satisfies Prisma.ProjectSelect;

type SummaryRow = Prisma.ProjectGetPayload<{ select: typeof summarySelect }>;

type SessionThread = Pick<
  Thread,
  'id' | 'parentId' | 'path' | 'title' | 'kind' | 'status' | 'parentToolCallId'
> & {
  runId: string | null;
};

function toSummary(row: SummaryRow): SessionSummary {
  return {
    id: row.id,
    title: row.title,
    machine: { system: row.machineSystem, ...capMachineSize(row) },
    machineState: row.machineState,
    repository:
      row.repository && row.branch
        ? { fullName: row.repository, branch: row.branch }
        : null,
    status: row.status,
    unreadRunId: row.unreadRunId,
    pinned: row.pinnedAt !== null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The user's sessions, most recently active first, one page at a time. */
export async function listAgentSessions(
  userId: string,
  {
    query = '',
    cursor,
    limit = 50,
  }: { query?: string; cursor?: string; limit?: number } = {},
) {
  const rows = await prisma.project.findMany({
    where: {
      userId,
      ...(query && {
        OR: [
          { title: { contains: query, mode: 'insensitive' } },
          { id: { contains: query, mode: 'insensitive' } },
        ],
      }),
    },
    // Pinned sessions first, most recently pinned on top; then the rest, most recently active first.
    orderBy: [
      { pinnedAt: { sort: 'desc', nulls: 'last' } },
      { updatedAt: 'desc' },
      { id: 'desc' },
    ],
    ...(cursor && { cursor: { id: cursor, userId }, skip: 1 }),
    take: limit + 1,
    select: summarySelect,
  });
  const page = rows.slice(0, limit);
  return {
    sessions: page.map(toSummary),
    nextCursor: rows.length > limit ? page.at(-1)!.id : null,
  };
}

export async function getAgentSessionDetails(
  id: string,
  { opening = false } = {},
): Promise<SessionDetails> {
  const rowQuery = prisma.project.findUniqueOrThrow({
    where: { id },
    select: {
      ...summarySelect,
      ...syncFields,
      machineError: true,
      backupAt: true,
      backupFailed: true,
      compactAt: true,
      user: { select: { compactAt: true } },
      plan: true,
    },
  });
  // Limit each lookup in Postgres. Prisma’s nested take fetches the full run history.
  const threadsQuery = prisma.$queryRaw<SessionThread[]>`
    SELECT t.id, t."parentId", t.path, t.title, t.kind::text, t.status::text, t."parentToolCallId",
           (SELECT id FROM "ChatRun" WHERE "threadId" = t.id
            ORDER BY "createdAt" DESC, id DESC LIMIT 1) AS "runId"
    FROM "Thread" t
    WHERE t."projectId" = ${id}
    ORDER BY t."createdAt", t.id
  `;
  const [row, threads] = await Promise.all([rowQuery, threadsQuery]);
  // Repair missed events on open. Regular detail refreshes only recover stuck transitions.
  const {
    machineState,
    sandboxId,
    bootStartedAt,
    machineCheckedAt,
    restorePending,
  } = row;
  const transitioning =
    machineState === 'BOOTING' || machineState === 'STOPPING';
  if (
    usesDaytona &&
    (transitioning || (opening && sandboxId)) &&
    (!machineCheckedAt || Date.now() - machineCheckedAt.getTime() >= 60_000)
  ) {
    after(async () => {
      await syncSandbox({
        id,
        machineState,
        sandboxId,
        bootStartedAt,
        machineCheckedAt,
        restorePending,
      });
    });
  }
  const latestRuns: Record<string, string> = {};
  for (const thread of threads) {
    if (thread.runId) {
      latestRuns[thread.id] = thread.runId;
    }
  }
  return {
    ...toSummary(row),
    machineError: row.machineError,
    backupAt: row.backupAt?.toISOString() ?? null,
    backupFailed: row.backupFailed,
    compactAt: row.compactAt,
    defaultCompactAt: resolveCompactAt(null, row.user.compactAt),
    plan: Array.isArray(row.plan) ? (row.plan as PlanItem[]) : null,
    latestRuns,
    subagents: threads.filter(isSubagent).map(thread => ({
      threadId: thread.id,
      parentThreadId: thread.parentId,
      name: subagentName(thread.path),
      title: thread.title ?? '',
      kind: thread.kind === 'WORKER' ? 'worker' : 'explore',
      status: SUBAGENT_STATUS[thread.status],
      toolCallId: thread.parentToolCallId,
    })),
  };
}
