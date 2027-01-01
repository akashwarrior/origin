import { afterEach, expect, it, vi } from 'vitest';
import { enqueue, claim, queueLease } from './queue.server';

const { entries, send } = vi.hoisted(() => ({
  entries: new Map<string, { data: Buffer; expires: number }>(),
  send: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@vercel/queue', () => ({ send }));
vi.mock('./streams.server', () => ({
  chatStreams: async () => ({
    redis: {
      set: async (key: string, data: Buffer, { EX }: { EX: number }) =>
        entries.set(key, { data, expires: Date.now() + 1000 * EX }),
      getDel: async (_options: unknown, key: string) => {
        const data = entries.get(key);
        entries.delete(key);
        return data && data.expires > Date.now() ? data.data : null;
      },
      del: async (key: string) => Number(entries.delete(key)),
    },
  }),
}));
afterEach(() => {
  vi.useRealTimers();
  entries.clear();
  send.mockReset();
});

it('gives the run to exactly one worker on concurrent queue deliveries', async () => {
  const job = { runId: crypto.randomUUID(), continuation: true };
  await enqueue(job);
  const { ticket } = send.mock.calls[0][1];
  expect(JSON.stringify(send.mock.calls)).not.toContain(job.runId);
  const results = await Promise.all([claim(ticket), claim(ticket)]);
  expect(results).toEqual([job, null]);
});

it('discards undelivered work but recognizes a worker that received the job before a timeout', async () => {
  send.mockRejectedValueOnce(new Error('offline'));
  await expect(enqueue({ runId: 'one', continuation: false })).rejects.toThrow(
    'offline',
  );
  expect(entries.size).toBe(0);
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
  expect(await claim(ticket)).toEqual(job);
});
