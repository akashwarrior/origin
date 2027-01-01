import 'server-only';

import { setTimeout as delay } from 'node:timers/promises';
import type { Sandbox } from '@daytona/sdk/v2';
import { prepareRepositoryReader } from '@/lib/github/app.server';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { chatStreams } from '@/lib/project-chat/streams.server';
import { restoreBackup } from './backup.server';
import { forgetController } from './controller';
import {
  attachRepositorySecret,
  createDaytona,
  daytonaAccount,
  activeDaytona,
  findSandbox,
  SandboxCreationError,
  setRepositorySecret,
  startDaytona,
} from './daytona';
import { repositoryUrl } from './git.server';
import { reserveMachine, type InspectMachine } from './limits.server';
import { WORKSPACE, workspaceSetup } from './machine-image';
import {
  finishTogether,
  machineName,
  readyKey,
  waitWithSignal,
} from './machine-runtime';
import type {
  WorkspaceStartup,
  SessionMachine,
  OnMachineStart,
} from './machine.server';
import { DEFAULT_MACHINE } from './machines';
import { checkUsageLimit } from './usage.server';

type MachineStore = Awaited<ReturnType<typeof chatStreams>>['redis'];

// A terminal, browser and agent can all hit a cold workspace on different functions.
// Serialize provisioning and teardown, including the repository secret.
export async function withMachineLease<T>(
  name: string,
  work: (redis: MachineStore) => Promise<T>,
  signal?: AbortSignal,
  ready?: () => Promise<T>,
) {
  const { redis } = await chatStreams();
  const key = 'origin:machine:lock:' + name;
  const owner = crypto.randomUUID();
  while (true) {
    signal?.throwIfAborted();
    const acquired =
      ready === undefined
        ? await redis.set(key, owner, { NX: true, EX: 60 })
        : await redis.eval(
            `if redis.call('EXISTS', KEYS[2]) == 1 then return 'ready' end
           return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', 60)`,
            { keys: [key, readyKey(name)], arguments: [owner] },
          );
    if (acquired === 'ready' && ready !== undefined) {
      return ready();
    }
    if (acquired) {
      break;
    }
    await delay(250, undefined, { signal });
  }
  const expire = (seconds: number) =>
    redis.eval(
      "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('EXPIRE',KEYS[1],ARGV[2]) end return 0",
      { keys: [key], arguments: [owner, String(seconds)] },
    );
  const timer = setInterval(() => {
    void expire(60).catch(() => undefined);
  }, 15_000);
  try {
    return await work(redis);
  } finally {
    clearInterval(timer);
    await expire(0).catch(() => undefined);
  }
}

export function machineProject(projectId: string) {
  return prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      cpus: true,
      memoryGb: true,
      repository: true,
      userId: true,
      machineState: true,
      sandboxId: true,
      restorePending: true,
      backupAt: true,
    },
  });
}

export type MachineProject = Awaited<ReturnType<typeof machineProject>>;

async function resolveSandbox(
  projectId: string,
  name: string,
  project: MachineProject,
  restore: boolean,
  signal: AbortSignal,
) {
  const { machineState, sandboxId, restorePending, backupAt } = project;
  if (machineState === 'STOPPING') {
    throw new HttpError(409, 'The workspace is stopping. Try again shortly.');
  }
  // BOOTING is written before creation. On retry, recover by name if the ID wasn't saved.
  if (!restore && machineState === 'NONE' && !sandboxId && !restorePending) {
    return null;
  }
  const sandbox = await waitWithSignal(
    findSandbox(name, restore ? null : sandboxId),
    signal,
  );
  // A retry can find a replacement created before the database recorded its ID.
  const replacement =
    restore && !!sandboxId && sandbox?.labels?.replaces === sandboxId;
  const expected =
    !!sandboxId || ['RUNNING', 'SLEEPING', 'MISSING'].includes(machineState);
  const needsRestore = restorePending || replacement || (!sandbox && expected);
  const mismatched =
    sandbox && sandboxId && sandbox.id !== sandboxId && !replacement;
  if (mismatched || (!restore && needsRestore)) {
    await prisma.project.update({
      where: { id: projectId },
      data: {
        machineState: 'MISSING',
        bootStartedAt: null,
        machineError: mismatched
          ? 'The sandbox identity changed. Please contact support.'
          : null,
      },
    });
    if (mismatched) {
      throw new HttpError(
        409,
        'The sandbox identity changed. Refusing to open a different workspace.',
      );
    }
    throw new HttpError(
      409,
      backupAt
        ? 'Workspace missing. Restore the latest backup in the workspace panel.'
        : 'Workspace missing. No backup is available.',
    );
  }
  if (restore && (!backupAt || !needsRestore)) {
    throw new HttpError(
      409,
      'Restore requires a missing workspace with a saved backup.',
    );
  }
  if (
    sandbox &&
    ['stopping', 'destroying', 'destroyed', 'pausing'].includes(sandbox.state)
  ) {
    throw new HttpError(
      409,
      'The workspace is changing state. Try again shortly.',
    );
  }
  return sandbox;
}

interface Startup {
  projectId: string;
  project: MachineProject;
  name: string;
  existing: Sandbox | null;
  // Failure cleanup may stop only the sandbox this attempt actually provisioned.
  provisioned?: Sandbox;
  restore: boolean;
  signal: AbortSignal;
}

async function registerSandbox(
  { projectId, project, restore }: Startup,
  sandboxId: string,
  organizationId: string,
) {
  const owner = { id: sandboxId, organizationId, userId: project.userId };
  await prisma.$transaction([
    prisma.daytonaSandbox.upsert({ where: owner, create: owner, update: {} }),
    prisma.project.update({
      where: { id: projectId },
      data: {
        sandboxId,
        restorePending: restore,
        machineSystem: DEFAULT_MACHINE.system,
      },
    }),
  ]);
}

async function provision(startup: Startup, organizationId: string) {
  const { project, name, existing, restore, signal } = startup;
  const start = Date.now();
  const sandbox =
    existing ??
    (await createDaytona(
      name,
      project,
      signal,
      restore ? (project.sandboxId ?? undefined) : undefined,
    ));
  startup.provisioned = sandbox;
  const created = Date.now();
  const [persistMs, readyMs] = await finishTogether([
    registerSandbox(startup, sandbox.id, organizationId).then(
      () => Date.now() - created,
    ),
    startDaytona(sandbox, signal).then(() => Date.now() - created),
  ]);
  return { sandbox, createMs: created - start, persistMs, readyMs };
}

async function configure(
  { name, project, projectId, signal, restore }: Startup,
  sandbox: Sandbox,
) {
  await activeDaytona(name, sandbox);
  const start = Date.now();
  const [setupMs, attachMs] = await finishTogether([
    sandbox.process
      .run(
        { argv: ['bash', '-c', workspaceSetup(!!project.repository)] },
        { executionTimeoutSeconds: 60, timeoutSeconds: 65, signal, cwd: '/' },
      )
      .then(result => {
        if (result.exitCode !== 0) {
          throw new Error('Daytona workspace setup failed.');
        }
        return Date.now() - start;
      }),
    project.repository
      ? attachRepositorySecret(sandbox, name, signal).then(
          () => Date.now() - start,
        )
      : 0,
  ]);
  if (restore && project.backupAt) {
    await restoreBackup(
      projectId,
      project.backupAt,
      sandbox,
      project.repository,
      signal,
    );
  }
  await prisma.project.update({
    where: { id: projectId, sandboxId: sandbox.id },
    data: {
      machineState: 'RUNNING',
      machineError: null,
      restorePending: false,
      machineCheckedAt: new Date(),
    },
  });
  return { setupMs, attachMs };
}

async function failStartup(
  { projectId, name, signal, restore, provisioned }: Startup,
  error: unknown,
): Promise<never> {
  const failure = signal.aborted
    ? new HttpError(
        504,
        'Workspace startup took too long. Retry to reconnect to the sandbox.',
      )
    : error;
  forgetController(name);
  await prisma.project
    .updateMany({
      where: { id: projectId },
      data: {
        machineState: restore ? 'MISSING' : 'FAILED',
        bootStartedAt: null,
        machineError:
          failure instanceof Error
            ? failure.message.slice(0, 2_000)
            : 'Workspace startup failed.',
      },
    })
    .catch(cause =>
      console.error('Could not save workspace failure', projectId, cause),
    );
  if (!signal.aborted && provisioned?.state === 'started') {
    try {
      await provisioned.stop();
    } catch {
      console.error('Could not stop failed Daytona machine', name);
    }
  }
  if (failure instanceof HttpError) {
    throw failure;
  }
  throw new HttpError(
    502,
    failure instanceof SandboxCreationError
      ? failure.message
      : 'The Daytona workspace failed to start. Retry to reconnect.',
  );
}

async function setupWorkspace(
  startup: Startup,
  inspect: InspectMachine,
  started: number,
) {
  const { projectId, project, existing, name, restore } = startup;
  const checksStarted = Date.now();
  const [reservation, access, account] = await Promise.allSettled([
    existing?.state === 'started'
      ? undefined
      : checkUsageLimit(project.userId).then(() =>
          reserveMachine(projectId, inspect),
        ),
    project.repository
      ? prepareRepositoryReader(project.userId, project.repository)
      : undefined,
    daytonaAccount(),
  ]);
  // Only a successful reservation can be released by failure cleanup.
  if (reservation.status === 'rejected') {
    throw reservation.reason;
  }
  const checked = Date.now();
  try {
    if (access.status === 'rejected') {
      throw access.reason;
    }
    if (account.status === 'rejected') {
      throw account.reason;
    }
    const issueToken = access.value;
    const { organizationId } = account.value;
    const [{ sandbox, createMs, persistMs, readyMs }, credentialMs] =
      await finishTogether([
        provision(startup, organizationId),
        issueToken
          ? issueToken()
              .then(token => setRepositorySecret(name, token))
              .then(() => Date.now() - checked)
          : 0,
      ]);
    const setup = await configure(startup, sandbox);
    const timing: WorkspaceStartup = {
      action: restore ? 'restore' : existing ? 'wake' : 'create',
      lookupMs: checksStarted - started,
      checksMs: checked - checksStarted,
      credentialMs,
      createMs,
      persistMs,
      readyMs,
      ...(!existing &&
        sandbox.startedAt &&
        sandbox.createdAt && {
          providerStartMs:
            Date.parse(sandbox.startedAt) - Date.parse(sandbox.createdAt),
        }),
      waitForDaytonaMs: createMs + readyMs,
      ...setup,
    };
    console.info('Workspace startup', { projectId, ...timing });
    return { sandbox, startup: timing };
  } catch (error) {
    return failStartup(startup, error);
  }
}

export async function bootDaytona(
  projectId: string,
  inspect: InspectMachine,
  { restore = false, onStart }: { restore?: boolean; onStart?: OnMachineStart },
) {
  const started = Date.now();
  const signal = AbortSignal.timeout(200_000);
  const name = machineName(projectId);
  const machine = { kind: 'daytona' as const, name, workspace: WORKSPACE };
  return withMachineLease<SessionMachine>(
    name,
    async store => {
      const project = await machineProject(projectId);
      const existing = await resolveSandbox(
        projectId,
        name,
        project,
        restore,
        signal,
      );
      const reader = 'origin:machine:git-reader:' + name;
      const { repository } = project;
      if (repository) {
        repositoryUrl(repository);
      }
      if (restore) {
        await store.del(readyKey(name));
      }
      const running =
        !restore &&
        existing?.state === 'started' &&
        project.machineState === 'RUNNING' &&
        project.sandboxId;
      const refreshReader =
        repository && (!running || !(await store.get(reader)));
      let result: SessionMachine;
      if (running) {
        if (refreshReader) {
          const issueToken = await prepareRepositoryReader(
            project.userId,
            repository,
          );
          await setRepositorySecret(name, await issueToken());
        }
        result = { ...machine, sandbox: await activeDaytona(name, existing) };
      } else {
        if (existing?.state !== 'started') {
          onStart?.(existing ? 'wake' : 'create');
        }
        forgetController(name);
        const ready = await setupWorkspace(
          { projectId, project, existing, name, signal, restore },
          inspect,
          started,
        );
        result = { ...machine, ...ready };
      }
      await Promise.all([
        store.set(readyKey(name), '1', { EX: 15 }),
        refreshReader && store.set(reader, '1', { EX: 45 * 60 }),
      ]);
      return result;
    },
    signal,
    restore
      ? undefined
      : async () => ({ ...machine, sandbox: await activeDaytona(name) }),
  );
}
