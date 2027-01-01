import { afterEach, expect, it, vi } from 'vitest';

import { emptyScorecard } from '@/ai/agent';
import { streamPrChat } from '@/lib/github/pr-chat.server';
import { startBackgroundRun } from '@/lib/project-chat/run.server';
import type { ThreadRef } from '@/lib/project-chat/threads.server';
import {
  checkpointUsage,
  monthlyUsage,
  recordUsage,
  usageLimitReached,
} from './usage.server';

const ledger = vi.hoisted(() => ({
  aggregate: vi.fn(async () => ({ _sum: { costUsd: 5 } })),
  groupBy: vi.fn(async () => [{ projectId: 'one' }]),
  upsert: vi.fn(),
}));
const machines = vi.hoisted(() => ({
  hosted: false,
  findMany: vi.fn(),
  prices: vi.fn(),
  after: vi.fn(),
  idle: vi.fn(),
  claim: vi.fn(),
  sleep: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/server', () => ({ after: machines.after }));
vi.mock('./machine.server', () => ({ sleepMachine: machines.sleep }));
vi.mock('@/lib/project-chat/streams.server', () => ({
  chatStreams: async () => ({ redis: {} }),
}));
vi.mock('@/lib/auth', () => ({ auth: {} }));
vi.mock('./machine-runtime', async original => ({
  ...(await original<typeof import('./machine-runtime')>()),
  get usesDaytona() {
    return machines.hosted;
  },
}));
vi.mock('./daytona', () => ({ daytonaPrices: machines.prices }));
vi.mock('@/lib/prisma', () => ({
  default: {
    project: {
      findUniqueOrThrow: async () => ({ userId: 'user' }),
      findMany: machines.idle,
    },
    $transaction: (work: (tx: unknown) => unknown) =>
      work({
        $queryRaw: async () => [{ machineState: 'RUNNING' }],
        project: { updateMany: machines.claim },
      }),
    usageRecord: ledger,
    daytonaSandbox: { findMany: machines.findMany },
  },
}));

afterEach(() => {
  vi.useRealTimers();
  machines.hosted = false;
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it("applies the same combined total to settings and spending checks, excluding other users' sandboxes", async () => {
  vi.stubEnv('MONTHLY_USAGE_LIMIT_USD', '50');
  machines.hosted = true;
  machines.findMany.mockResolvedValue([
    { organizationId: 'org', id: 'active' },
    { organizationId: 'org', id: 'deleted' },
  ]);
  machines.prices.mockResolvedValue(
    new Map([
      ['active', 20],
      ['deleted', 25],
      ['unrelated', 80],
    ]),
  );
  await expect(monthlyUsage('user')).resolves.toMatchObject({
    modelCostUsd: 5,
    daytonaCostUsd: 45,
    costUsd: 50,
    sessions: 1,
  });
  expect(ledger.groupBy).toHaveBeenCalledWith({
    by: ['projectId'],
    where: {
      userId: 'user',
      createdAt: { gte: expect.any(Date) },
      NOT: { projectId: { startsWith: 'pr:' } },
    },
  });
  expect(machines.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { userId: 'user' } }),
  );
  await expect(usageLimitReached('user')).resolves.toContain('$50.00');
});

it("checks only the owner's idle machines when the final step crosses the cap and rechecks before stopping", async () => {
  vi.stubEnv('MONTHLY_USAGE_LIMIT_USD', '5');
  machines.hosted = true;
  machines.findMany.mockResolvedValueOnce([]);
  const project = { id: 'one', sandboxId: 'box', bootStartedAt: new Date() };
  machines.idle.mockResolvedValueOnce([project]);
  machines.claim.mockResolvedValueOnce({ count: 0 });
  await recordUsage('owner', 'one', 'run', new Date(), {
    ...emptyScorecard(),
    steps: 1,
    costUsd: 5,
  });
  await machines.after.mock.calls[0][0]();
  const idle = {
    userId: 'owner',
    machineState: 'RUNNING',
    threads: {
      none: { runs: { some: expect.objectContaining({ status: 'RUNNING' }) } },
    },
  };
  expect(machines.idle).toHaveBeenCalledWith(
    expect.objectContaining({ where: idle }),
  );
  expect(machines.sleep).toHaveBeenCalledExactlyOnceWith(
    'one',
    expect.any(Function),
  );
  await expect(machines.sleep.mock.calls[0][1]()).resolves.toBe(false);
  expect(machines.claim).toHaveBeenCalledWith(
    expect.objectContaining({ where: { ...project, ...idle } }),
  );
});

it('blocks spending when a sandbox bill cannot be verified, without blocking local Docker', async () => {
  vi.stubEnv('MONTHLY_USAGE_LIMIT_USD', '50');
  machines.hosted = true;
  machines.findMany.mockResolvedValue([
    { organizationId: 'org', id: 'active' },
  ]);
  machines.prices.mockRejectedValueOnce(new Error('Analytics unavailable'));
  await expect(usageLimitReached('user')).rejects.toMatchObject({
    status: 503,
  });
  machines.hosted = false;
  await expect(usageLimitReached('user')).resolves.toBeNull();
  expect(machines.findMany).toHaveBeenCalledTimes(1);
});

it('blocks both background runs and PR chat before doing any model work at the cap', async () => {
  vi.stubEnv('MONTHLY_USAGE_LIMIT_USD', '5');
  const thread = { id: 'thread', projectId: 'project' } as ThreadRef;
  await expect(startBackgroundRun(thread)).rejects.toMatchObject({
    status: 429,
  });
  await expect(
    streamPrChat(
      'user',
      { owner: 'acme', repo: 'web', number: 1 },
      [],
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ status: 429 });
  expect(ledger.aggregate).toHaveBeenCalledTimes(2);
});

it("allows a long run until the user's combined monthly usage reaches the limit", async () => {
  vi.stubEnv('MONTHLY_USAGE_LIMIT_USD', '10');
  const start = new Date();
  const card = { ...emptyScorecard(), steps: 2, costUsd: 6 };
  ledger.aggregate.mockResolvedValueOnce({ _sum: { costUsd: 9 } });
  await checkpointUsage('u', 'p', 'r', start, card);

  ledger.aggregate.mockResolvedValueOnce({ _sum: { costUsd: 10 } });
  await expect(
    checkpointUsage('u', 'p', 'r', start, { ...card, steps: 3, costUsd: 7 }),
  ).rejects.toMatchObject({
    status: 429,
  });
  expect(ledger.upsert).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { runId_createdAt: { runId: 'r', createdAt: start } },
      create: expect.objectContaining({
        userId: 'u',
        projectId: 'p',
        runId: 'r',
        createdAt: start,
        costUsd: 7,
      }),
      update: expect.objectContaining({ costUsd: 7 }),
    }),
  );
});

it("charges only the new month's steps on repeated writes after a UTC rollover", async () => {
  const start = new Date('2026-12-31T23:59:59Z');
  const month = new Date('2027-01-01T00:00:00Z');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(month);
  const prior = {
    _sum: {
      inputTokens: 40n,
      outputTokens: 12n,
      cachedInputTokens: 5n,
      reasoningTokens: 4n,
      costUsd: 2,
    },
  };
  ledger.aggregate
    .mockResolvedValueOnce(prior)
    .mockResolvedValueOnce(prior)
    .mockResolvedValueOnce(prior);
  const card = {
    ...emptyScorecard(),
    inputTokens: 40,
    outputTokens: 12,
    cachedInputTokens: 5,
    reasoningTokens: 4,
    costUsd: 2,
  };
  await recordUsage('u', 'p', 'r', start, card);
  expect(ledger.upsert).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    await recordUsage('u', 'p', 'r', start, {
      ...card,
      inputTokens: 60,
      outputTokens: 30,
      costUsd: 3,
    });
  }
  expect(ledger.aggregate).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { runId: 'r', createdAt: { lt: month } },
    }),
  );
  const delta = {
    inputTokens: 20,
    outputTokens: 18,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    costUsd: 1,
  };
  expect(ledger.upsert).toHaveBeenCalledTimes(2);
  for (const [write] of ledger.upsert.mock.calls) {
    expect(write).toMatchObject({
      where: { runId_createdAt: { runId: 'r', createdAt: month } },
      create: { ...delta, createdAt: month },
      update: delta,
    });
  }
});
