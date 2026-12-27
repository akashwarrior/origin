import "server-only";

import { syncDuePulls } from "./github/session-pulls.server";
import { localPreview } from "./preview/target";
import { startPreviewService } from "./preview/service";
import prisma from "./prisma";
import { findSandbox, keepDaytonaActive } from "./sessions/daytona";
import { machineName, usesDaytona } from "./sessions/machine-runtime";
import { liveRun, expiredRun, recoverInterruptedRuns, RUN_LEASE_MS } from "./project-chat/runs.server";
import { recoverSubagents, strandedThreads } from "./project-chat/subagents.server";
import { chatStreams } from "./project-chat/streams.server";
import { retryWorkspaceCleanup } from "./project-chat/workspace-owner.server";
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

// Daytona can stop a machine while no app instance is running. Match the boot timestamp
// so a delayed observation cannot put a newly resumed project back to sleep.
async function reconcileMachines() {
  if (!usesDaytona) return;
  const running = await prisma.project.findMany({
    where: { machineState: "RUNNING" },
    select: {
      id: true,
      bootStartedAt: true,
      threads: { where: { runs: { some: liveRun() } }, take: 1, select: { id: true } },
    },
  });
  for (let i = 0; i < running.length; i += 8) {
    await Promise.all(
      running.slice(i, i + 8).map(async ({ id, bootStartedAt, threads }) => {
        try {
          const sandbox = await findSandbox(machineName(id));
          if (sandbox?.state === "started") {
            if (threads.length) await keepDaytonaActive(sandbox.id);
          } else if (!sandbox || ["stopped", "archived", "paused", "destroyed"].includes(sandbox.state)) {
            await prisma.project.updateMany({
              where: { id, bootStartedAt, machineState: "RUNNING" },
              data: { machineState: "SLEEPING", bootStartedAt: null },
            });
          }
        } catch (error) {
          console.error("Could not refresh workspace", id, error);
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
  if (await redis.set("origin:maintenance:active", "1", { NX: true, EX: 60 })) await maintain();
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
  if (server.originTasksStarted) return;
  if (process.env.NODE_ENV === "development" && localPreview()) {
    startPreviewService().on("error", (error) => console.error("Preview proxy unavailable", error));
  }
  server.originTasksStarted = true;
  setTimeout(syncPulls, 5_000).unref();
  setTimeout(recover, 5_000).unref();
}
