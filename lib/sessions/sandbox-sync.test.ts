import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Webhook } from 'svix';
import { NotFoundError } from '@daytona/sdk/v2';
import type { NextRequest } from 'next/server';

import { POST } from '@/app/api/webhooks/daytona/route';
import { getAgentSessionDetails } from './sessions.server';
import { prepareRepositoryReader } from '@/lib/github/app.server';
import { HttpError } from '@/lib/http.server';
import { restoreBackup, saveBackup } from './backup.server';
import { forgetToolbox } from './daytona';
import { reserveMachine } from './limits.server';
import {
  backupWorkspace,
  ensureMachine,
  sleepMachine,
  restoreWorkspace,
} from './machine.server';
import { keepRunAwake, syncSandbox } from './sandbox-sync.server';
import { checkUsageLimit } from './usage.server';

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  after: vi.fn(),
  project: {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  daytonaSandbox: { findUnique: vi.fn(), upsert: vi.fn() },
  $transaction: vi.fn(),
  invalidate: vi.fn(),
  acquire: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/server', () => ({ after: db.after }));
vi.mock('@/lib/github/app.server', () => ({
  prepareRepositoryReader: vi.fn(),
}));
vi.mock('./usage.server', () => ({ checkUsageLimit: vi.fn(async () => {}) }));
vi.mock('./limits.server', () => ({ reserveMachine: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: {} }));
vi.mock('./backup.server', () => ({
  saveBackup: vi.fn(),
  restoreBackup: vi.fn(),
  BackupTooLarge: class extends Error {},
}));
vi.mock('@/lib/prisma', () => ({ default: db }));
vi.mock('./machine-runtime', async original => ({
  ...(await original<typeof import('./machine-runtime')>()),
  usesDaytona: true,
}));
vi.mock('@/lib/project-chat/streams.server', () => ({
  chatStreams: async () => ({
    redis: {
      get: async () => null,
      del: db.invalidate,
      set: db.acquire,
      eval: async () => 1,
    },
  }),
}));

const provider = vi.hoisted(() => ({
  get: vi.fn(),
  findByName: vi.fn(),
  create: vi.fn(),
  secrets: { set: vi.fn() },
  currentApiKey: async () => ({
    context: { orgId: 'org' },
    projectId: 'provider-project',
  }),
}));
vi.mock('@daytona/sdk', () => ({
  Daytona: class {
    v2 = provider;
  },
}));
const api = provider.get;
const secret =
  'whsec_' + Buffer.from('test-only-webhook-signing-secret').toString('base64');
const project = {
  id: 'project',
  sandboxId: 'box',
  machineState: 'RUNNING' as const,
  bootStartedAt: new Date(0),
  machineCheckedAt: null,
  restorePending: false,
};
const name = 'agent-session-project';
function sandbox(state: string) {
  return {
    name,
    id: 'box',
    persistent: true,
    labels: { origin: name },
    state,
    process: { run: vi.fn().mockResolvedValue({ exitCode: 0 }) },
    stop: vi.fn(),
  };
}
function request(
  sign: boolean,
  type = 'v2.sandbox.status_changed',
  projectId = 'provider-project',
) {
  const body = JSON.stringify({
    type,
    organization_id: 'org',
    project_id: projectId,
    sandbox: { id: 'box', status: 'running' },
  });
  const now = new Date();
  const signature = new Webhook(secret).sign('delivery', now, body);
  return new Request('https://example.test/api/webhooks/daytona', {
    method: 'POST',
    body,
    headers: {
      'svix-id': 'delivery',
      'svix-timestamp': String(Math.floor(+now / 1000)),
      'svix-signature': sign ? signature : 'invalid',
    },
  }) as NextRequest;
}
beforeEach(() => {
  vi.stubEnv('DAYTONA_WEBHOOK_SECRET', secret);
  vi.stubEnv('DAYTONA_API_KEY', 'test-key');
  db.daytonaSandbox.findUnique.mockResolvedValue({ userId: 'owner' });
  db.project.findUnique.mockResolvedValue(project);
  db.project.findUniqueOrThrow.mockResolvedValue(project);
  db.acquire.mockResolvedValue('OK');
  db.project.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => {
  forgetToolbox(name);
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();

  vi.useRealTimers();
});

it('overlaps provisioning with issuing credentials and waits for the secret before publishing readiness', async () => {
  const id = 'fresh';
  const name = 'agent-session-' + id;
  const issue = Promise.withResolvers<string>();
  const applied = Promise.withResolvers<unknown>();
  const binding = { name, env: 'GH_TOKEN' };
  const sandbox = {
    name,
    id: 'new-box',
    createdAt: '2026-12-30T00:00:00.000Z',
    startedAt: '2026-12-30T00:00:00.147Z',
    getSecrets: vi
      .fn()
      .mockResolvedValueOnce({ secrets: [], etag: 'initial' })
      .mockReturnValueOnce(applied.promise),
    replaceSecrets: vi.fn().mockResolvedValue({ status: 'pending' }),
    persistent: true,
    labels: { origin: name },
    state: 'creating',
    wait: vi.fn(async () => {
      sandbox.state = 'started';
    }),
    process: { run: vi.fn().mockResolvedValue({ exitCode: 0 }) },
  };
  db.project.findUniqueOrThrow.mockResolvedValueOnce({
    machineState: 'NONE',
    sandboxId: null,
    userId: 'owner',
    repository: 'acme/app',
    cpus: 2,
    memoryGb: 4,
  });
  vi.mocked(prepareRepositoryReader).mockResolvedValueOnce(() => issue.promise);
  const saved = Promise.withResolvers<void>();
  db.$transaction.mockReturnValueOnce(saved.promise);
  provider.create.mockResolvedValueOnce(sandbox);
  const boot = ensureMachine(id);
  try {
    await vi.waitFor(() => expect(provider.create).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(sandbox.wait).toHaveBeenCalledOnce());
    issue.resolve('reader');
    await vi.waitFor(() => expect(provider.secrets.set).toHaveBeenCalledOnce());
    expect(provider.findByName).not.toHaveBeenCalled();
    expect(provider.secrets.set).toHaveBeenCalledWith(
      name,
      'reader',
      expect.objectContaining({ allowedDomains: ['github.com'] }),
    );
    expect(provider.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name,
        persistent: true,
        region: 'eu',
        resources: { cpu: 1, cpuMax: 1, memoryMib: 4096, memoryMaxMib: 4096 },
        lifecyclePolicy: expect.objectContaining({
          timeoutSeconds: 86400,
          onTimeout: 'stop',
          onIdleTimeout: 'stop',
          wakeOnRequest: false,
        }),
      }),
    );
    expect(db.daytonaSandbox.upsert).toHaveBeenCalled();
    saved.resolve();
    await vi.waitFor(() =>
      expect(sandbox.replaceSecrets).toHaveBeenCalledWith([binding], {
        ifMatch: 'initial',
      }),
    );
    expect(sandbox.process.run).toHaveBeenCalledOnce();
    expect(db.project.update).toHaveBeenCalledTimes(1);
  } finally {
    saved.resolve();
    applied.resolve({ status: 'applied', bindings: [binding] });
  }
  await expect(boot).resolves.toMatchObject({
    startup: { action: 'create', providerStartMs: 147 },
  });
  expect(db.project.update).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: { id, sandboxId: sandbox.id },
      data: expect.objectContaining({ machineState: 'RUNNING' }),
    }),
  );
});

it('reclaims an interrupted creation by name before attempting to allocate another sandbox', async () => {
  db.project.findUniqueOrThrow.mockResolvedValueOnce({
    ...project,
    userId: 'owner',
    machineState: 'BOOTING',
    sandboxId: null,
  });
  db.$transaction.mockResolvedValueOnce([]);
  provider.findByName.mockResolvedValueOnce([sandbox('started')]);
  await ensureMachine(project.id);
  expect(provider.findByName).toHaveBeenCalledWith(name);
  expect(db.project.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: project.id },
      data: expect.objectContaining({ sandboxId: project.sandboxId }),
    }),
  );
  expect(provider.create).not.toHaveBeenCalled();
});

it('checks repository access during the budget lookup without issuing credentials for a blocked wake', async () => {
  db.project.findUniqueOrThrow.mockResolvedValue({
    ...project,
    machineState: 'SLEEPING',
    userId: 'owner',
    repository: 'acme/app',
  });
  api.mockResolvedValueOnce(sandbox('stopped'));
  const budget = Promise.withResolvers<void>();
  vi.mocked(checkUsageLimit).mockReturnValueOnce(budget.promise);
  const issueToken = vi.fn();
  vi.mocked(prepareRepositoryReader).mockImplementationOnce(async () => {
    budget.reject(new HttpError(429, 'Monthly limit reached'));
    return issueToken;
  });
  await expect(ensureMachine(project.id)).rejects.toMatchObject({
    status: 429,
  });
  expect(prepareRepositoryReader).toHaveBeenCalledWith('owner', 'acme/app');
  expect(checkUsageLimit).toHaveBeenCalledWith('owner');
  expect(issueToken).not.toHaveBeenCalled();
  expect(reserveMachine).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledTimes(1);
});

it('bounds a webhook delivery even when Content-Length is absent', async () => {
  const oversized = new Request('https://example.test/api/webhooks/daytona', {
    method: 'POST',
    body: 'x'.repeat(64 * 1024 + 1),
  }) as NextRequest;
  expect((await POST(oversized, {})).status).toBe(413);
  expect(db.daytonaSandbox.findUnique).not.toHaveBeenCalled();
});

it('rejects forged deliveries and ignores sandboxes outside the account mapping', async () => {
  expect((await POST(request(false), {})).status).toBe(401);
  expect(db.daytonaSandbox.findUnique).not.toHaveBeenCalled();
  expect(
    (await POST(request(true, 'v2.sandbox.status_changed', 'other'), {}))
      .status,
  ).toBe(204);
  expect(db.daytonaSandbox.findUnique).not.toHaveBeenCalled();
  db.daytonaSandbox.findUnique.mockResolvedValueOnce(null);
  expect((await POST(request(true), {})).status).toBe(204);
  expect(api).not.toHaveBeenCalled();
});

it('acknowledges unrelated signed events without looking up any workspaces', async () => {
  expect((await POST(request(true, 'v2.sandbox.created'), {})).status).toBe(
    204,
  );
  expect(db.daytonaSandbox.findUnique).not.toHaveBeenCalled();
  expect(api).not.toHaveBeenCalled();
});

it('rechecks the current state after a status change and invalidates cached readiness', async () => {
  api.mockResolvedValueOnce(sandbox('stopped'));
  expect((await POST(request(true), {})).status).toBe(204);
  expect(db.project.updateMany).toHaveBeenCalledWith({
    where: project,
    data: expect.objectContaining({ machineState: 'SLEEPING' }),
  });
  expect(db.invalidate).toHaveBeenCalledOnce();
});

it('does not expose session details or schedule recovery for someone else’s project', async () => {
  db.project.findUnique.mockResolvedValue(null);
  db.$queryRaw.mockResolvedValue([]);
  await expect(
    getAgentSessionDetails('other', project.id, { opening: true }),
  ).rejects.toMatchObject({ status: 404 });
  expect(db.project.findUnique).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: project.id, userId: 'other' },
    }),
  );
  expect(db.after).not.toHaveBeenCalled();
});

it('repairs a missed sleep on session open without polling Daytona on detail refreshes', async () => {
  db.$queryRaw.mockResolvedValue([]);
  db.project.findUnique.mockResolvedValue({
    ...project,
    updatedAt: new Date(),
    user: { compactAt: null },
    cpus: 2,
    memoryGb: 4,
  });
  api.mockResolvedValueOnce(sandbox('stopped'));
  await getAgentSessionDetails('owner', project.id);
  expect(db.after).not.toHaveBeenCalled();
  await getAgentSessionDetails('owner', project.id, { opening: true });
  expect(api).not.toHaveBeenCalled();
  await db.after.mock.calls[0][0]();
  expect(api).toHaveBeenCalledExactlyOnceWith(project.sandboxId);
  expect(db.project.updateMany).toHaveBeenCalledWith({
    where: project,
    data: expect.objectContaining({ machineState: 'SLEEPING' }),
  });
});

it('distinguishes a missing workspace from a failed provider request or a stale check', async () => {
  api
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockRejectedValueOnce(new NotFoundError('missing'))
    .mockResolvedValueOnce(sandbox('stopped'));
  await expect(syncSandbox(project)).rejects.toThrow();
  expect(db.project.updateMany).not.toHaveBeenCalled();
  await expect(syncSandbox(project)).resolves.toBe('MISSING');
  db.project.updateMany.mockResolvedValueOnce({ count: 0 });
  expect(await syncSandbox(project)).toBeUndefined();
  expect(db.invalidate).toHaveBeenCalledTimes(1);
});

it('never exposes an interrupted restore as a running workspace', async () => {
  api.mockResolvedValueOnce(sandbox('started'));
  expect(await syncSandbox({ ...project, restorePending: true })).toBe(
    'MISSING',
  );
});

it('reuses the booted sandbox across keep-alives even after the toolbox cache expires', async () => {
  vi.useFakeTimers();
  const resetIdleTimer = vi.fn();
  api.mockResolvedValueOnce({ ...sandbox('started'), resetIdleTimer });
  await ensureMachine(project.id);
  const stop = keepRunAwake(project.id, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(245_000);
  expect(resetIdleTimer).toHaveBeenCalledTimes(5);
  expect(db.project.findUnique).not.toHaveBeenCalled();
  expect(db.project.findUniqueOrThrow).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledExactlyOnceWith(project.sandboxId);
  expect(provider.findByName).not.toHaveBeenCalled();
  stop?.();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(resetIdleTimer).toHaveBeenCalledTimes(5);
});

it('reacquires a failed handle on the next tick and reuses the replacement', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const failed = vi.fn().mockRejectedValue(new NotFoundError('missing'));
  const resetIdleTimer = vi.fn();
  provider.findByName
    .mockResolvedValueOnce([{ ...sandbox('started'), resetIdleTimer: failed }])
    .mockResolvedValueOnce([
      { ...sandbox('started'), id: 'replacement', resetIdleTimer },
    ]);
  const stop = keepRunAwake(project.id, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(120_000);
  stop?.();
  expect(failed).toHaveBeenCalledOnce();
  expect(provider.findByName).toHaveBeenCalledTimes(2);
  expect(resetIdleTimer).toHaveBeenCalledTimes(2);
});

it('resolves the sandbox once on a cold handoff and stops resetting it on cancellation', async () => {
  vi.useFakeTimers();
  const resetIdleTimer = vi.fn();
  provider.findByName.mockResolvedValueOnce([
    { ...sandbox('started'), resetIdleTimer },
  ]);
  const controller = new AbortController();
  const stop = keepRunAwake(project.id, controller.signal);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(provider.findByName).toHaveBeenCalledExactlyOnceWith(name);
  expect(resetIdleTimer).toHaveBeenCalledTimes(3);
  controller.abort();
  await vi.advanceTimersByTimeAsync(60_000);
  stop?.();
  expect(resetIdleTimer).toHaveBeenCalledTimes(3);
});

it('leaves a boot alone until the worker deadline and requires setup on a late start', async () => {
  const starting = {
    ...project,
    machineState: 'BOOTING' as const,
    bootStartedAt: new Date(),
  };
  expect(await syncSandbox(starting)).toBeUndefined();
  expect(api).not.toHaveBeenCalled();
  api.mockResolvedValueOnce(sandbox('started'));
  expect(await syncSandbox({ ...starting, bootStartedAt: new Date(0) })).toBe(
    'FAILED',
  );
});

it('requires setup after an interrupted boot even through intermediate provider states', async () => {
  const failed = {
    ...project,
    machineState: 'FAILED' as const,
    bootStartedAt: null,
  };
  for (const state of ['creating', 'stopped', 'starting', 'started']) {
    api.mockResolvedValueOnce(sandbox(state));
    expect(await syncSandbox(failed)).toBe('FAILED');
  }
  api.mockRejectedValueOnce(new NotFoundError('missing'));
  expect(await syncSandbox(failed)).toBe('MISSING');
  api.mockResolvedValueOnce(sandbox('started'));
  expect(await syncSandbox({ ...failed, machineState: 'MISSING' })).toBe(
    'FAILED',
  );
});

it('ignores a still-running observation during a stop but recovers an abandoned claim', async () => {
  const stopping = {
    ...project,
    machineState: 'STOPPING' as const,
    machineCheckedAt: new Date(),
  };
  api
    .mockResolvedValueOnce(sandbox('started'))
    .mockResolvedValueOnce(sandbox('started'));
  expect(await syncSandbox(stopping)).toBeUndefined();
  expect(db.project.updateMany).not.toHaveBeenCalled();
  expect(
    await syncSandbox({ ...stopping, machineCheckedAt: new Date(0) }),
  ).toBe('RUNNING');
});

it('records a confirmed stop even if the webhook never arrives', async () => {
  const running = sandbox('started');
  api.mockResolvedValueOnce(running);
  await sleepMachine(project.id);
  expect(running.stop).toHaveBeenCalledOnce();
  expect(db.project.updateMany).toHaveBeenCalledWith({
    where: { id: project.id, sandboxId: running.id, machineState: 'STOPPING' },
    data: expect.objectContaining({
      machineState: 'SLEEPING',
      bootStartedAt: null,
    }),
  });
});

it('cancels a quota stop if a run is admitted during the checkpoint', async () => {
  const running = sandbox('started');
  api.mockResolvedValueOnce(running);
  let idle = true;
  vi.mocked(saveBackup).mockImplementationOnce(async () => {
    idle = false;
  });
  await sleepMachine(project.id, async () => idle);
  expect(saveBackup).toHaveBeenCalledOnce();
  expect(running.stop).not.toHaveBeenCalled();
});

it('scopes a failed lease warning to the sandbox and snapshot observed before waiting', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const backupAt = new Date(0);
  db.project.findUnique.mockResolvedValueOnce({
    sandboxId: project.sandboxId,
    backupAt,
  });
  db.acquire.mockRejectedValueOnce(new Error('Lease timed out'));
  await backupWorkspace(project.id);
  expect(saveBackup).not.toHaveBeenCalled();
  expect(db.project.updateMany).toHaveBeenCalledWith({
    where: {
      id: project.id,
      machineState: 'RUNNING',
      restorePending: false,
      sandboxId: 'box',
      backupAt,
    },
    data: expect.objectContaining({ backupFailed: true }),
  });
});

it('denies a failed GitHub refresh without stopping a running workspace', async () => {
  const running = sandbox('started');
  db.project.findUniqueOrThrow.mockResolvedValueOnce({
    ...project,
    userId: 'owner',
    repository: 'acme/app',
  });
  api.mockResolvedValueOnce(running);
  provider.findByName.mockResolvedValueOnce([running]);
  vi.mocked(prepareRepositoryReader).mockRejectedValueOnce(
    new HttpError(403, 'Access denied'),
  );
  await expect(ensureMachine(project.id)).rejects.toMatchObject({
    status: 403,
  });
  expect(running.stop).not.toHaveBeenCalled();
  expect(db.project.update).not.toHaveBeenCalled();
  expect(db.project.updateMany).not.toHaveBeenCalled();
  expect(db.acquire).not.toHaveBeenCalled();
});

it('reuses the replacement after an interrupted restore and publishes readiness only after verification', async () => {
  const backupAt = new Date(100);
  const replacement = {
    ...sandbox('started'),
    id: 'replacement',
    labels: { origin: name, replaces: project.sandboxId },
  };
  db.project.findUniqueOrThrow.mockResolvedValueOnce({
    ...project,
    userId: 'owner',
    machineState: 'MISSING',
    backupAt,
  });
  provider.findByName.mockResolvedValueOnce([replacement]);
  const verified = Promise.withResolvers<void>();
  vi.mocked(restoreBackup).mockReturnValueOnce(verified.promise);
  const restoring = restoreWorkspace(project.id);
  try {
    await vi.waitFor(() => expect(restoreBackup).toHaveBeenCalledOnce());
    expect(db.project.update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sandboxId: replacement.id,
          restorePending: true,
        }),
      }),
    );
    expect(db.acquire).toHaveBeenCalledTimes(1);
    expect(provider.create).not.toHaveBeenCalled();
  } finally {
    verified.resolve();
  }
  await restoring;
  expect(db.project.update).toHaveBeenLastCalledWith({
    where: { id: project.id, sandboxId: replacement.id },
    data: expect.objectContaining({
      restorePending: false,
      machineState: 'RUNNING',
    }),
  });
});

it('does not resume or overwrite a different sandbox during recovery', async () => {
  db.project.findUniqueOrThrow.mockResolvedValueOnce({
    ...project,
    machineState: 'MISSING',
    backupAt: new Date(100),
  });
  const other = { ...sandbox('started'), id: 'other' };
  provider.findByName.mockResolvedValueOnce([other]);
  await expect(restoreWorkspace(project.id)).rejects.toMatchObject({
    status: 409,
  });
  expect(other.process.run).not.toHaveBeenCalled();
  expect(restoreBackup).not.toHaveBeenCalled();
  expect(other.stop).not.toHaveBeenCalled();
});
