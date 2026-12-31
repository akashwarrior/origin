import { NextRequest } from 'next/server';
import { createResumableStreamContext } from 'resumable-stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { GET as list, POST as create } from '@/app/api/projects/route';
import { POST as submit } from '@/app/api/projects/[id]/chat/route';
import { consumeAgentJob } from './run.server';
import { POST as stop } from '@/app/api/projects/[id]/chat/stop/route';
import {
  GET as browse,
  PUT as save,
} from '@/app/api/projects/[id]/files/route';
import { DELETE as remove } from '@/app/api/projects/[id]/route';
import { FileConflict } from '@/lib/sessions/container';
import { activeChatRun, registerChatRun, settleFailedRun } from './runs.server';
import { recoverSubagents } from './subagents.server';
import { retryWorkspaceCleanup } from './workspace-owner.server';

const mocks = vi.hoisted(() => ({
  updateRuns: vi.fn(),
  updateProject: vi.fn(),
  endingRuns: vi.fn(),
  queryRaw: vi.fn(),
  count: vi.fn(),
  active: vi.fn(),
  updateThread: vi.fn(),
  removeProject: vi.fn(),
  removeMachine: vi.fn(),
  backupWorkspace: vi.fn(),
  deleteObjects: vi.fn(),
  write: vi.fn(),
  listProjects: vi.fn(),
  findThreads: vi.fn(),
  findThread: vi.fn(),
  claimThread: vi.fn(),
  updateThreads: vi.fn(),
  createThread: vi.fn(),
  queued: false,
  enqueue: vi.fn(),
  claim: vi.fn(),
  createRun: vi.fn(),
  changeRuns: vi.fn(),
  lookupRun: vi.fn(),
  saveMessage: vi.fn(),
  runAgent: vi.fn(),
  chatStreams: vi.fn(),
  assets: vi.fn(),
  cleanup: {
    create: vi.fn(),
    deleteMany: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: 'user' } }) } },
}));
vi.mock('@/lib/prisma', () => {
  const db = {
    $queryRaw: mocks.queryRaw,
    $transaction: (run: ((tx: unknown) => unknown) | Promise<unknown>[]) =>
      Array.isArray(run) ? Promise.all(run) : run(db),
    project: {
      update: mocks.updateProject,
      updateMany: mocks.updateProject,
      findFirst: async () => ({ id: 'project', machineState: 'RUNNING' }),
      findMany: mocks.listProjects,
      findUnique: async () => null,
      findUniqueOrThrow: async () => ({
        userId: 'user',
        compactAt: null,
        user: { compactAt: null },
      }),
      count: async () => 0,
      delete: mocks.removeProject,
    },
    thread: {
      count: async () => 0,
      create: mocks.createThread,
      findUniqueOrThrow: async () => ({
        id: 'main',
        kind: 'MAIN',
        projectId: 'project',
      }),
      findMany: mocks.findThreads,
      findUnique: mocks.findThread,
      findFirst: mocks.claimThread,
      updateMany: mocks.updateThreads,
      update: mocks.updateThread,
    },
    asset: { findMany: mocks.assets },
    workspaceCleanup: mocks.cleanup,
    chatRun: {
      findMany: mocks.endingRuns,
      updateManyAndReturn: mocks.updateRuns,
      count: mocks.count,
      findFirst: mocks.active,
      create: mocks.createRun,
      updateMany: mocks.changeRuns,
      findUnique: mocks.lookupRun,
      update: vi.fn(),
    },
    contextCheckpoint: { findUnique: async () => null },
    chatMessage: {
      create: mocks.saveMessage,
      findFirst: async () => ({ id: 'report' }),
      findMany: async () =>
        mocks.saveMessage.mock.calls.map(([{ data }]) => data),
    },
  };
  return { default: db };
});
vi.mock('@/lib/sessions/machine.server', () => ({
  removeMachine: mocks.removeMachine,
  backupWorkspace: mocks.backupWorkspace,
  writeMachineFile: mocks.write,
  WORKSPACE: '/workspace',
  ensureMachine: async () => ({ name: 'test', workspace: '/workspace' }),
  touchMachine: vi.fn(),
}));
vi.mock('@/lib/sessions/agent-environment.server', () => ({
  sessionEnvironment: () => ({ workspace: '/workspace' }),
}));
vi.mock('@/lib/sessions/session-context.server', () => ({
  buildSessionContext: vi.fn(),
}));
vi.mock('@/lib/sessions/limits.server', () => ({ checkFrequency: vi.fn() }));
vi.mock('@/lib/sessions/usage.server', () => ({
  checkUsageLimit: vi.fn(),
  recordUsage: async () => {},
}));
vi.mock('@/ai/agent', () => ({
  runAgent: mocks.runAgent,
  emptyScorecard: () => ({}),
}));
vi.mock('@/ai/trace-logger', () => ({
  TraceLogger: class {
    write() {}
    flush() {}
  },
}));
vi.mock('@/lib/storage', () => ({
  deleteStoredObjects: mocks.deleteObjects,
  UPLOAD_RECHECK_MS: 360_000,
}));
vi.mock('./queue.server', async original => ({
  ...(await original<typeof import('./queue.server')>()),
  get queuedRuns() {
    return mocks.queued;
  },
  enqueue: mocks.enqueue,
  claim: mocks.claim,
}));
vi.mock('./streams.server', () => ({ chatStreams: mocks.chatStreams }));

const params = Promise.resolve({ id: 'project' });
const id = 'af765191-6b3a-4d1b-880b-93eb75837a19';
const request = (method: string, body?: unknown) =>
  new NextRequest('https://example.test/api/projects/project', {
    method,
    body: JSON.stringify(body),
  });

beforeEach(() => {
  mocks.changeRuns.mockResolvedValue({ count: 1 });
  mocks.endingRuns.mockResolvedValue([]);
  mocks.queryRaw.mockResolvedValue([{ machineState: 'RUNNING' }]);
  mocks.updateThread.mockResolvedValue({ id: 'main', kind: 'MAIN' });
  mocks.findThreads.mockResolvedValue([]);
  mocks.assets.mockResolvedValue([
    { objectKey: 'project/image.jpg', createdAt: new Date(0) },
  ]);
});
afterEach(() => {
  mocks.queued = false;
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  { cpus: 5, memoryGb: 8 },
  { cpus: 4, memoryGb: 9 },
  { cpus: 2, memoryGb: 8 },
])('rejects unsupported machine sizes %o', async size => {
  const response = await create(
    request('POST', { machine: { system: 'debian-13', ...size } }),
    {},
  );
  expect(response.status).toBe(400);
});

it('queues the first text turn at session creation with a saved, retryable message', async () => {
  mocks.queued = true;
  mocks.createThread.mockImplementation(({ data }) => ({
    ...data,
    projectId: 'new-project',
  }));
  mocks.createRun.mockResolvedValue({ createdAt: new Date() });
  const response = await create(
    request('POST', { prompt: 'Review the diff' }),
    {},
  );
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: 'new-project' });
  const { data: thread } = mocks.createThread.mock.calls[0][0];
  const { data: run } = mocks.createRun.mock.calls[0][0];
  expect(thread.project.create).toMatchObject({
    userId: 'user',
    status: 'QUEUED',
    machineSystem: 'debian-13',
    cpus: 2,
    memoryGb: 4,
  });
  expect(thread.messages.create.parts).toEqual([
    { type: 'text', text: 'Review the diff' },
  ]);
  expect(run.threadId).toBe(thread.id);
  expect(run.targetMessageId).toBe(thread.messages.create.id);
  expect(run.submission.message).toEqual({
    ...thread.messages.create,
    role: 'user',
  });
  expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith({ runId: run.id });
});

it('opens the saved session for retry when its first queue delivery fails', async () => {
  mocks.queued = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.createThread.mockImplementation(({ data }) => ({
    ...data,
    projectId: 'new-project',
  }));
  mocks.createRun.mockResolvedValue({ createdAt: new Date() });
  mocks.enqueue.mockRejectedValue(new Error('Queue unavailable'));
  const response = await create(
    request('POST', { prompt: 'Review the diff' }),
    {},
  );
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: 'new-project' });
  expect(mocks.changeRuns).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: mocks.createRun.mock.calls[0][0].data.id,
      }),
      data: expect.objectContaining({ status: 'FAILED', leaseExpiresAt: null }),
    }),
  );
  expect(mocks.updateThreads).toHaveBeenCalledWith(
    expect.objectContaining({ data: { status: 'IDLE' } }),
  );
});

it("searches the user's sessions by title or ID and shows unread results on the matching session", async () => {
  const project = {
    id: 'project',
    title: 'Project',
    updatedAt: new Date(),
    pinnedAt: null,
    unreadRunId: null,
    status: 'QUEUED',
    machineState: 'NONE',
    machineSystem: 'debian-13',
    cpus: 8,
    memoryGb: 16,
  };
  mocks.listProjects.mockResolvedValue([
    project,
    { ...project, id: 'other', status: 'COMPLETED', unreadRunId: id },
  ]);
  vi.stubEnv('VERCEL', '1');
  const response = await list(
    new NextRequest('https://example.test/api/projects?query=proj'),
    {},
  );
  expect(response.status).toBe(200);
  expect(mocks.listProjects).toHaveBeenCalledOnce();
  expect(mocks.chatStreams).not.toHaveBeenCalled();
  expect(mocks.listProjects.mock.calls[0][0].where).toEqual({
    userId: 'user',
    OR: [
      { title: { contains: 'proj', mode: 'insensitive' } },
      { id: { contains: 'proj', mode: 'insensitive' } },
    ],
  });
  expect(await response.json()).toMatchObject({
    sessions: [
      {
        id: 'project',
        status: 'QUEUED',
        unreadRunId: null,
        machine: { cpus: 4, memoryGb: 8 },
      },
      { id: 'other', status: 'COMPLETED', unreadRunId: id },
    ],
  });
});

it('rejects a user message presented as a subagent report', async () => {
  const message = {
    id: 'message',
    role: 'user',
    parts: [{ type: 'text', text: 'hello' }],
    metadata: {
      kind: 'report',
      subagent: {
        threadId: 'child',
        name: 'Worker',
        title: 'Task',
        status: 'done',
      },
    },
  };
  const response = await submit(
    request('POST', { requestId: id, submission: { message } }),
    { params },
  );
  expect(response.status).toBe(400);
  expect(mocks.createRun).not.toHaveBeenCalled();
});

it("backs up the previous worker's edits when a run is stopped between workers", async () => {
  mocks.claim.mockResolvedValueOnce({ runId: id, checkpoint: {} });
  mocks.active.mockResolvedValueOnce({
    thread: { id: 'main', kind: 'MAIN', projectId: 'project' },
    createdAt: new Date(),
    stopRequestedAt: new Date(),
  });
  await consumeAgentJob('ticket');
  expect(mocks.runAgent).not.toHaveBeenCalled();
  expect(mocks.backupWorkspace).toHaveBeenCalledExactlyOnceWith('project');
});

it('closes a late chat stream if the worker loses its lease during startup', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.claim.mockResolvedValueOnce({ runId: id });
  const redis = { set: vi.fn() };
  const opening = Promise.withResolvers<void>();
  const context = {
    async createNewResumableStream(
      _: string,
      create: () => ReadableStream<string>,
    ) {
      await opening.promise;
      return create();
    },
  };
  mocks.chatStreams.mockResolvedValue({ redis, context });
  mocks.active.mockResolvedValueOnce({
    thread: {
      id: 'main',
      kind: 'MAIN',
      projectId: 'project',
      project: { userId: 'user' },
    },
    createdAt: new Date(),
  });
  const claimed = Promise.withResolvers<void>();
  mocks.changeRuns.mockImplementationOnce(async () => {
    claimed.resolve();
    return { count: 0 };
  });
  const worker = consumeAgentJob('ticket');
  await claimed.promise;
  expect(activeChatRun('main')).toBeDefined();
  opening.resolve();
  await worker;
  expect(activeChatRun('main')).toBeUndefined();
  expect(redis.set).not.toHaveBeenCalled();
  expect(mocks.runAgent).not.toHaveBeenCalled();
});

it('only marks the session failed if recovery ended its latest main run', async () => {
  mocks.endingRuns.mockResolvedValue([
    { id, threadId: 'main', thread: { projectId: 'project' } },
  ]);
  mocks.active
    .mockResolvedValueOnce({ id, status: 'RUNNING' })
    .mockResolvedValueOnce({ id: 'new', status: 'FAILED' })
    .mockResolvedValueOnce({ id, status: 'FAILED' });
  await settleFailedRun(id, 'Timeout');
  await settleFailedRun(id, 'Timeout');
  expect(mocks.updateProject).not.toHaveBeenCalled();
  await settleFailedRun(id, 'Timeout');
  expect(mocks.updateProject).toHaveBeenCalledExactlyOnceWith({
    where: { id: 'project', status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'FAILED', unreadRunId: id },
  });
});

it('ends a claimed job when the initial run lookup fails without replaying its tools', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.claim.mockResolvedValueOnce({ runId: id });
  mocks.active.mockRejectedValueOnce(new Error('transient DB failure'));
  mocks.lookupRun.mockResolvedValue({
    thread: { id: 'main', kind: 'MAIN' },
    createdAt: new Date(),
  });
  await consumeAgentJob('ticket');
  expect(mocks.changeRuns).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ id, status: 'RUNNING' }),
      data: expect.objectContaining({ status: 'FAILED', leaseExpiresAt: null }),
    }),
  );
  expect(mocks.updateThreads).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      where: expect.objectContaining({ id: 'main' }),
      data: { status: 'IDLE' },
    }),
  );
  expect(mocks.runAgent).not.toHaveBeenCalled();
});

it('keeps a report queued through Redis failures and executes it only once when recovery races', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const main = {
    id: 'main',
    projectId: 'project',
    kind: 'MAIN',
    status: 'IDLE',
    depth: 0,
  };
  const queued = { ...main, status: 'QUEUED' };
  const child = {
    id: 'child',
    reportId: 'report-one',
    kind: 'WORKER',
    path: '1',
    report: 'Ready to review',
    status: 'DONE',
  };
  mocks.findThreads
    .mockResolvedValueOnce([main])
    .mockResolvedValueOnce([child])
    .mockResolvedValueOnce([]);
  mocks.findThread.mockResolvedValueOnce(main);
  mocks.claimThread.mockResolvedValue({ id: 'main' });
  mocks.updateThreads.mockResolvedValue({ count: 1 });
  const subscribe = vi
    .fn()
    .mockRejectedValueOnce(new Error('Redis subscribe failed'))
    .mockResolvedValue(undefined);
  const unsubscribe = vi.fn().mockResolvedValue(undefined);
  const context = createResumableStreamContext({
    waitUntil: null,
    publisher: {
      connect: vi.fn(),
      get: vi.fn(),
      incr: vi.fn(),
      set: vi.fn().mockResolvedValue('OK'),
      publish: vi.fn(),
    },
    subscriber: { connect: vi.fn(), subscribe, unsubscribe },
  });
  mocks.chatStreams
    .mockRejectedValueOnce(new Error('Redis offline'))
    .mockResolvedValue({ context });

  await recoverSubagents('project');
  await vi.waitFor(() => expect(mocks.chatStreams).toHaveBeenCalledTimes(1));
  expect(mocks.updateThread).toHaveBeenCalledExactlyOnceWith({
    where: { id: 'main' },
    data: { status: 'QUEUED' },
  });
  expect(activeChatRun('main')).toBeUndefined();
  mocks.findThreads.mockResolvedValue([queued]);
  await recoverSubagents('project');
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
  expect(mocks.updateThreads).toHaveBeenCalledTimes(1);
  expect(mocks.createRun).not.toHaveBeenCalled();
  expect(mocks.runAgent).not.toHaveBeenCalled();
  expect(activeChatRun('main')).toBeUndefined();

  mocks.createRun.mockImplementation(async ({ data }) => ({
    id: data.id,
    createdAt: new Date(),
  }));
  mocks.runAgent.mockResolvedValue({
    text: 'Reviewed',
    finishReason: 'stop',
    responseMessages: [],
  });
  await Promise.all([recoverSubagents('project'), recoverSubagents('project')]);
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
  expect(mocks.saveMessage.mock.calls.map(([{ data }]) => data.role)).toEqual([
    'REPORT',
    'ASSISTANT',
  ]);
  expect(mocks.createRun).toHaveBeenCalledTimes(1);
  const runId = mocks.createRun.mock.calls[0][0].data.id;
  expect(subscribe.mock.calls[1][0]).toContain(runId);
  expect(mocks.runAgent).toHaveBeenCalledTimes(1);
  expect(mocks.updateProject).toHaveBeenCalledWith({
    where: { id: 'project' },
    data: { status: 'COMPLETED', unreadRunId: runId },
  });
  expect(JSON.stringify(mocks.runAgent.mock.calls[0][0].messages)).toContain(
    child.report,
  );
  // A second process may already have read the old queue entry before the first run committed.
  mocks.claimThread.mockResolvedValueOnce(null);
  await recoverSubagents('project');
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(2));
  expect(mocks.createRun).toHaveBeenCalledTimes(1);
  expect(mocks.runAgent).toHaveBeenCalledTimes(1);
  expect(activeChatRun('main')).toBeUndefined();
});

it('returns 409 for a late stop without touching a newer run or its children', async () => {
  const active = registerChatRun('main')!;
  active.run.id = 'new';
  try {
    mocks.updateRuns.mockResolvedValue([]);
    mocks.count.mockResolvedValue(1);
    const response = await stop(request('POST', { runId: id }), { params });
    expect(response.status).toBe(409);
    expect(mocks.updateRuns).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: expect.objectContaining({
          threadId: 'main',
          id,
          status: 'RUNNING',
          leaseExpiresAt: expect.anything(),
        }),
      }),
    );
    expect(mocks.updateThread).not.toHaveBeenCalled();
    expect(active.run.controller.signal.aborted).toBe(false);
  } finally {
    active.unregister();
  }
});

it('aborts only the controller that owns the stopped database run', async () => {
  const active = registerChatRun('main')!;
  active.run.id = id;
  try {
    mocks.updateRuns
      .mockResolvedValueOnce([{ id, threadId: 'main' }])
      .mockResolvedValueOnce([]);
    expect(
      (await stop(request('POST', { runId: id }), { params })).status,
    ).toBe(204);
    expect(active.run.controller.signal.aborted).toBe(true);
    expect(mocks.updateProject).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'STOPPED', unreadRunId: null },
      }),
    );
  } finally {
    active.unregister();
  }
});

it('requires a revision on browser saves and reports stale writes as conflicts', async () => {
  const file = { path: 'app.ts', content: 'edited' };
  expect((await save(request('PUT', file), { params })).status).toBe(400);
  expect(mocks.write).not.toHaveBeenCalled();
  mocks.write.mockRejectedValueOnce(new FileConflict('changed'));
  const revision = 'f'.repeat(64);
  expect(
    (await save(request('PUT', { ...file, revision }), { params })).status,
  ).toBe(409);
  expect(mocks.write).toHaveBeenCalledWith(
    'project',
    '/workspace/app.ts',
    'edited',
    expect.anything(),
    revision,
  );
});

it('rejects editor saves that would alias an absolute path or exceed the UTF-8 read limit', async () => {
  const revision = 'f'.repeat(64);
  for (const file of [
    { path: '/workspace-copy/app.ts', content: 'edited' },
    { path: 'app.ts', content: 'é'.repeat(1_048_577) },
  ]) {
    expect(
      (await save(request('PUT', { ...file, revision }), { params })).status,
    ).toBe(400);
  }
  expect(mocks.write).not.toHaveBeenCalled();
});

it.each(['q=', 'raw=1', 'path=app.ts&q=test'])(
  'rejects ambiguous file requests (%s)',
  async query => {
    const req = new NextRequest(
      'https://example.test/api/projects/project/files?' + query,
    );
    expect((await browse(req, { params })).status).toBe(400);
  },
);

it('holds the project lock when checking whether deletion is safe', async () => {
  mocks.active.mockResolvedValue({ id });
  expect((await remove(request('DELETE'), { params })).status).toBe(409);
  expect(mocks.queryRaw).toHaveBeenCalledBefore(mocks.active);
  expect(mocks.removeProject).not.toHaveBeenCalled();
  expect(mocks.removeMachine).not.toHaveBeenCalled();
});

it('rechecks recent uploads after a successful deletion in case a signed PUT arrives late', async () => {
  mocks.assets.mockResolvedValue([
    { objectKey: 'project/image.jpg', createdAt: new Date() },
  ]);
  const response = await remove(request('DELETE'), { params });
  expect(response.status).toBe(204);
  expect(mocks.deleteObjects).toHaveBeenCalledWith(['project/image.jpg']);
  expect(
    mocks.cleanup.create.mock.calls[0][0].data.retryAt.getTime(),
  ).toBeGreaterThan(Date.now() + 300_000);
  expect(mocks.cleanup.deleteMany).not.toHaveBeenCalled();
});

it('keeps a failed cleanup until one worker claims it and succeeds', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.deleteObjects.mockRejectedValueOnce(new Error('storage unavailable'));
  const response = await remove(request('DELETE'), { params });
  expect(response.status).toBe(202);
  expect(mocks.cleanup.create).toHaveBeenCalledBefore(mocks.removeProject);
  expect(mocks.cleanup.deleteMany).not.toHaveBeenCalled();
  const job = mocks.cleanup.create.mock.calls[0][0].data;
  mocks.cleanup.findMany.mockResolvedValue([job]);
  mocks.cleanup.updateMany
    .mockResolvedValueOnce({ count: 1 })
    .mockResolvedValueOnce({ count: 0 });
  await Promise.all([retryWorkspaceCleanup(), retryWorkspaceCleanup()]);
  expect(mocks.deleteObjects).toHaveBeenCalledTimes(2);
  expect(mocks.deleteObjects).toHaveBeenLastCalledWith(['project/image.jpg']);
  expect(mocks.cleanup.deleteMany).toHaveBeenCalledExactlyOnceWith({
    where: { projectId: 'project' },
  });
});
