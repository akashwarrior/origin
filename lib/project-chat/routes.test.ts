import { NextRequest } from 'next/server';
import { createResumableStreamContext } from 'resumable-stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { GET as list, POST as create } from '@/app/api/projects/route';
import { POST as power } from '@/app/api/projects/[id]/machine/route';
import {
  GET as chat,
  POST as submit,
  PATCH as revoke,
} from '@/app/api/projects/[id]/chat/route';
import { POST as stop } from '@/app/api/projects/[id]/chat/stop/route';
import {
  GET as browse,
  PUT as save,
} from '@/app/api/projects/[id]/files/route';
import { DELETE as remove } from '@/app/api/projects/[id]/route';
import { FileConflict } from '@/lib/sessions/container';
import { compressMessages, decompressMessages } from './compression';
import { chatSubmission } from './message';
import { assembleReply } from './messages.server';
import { fakeRedis } from './queue-fixture';
import { consumeAgentJob } from './run.server';
import {
  RUN_LEASE_MS,
  activeChatRun,
  recoverInterruptedRuns,
  registerChatRun,
  settleFailedRun,
} from './runs.server';
import { recoverSubagents } from './subagents.server';
import { retryWorkspaceCleanup } from './workspace-owner.server';

const mocks = vi.hoisted(() => ({
  updateRuns: vi.fn(),
  updateProject: vi.fn(),
  queryRaw: vi.fn(),
  count: vi.fn(),
  findRun: vi.fn(),
  conflicts: vi.fn(),
  updateThread: vi.fn(),
  removeProject: vi.fn(),
  removeMachine: vi.fn(),
  sleepMachine: vi.fn(),
  backupWorkspace: vi.fn(),
  deleteObjects: vi.fn(),
  write: vi.fn(),
  listProjects: vi.fn(),
  findThreads: vi.fn(),
  claimThread: vi.fn(),
  updateThreads: vi.fn(),
  createThread: vi.fn(),
  queued: false,
  after: vi.fn(),
  enqueue: vi.fn(),
  claim: vi.fn(),
  send: vi.fn(),
  begin: vi.fn(),
  environment: vi.fn(),
  createRun: vi.fn(),
  changeRuns: vi.fn(),
  lookupRun: vi.fn(),
  saveMessage: vi.fn(),
  saveCheckpoint: vi.fn(),
  updateMessage: vi.fn(),
  saveMessages: vi.fn(),
  latestMessage: vi.fn(),
  history: vi.fn(),
  runAgent: vi.fn(),
  chatStreams: vi.fn(),
  assets: vi.fn(),
  claimAssets: vi.fn(),
  cleanup: {
    create: vi.fn(),
    deleteMany: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock('server-only', () => ({}));
vi.mock('next/server', async original => ({
  ...(await original<typeof import('next/server')>()),
  after: mocks.after,
}));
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
      findMany: mocks.findThreads,
      findFirst: mocks.claimThread,
      updateMany: mocks.updateThreads,
      update: mocks.updateThread,
    },
    asset: { findMany: mocks.assets, updateMany: mocks.claimAssets },
    workspaceCleanup: mocks.cleanup,
    chatRun: {
      updateManyAndReturn: mocks.updateRuns,
      count: mocks.count,
      findFirst: mocks.findRun,
      findMany: mocks.conflicts,
      create: mocks.createRun,
      updateMany: mocks.changeRuns,
      findUnique: mocks.lookupRun,
    },
    contextCheckpoint: {
      findUnique: async () => null,
      upsert: mocks.saveCheckpoint,
      deleteMany: vi.fn(),
    },
    chatMessage: {
      create: mocks.saveMessage,
      createMany: mocks.saveMessages,
      update: mocks.updateMessage,
      findFirst: mocks.latestMessage,
    },
  };
  return { default: db };
});
vi.mock('@/lib/sessions/container', async original => ({
  ...(await original<typeof import('@/lib/sessions/container')>()),
  writeFile: mocks.write,
}));
vi.mock('@/lib/sessions/machine.server', () => ({
  removeMachine: mocks.removeMachine,
  sleepMachine: mocks.sleepMachine,
  backupWorkspace: mocks.backupWorkspace,
  WORKSPACE: '/workspace',
  ensureMachine: async () => ({ name: 'test', workspace: '/workspace' }),
  touchMachine: vi.fn(),
}));
vi.mock('@/lib/sessions/agent-environment.server', () => ({
  sessionAssets: () => ({}),
  sessionEnvironment: mocks.environment,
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
vi.mock('@vercel/queue', () => ({ send: mocks.send }));
vi.mock('@/lib/sessions/git.server', () => ({
  checkoutRepository: async () => {},
}));
vi.mock('./queue.server', async original => ({
  ...(await original<typeof import('./queue.server')>()),
  get queuedRuns() {
    return mocks.queued;
  },
  enqueue: mocks.enqueue,
  claim: mocks.claim,
  beginExecution: mocks.begin,
}));
vi.mock('./streams.server', async original => ({
  ...(await original<typeof import('./streams.server')>()),
  chatStreams: mocks.chatStreams,
}));

const params = Promise.resolve({ id: 'project' });
const id = 'af765191-6b3a-4d1b-880b-93eb75837a19';
const request = (method: string, body?: unknown) =>
  new NextRequest('https://example.test/api/projects/project', {
    method,
    body: JSON.stringify(body),
  });

beforeEach(() => {
  mocks.begin.mockResolvedValue(true);
  mocks.environment.mockReturnValue({ workspace: '/workspace' });
  mocks.claimThread.mockImplementation(({ where }) =>
    where.project?.userId === 'user' &&
    where.projectId === 'project' &&
    where.path === ''
      ? { id: 'main', kind: 'MAIN', projectId: 'project' }
      : null,
  );
  mocks.conflicts.mockResolvedValue([]);
  mocks.changeRuns.mockResolvedValue({ count: 1 });
  mocks.latestMessage.mockResolvedValue({ id: 'report' });
  mocks.history.mockImplementation(async () => [
    ...mocks.saveMessages.mock.calls.flatMap(([{ data }]) => data),
    ...mocks.saveMessage.mock.calls.map(([{ data }]) => data),
  ]);
  mocks.queryRaw.mockImplementation(([sql]: TemplateStringsArray) =>
    sql.includes('FROM "ChatMessage"')
      ? mocks.history()
      : [{ machineState: 'RUNNING' }],
  );
  mocks.updateThread.mockResolvedValue({ id: 'main', kind: 'MAIN' });
  mocks.findThreads.mockResolvedValue([]);
  mocks.assets.mockResolvedValue([
    { objectKey: 'project/image.jpg', createdAt: new Date(0) },
  ]);
});
afterEach(() => {
  vi.useRealTimers();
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

it('returns the saved session before the first queue delivery completes', async () => {
  mocks.queued = true;
  const delivery = Promise.withResolvers<void>();
  mocks.enqueue.mockReturnValue(delivery.promise);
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
  expect(run.submission.messages).toEqual([
    { ...thread.messages.create, role: 'user' },
  ]);
  expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith({
    runId: run.id,
    continuation: false,
  });
  delivery.resolve();
  await mocks.after.mock.calls[0][0];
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
  await mocks.after.mock.calls[0][0];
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

function mockChatTurn() {
  mocks.chatStreams.mockResolvedValue({
    context: {
      createNewResumableStream: (_id: string, open: () => ReadableStream) =>
        open(),
    },
  });
  mocks.createRun.mockResolvedValue({ createdAt: new Date() });
  mocks.runAgent.mockResolvedValue({
    text: 'Done',
    finishReason: 'stop',
    responseMessages: [],
  });
  return ['four', 'one', 'three', 'two'].map(id => ({
    id,
    role: 'user',
    parts: [{ type: 'text', text: id }],
  }));
}

it.each([
  ['Open a draft PR.', 'Stop before publishing.', null],
  ['Review this.', 'Open a draft PR.', 'DRAFT'],
])(
  'uses only the last queued request after "%s"',
  async (first, last, expected) => {
    const messages = mockChatTurn().slice(0, 2);
    messages[0].parts[0].text = first!;
    messages[1].parts[0].text = last!;
    const response = await submit(
      request('POST', { requestId: id, submission: { messages } }),
      { params },
    );
    await response.text();
    expect(mocks.createRun.mock.calls[0][0].data.publishIntent).toBe(expected);
  },
);

async function queueRun() {
  vi.useFakeTimers({ toFake: ['Date'] });
  mockChatTurn();
  const queue =
    await vi.importActual<typeof import('./queue.server')>('./queue.server');
  mocks.claim.mockImplementation(queue.claim);
  mocks.enqueue.mockImplementation(queue.enqueue);
  mocks.begin.mockImplementation(queue.beginExecution);
  mocks.chatStreams.mockResolvedValue({
    redis: fakeRedis(),
    context: {
      createNewResumableStream: (_: string, open: () => ReadableStream) =>
        open(),
    },
  });
  const saved = {
    id,
    threadId: 'main',
    createdAt: new Date(),
    status: 'RUNNING',
    publishIntent: 'DRAFT',
    targetMessage: { id: 'target', createdAt: new Date() },
    thread: {
      id: 'main',
      kind: 'MAIN',
      projectId: 'project',
      project: {
        repository: 'acme/app',
        userId: 'user',
        user: { compactAt: null, subagentDepth: 1 },
      },
    },
    leaseExpiresAt: queue.queueLease(),
  };
  mocks.findRun.mockImplementation(({ where }) => {
    const expired = saved.leaseExpiresAt <= new Date();
    if ((where.OR || where.AND) && !expired) {
      return null;
    }
    if (where.leaseExpiresAt?.gt && expired) {
      return null;
    }
    return { ...saved };
  });
  mocks.changeRuns.mockImplementation(async ({ where, data }) => {
    if (where.stopRequestedAt?.not === null || saved.status !== 'RUNNING') {
      return { count: 0 };
    }
    Object.assign(saved, data);
    return { count: 1 };
  });
  await queue.enqueue({ runId: id, continuation: false });
  return { saved, queue, ticket: mocks.send.mock.calls[0][1].ticket as string };
}

it.each([false, true])(
  'recovers a lost reservation once (checkpoint %s)',
  async paused => {
    const { queue, saved, ticket } = await queueRun();
    let lost = ticket;
    if (paused) {
      mocks.runAgent.mockResolvedValueOnce({
        paused: { progress: { messages: [] } },
      });
      await consumeAgentJob(ticket);
      expect(mocks.environment.mock.calls[0][3]).toMatchObject({
        intent: 'DRAFT',
        runId: id,
      });
      lost = mocks.send.mock.calls[1][1].ticket;
      const revoked = await revoke(request('PATCH', { runId: id }), { params });
      expect(revoked.status).toBe(204);
      expect(saved.publishIntent).toBeNull();
    }
    const abandoned = await queue.claim(lost);
    expect(abandoned?.runId).toBe(id);
    await consumeAgentJob(lost);
    expect(mocks.runAgent).toHaveBeenCalledTimes(paused ? 1 : 0);
    vi.setSystemTime(Date.now() + RUN_LEASE_MS + 1);
    await consumeAgentJob(lost);
    await consumeAgentJob(ticket);
    await consumeAgentJob(lost);
    expect(saved.status).toBe('COMMITTED');
    expect(mocks.runAgent).toHaveBeenCalledTimes(paused ? 2 : 1);
    if (paused) {
      expect(mocks.environment.mock.calls[1][3]).toBeUndefined();
      expect(mocks.runAgent.mock.calls[1][0].checkpoint.progress).toEqual({
        messages: [],
      });
    }
  },
);

it('expires an interrupted write and never replays the tool on redelivery', async () => {
  const { ticket, saved } = await queueRun();
  const started = Promise.withResolvers<void>();
  const lost = Promise.withResolvers<void>();
  const write = vi.fn(() => {
    started.resolve();
    return lost.promise;
  });
  mocks.runAgent.mockImplementation(async () => {
    await write();
    return { text: 'Done', finishReason: 'stop', responseMessages: [] };
  });
  const worker = consumeAgentJob(ticket);
  try {
    await started.promise;
    await consumeAgentJob(ticket);
    expect(saved.status).toBe('RUNNING');
    vi.setSystemTime(Date.now() + RUN_LEASE_MS + 1);
    await consumeAgentJob(ticket);
    expect(saved).toMatchObject({
      status: 'FAILED',
      leaseExpiresAt: null,
      error: expect.stringContaining('Check workspace changes'),
    });
    expect(mocks.updateThreads).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'IDLE' } }),
    );
    expect(write).toHaveBeenCalledOnce();
  } finally {
    lost.resolve();
    await worker;
  }
  expect(saved.status).toBe('FAILED');
});

it('stores four queued messages in order and gives the agent one turn', async () => {
  const messages = mockChatTurn();
  const response = await submit(
    request('POST', { requestId: id, submission: { messages } }),
    { params },
  );
  expect(response.status).toBe(200);
  await response.text();

  expect(mocks.createRun).toHaveBeenCalledTimes(1);
  expect(mocks.createRun.mock.calls[0][0].data).toMatchObject({
    targetMessageId: 'two',
    submission: { messages },
  });
  const stored = mocks.saveMessages.mock.calls[0][0].data;
  for (let i = 1; i < stored.length; i++) {
    expect(stored[i].createdAt.getTime()).toBeGreaterThan(
      stored[i - 1].createdAt.getTime(),
    );
  }
  expect(mocks.runAgent).toHaveBeenCalledTimes(1);
  expect(mocks.runAgent.mock.calls[0][0].messages).toEqual(
    messages.map(({ parts }) => ({ role: 'user', content: parts })),
  );
});

it('keeps the compacted prefix and the later steps separate from the full reply', async () => {
  const messages = mockChatTurn();
  const step = (text: string) => ({
    role: 'assistant',
    content: [{ type: 'text', text }],
  });
  const tail = step('After compaction');
  const responseMessages = [step('Before compaction'), tail];
  const finalMessages = [
    { role: 'user', origin: 'checkpoint', content: 'Summary' },
    tail,
  ];
  mocks.runAgent.mockResolvedValueOnce({
    text: 'Done',
    finishReason: 'stop',
    compacted: true,
    responseMessages,
    finalMessages,
  });
  const response = await submit(
    request('POST', { requestId: id, submission: { messages } }),
    { params },
  );
  await response.text();

  const reply = mocks.saveMessage.mock.calls[0][0].data;
  const checkpoint = mocks.saveCheckpoint.mock.calls[0][0].create;
  expect(checkpoint.throughMessageId).toBe(reply.id);
  expect(await decompressMessages(reply.modelParts)).toEqual(responseMessages);
  expect(await decompressMessages(checkpoint.checkpointMessages)).toEqual(
    finalMessages,
  );
});

it('saves expandable command output on its run and only a summary in chat', async () => {
  const messages = mockChatTurn();
  mocks.runAgent.mockImplementationOnce(async ({ write }) => {
    for (const toolCallId of ['a', 'b']) {
      write({ type: 'start-step' });
      write({
        type: 'tool-input-available',
        toolName: 'shell',
        toolCallId,
        input: { command: 'ls' },
      });
      write({
        type: 'tool-output-available',
        toolCallId,
        output: { exitCode: 0, output: 'log ' + toolCallId },
      });
      write({ type: 'finish-step' });
    }
    return { text: 'Done', finishReason: 'stop', responseMessages: [] };
  });
  const response = await submit(
    request('POST', { requestId: id, submission: { messages } }),
    { params },
  );
  await response.text();

  const reply = mocks.saveMessage.mock.calls[0][0].data;
  const { where, data } = mocks.changeRuns.mock.calls.find(
    ([query]) => query.data.status === 'COMMITTED',
  )![0];
  expect(where).toMatchObject({ status: 'RUNNING', stopRequestedAt: null });
  expect(data.responseMessageId).toBe(reply.id);
  expect(data.activity).toMatchObject([
    { toolCallId: 'a', output: { output: 'log a' } },
    { toolCallId: 'b', output: { output: 'log b' } },
  ]);
  expect(reply.parts).toContainEqual({
    type: 'data-steps',
    data: { runId: where.id, count: 2 },
  });
  expect(reply.parts).not.toContainEqual(
    expect.objectContaining({ type: 'tool-shell' }),
  );
});

it('stores only the project attachment metadata returned by the server', async () => {
  mockChatTurn();
  const asset = {
    id,
    filename: 'notes.txt',
    mediaType: 'text/plain',
    size: 52,
  };
  mocks.assets.mockResolvedValue([asset]);
  mocks.claimAssets.mockResolvedValue({ count: 1 });
  const url = '/api/assets/' + id;
  const message = {
    id: 'upload',
    role: 'user',
    parts: [
      {
        type: 'file',
        url,
        mediaType: 'image/png',
        size: 1,
        filename: 'other.png',
        providerMetadata: { unexpected: true },
      },
    ],
  };
  const response = await submit(
    request('POST', { requestId: id, submission: { messages: [message] } }),
    { params },
  );
  expect(response.status).toBe(200);
  await response.text();
  const file = {
    type: 'file',
    url,
    filename: 'notes.txt',
    mediaType: 'text/plain',
    size: 52,
  };
  expect(mocks.saveMessages.mock.calls[0][0].data[0].parts).toEqual([file]);
  expect(
    mocks.createRun.mock.calls[0][0].data.submission.messages[0].parts,
  ).toEqual([file]);
});

it('withholds a final reply when the worker loses its lease during save', async () => {
  const messages = mockChatTurn();
  mocks.changeRuns.mockResolvedValueOnce({ count: 0 });
  mocks.runAgent.mockImplementationOnce(async ({ write }) => {
    write({ type: 'start-step' });
    write({ type: 'text-start', id: 'reply' });
    write({ type: 'text-delta', id: 'reply', delta: 'Uncommitted reply' });
    write({ type: 'text-end', id: 'reply' });
    write({ type: 'finish-step' });
    return {
      text: 'Uncommitted reply',
      finishReason: 'stop',
      responseMessages: [],
    };
  });
  const response = await submit(
    request('POST', { requestId: id, submission: { messages } }),
    { params },
  );
  const stream = await response.text();
  expect(stream).toContain('"type":"error"');
  expect(stream).not.toContain('Uncommitted reply');
  expect(mocks.saveCheckpoint).not.toHaveBeenCalled();
});

it('resumes a saved reply without persisting startup labels', async () => {
  const previous = {
    id: 'prior',
    role: 'assistant' as const,
    parts: [{ type: 'text' as const, text: 'Checking' }],
  };
  const call = { toolName: 'shell', toolCallId: 'call' };
  const parts = await assembleReply(
    [
      { type: 'data-startup', data: 'Preparing workspace', transient: true },
      { type: 'start-step' },
      { type: 'tool-input-start', ...call },
      { type: 'tool-input-available', ...call, input: { command: 'ls' } },
      { type: 'tool-output-error', toolCallId: 'call', errorText: 'Denied' },
    ],
    previous,
  );
  expect(previous.parts).toHaveLength(1);
  expect(parts).toEqual([
    previous.parts[0],
    { type: 'step-start' },
    {
      type: 'tool-shell',
      toolCallId: 'call',
      state: 'output-error',
      input: { command: 'ls' },
      errorText: 'Denied',
    },
  ]);
});

it('submits only the current answers and resumes from the stored questions', async () => {
  mockChatTurn();
  const question = {
    type: 'tool-requestUserInput' as const,
    toolCallId: 'current',
    input: {
      questions: [
        {
          id: 'db',
          header: 'DB',
          question: 'Which database?',
          allowFreeText: true,
        },
      ],
    },
  };
  const output = { answers: [{ questionId: 'db', text: 'Postgres' }] };
  const answer = { ...question, state: 'output-available' as const, output };
  const submission = chatSubmission([
    {
      id: 'reply',
      role: 'assistant',
      parts: [
        { ...answer, toolCallId: 'earlier' },
        { type: 'text', text: 'Prior work' },
        { type: 'step-start' },
        answer,
      ],
    },
  ]);
  expect(submission).toEqual({
    messageId: 'reply',
    answers: [{ toolCallId: 'current', output }],
  });
  const stored = {
    id: 'reply',
    role: 'ASSISTANT',
    updatedAt: new Date(),
    parts: [{ type: 'step-start' }, { ...question, state: 'input-available' }],
  };
  mocks.latestMessage.mockResolvedValue(stored);
  mocks.history.mockResolvedValue([
    {
      id: stored.id,
      role: stored.role,
      modelParts: await compressMessages([]),
    },
  ]);
  const response = await submit(
    request('POST', { requestId: id, submission }),
    { params },
  );
  expect(response.status).toBe(200);
  await response.text();
  expect(mocks.runAgent.mock.calls[0][0].messages).toEqual([
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolName: 'requestUserInput',
          toolCallId: 'current',
          output: { type: 'json', value: output },
        },
      ],
    },
  ]);

  expect(mocks.updateMessage.mock.calls[0][0].data.parts).toContainEqual(
    answer,
  );
  const saved = mocks.createRun.mock.calls[0][0].data.submission;
  expect(saved).toEqual(submission);
  mocks.findRun.mockResolvedValueOnce({
    id,
    status: 'FAILED',
    targetMessageId: stored.id,
    submission: saved,
  });
  const retry = await submit(
    request('POST', { requestId: crypto.randomUUID(), retryRunId: id }),
    { params },
  );
  expect(retry.status).toBe(200);
  await retry.text();
  expect(mocks.runAgent.mock.calls[1][0].messages).toEqual(
    mocks.runAgent.mock.calls[0][0].messages,
  );
});

it('restores answers across a queued worker handoff without replaying the turn', async () => {
  mockChatTurn();
  const output = { answers: [{ questionId: 'db', text: 'Postgres' }] };
  const question = {
    type: 'tool-requestUserInput',
    toolCallId: 'call',
    state: 'input-available',
    input: { questions: [{ id: 'db', allowFreeText: true }] },
  };
  const text = { type: 'text', text: 'Prior work' };
  const target = {
    id: 'reply',
    parts: [text, question],
    createdAt: new Date(),
  };
  mocks.claim.mockResolvedValueOnce({ runId: id, continuation: true });
  mocks.findRun.mockImplementation(({ select }) => ({
    createdAt: new Date(),
    thread: {
      id: 'main',
      kind: 'MAIN',
      projectId: 'project',
      project: { userId: 'user', user: { compactAt: null, subagentDepth: 1 } },
    },
    targetMessage: select.targetMessage.select.parts
      ? target
      : { id: target.id },
    submission: {
      messageId: target.id,
      answers: [{ toolCallId: 'call', output }],
    },
  }));
  mocks.history.mockResolvedValue([
    {
      id: target.id,
      role: 'ASSISTANT',
      modelParts: await compressMessages([]),
    },
  ]);
  mocks.chatStreams.mockResolvedValue({
    redis: { set: vi.fn() },
    context: {
      createNewResumableStream: (_: string, open: () => ReadableStream) =>
        open(),
    },
  });
  const progress = {
    messages: [{ role: 'user', content: 'Compacted history' }],
  };
  mocks.runAgent.mockResolvedValueOnce({ paused: { progress } });
  await consumeAgentJob('first');
  expect(mocks.updateMessage).not.toHaveBeenCalled();
  const job = mocks.enqueue.mock.calls[0][0];
  expect(job.checkpoint.prepared).not.toHaveProperty('messages');
  mocks.claim.mockResolvedValueOnce(job);
  await consumeAgentJob('second');
  const resumed = mocks.runAgent.mock.calls[1][0];
  expect(resumed.checkpoint.progress).toEqual(progress);
  expect(resumed).not.toHaveProperty('messages');
  expect(mocks.history).toHaveBeenCalledOnce();
  expect(mocks.updateMessage).toHaveBeenCalledOnce();
  const { data, where } = mocks.updateMessage.mock.calls[0][0];
  expect(where.id).toBe(target.id);
  expect(data.parts.slice(0, 2)).toEqual([
    text,
    { ...question, state: 'output-available', output },
  ]);
  expect(await decompressMessages(data.modelParts)).toMatchObject([
    { role: 'tool', content: [{ output: { value: output } }] },
  ]);
});

it('rejects a continuation that only answers some of the stored questions', async () => {
  const question = {
    type: 'tool-requestUserInput',
    state: 'input-available',
    input: { questions: [{ id: 'choice', allowFreeText: true }] },
  };
  mocks.latestMessage.mockResolvedValue({
    id: 'questions',
    updatedAt: new Date(),
    parts: [
      { ...question, toolCallId: 'one' },
      { ...question, toolCallId: 'two' },
    ],
  });
  const submission = {
    messageId: 'questions',
    answers: [
      {
        toolCallId: 'one',
        output: { answers: [{ questionId: 'choice', text: 'Yes' }] },
      },
    ],
  };
  const response = await submit(
    request('POST', { requestId: id, submission }),
    { params },
  );
  expect(response.status).toBe(400);
  expect(mocks.createRun).not.toHaveBeenCalled();
});

it('identifies a repeated submission even if a newer turn is running', async () => {
  mocks.conflicts.mockResolvedValue([
    { id: 'current', requestId: crypto.randomUUID(), status: 'RUNNING' },
    { id: 'original', requestId: id, status: 'COMMITTED' },
  ]);
  const response = await submit(
    request('POST', {
      requestId: id,
      submission: { messages: mockChatTurn() },
    }),
    { params },
  );
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ runId: 'original' });
  expect(mocks.createRun).not.toHaveBeenCalled();
});

it.each([
  ['FAILED', null, null],
  ['STOPPED', 'PR', null],
  ['FAILED', 'PR', 'PR'],
] as const)(
  'retries a %s batch with saved permission %s without inserting its messages again',
  async (status, publishIntent, expected) => {
    const messages = mockChatTurn();
    messages[3].parts[0].text = 'Open a PR.';
    mocks.findRun.mockImplementation(({ select }) =>
      select.submission
        ? {
            id,
            status,
            publishIntent,
            targetMessageId: 'two',
            submission: { messages },
          }
        : null,
    );
    mocks.latestMessage.mockResolvedValue({ id: 'two' });
    mocks.history.mockResolvedValue(
      messages.map(message => ({ ...message, role: 'USER' })),
    );

    const response = await submit(
      request('POST', { requestId: crypto.randomUUID(), retryRunId: id }),
      { params },
    );
    expect(response.status).toBe(200);
    await response.text();

    expect(mocks.saveMessages).not.toHaveBeenCalled();
    expect(mocks.createRun.mock.calls[0][0].data.publishIntent).toBe(expected);
    expect(mocks.runAgent.mock.calls[0][0].messages).toHaveLength(4);
  },
);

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
    request('POST', { requestId: id, submission: { messages: [message] } }),
    { params },
  );
  expect(response.status).toBe(400);
  expect(mocks.createRun).not.toHaveBeenCalled();
});

it("backs up the previous worker's edits when a run is stopped between workers", async () => {
  mocks.claim.mockResolvedValueOnce({ runId: id, checkpoint: {} });
  mocks.findRun.mockResolvedValueOnce({
    thread: { id: 'main', kind: 'MAIN', projectId: 'project' },
    createdAt: new Date(),
    stopRequestedAt: new Date(),
  });
  await consumeAgentJob('ticket');
  expect(mocks.runAgent).not.toHaveBeenCalled();
  expect(mocks.backupWorkspace).toHaveBeenCalledExactlyOnceWith('project');
});

it('streams live updates but hands off only the compact replay without startup labels', async () => {
  mocks.claim.mockResolvedValueOnce({ runId: id });
  mocks.findRun.mockResolvedValue({
    thread: {
      id: 'main',
      kind: 'MAIN',
      projectId: 'project',
      project: { userId: 'user', user: { compactAt: null, subagentDepth: 1 } },
    },
    createdAt: new Date(),
  });
  let events!: ReadableStream<string>;
  mocks.chatStreams.mockResolvedValue({
    redis: { set: vi.fn() },
    context: {
      createNewResumableStream(
        _: string,
        create: () => ReadableStream<string>,
      ) {
        const [stream, copy] = create().tee();
        events = copy;
        return stream;
      },
    },
  });
  const usage = (used: number) => ({
    type: 'data-context-usage',
    id: 'context-usage',
    data: { used },
  });
  const step = (kind: 'text' | 'reasoning', ...deltas: string[]) => [
    { type: 'start-step' },
    { type: `${kind}-start`, id: kind },
    ...deltas.map(delta => ({ type: `${kind}-delta`, id: kind, delta })),
    { type: `${kind}-end`, id: kind },
    { type: 'finish-step' },
  ];
  const pending = {
    type: 'tool-input-start',
    toolName: 'shell',
    toolCallId: 'pending',
  };
  const updates = [
    ...step('reasoning', 'Checking ', 'files'),
    usage(10),
    ...step('text', 'Found ', 'it'),
    usage(20),
    { type: 'start-step' },
    pending,
  ];
  mocks.runAgent.mockImplementationOnce(async ({ write }) => {
    for (const update of updates) {
      write(update);
    }
    return { paused: { progress: { pending: { results: [] } } } };
  });
  await consumeAgentJob('ticket');

  const frames = await Array.fromAsync(events);
  const live = frames
    .filter(frame => frame.startsWith('data: {'))
    .map(frame => JSON.parse(frame.slice(6)));
  const status = live.filter(chunk => chunk.type === 'data-startup');
  expect(status.map(part => part.data)).toEqual([
    'Preparing workspace',
    'Preparing context',
    null,
  ]);
  expect(status.every(part => part.transient)).toBe(true);
  expect(
    live.slice(live.findIndex(chunk => chunk.type === 'start-step')),
  ).toEqual(updates.filter(chunk => !chunk.type.startsWith('text-')));
  const { chunks } = mocks.enqueue.mock.calls[0][0].checkpoint;
  expect(chunks).toEqual([
    expect.objectContaining({ type: 'data-activity' }),
    ...step('reasoning', 'Checking files'),
    usage(20),
    ...step('text', 'Found it'),
    { type: 'start-step' },
    pending,
  ]);

  const job = structuredClone(mocks.enqueue.mock.calls[0][0]);
  mocks.claim.mockResolvedValueOnce(job);
  mocks.runAgent.mockImplementationOnce(async ({ write }) => {
    write(usage(30));
    return { paused: { progress: { pending: { results: [] } } } };
  });
  await consumeAgentJob('second');
  const replay = (await Array.fromAsync(events)).join('');
  expect(replay).not.toContain('Found it');
  expect(replay).not.toContain('data-startup');
  expect(replay.match(/Checking files/g)).toHaveLength(1);
  expect(mocks.enqueue.mock.calls[1][0].checkpoint.chunks).toEqual(
    chunks.map((chunk: { type: string }) =>
      chunk.type === 'data-context-usage' ? usage(30) : chunk,
    ),
  );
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
  mocks.findRun.mockResolvedValueOnce({
    thread: {
      id: 'main',
      kind: 'MAIN',
      projectId: 'project',
      project: { userId: 'user', user: { compactAt: null, subagentDepth: 1 } },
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

it('skips run updates when no leases expired but still allows report recovery', async () => {
  expect(await recoverInterruptedRuns('healthy-project')).toBe(true);
  expect(mocks.changeRuns).not.toHaveBeenCalled();
});

it('settles a reserved subagent immediately when queue delivery fails', async () => {
  mocks.queued = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const child = {
    id: 'child',
    kind: 'EXPLORE',
    projectId: 'project',
    status: 'QUEUED',
  };
  mocks.findThreads.mockResolvedValueOnce([child]);
  mocks.claimThread.mockResolvedValue(child);
  mocks.createRun.mockResolvedValue({ createdAt: new Date() });
  mocks.enqueue.mockRejectedValue(new Error('Queue unavailable'));

  await recoverSubagents('project');

  expect(mocks.enqueue).toHaveBeenCalledOnce();
  expect(mocks.updateThread).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: { id: child.id },
      data: expect.objectContaining({
        status: 'FAILED',
        report: 'Could not queue the agent.',
      }),
    }),
  );
  expect(mocks.runAgent).not.toHaveBeenCalled();
});

it('only marks the session failed if recovery ended its latest main run', async () => {
  const main = { id, threadId: 'main', thread: { projectId: 'project' } };
  let latest = { id, status: 'RUNNING' };
  mocks.findRun.mockImplementation(({ select }) =>
    select.thread ? main : latest,
  );
  await settleFailedRun(id, 'Timeout');
  latest = { id: 'new', status: 'FAILED' };
  await settleFailedRun(id, 'Timeout');
  expect(mocks.updateProject).not.toHaveBeenCalled();
  latest = { id, status: 'FAILED' };
  await settleFailedRun(id, 'Timeout');
  expect(mocks.updateProject).toHaveBeenCalledExactlyOnceWith({
    where: { id: 'project', status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'FAILED', unreadRunId: id },
  });
});

it('ends a claimed job when the initial run lookup fails without replaying its tools', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.claim.mockResolvedValueOnce({ runId: id });
  mocks.findRun.mockRejectedValueOnce(new Error('transient DB failure'));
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
    projectId: 'project',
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
  mocks.claimThread.mockResolvedValue(main);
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
  expect(mocks.updateThread).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      where: { id: 'main' },
      data: { status: 'QUEUED' },
    }),
  );
  expect(activeChatRun('main')).toBeUndefined();
  mocks.findThreads.mockImplementation(({ where }) =>
    where.parentId ? [] : [queued],
  );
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
  expect(mocks.updateProject).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: 'project' },
      data: { status: 'COMPLETED', unreadRunId: runId },
    }),
  );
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

it('never sleeps a machine while a stopped run is still saving its work', async () => {
  vi.useFakeTimers();
  try {
    mocks.findRun.mockResolvedValue({ id });
    const response = power(request('POST', { action: 'stop' }), { params });
    await vi.advanceTimersByTimeAsync(10_500);
    expect((await response).status).toBe(409);
    expect(mocks.sleepMachine).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('refuses a manual stop when a run starts during the backup', async () => {
  mocks.findRun.mockResolvedValue(null);
  mocks.updateProject.mockResolvedValue({ count: 0 });
  mocks.sleepMachine.mockImplementation(async (_, claim) => claim());
  const response = await power(request('POST', { action: 'stop' }), { params });
  expect(response.status).toBe(409);
  expect(mocks.queryRaw).toHaveBeenCalledBefore(mocks.updateProject);
  expect(mocks.updateProject).toHaveBeenCalledWith({
    where: {
      id: 'project',
      threads: {
        none: {
          runs: {
            some: {
              status: 'RUNNING',
              leaseExpiresAt: { gt: expect.any(Date) },
            },
          },
        },
      },
    },
    data: { machineState: 'STOPPING', machineCheckedAt: expect.any(Date) },
  });
});

it('scopes a named thread to the authenticated owner and project before stopping it', async () => {
  const req = new NextRequest(
    'https://example.test/api/projects/project/chat/stop?thread=other',
    {
      method: 'POST',
      body: JSON.stringify({ runId: id }),
    },
  );
  expect((await stop(req, { params })).status).toBe(404);
  expect(mocks.claimThread).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { project: { userId: 'user' }, projectId: 'project', id: 'other' },
    }),
  );
  expect(mocks.updateRuns).not.toHaveBeenCalled();
});

it('requires the target run before cancelling a main conversation', async () => {
  const response = await stop(request('POST', {}), { params });
  expect(response.status).toBe(400);
  expect(mocks.updateRuns).not.toHaveBeenCalled();
});

it.each(['before=a&after=b&updatedAt=1', 'after=b', 'thread=a&thread=b'])(
  'rejects ambiguous or incomplete chat cursors (%s)',
  async query => {
    const req = new NextRequest(
      'https://example.test/api/projects/project/chat?' + query,
    );
    expect((await chat(req, { params })).status).toBe(400);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  },
);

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
    { name: 'test', workspace: '/workspace' },
    'app.ts',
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

it.each([
  'q=',
  'raw=1',
  'path=app.ts&q=test',
  'path=app.ts&path=other.ts',
  'path=src%2F..%2Fsecret',
])('rejects ambiguous file requests (%s)', async query => {
  const req = new NextRequest(
    'https://example.test/api/projects/project/files?' + query,
  );
  expect((await browse(req, { params })).status).toBe(400);
});

it('holds the project lock when checking whether deletion is safe', async () => {
  mocks.findRun.mockResolvedValue({ id });
  expect((await remove(request('DELETE'), { params })).status).toBe(409);
  expect(mocks.queryRaw).toHaveBeenCalledBefore(mocks.findRun);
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
