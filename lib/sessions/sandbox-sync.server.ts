import 'server-only';

import type { Sandbox } from '@daytona/sdk/v2';
import type { Prisma } from '@/generated/prisma/client';
import prisma from '@/lib/prisma';
import { chatStreams } from '@/lib/project-chat/streams.server';
import { forgetController } from './controller';
import {
  daytonaToolbox,
  findSandbox,
  forgetToolbox,
  sandboxState,
} from './daytona';
import {
  IDLE_SLEEP_MS,
  machineName,
  readyKey,
  usesDaytona,
} from './machine-runtime';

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
    project.machineState === 'BOOTING' &&
    project.bootStartedAt &&
    Date.now() - project.bootStartedAt.getTime() < 210_000
  ) {
    return;
  }
  // If the worker exited before registering a sandbox, the next explicit
  // start must finish provisioning before it is usable.
  if (!project.sandboxId) {
    if (project.machineState === 'BOOTING') {
      await prisma.project.updateMany({
        where: project,
        data: {
          machineState: 'FAILED',
          bootStartedAt: null,
          machineError:
            'Workspace startup was interrupted. Try starting it again.',
        },
      });
    }
    return;
  }
  const name = machineName(project.id);
  const sandbox = await findSandbox(name, project.sandboxId);
  const state = sandboxState(sandbox?.state);
  if (!state) {
    return;
  }
  // Leave a stop claim in place while the SDK waits for shutdown.
  if (
    project.machineState === 'STOPPING' &&
    state === 'RUNNING' &&
    project.machineCheckedAt &&
    Date.now() - project.machineCheckedAt.getTime() < 60_000
  ) {
    return;
  }
  // Even a sandbox that reappears after a 404 can have unfinished machine setup.
  // An explicit retry must verify setup before exposing it.
  const interrupted =
    state !== 'MISSING' &&
    (project.machineState === 'FAILED' ||
      project.machineState === 'MISSING' ||
      (project.machineState === 'BOOTING' && !!project.bootStartedAt));
  const machineState = project.restorePending
    ? 'MISSING'
    : interrupted
      ? 'FAILED'
      : state;
  const changed = machineState !== project.machineState;
  const saved = await prisma.project.updateMany({
    where: project,
    data: {
      machineCheckedAt: new Date(),
      ...(changed && {
        machineState,
        machineError:
          interrupted && !project.restorePending
            ? 'Workspace setup was interrupted. Try starting it again.'
            : machineState === 'FAILED'
              ? 'Daytona reported a machine error.'
              : null,
        bootStartedAt:
          machineState === 'RUNNING' ? project.bootStartedAt : null,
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
  return machineState;
}

// The first worker already has a toolbox. A resumed worker may need to open it once.
export function keepRunAwake(projectId: string, signal: AbortSignal) {
  if (!usesDaytona || signal.aborted) {
    return;
  }
  const name = machineName(projectId);
  let sandbox: Sandbox | undefined;
  let stopped = false;
  const ping = async () => {
    if (stopped || signal.aborted) {
      return;
    }
    try {
      sandbox ??= (await daytonaToolbox(name)).sandbox;
      if (!stopped && !signal.aborted) {
        await sandbox.resetIdleTimer();
      }
    } catch (error) {
      sandbox = undefined;
      forgetToolbox(name);
      console.error('Could not refresh active sandbox', projectId, error);
    }
  };
  void ping();
  const timer = setInterval(
    ping,
    Math.min(60_000, Math.max(15_000, IDLE_SLEEP_MS / 3)),
  );
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
