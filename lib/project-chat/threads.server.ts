import "server-only";

import { HttpError } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { subagentName } from "@/ai/subagents";
import type { AgentRole } from "@/ai/tools";
import type { ThreadKind, ThreadStatus } from "@/generated/prisma/enums";
import { SIDE_CHAT_TITLE } from "./protocol";

/**
 * A session's conversations are threads: the main chat (path ""), its subagents ("1", "1.2") and
 * side chats. Every message and run belongs to one.
 */

export const threadSelect = {
  id: true,
  projectId: true,
  kind: true,
  parentId: true,
  parentToolCallId: true,
  path: true,
  depth: true,
  title: true,
  effort: true,
  status: true,
  report: true,
  reportDeliveredAt: true,
  branchedFrom: true,
} satisfies Prisma.ThreadSelect;

export type ThreadRef = Prisma.ThreadGetPayload<{ select: typeof threadSelect }>;

export const isSubagent = (thread: Pick<ThreadRef, "kind">) =>
  thread.kind === "EXPLORE" || thread.kind === "WORKER";

/** "Subagent 1.2" for a subagent, "Side chat" for a side chat, "Main" for the session's chat. */
export function threadName(thread: Pick<ThreadRef, "kind" | "path">) {
  return isSubagent(thread) ? subagentName(thread.path) : thread.kind === "SIDE" ? SIDE_CHAT_TITLE : "Main";
}

export const SUBAGENT_KINDS = ["EXPLORE", "WORKER"] as const satisfies ThreadKind[];
export const FINISHED_STATUSES = ["DONE", "STOPPED", "FAILED"] as const satisfies ThreadStatus[];

/** Which agent runs a thread: a subagent's kind, or the session's agent. */
export function agentRole(thread: Pick<ThreadRef, "kind">): AgentRole {
  return thread.kind === "EXPLORE"
    ? "explore"
    : thread.kind === "WORKER"
      ? "worker"
      : thread.kind === "SIDE"
        ? "side"
        : "main";
}

/** How a finished subagent's report reads to its parent. */
export function reportStatus(status: ThreadStatus): "done" | "stopped" | "failed" {
  return status === "STOPPED" ? "stopped" : status === "FAILED" ? "failed" : "done";
}

/** The session's main thread, created with the session. */
export async function mainThread(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<ThreadRef> {
  return db.thread.upsert({
    where: { projectId_path: { projectId, path: "" } },
    create: { projectId, kind: "MAIN", path: "" },
    update: {},
    select: threadSelect,
  });
}

/** The thread `threadId` of the session, or its main thread when none is named. */
export async function requireThread(projectId: string, threadId?: string | null): Promise<ThreadRef> {
  if (!threadId) return mainThread(projectId);
  const thread = await prisma.thread.findFirst({ where: { id: threadId, projectId }, select: threadSelect });
  if (!thread) throw new HttpError(404, "Thread not found");
  return thread;
}

/** The thread named in a request's `?thread=`. */
export function threadParam(request: Request) {
  return new URL(request.url).searchParams.get("thread");
}

/** Every thread below `threadId`, deepest last. */
export async function descendants(
  threadId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<ThreadRef[]> {
  const found: ThreadRef[] = [];
  let frontier = [threadId];
  while (frontier.length) {
    const children = await db.thread.findMany({
      where: { parentId: { in: frontier }, kind: { in: [...SUBAGENT_KINDS] } },
      select: threadSelect,
    });
    found.push(...children);
    frontier = children.map((child) => child.id);
  }
  return found;
}

export const ACTIVE_STATUSES: ThreadStatus[] = ["RUNNING", "QUEUED"];
