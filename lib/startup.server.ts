import "server-only";

import { syncDuePulls } from "./github/session-pulls.server";
import { localPreview } from "./preview/target";
import { startPreviewService } from "./preview/service";
import prisma from "./prisma";
import { syncFields, syncSandbox } from "./sessions/sandbox-sync.server";
import { usesDaytona } from "./sessions/machine-runtime";
import { sleepMachine } from "./sessions/machine.server";
import { usageLimitReached } from "./sessions/usage.server";
import { liveRun, expiredRun, recoverInterruptedRuns, RUN_LEASE_MS } from "./project-chat/runs.server";
import { recoverSubagents, strandedThreads } from "./project-chat/subagents.server";
import { chatStreams } from "./project-chat/streams.server";
import { lockWorkspace, retryWorkspaceCleanup } from "./project-chat/workspace-owner.server";
import { expireProjectUploads } from "./projects/uploads.server";

async function recoverSessions() {
  const projects = await prisma.project.findMany({
    where: { threads: { some: { OR: [...strandedThreads(), { runs: { some: expiredRun() } }] } } },
    select: { id: true },
  });
  for (const { id } of projects) {
    try {
      await recoverInterruptedRuns(id);
      await recoverSubagents(id);
    } catch (error) {
      console.error("Session recovery failed", id, error);
    }
  }
}

// Recheck active workspaces first. Rotate through idle ones in bounded batches
// so missed archive and deletion events are also repaired.
async function reconcileMachines() {
  if (!usesDaytona) {
    return;
  }
  const select = { ...syncFields, userId: true };
  const [active, idle] = await Promise.all([
    prisma.project.findMany({
      where: { machineState: { in: ["RUNNING", "BOOTING", "ARCHIVING", "STOPPING"] } },
      select,
    }),
    prisma.project.findMany({
      where: {
        sandboxId: { not: null },
        machineState: { in: ["SLEEPING", "ARCHIVED", "FAILED", "MISSING"] },
        OR: [{ machineCheckedAt: null }, { machineCheckedAt: { lt: new Date(Date.now() - 15 * 60_000) } }],
      },
      orderBy: { machineCheckedAt: { sort: "asc", nulls: "first" } },
      take: 20,
      select,
    }),
  ]);
  const machines = [...active, ...idle];
  const limits = new Map<string, ReturnType<typeof usageLimitReached>>();
  for (let i = 0; i < machines.length; i += 8) {
    await Promise.all(
      machines.slice(i, i + 8).map(async ({ userId, ...project }) => {
        try {
          if ((await syncSandbox(project)) !== "RUNNING") {
            return;
          }
          const limit = limits.get(userId) ?? usageLimitReached(userId);
          limits.set(userId, limit);
          if (!(await limit)) {
            return;
          }
          const idle = () => ({
            id: project.id,
            sandboxId: project.sandboxId,
            bootStartedAt: project.bootStartedAt,
            machineState: "RUNNING" as const,
            threads: { none: { runs: { some: liveRun() } } },
          });
          if (!(await prisma.project.findFirst({ where: idle(), select: { id: true } }))) {
            return;
          }
          // The checkpoint can take seconds. Serialize the final idle check with run
          // admission after that work and keep network requests outside the SQL lock.
          await sleepMachine(project.id, () =>
            prisma.$transaction(async (tx) => {
              await lockWorkspace(tx, project.id);
              const claim = await tx.project.updateMany({
                where: idle(),
                data: { machineState: "STOPPING", machineCheckedAt: new Date() },
              });
              return claim.count > 0;
            }),
          );
        } catch (error) {
          console.error("Could not refresh workspace", project.id, error);
        }
      }),
    );
  }
}

export async function maintain() {
  await Promise.all([
    recoverSessions(),
    reconcileMachines(),
    syncDuePulls(),
    expireProjectUploads(),
    retryWorkspaceCleanup(),
  ]);
}

// Session lists refresh while users are active. Coalesce those requests across
// instances, with the daily cron covering periods when nobody opens the app.
export async function maintainWhileActive() {
  const { redis } = await chatStreams();
  if (await redis.set("origin:maintenance:active", "1", { NX: true, EX: 60 })) {
    await maintain();
  }
}

async function syncPulls() {
  try {
    await syncDuePulls();
  } catch (error) {
    console.error("Could not sync session PRs", error);
  } finally {
    setTimeout(syncPulls, 5_000).unref();
  }
}

function recover() {
  const checkSessions = () =>
    recoverSessions().catch((error) => console.error("Session recovery failed", error));
  void checkSessions();
  // A quick restart can leave a dead worker's lease valid on the first pass.
  setTimeout(checkSessions, RUN_LEASE_MS).unref();
  void cleanup();
}

async function cleanup() {
  await Promise.all([
    expireProjectUploads().catch((error) => console.error("Upload cleanup failed", error)),
    retryWorkspaceCleanup().catch((error) => console.error("Workspace cleanup failed", error)),
  ]);
  setTimeout(cleanup, 60_000).unref();
}

export function startServerTasks() {
  // Next.js can reload this module during development. Only start one listener and poller.
  const server = globalThis as typeof globalThis & { originTasksStarted?: boolean };
  if (server.originTasksStarted) {
    return;
  }
  if (process.env.NODE_ENV === "development" && localPreview()) {
    startPreviewService().on("error", (error) => console.error("Preview proxy unavailable", error));
  }
  server.originTasksStarted = true;
  setTimeout(syncPulls, 5_000).unref();
  setTimeout(recover, 5_000).unref();
}
