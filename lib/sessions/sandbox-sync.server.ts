import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import prisma from "@/lib/prisma";
import { chatStreams } from "@/lib/project-chat/streams.server";
import { forgetController } from "./controller";
import { configureArchive, findSandbox, keepDaytonaActive, sandboxState } from "./daytona";
import { IDLE_SLEEP_MS, machineName, readyKey, usesDaytona } from "./machine-runtime";

export const syncFields = {
  id: true,
  sandboxId: true,
  machineState: true,
  bootStartedAt: true,
  machineCheckedAt: true,
  restorePending: true,
} as const;

type Observation = Prisma.ProjectGetPayload<{
  select: typeof syncFields;
}>;

// Webhooks can arrive late or out of order. Read the current sandbox and apply the
// observation only if the same boot is still current and no newer check won.
export async function syncSandbox(project: Observation) {
  if (
    project.machineState === "BOOTING" &&
    project.bootStartedAt &&
    Date.now() - project.bootStartedAt.getTime() < 210_000
  ) {
    return;
  }
  // If the worker exited before registering a sandbox, the next explicit
  // start must finish provisioning before it is usable.
  if (!project.sandboxId) {
    if (project.machineState === "BOOTING") {
      await prisma.project.updateMany({
        where: project,
        data: {
          machineState: "FAILED",
          bootStartedAt: null,
          machineError: "Workspace startup was interrupted. Try starting it again.",
        },
      });
    }
    return;
  }
  const name = machineName(project.id);
  const sandbox = await findSandbox(name);
  const matching = sandbox?.id === project.sandboxId ? sandbox : null;
  const state = sandboxState(matching?.state);
  if (!state) {
    return;
  }
  // Leave a stop claim in place during the provider request (30s timeout).
  if (
    project.machineState === "STOPPING" &&
    state === "RUNNING" &&
    project.machineCheckedAt &&
    Date.now() - project.machineCheckedAt.getTime() < 60_000
  ) {
    return;
  }
  // Even a sandbox that reappears after a 404 can have unfinished machine setup.
  // An explicit retry must verify setup before exposing it.
  const interrupted =
    state !== "MISSING" &&
    (project.machineState === "FAILED" ||
      project.machineState === "MISSING" ||
      (project.machineState === "BOOTING" && !!project.bootStartedAt));
  const machineState = project.restorePending ? "MISSING" : interrupted ? "FAILED" : state;
  const changed = machineState !== project.machineState;
  const saved = await prisma.project.updateMany({
    where: project,
    data: {
      machineCheckedAt: new Date(),
      ...(changed && {
        machineState,
        machineError:
          interrupted && !project.restorePending
            ? "Workspace setup was interrupted. Try starting it again."
            : machineState === "FAILED"
              ? "Daytona reported a machine error."
              : null,
        bootStartedAt: machineState === "RUNNING" ? project.bootStartedAt : null,
      }),
    },
  });
  if (!saved.count) {
    return;
  }
  if (changed) {
    forgetController(name);
    const { redis } = await chatStreams();
    await redis.del(readyKey(name));
  }
  if (matching && (state === "RUNNING" || state === "SLEEPING")) {
    await configureArchive(matching);
  }
  return machineState;
}

// Worker activity must keep the sandbox awake even when nobody has Origin open.
export function keepRunAwake(projectId: string, signal: AbortSignal) {
  if (!usesDaytona) {
    return;
  }
  const ping = async () => {
    try {
      const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { sandboxId: true, machineState: true },
      });
      if (!signal.aborted && project?.sandboxId && project.machineState === "RUNNING") {
        await keepDaytonaActive(project.sandboxId);
      }
    } catch (error) {
      console.error("Could not refresh active sandbox", projectId, error);
    }
  };
  void ping();
  const timer = setInterval(
    () => {
      if (!signal.aborted) {
        void ping();
      }
    },
    Math.min(60_000, Math.max(15_000, IDLE_SLEEP_MS / 3)),
  );
  timer.unref();
  return () => clearInterval(timer);
}
