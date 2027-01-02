import { afterEach, expect, it, vi } from 'vitest';
import { enqueue, claim, queueLease, beginExecution } from './queue.server';
import { fakeRedis } from './queue-fixture';

const { send } = vi.hoisted(() => ({
  send: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({
  default: { chatRun: { findFirst: async () => null } },
}));
vi.mock('@vercel/queue', () => ({ send }));
const redis = fakeRedis();
vi.mock('./streams.server', () => ({ chatStreams: async () => ({ redis }) }));
afterEach(() => {
  vi.useRealTimers();
  redis.entries.clear();
  send.mockReset();
});

it('gives the run to exactly one worker on concurrent queue deliveries', async () => {
  const job = { runId: crypto.randomUUID(), continuation: true };
  await enqueue(job);
  const { ticket } = send.mock.calls[0][1];
  expect(JSON.stringify(send.mock.calls)).not.toContain(job.runId);
  const results = await Promise.all([claim(ticket), claim(ticket)]);
  expect(results.filter(Boolean)).toEqual([expect.objectContaining(job)]);
  const winner = results.find(Boolean)!;
  expect(await beginExecution(ticket, 'other', job.runId)).toBe(false);
  expect(await beginExecution(ticket, winner.owner, job.runId)).toBe(true);
  expect(await claim(ticket)).toBeNull();
});

it('discards undelivered work but recognizes a worker that received the job before a timeout', async () => {
  send.mockRejectedValueOnce(new Error('offline'));
  await expect(enqueue({ runId: 'one', continuation: false })).rejects.toThrow(
    'offline',
  );
  expect(redis.entries.size).toBe(0);
  send.mockImplementationOnce(async (_topic, { ticket }) => {
    await claim(ticket);
    throw new Error('timeout');
  });
  await expect(
    enqueue({ runId: 'two', continuation: false }),
  ).resolves.toBeUndefined();
});

it('can resume a delayed job through the end of the queue delivery window', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const lease = queueLease();
  const job = { runId: crypto.randomUUID(), continuation: true };
  vi.setSystemTime(Date.now() + 5000);
  await enqueue(job);
  const [, { ticket }, { retentionSeconds }] = send.mock.calls[0];
  vi.setSystemTime(Date.now() + retentionSeconds * 1000 - 1);
  expect(lease.getTime()).toBeGreaterThan(Date.now());
  expect(await claim(ticket)).toMatchObject(job);
});
