import 'server-only';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { send } from '@vercel/queue';
import { chatStreams } from './streams.server';
import type { RunCheckpoint } from './run.server';

export const queuedRuns =
  process.env.NODE_ENV === 'production' && process.env.VERCEL === '1';
type Job = { runId: string; checkpoint?: RunCheckpoint };
const compress = promisify(gzip);
const decompress = promisify(gunzip);
const key = (ticket: string) => 'origin:agent:job:' + ticket;
const retentionSeconds = 30 * 60;
// Allow for the time between reserving a run, publishing the ticket and delivery.
const ticketSeconds = retentionSeconds + 60;
export const queueLease = () => new Date(Date.now() + ticketSeconds * 1000);

// Keep model context out of queue messages. A ticket is single-use even on duplicate delivery.
// Replaying an interrupted shell command or PR operation could cause duplicate side effects.
export async function enqueue(job: Job) {
  const ticket = crypto.randomUUID();
  const [{ redis }, payload] = await Promise.all([
    chatStreams(),
    compress(JSON.stringify(job)),
  ]);
  await redis.set(key(ticket), payload.toString('base64'), {
    EX: ticketSeconds,
  });
  try {
    await send(
      'origin-agent',
      { ticket },
      { idempotencyKey: ticket, retentionSeconds },
    );
  } catch (error) {
    // A network timeout can occur after delivery. Only fail a run we still own.
    if (await redis.del(key(ticket))) {
      throw error;
    }
  }
}

export async function claim(ticket: string): Promise<Job | null> {
  const { redis } = await chatStreams();
  const raw = await redis.getDel(key(ticket));
  if (!raw) {
    return null;
  }
  const data = await decompress(Buffer.from(raw, 'base64'));
  return JSON.parse(data.toString());
}

// The brief/report remains in Postgres until the receiving turn commits. Redis lets a
// different worker see it at the next step without waiting for that turn to finish.
export async function sendSteering(runId: string, id: string, content: string) {
  const { redis } = await chatStreams();
  await redis.eval(
    "redis.call('RPUSH',KEYS[1],ARGV[1]);return redis.call('EXPIRE',KEYS[1],1800)",
    {
      keys: ['origin:agent:inbox:' + runId],
      arguments: [JSON.stringify({ id, content })],
    },
  );
}

export async function receiveSteering(
  runId: string,
  inbox: import('@/ai/loop').Inbox,
) {
  const { redis } = await chatStreams();
  const entries = (await redis.eval(
    "local values=redis.call('LRANGE',KEYS[1],0,-1);redis.call('DEL',KEYS[1]);return values",
    {
      keys: ['origin:agent:inbox:' + runId],
    },
  )) as string[];
  for (const raw of entries) {
    const { id, content } = JSON.parse(raw);
    inbox.steer(id, { role: 'user', content });
  }
}
