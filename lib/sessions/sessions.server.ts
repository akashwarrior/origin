import "server-only";

import { resolveCompactAt } from "@/ai/context/budget";
import { subagentName } from "@/ai/subagents";
import type { Prisma } from "@/generated/prisma/client";
import type { ThreadStatus } from "@/generated/prisma/enums";
import { ACTIVE_STATUSES, SUBAGENT_KINDS } from "@/lib/project-chat/threads.server";
import prisma from "@/lib/prisma";

import { capMachineSize, type MachineConfig } from "./machines";
import { featuredPull, sessionOutcome } from "./session-outcome";
import type {
  PlanItem,
  SessionDetails,
  SessionPullRequest,
  SessionSummary,
  SubagentSummary,
} from "./session-types";

/** Reads for sessions, shared by the API routes and by server components that prefetch them. */

/** A subagent thread idle without a report is waiting on its own subagents. */
const SUBAGENT_STATUS = {
  RUNNING: "running",
  QUEUED: "queued",
  IDLE: "waiting",
  DONE: "done",
  STOPPED: "stopped",
  FAILED: "failed",
} as const satisfies Record<ThreadStatus, SubagentSummary["status"]>;

const pullFields = {
  repoFullName: true,
  number: true,
  state: true,
  conflict: true,
  review: true,
  ci: true,
  unread: true,
} satisfies Prisma.SessionPullRequestSelect;

const summarySelect = {
  pullRequests: { orderBy: { createdAt: "desc" }, select: pullFields },
  id: true,
  title: true,
  machineSystem: true,
  cpus: true,
  memoryGb: true,
  machineState: true,
  repository: true,
  branch: true,
  pinnedAt: true,
  createdAt: true,
  updatedAt: true,
  threads: {
    where: { kind: "MAIN" },
    take: 1,
    select: {
      status: true,
      runs: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { id: true, status: true, leaseExpiresAt: true, needsInput: true, seen: true },
      },
    },
  },
  // Subagents still at work keep the session "working" after its own turn ends.
  _count: {
    select: { threads: { where: { kind: { in: [...SUBAGENT_KINDS] }, status: { in: ACTIVE_STATUSES } } } },
  },
} satisfies Prisma.ProjectSelect;

type SummaryRow = Prisma.ProjectGetPayload<{ select: typeof summarySelect }>;

function unreadRun(row: SummaryRow) {
  const run = row.threads[0]?.runs[0];
  return run && !run.seen && (run.status === "COMMITTED" || run.status === "FAILED") ? run.id : null;
}

function toSummary(row: SummaryRow): SessionSummary {
  const thread = row.threads[0];
  const pull = featuredPull(
    row.pullRequests.map(({ repoFullName, number, state, ci, review, conflict }) => ({
      repoFullName,
      number,
      state,
      ci,
      review,
      conflict,
    })),
  );
  return {
    id: row.id,
    title: row.title,
    machine: { system: row.machineSystem, ...capMachineSize(row) },
    machineState: row.machineState,
    repository: row.repository && row.branch ? { fullName: row.repository, branch: row.branch } : null,
    status: sessionOutcome({
      run: thread?.runs[0],
      thread: thread?.status,
      subagents: row._count.threads,
      machine: row.machineState,
      pull,
    }),
    featuredPull: pull,
    pullRequestCount: row.pullRequests.length,
    unread: !!unreadRun(row) || row.pullRequests.some((pr) => pr.unread),
    pinned: row.pinnedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The user's sessions, most recently active first, one page at a time. */
export async function listSessions(
  userId: string,
  { query = "", cursor, limit = 50 }: { query?: string; cursor?: string; limit?: number } = {},
) {
  const rows = await prisma.project.findMany({
    where: {
      userId,
      ...(query && {
        OR: [
          { title: { contains: query, mode: "insensitive" } },
          { id: { contains: query, mode: "insensitive" } },
        ],
      }),
    },
    // Pinned sessions first, most recently pinned on top; then the rest, most recently active first.
    orderBy: [{ pinnedAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }, { id: "desc" }],
    ...(cursor && { cursor: { id: cursor, userId }, skip: 1 }),
    take: limit + 1,
    select: summarySelect,
  });
  const page = rows.slice(0, limit);
  return { sessions: page.map(toSummary), nextCursor: rows.length > limit ? page.at(-1)!.id : null };
}

export async function createSession(
  userId: string,
  {
    machine,
    ...data
  }: { title: string; machine: MachineConfig; repository: string | null; branch: string | null },
) {
  // Every session starts with its main thread: the conversation with the user.
  const size = { machineSystem: machine.system, cpus: machine.cpus, memoryGb: machine.memoryGb };
  return toSummary(
    await prisma.project.create({
      data: { userId, ...data, ...size, threads: { create: { kind: "MAIN", path: "" } } },
      select: summarySelect,
    }),
  );
}

export async function getSessionDetails(id: string): Promise<SessionDetails> {
  const rowQuery = prisma.project.findUniqueOrThrow({
    where: { id },
    select: {
      ...summarySelect,
      machineError: true,
      backupAt: true,
      backupFailed: true,
      compactAt: true,
      user: { select: { compactAt: true } },
      plan: true,
      pullRequests: {
        orderBy: { createdAt: "desc" },
        select: {
          ...pullFields,
          id: true,
          title: true,
          headSha: true,
          syncedAt: true,
          updatedAt: true,
          checks: true,
          checkCount: true,
        },
      },
    },
  });
  const subagentsQuery = prisma.thread.findMany({
    where: { projectId: id, kind: { in: [...SUBAGENT_KINDS] } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      parentId: true,
      path: true,
      title: true,
      kind: true,
      effort: true,
      status: true,
      parentToolCallId: true,
      createdAt: true,
      finishedAt: true,
    },
  });
  // Each thread's latest run, so an open chat notices a run it didn't start (a subagent's report waking it).
  const latestRunsQuery = prisma.chatRun.findMany({
    where: { thread: { projectId: id } },
    distinct: ["threadId"],
    orderBy: [{ threadId: "asc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { threadId: true, id: true },
  });
  // Polled every few seconds while the session works: the reads at once.
  const [row, subagents, latestRuns] = await Promise.all([rowQuery, subagentsQuery, latestRunsQuery]);
  return {
    ...toSummary(row),
    machineError: row.machineError,
    backupAt: row.backupAt?.toISOString() ?? null,
    backupFailed: row.backupFailed,
    compactAt: row.compactAt,
    defaultCompactAt: resolveCompactAt(null, row.user.compactAt),
    plan: Array.isArray(row.plan) ? (row.plan as PlanItem[]) : null,
    unreadRunId: unreadRun(row),
    unreadPulls: row.pullRequests
      .filter((pr) => pr.unread)
      .map((pr) => ({ id: pr.id, version: pr.updatedAt.toISOString() })),
    pullRequests: row.pullRequests.map((pr) => ({
      id: pr.id,
      title: pr.title,
      number: pr.number,
      repoFullName: pr.repoFullName,
      state: pr.state,
      conflict: pr.conflict,
      ci: pr.ci,
      review: pr.review,
      headSha: pr.headSha,
      checkCount: pr.checkCount,
      syncedAt: pr.syncedAt?.toISOString() ?? null,
      checks: Array.isArray(pr.checks) ? (pr.checks as SessionPullRequest["checks"]) : [],
    })),
    latestRuns: Object.fromEntries(latestRuns.map((run) => [run.threadId, run.id])),
    subagents: subagents.map((thread) => ({
      threadId: thread.id,
      parentThreadId: thread.parentId,
      name: subagentName(thread.path),
      title: thread.title ?? "",
      kind: thread.kind === "WORKER" ? "worker" : "explore",
      effort: thread.effort,
      status: SUBAGENT_STATUS[thread.status],
      toolCallId: thread.parentToolCallId,
      createdAt: thread.createdAt.toISOString(),
      finishedAt: thread.finishedAt?.toISOString() ?? null,
    })),
  };
}
