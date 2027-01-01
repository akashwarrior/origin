import 'server-only';

import type { ShellOptions } from '@/ai/environment';
import type { MachineState } from '@/generated/prisma/enums';
import { HttpError } from '@/lib/http.server';
import {
  localPreview,
  previewOrigin,
  previewablePort,
} from '@/lib/preview/target';
import { sessionBusy } from '@/lib/project-chat/runs.server';
import prisma from '@/lib/prisma';
import { BackupTooLarge, saveBackup } from './backup.server';
import {
  type Container,
  exec,
  runCommand,
  shellQuote,
  writeFile,
} from './container';
import { forgetController } from './controller';
import {
  daytonaToolbox,
  deleteDaytona,
  findSandbox,
  sandboxState,
} from './daytona';
import {
  bootDaytona,
  machineProject,
  type MachineProject,
  withMachineLease,
} from './daytona-machine.server';
import {
  createDocker,
  dockerPorts,
  dockerState,
  removeDocker,
  sleepDocker,
  wakeDocker,
} from './docker-machine.server';
import { reserveMachine } from './limits.server';
import { WORKSPACE } from './machine-image';
import {
  IDLE_SLEEP_MS,
  machineName,
  readyKey,
  usesDaytona,
  waitWithSignal,
} from './machine-runtime';
import { DEFAULT_MACHINE } from './machines';
import type { ActivePort } from './session-types';

export { WORKSPACE };

export interface WorkspaceStartup {
  action: 'create' | 'wake' | 'restore';
  lookupMs: number;
  checksMs: number;
  credentialMs: number;
  attachMs: number;
  createMs: number;
  providerStartMs?: number;
  readyMs: number;
  persistMs: number;
  waitForDaytonaMs: number;
  setupMs: number;
}

export interface SessionMachine extends Container {
  startup?: WorkspaceStartup;
}
export type OnMachineStart = (action: 'create' | 'wake') => void;

/** A handle for an already provisioned workspace. Does not start or wake it. */
export const sessionContainer = (projectId: string): SessionMachine => ({
  name: machineName(projectId),
  workspace: WORKSPACE,
  remote: usesDaytona,
});

const local = globalThis as typeof globalThis & {
  machineBoots?: Map<string, Promise<SessionMachine>>;
  machineIdleTimers?: Map<string, ReturnType<typeof setTimeout>>;
};
local.machineBoots ??= new Map();
local.machineIdleTimers ??= new Map();
const { machineBoots: boots, machineIdleTimers: idleTimers } = local;

async function inspectForQuota(projectId: string) {
  if (boots.has(projectId)) {
    return null;
  }
  const name = machineName(projectId);
  return usesDaytona
    ? sandboxState((await findSandbox(name))?.state)
    : dockerState(name);
}

async function setState(
  projectId: string,
  machineState: MachineState,
  machineError: string | null = null,
) {
  // Keep the boot timestamp for the lifetime of this reservation, including while running.
  await prisma.project
    .update({
      where: { id: projectId },
      data: {
        machineState,
        machineError,
        ...(machineState !== 'RUNNING' && { bootStartedAt: null }),
      },
    })
    .catch(error =>
      console.error('Could not update machine state', projectId, error),
    );
}

export async function restoreWorkspace(projectId: string) {
  if (!usesDaytona) {
    throw new HttpError(
      409,
      'Workspace recovery is only available on Daytona.',
    );
  }
  await bootDaytona(projectId, sessionContainer(projectId), inspectForQuota, {
    restore: true,
  });
}

async function checkpointMachine(
  projectId: string,
  lockedProject?: MachineProject,
) {
  const signal = AbortSignal.timeout(25_000);
  const machine = sessionContainer(projectId);
  let observed =
    lockedProject ??
    (await prisma.project.findUnique({
      where: { id: projectId, machineState: 'RUNNING', restorePending: false },
      select: { sandboxId: true, backupAt: true },
    }));
  if (!observed) {
    return;
  }
  const save = (project: MachineProject) => {
    observed = project;
    return saveBackup(projectId, machine, project, signal);
  };
  try {
    if (lockedProject) {
      await save(lockedProject);
    } else {
      // Another save may have finished while we waited for the lease.
      await withMachineLease(
        machine.name,
        async () => save(await machineProject(projectId)),
        signal,
      );
    }
  } catch (error) {
    console.error('Workspace backup failed', projectId, error);
    await prisma.project.updateMany({
      where: {
        id: projectId,
        sandboxId: observed.sandboxId,
        backupAt: observed.backupAt,
        machineState: 'RUNNING',
        restorePending: false,
      },
      data: {
        backupFailed: true,
        machineError:
          error instanceof BackupTooLarge
            ? 'Source backup exceeds 64 MiB compressed. Ignore generated files or push your changes to GitHub.'
            : 'Latest source backup failed. Save again to retry.',
      },
    });
  }
}

export async function backupWorkspace(projectId: string) {
  if (!usesDaytona) {
    return;
  }
  try {
    await checkpointMachine(projectId);
  } catch (error) {
    console.error('Could not checkpoint workspace', projectId, error);
  }
}

async function boot(projectId: string, onStart?: OnMachineStart) {
  const machine = sessionContainer(projectId);
  if (machine.remote) {
    return bootDaytona(projectId, machine, inspectForQuota, { onStart });
  }
  const state = await dockerState(machine.name);
  if (state === 'RUNNING') {
    await setState(projectId, 'RUNNING');
    touchMachine(projectId);
    return machine;
  }
  const project =
    state === 'MISSING'
      ? await prisma.project.findUniqueOrThrow({
          where: { id: projectId },
          select: {
            cpus: true,
            memoryGb: true,
            machineState: true,
            sandboxId: true,
          },
        })
      : null;
  if (
    project &&
    (project.sandboxId ||
      (project.machineState !== 'NONE' && project.machineState !== 'FAILED'))
  ) {
    throw new HttpError(
      409,
      'The local sandbox is missing. Start a new session to use a fresh workspace.',
    );
  }
  onStart?.(project ? 'create' : 'wake');
  await reserveMachine(projectId, inspectForQuota);
  try {
    if (!project) {
      await wakeDocker(machine.name);
      await setState(projectId, 'RUNNING');
    } else {
      const size = await createDocker(machine.name, project);
      await prisma.project.update({
        where: { id: projectId },
        data: {
          machineState: 'RUNNING',
          machineError: null,
          machineSystem: DEFAULT_MACHINE.system,
          ...size,
        },
      });
    }
    touchMachine(projectId);
    return machine;
  } catch (error) {
    await setState(
      projectId,
      'FAILED',
      error instanceof Error ? error.message.slice(0, 2_000) : String(error),
    );
    throw error;
  }
}

/** Creates, wakes or returns the session's machine. Concurrent callers share one boot. */
export async function ensureMachine(
  projectId: string,
  signal?: AbortSignal,
  onStart?: OnMachineStart,
): Promise<SessionMachine> {
  signal?.throwIfAborted();
  const pending = boots.get(projectId);
  if (pending) {
    return waitWithSignal(pending, signal);
  }
  cancelIdleSleep(projectId);
  const starting = boot(projectId, onStart).finally(() =>
    boots.delete(projectId),
  );
  boots.set(projectId, starting);
  return waitWithSignal(starting, signal);
}

function cancelIdleSleep(projectId: string) {
  clearTimeout(idleTimers.get(projectId));
  idleTimers.delete(projectId);
}

/** Restarts the idle countdown after which the machine is put to sleep. */
export function touchMachine(projectId: string) {
  if (usesDaytona) {
    return;
  }
  cancelIdleSleep(projectId);
  idleTimers.set(
    projectId,
    setTimeout(() => {
      idleTimers.delete(projectId);
      // A run can go quiet for a long model step; its machine (and the servers it started) stays up.
      void sessionBusy(projectId)
        .then(busy =>
          busy ? touchMachine(projectId) : sleepMachine(projectId),
        )
        .catch(error =>
          console.error('[machine] Failed to sleep machine', error),
        );
    }, IDLE_SLEEP_MS),
  );
}

async function prepareStop(projectId: string) {
  await boots.get(projectId)?.catch(() => undefined);
  cancelIdleSleep(projectId);
  return machineName(projectId);
}

export async function sleepMachine(
  projectId: string,
  claimIdleStop?: () => Promise<boolean>,
) {
  const name = await prepareStop(projectId);
  if (usesDaytona) {
    return withMachineLease(name, async redis => {
      await redis.del(readyKey(name));
      const project = await machineProject(projectId);
      if (project.restorePending) {
        throw new HttpError(409, 'Restore the workspace before stopping it.');
      }
      const sandbox = await findSandbox(name, project.sandboxId);
      if (!sandbox || (project.sandboxId && project.sandboxId !== sandbox.id)) {
        forgetController(name);
        if (project.sandboxId) {
          await setState(projectId, 'MISSING');
        }
        return;
      }
      const state = sandboxState(sandbox.state);
      if (state !== 'RUNNING') {
        if (state && state !== 'BOOTING') {
          forgetController(name);
          await setState(projectId, state);
        }
        return;
      }
      await daytonaToolbox(name, sandbox);
      await checkpointMachine(projectId, project);
      if (claimIdleStop && !(await claimIdleStop())) {
        return;
      }
      if (!claimIdleStop) {
        await prisma.project.update({
          where: { id: projectId, sandboxId: sandbox.id },
          data: { machineState: 'STOPPING', machineCheckedAt: new Date() },
        });
      }
      forgetController(name);
      const stopping = {
        id: projectId,
        sandboxId: sandbox.id,
        machineState: 'STOPPING' as const,
      };
      try {
        await sandbox.stop();
      } catch (error) {
        await prisma.project.updateMany({
          where: stopping,
          data: { machineState: project.machineState },
        });
        throw error;
      }
      await prisma.project.updateMany({
        where: stopping,
        data: {
          machineState: 'SLEEPING',
          bootStartedAt: null,
          machineCheckedAt: new Date(),
          machineError: null,
        },
      });
    });
  }
  if (claimIdleStop && !(await claimIdleStop())) {
    touchMachine(projectId);
    return;
  }
  forgetController(name);
  try {
    await sleepDocker(name);
  } catch (error) {
    if (claimIdleStop) {
      await setState(projectId, 'RUNNING');
    }
    throw error;
  }
  await setState(projectId, 'SLEEPING');
}

export async function removeMachine(projectId: string) {
  const name = await prepareStop(projectId);
  if (usesDaytona) {
    return withMachineLease(name, async redis => {
      forgetController(name);
      await redis.del(readyKey(name));
      await deleteDaytona(name);
    });
  }
  forgetController(name);
  await removeDocker(name);
}

/** The browser gets an Origin URL. Daytona credentials stay on the server. */
export function getPreviewUrl(projectId: string, port: number) {
  if (
    !previewablePort(port) ||
    (!process.env.PREVIEW_ORIGIN && !localPreview())
  ) {
    return undefined;
  }
  return previewOrigin({ projectId, port });
}

async function listeningPorts(projectId: string, signal?: AbortSignal) {
  const name = machineName(projectId);
  if (usesDaytona) {
    const { sandbox } = await daytonaToolbox(name);
    const { items } = await waitWithSignal(sandbox.ports.list(), signal);
    return items;
  }
  return dockerPorts(name, signal);
}

export async function listActivePorts(
  projectId: string,
  signal?: AbortSignal,
): Promise<ActivePort[]> {
  const ports = await listeningPorts(projectId, signal).catch(() => []);
  return [...new Set(ports)]
    .filter(previewablePort)
    .sort((a, b) => a - b)
    .map(port => ({
      port,
      url: `http://localhost:${port}`,
      previewUrl: getPreviewUrl(projectId, port),
    }));
}

export async function runOnMachine(
  projectId: string,
  command: string,
  options: ShellOptions,
  deadline?: number,
) {
  const machine = await ensureMachine(projectId, options.signal);
  // Reserve time to stop the command before the worker invocation ends.
  const remaining = deadline
    ? deadline - Date.now() - 15_000
    : options.timeoutMs;
  if (remaining < 1_000) {
    throw new Error(
      'Too little time left for a command. Retry on the next step.',
    );
  }
  const result = await runCommand(machine, command, {
    ...options,
    timeoutMs: Math.min(options.timeoutMs, remaining),
  });
  touchMachine(projectId);
  return result;
}

export async function writeMachineFile(
  projectId: string,
  target: string,
  content: string,
  signal?: AbortSignal,
  expectedRevision?: string,
) {
  const written = await writeFile(
    await ensureMachine(projectId, signal),
    target,
    content,
    signal,
    expectedRevision,
  );
  touchMachine(projectId);
  return written;
}

/** Browsing can extend an active session but must never create or wake it. */
export async function runningMachine(projectId: string) {
  const machine = sessionContainer(projectId);
  if (machine.remote) {
    const sandbox = await findSandbox(machine.name);
    if (sandbox?.state !== 'started') {
      return null;
    }
    await daytonaToolbox(machine.name, sandbox);
  } else if ((await dockerState(machine.name)) !== 'RUNNING') {
    return null;
  }
  touchMachine(projectId);
  return machine;
}

export const PRUNED = [
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.turbo',
  '.cache',
  '.pnpm-store',
];

/** Files under /workspace, skipping dependencies and caches. Paths are relative to /workspace. */
export async function listMachineFiles(
  machine: Container,
  signal?: AbortSignal,
) {
  const prune = PRUNED.map(name => `-name ${shellQuote(name)}`).join(' -o ');
  const result = await exec(
    machine,
    `find . \\( ${prune} \\) -prune -o -type f -printf '%P\\0' 2>/dev/null | head -z -n 20000`,
    { signal, timeoutMs: 30_000, outputLimit: 4 * 1024 * 1024 },
  );
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || 'Could not list files');
  }
  return result.stdout
    .split('\0')
    .slice(result.truncated ? 1 : 0)
    .filter(Boolean)
    .sort();
}

interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

/** Lines matching a literal query in /workspace (ripgrep, .gitignore honored). */
export async function searchMachineFiles(
  machine: Container,
  query: string,
  signal?: AbortSignal,
): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
  const result = await exec(
    machine,
    `rg --null --no-heading --line-number --color=never --max-columns=240 --max-columns-preview --fixed-strings --smart-case -g '!node_modules' -e "$AGENT_QUERY" . | head -z -n 502`,
    {
      env: { AGENT_QUERY: query },
      signal,
      timeoutMs: 30_000,
      outputLimit: 2 * 1024 * 1024,
    },
  );
  // Each NUL ends a path. Reading through path 502 gives us up to 501 complete hits.
  const matches = Array.from(
    result.stdout.matchAll(/\.\/([^\0]+)\0(\d+):([^\n]*)\n/gy),
    ([, path, line, text]) => ({ path, line: Number(line), text }),
  );
  return {
    matches: matches.slice(0, 500),
    truncated: result.truncated || matches.length > 500,
  };
}
