import "server-only";

import type { SubagentDelivery, SubagentHandle, SubagentHost } from "@/ai/environment";
import { DEFAULT_SUBAGENT_DEPTH, MAX_SUBAGENT_DEPTH } from "@/ai/subagent-limits";
import { childPath, kindsAt, pathOfSubagentId, subagentId } from "@/ai/subagents";
import { subagentReportMessage } from "@/ai/subagent-report";
import type { Prisma } from "@/generated/prisma/client";
import { ChatMessageRole, type ThreadStatus } from "@/generated/prisma/enums";
import prisma from "@/lib/prisma";
import { HttpError } from "@/lib/http.server";
import { errorMessage } from "@/lib/utils";

import { queuedRuns, sendSteering } from "./queue.server";
import { BRIEF_PREFIX } from "./protocol";
import { activeChatRun, getActiveChatRunId, liveRun, RUN_LEASE_MS } from "./runs.server";
import { lockWorkspace } from "./workspace-owner.server";
import {
  ACTIVE_STATUSES,
  agentRole,
  descendants,
  FINISHED_STATUSES,
  isSubagent,
  reportStatus,
  SUBAGENT_KINDS,
  threadName,
  threadSelect,
  type ThreadRef,
} from "./threads.server";

/**
 * Each subagent runs in a thread of the session,
 * started in the background by its parent's tool call. Its brief is its first message; when its run
 * ends with nothing of its own still running, its last reply is its report. The report goes into
 * the parent's running turn if there is one, otherwise it is stored as a REPORT message that wakes
 * the parent. One worker runs at a time per session; explore subagents run freely.
 */

/** How deep subagents may nest for this session's owner (Settings > Agent). */
async function maxDepthFor(projectId: string) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { user: { select: { subagentDepth: true } } },
  });
  return Math.min(MAX_SUBAGENT_DEPTH, Math.max(0, project?.user.subagentDepth ?? DEFAULT_SUBAGENT_DEPTH));
}

/** The subagents `thread`'s agent may start, or undefined at the depth limit (and for side chats). */
export async function subagentHost(thread: ThreadRef, runId: string): Promise<SubagentHost | undefined> {
  const role = agentRole(thread);
  if (role === "side") return undefined;
  const kinds = kindsAt(thread.depth + 1, await maxDepthFor(thread.projectId), role);
  if (!kinds.length) return undefined;
  async function lockParent(tx: Prisma.TransactionClient) {
    await lockWorkspace(tx, thread.projectId);
    const parent = await tx.chatRun.findFirst({
      where: { id: runId, threadId: thread.id, ...liveRun(), stopRequestedAt: null },
      select: { id: true },
    });
    if (!parent) throw new Error("The parent run has stopped.");
  }
  return {
    kinds,
    start: async ({ kind, effort, title, task, toolCallId }) => {
      const child = await prisma.$transaction(async (tx) => {
        await lockParent(tx);
        const number =
          1 +
          (await tx.thread.count({
            where: { parentId: thread.id, kind: { in: [...SUBAGENT_KINDS] } },
          }));
        const created = await tx.thread.create({
          data: {
            projectId: thread.projectId,
            parentId: thread.id,
            parentToolCallId: toolCallId,
            kind: kind === "explore" ? "EXPLORE" : "WORKER",
            path: childPath(thread.path, number),
            depth: thread.depth + 1,
            title,
            effort,
            status: "QUEUED",
          },
          select: threadSelect,
        });
        await brief(created, task, thread, tx);
        return created;
      });
      return launch(child);
    },
    message: async ({ id, message, interrupt }) => {
      const { child, stored } = await prisma.$transaction(async (tx) => {
        await lockParent(tx);
        const child = await childOf(thread, id, tx);
        const stored = await brief(child, message, thread, tx);
        if (child.status !== "RUNNING" && child.status !== "QUEUED") {
          await tx.thread.update({
            where: { id: child.id },
            data: { status: "QUEUED", report: null, reportDeliveredAt: null },
          });
        }
        return { child, stored };
      });
      const running = child.status === "RUNNING" && activeChatRun(child.id);
      if (running) {
        // Read before its next step; once that turn is saved, the brief lives in it (saveTurn). If the
        // turn ends first, the brief is taken up after it like any other.
        if (interrupt) running.inbox.steer(`${BRIEF_PREFIX}${stored.id}`, { role: "user", content: message });
        return delivered(child, "running", interrupt ? "now" : "after-turn");
      }
      if (queuedRuns && interrupt && child.status === "RUNNING") {
        const target = await getActiveChatRunId(child.id);
        if (target) {
          await sendSteering(target.id, BRIEF_PREFIX + stored.id, message);
          return delivered(child, "running", "now");
        }
      }
      if (child.status === "QUEUED") return delivered(child, "queued", "on-start");
      // Its run just ended and afterThreadRun hasn't settled it yet: that takes this brief up.
      if (child.status === "RUNNING") return delivered(child, "running", "after-turn");
      // Finished (or waiting on its own subagents): it runs again, its conversation intact.
      return { ...(await launch(child)), delivery: "resumed" };
    },
    stop: async ({ id }) => {
      const child = await childOf(thread, id);
      // The same as the person's Stop: it and everything below it stop, and it reports that it was stopped.
      await stopThreadTree(child);
      return handleOf(child, "stopped");
    },
  };
}

/** `parent`'s subagent `id` ("subagent-1.2"); the agent can only reach its own. */
async function childOf(parent: ThreadRef, id: string, db: Prisma.TransactionClient = prisma) {
  const child = await db.thread.findFirst({
    where: {
      projectId: parent.projectId,
      parentId: parent.id,
      kind: { in: [...SUBAGENT_KINDS] },
      path: pathOfSubagentId(id),
    },
    select: threadSelect,
  });
  if (!child) throw new Error(`No subagent ${id} of yours.`);
  return child;
}

/** Stores a task from the parent as the subagent's next message, naming the parent if it is a subagent. */
function brief(child: ThreadRef, task: string, parent: ThreadRef, db: Prisma.TransactionClient) {
  return db.chatMessage.create({
    data: {
      threadId: child.id,
      role: ChatMessageRole.BRIEF,
      parts: [{ type: "text", text: task }],
      ...(isSubagent(parent) && { metadata: { from: threadName(parent) } }),
    },
  });
}

function handleOf(thread: ThreadRef, status: SubagentHandle["status"]): SubagentHandle {
  return { id: subagentId(thread.path), name: threadName(thread), threadId: thread.id, status };
}

function delivered(thread: ThreadRef, status: SubagentHandle["status"], delivery: SubagentDelivery) {
  return { ...handleOf(thread, status), delivery };
}

/** The database owns the queue. A busy worker leaves the next brief queued until it finishes. */
async function launch(thread: ThreadRef): Promise<SubagentHandle> {
  await import("./run.server")
    .then(({ startBackgroundRun }) => startBackgroundRun(thread))
    .catch(async (error) => {
      if (error instanceof HttpError && error.status === 409) return;
      console.error("Background run failed to start", error);
      if (!(await prisma.thread.count({ where: { id: thread.id, status: "QUEUED" } }))) return;
      await afterThreadRun(
        { ...thread, status: "QUEUED" },
        { status: "failed", text: errorMessage(error, "Could not start the run.") },
      );
    })
    .catch(console.error);
  return handleOf(thread, "queued");
}

async function nextWorker(projectId: string) {
  const next = await prisma.thread.findFirst({
    where: { projectId, kind: "WORKER", status: "QUEUED" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: threadSelect,
  });
  if (next) await launch(next);
}

export type RunEnd = {
  status: "done" | "awaiting" | "failed" | "stopped";
  text: string;
  /** When the run began; briefs stored since then came in while it ran. */
  startedAt?: Date;
  finishedAt?: Date;
};

/**
 * After any run on a thread: a subagent with nothing left running reports to its parent; then the
 * thread itself wakes if reports from its own subagents are waiting.
 */
export async function afterThreadRun(thread: ThreadRef, end: RunEnd) {
  if (!isSubagent(thread)) {
    await prisma.thread.updateMany({
      where: { id: thread.id, status: end.startedAt ? "RUNNING" : thread.status, runs: { none: liveRun() } },
      data: { status: "IDLE" },
    });
  } else {
    const settled = await prisma.$transaction(async (tx) => {
      // A follow-up arriving during settlement either joins this turn's queue or starts a new one.
      await lockWorkspace(tx, thread.projectId);
      const status = end.startedAt ? "RUNNING" : thread.status;
      const current = await tx.thread.findFirst({
        where: { id: thread.id, status, runs: { none: liveRun() } },
        select: { id: true },
      });
      if (!current) return null;
      const data = await endOfTurn(tx, thread, end);
      return tx.thread.update({ where: { id: thread.id }, data, select: threadSelect });
    });
    if (settled?.status === "QUEUED" && thread.kind !== "WORKER") await launch(settled);
    else if (settled?.report && settled.status !== "QUEUED") await deliverReport(settled);
  }
  if (thread.kind === "WORKER") await nextWorker(thread.projectId);
  await wakeIfNeeded(thread.id);
}

async function endOfTurn(
  tx: Prisma.TransactionClient,
  thread: ThreadRef,
  end: RunEnd,
): Promise<Prisma.ThreadUpdateInput> {
  if (end.startedAt && end.status !== "stopped") {
    const afterTurn = new Date(Math.max(Date.now(), (end.finishedAt?.getTime() ?? 0) + 1));
    const { count } = await tx.chatMessage.updateMany({
      where: { threadId: thread.id, role: ChatMessageRole.BRIEF, createdAt: { gt: end.startedAt } },
      data: { createdAt: afterTurn },
    });
    if (count) return { status: "QUEUED" };
  }
  if (end.status !== "stopped" && end.status !== "failed") {
    const waiting = await tx.thread.count({
      where: {
        parentId: thread.id,
        kind: { in: [...SUBAGENT_KINDS] },
        OR: [
          { status: { in: [...ACTIVE_STATUSES, "IDLE"] } },
          { report: { not: null }, reportDeliveredAt: null },
        ],
      },
    });
    if (waiting) return { status: "IDLE" };
  }
  const status: ThreadStatus =
    end.status === "stopped" ? "STOPPED" : end.status === "failed" ? "FAILED" : "DONE";
  return { status, report: end.text || "(no report)", reportDeliveredAt: null, finishedAt: new Date() };
}

/** Subagents of `parentId` still at work, which a report mentions. */
function workingSiblings(parentId: string) {
  return prisma.thread.findMany({
    where: { parentId, kind: { in: [...SUBAGENT_KINDS] }, status: { in: [...ACTIVE_STATUSES, "IDLE"] } },
    select: { id: true, path: true, kind: true, title: true },
  });
}

/** The report as its parent reads it. */
function reportText(child: ThreadRef, siblings: Awaited<ReturnType<typeof workingSiblings>>) {
  const stillRunning = siblings.filter((other) => other.id !== child.id);
  return subagentReportMessage({
    id: subagentId(child.path),
    name: threadName(child),
    title: child.title ?? "",
    status: reportStatus(child.status),
    text: child.report ?? "",
    stillRunning: stillRunning.map((other) => ({
      id: subagentId(other.path),
      name: threadName(other),
      title: other.title ?? "",
    })),
  });
}

async function deliverReport(child: ThreadRef) {
  if (!child.parentId || child.reportDeliveredAt) return;
  const running = activeChatRun(child.parentId);
  if (running) {
    // Marked delivered once the agent has read it and its turn is saved; otherwise it wakes the thread later.
    running.inbox.steer(`subagent:${child.id}`, {
      role: "user",
      content: reportText(child, await workingSiblings(child.parentId)),
    });
    return;
  }
  if (queuedRuns) {
    const target = await getActiveChatRunId(child.parentId);
    if (target) {
      await sendSteering(
        target.id,
        "subagent:" + child.id,
        reportText(child, await workingSiblings(child.parentId)),
      );
      return;
    }
  }
  await wakeIfNeeded(child.parentId);
}

/** Starts a run on an idle thread whose subagents have reports waiting, with the reports as its messages. */
async function wakeIfNeeded(threadId: string) {
  if (activeChatRun(threadId) || (await getActiveChatRunId(threadId))) return;
  const thread = await prisma.thread.findUnique({ where: { id: threadId }, select: threadSelect });
  if (!thread || ["STOPPED", "FAILED", "QUEUED"].includes(thread.status)) return;
  const ready = await prisma.thread.findMany({
    where: {
      parentId: threadId,
      report: { not: null },
      reportDeliveredAt: null,
      status: { in: [...FINISHED_STATUSES] },
    },
    orderBy: { finishedAt: "asc" },
    select: threadSelect,
  });
  if (!ready.length) return;
  const siblings = await workingSiblings(threadId);
  const queued = await prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, thread.projectId);
    const parent = await tx.thread.findFirst({
      where: { id: threadId, status: { in: ["IDLE", "DONE"] }, runs: { none: liveRun() } },
      select: { id: true },
    });
    if (!parent) return false;
    let delivered = false;
    for (const child of ready) {
      const claimed = await tx.thread.updateMany({
        where: { id: child.id, reportDeliveredAt: null, report: child.report, status: child.status },
        data: { reportDeliveredAt: new Date() },
      });
      if (!claimed.count) continue;
      await tx.chatMessage.create({
        data: {
          threadId,
          role: ChatMessageRole.REPORT,
          parts: [{ type: "text", text: reportText(child, siblings) }],
          metadata: {
            subagent: {
              threadId: child.id,
              name: threadName(child),
              title: child.title ?? "",
              status: reportStatus(child.status),
            },
          },
        },
      });
      delivered = true;
    }
    if (delivered) await tx.thread.update({ where: { id: threadId }, data: { status: "QUEUED" } });
    return delivered;
  });
  if (queued) await launch(thread);
}

/**
 * Stops a thread and everything below it. Subagents below report nowhere; a stopped subagent
 * itself tells its parent, which carries on without it.
 */
export async function stopThreadTree(root: ThreadRef, runId?: string) {
  const stopped = await prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, root.projectId);
    const now = new Date();
    const roots = await tx.chatRun.updateManyAndReturn({
      where: { threadId: root.id, ...(runId ? { id: runId, ...liveRun() } : { status: "RUNNING" }) },
      data: { stopRequestedAt: now },
      select: { id: true, threadId: true },
    });
    if (runId && !roots.length) {
      const exists = await tx.chatRun.count({ where: { id: runId, threadId: root.id } });
      throw new HttpError(exists ? 409 : 404, exists ? "This run has already ended." : "Run not found");
    }
    const below = (await descendants(root.id, tx)).map(({ id }) => id);
    const children = await tx.chatRun.updateManyAndReturn({
      where: { threadId: { in: below }, status: "RUNNING" },
      data: { stopRequestedAt: now },
      select: { id: true, threadId: true },
    });
    // Suppression must survive a restart or a different server completing the run.
    await tx.thread.updateMany({
      where: { id: { in: below }, status: { in: ["IDLE", "RUNNING", "QUEUED"] } },
      data: { status: "STOPPED", finishedAt: now, reportDeliveredAt: now },
    });
    await tx.thread.updateMany({
      where: { id: { in: below }, reportDeliveredAt: null },
      data: { reportDeliveredAt: now },
    });
    const parent = await tx.thread.update({
      where: { id: root.id },
      data: isSubagent(root)
        ? { status: "STOPPED", finishedAt: now, report: "(no report)", reportDeliveredAt: null }
        : { status: "IDLE" },
      select: threadSelect,
    });
    return { runs: [...roots, ...children], parent };
  });
  for (const { id, threadId } of stopped.runs) {
    const active = activeChatRun(threadId);
    if (active?.id === id) active.controller.abort();
  }
  if (isSubagent(root)) await deliverReport(stopped.parent);
}

export function strandedThreads(): Prisma.ThreadWhereInput[] {
  const stale = new Date(Date.now() - RUN_LEASE_MS);
  return [
    { status: "QUEUED" },
    { status: "RUNNING", updatedAt: { lt: stale }, runs: { none: liveRun() } },
    {
      status: { in: ["IDLE", "DONE"] },
      children: { some: { report: { not: null }, reportDeliveredAt: null } },
    },
  ];
}

/** Resume queued work and report abandoned turns after their lease expires. */
export async function recoverSubagents(projectId: string) {
  const stranded = await prisma.thread.findMany({
    where: { projectId, OR: strandedThreads() },
    select: threadSelect,
  });
  for (const thread of stranded) {
    if (activeChatRun(thread.id) || (await getActiveChatRunId(thread.id))) continue;
    if (thread.status === "QUEUED") {
      await launch(thread);
      continue;
    }
    if (thread.status !== "RUNNING") {
      await wakeIfNeeded(thread.id);
      continue;
    }
    await afterThreadRun(thread, { status: "failed", text: "It was interrupted when the server restarted." });
  }
}
