import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import prisma from "@/lib/prisma";
import { removeMachine } from "@/lib/sessions/machine.server";
import { closeProjectTerminals } from "@/lib/sessions/terminals.server";
import { deleteStoredObjects } from "@/lib/storage";
import { liveRun } from "./runs.server";
import { chatStreams } from "./streams.server";
import { errorResponse, HttpError } from "@/lib/http.server";

/** Serialize short changes to the session's run tree, including deletion, across app processes. */
export async function lockWorkspace(tx: Prisma.TransactionClient, projectId: string) {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
  if (!rows.length) throw new HttpError(404, "Session not found");
}

export function workspaceBusy() {
  return errorResponse(409, "The session is busy. Try again when the current operation finishes.");
}

const cleanupQueue = "origin:session-cleanup";
type Cleanup = { projectId: string; objectKeys: string[] };

/** Delete the session and clean up its machine and objects (queuing a Redis retry when Redis is up). */
export async function deleteWorkspace(projectId: string) {
  const redis = await chatStreams()
    .then((streams) => streams.redis)
    .catch(() => null);
  const job = await prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, projectId);
    const busy = await tx.chatRun.findFirst({
      where: { thread: { projectId }, ...liveRun() },
      select: { id: true },
    });
    if (busy) return null;
    const assets = await tx.asset.findMany({
      where: { projectId },
      select: { objectKey: true, createdAt: true },
    });
    const value = JSON.stringify({
      projectId,
      objectKeys: assets.map(({ objectKey }) => objectKey),
    } satisfies Cleanup);
    // A recently issued signed upload URL could recreate an object for another five minutes.
    const recheck = assets.some(({ createdAt }) => Date.now() - createdAt.getTime() < 5 * 60_000);
    let queued = false;
    if (redis) {
      try {
        await redis.zAdd(cleanupQueue, { score: Date.now() + (recheck ? 360_000 : 60_000), value });
        queued = true;
      } catch {
        // Proceed with direct deletion even if Redis is temporarily unavailable.
      }
    }
    await tx.project.delete({ where: { id: projectId } });
    return { value, recheck, queued };
  });
  if (!job) return workspaceBusy();
  closeProjectTerminals(projectId);
  try {
    await cleanWorkspace(job.value);
    if (redis && job.queued && !job.recheck) {
      await Promise.resolve(redis.zRem(cleanupQueue, job.value)).catch(() => undefined);
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("Session cleanup will retry", projectId, error);
    return Response.json({ cleanupPending: true }, { status: 202 });
  }
}

async function cleanWorkspace(value: string) {
  const { projectId, objectKeys } = JSON.parse(value) as Cleanup;
  await Promise.all([removeMachine(projectId), deleteStoredObjects(objectKeys)]);
}

export async function retryWorkspaceCleanup() {
  const { redis } = await chatStreams();
  const due = await redis.zRangeByScore(cleanupQueue, 0, Date.now(), { LIMIT: { offset: 0, count: 10 } });
  for (const value of due) {
    // Keep the job recoverable if the server goes away while doing the work.
    await redis.zAdd(cleanupQueue, { score: Date.now() + 300_000, value }, { XX: true });
    try {
      const { projectId } = JSON.parse(value) as Cleanup;
      if (!(await prisma.project.count({ where: { id: projectId } }))) await cleanWorkspace(value);
      await redis.zRem(cleanupQueue, value);
    } catch (error) {
      console.error("Session cleanup failed", error);
    }
  }
}
