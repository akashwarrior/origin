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
  DAYTONA_BOOT_GRACE_MS,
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
  const {
    id,
    sandboxId,
    machineState: previous,
    bootStartedAt,
    machineCheckedAt,
    restorePending,
  } = project;
  const where = {
    id,
    sandboxId,
    machineState: previous,
    bootStartedAt,
    machineCheckedAt,
    restorePending,
  };
  if (
    previous === 'BOOTING' &&
    bootStartedAt &&
    Date.now() - bootStartedAt.getTime() < DAYTONA_BOOT_GRACE_MS
  ) {
    return;
  }
  // If the worker exited before registering a sandbox, the next explicit
  // start must finish provisioning before it is usable.
  if (!sandboxId) {
    if (previous === 'BOOTING') {
      await prisma.project.updateMany({
        where,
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
  const name = machineName(id);
  const sandbox = await findSandbox(name, sandboxId);
  const state = sandboxState(sandbox?.state);
  if (!state) {
    return;
  }
  // Leave a stop claim in place while the SDK waits for shutdown.
  if (
    previous === 'STOPPING' &&
    state === 'RUNNING' &&
    machineCheckedAt &&
    Date.now() - machineCheckedAt.getTime() < 60_000
  ) {
    return;
  }
  // Even a sandbox that reappears after a 404 can have unfinished machine setup.
  // An explicit retry must verify setup before exposing it.
  const interrupted =
    state !== 'MISSING' &&
    (previous === 'FAILED' ||
      previous === 'MISSING' ||
      (previous === 'BOOTING' && !!bootStartedAt));
  let machineState: Observation['machineState'] = state;
  let machineError = null;
  if (restorePending) {
    machineState = 'MISSING';
  } else if (interrupted) {
    machineState = 'FAILED';
    machineError = 'Workspace setup was interrupted. Try starting it again.';
  } else if (state === 'FAILED') {
    machineError = 'Daytona reported a machine error.';
  }
  const changed = machineState !== previous;
  const saved = await prisma.project.updateMany({
    where,
    data: {
      machineCheckedAt: new Date(),
      ...(changed && {
        machineState,
        machineError,
        bootStartedAt: machineState === 'RUNNING' ? bootStartedAt : null,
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
  const interval = Math.min(60_000, Math.max(15_000, IDLE_SLEEP_MS / 3));
  let timer: ReturnType<typeof setTimeout> | undefined;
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
    if (!stopped && !signal.aborted) {
      timer = setTimeout(ping, interval);
      timer.unref();
    }
  };
  void ping();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
