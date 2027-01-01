import 'server-only';

import { commandOptions } from 'redis';
import { send } from '@vercel/queue';

import type { Inbox } from '@/ai/loop';
import { compressJson, decompressJson } from './compression';
import { chatStreams } from './streams.server';
import type { RunCheckpoint } from './run.server';

export const queuedRuns =
  process.env.NODE_ENV === 'production' && process.env.VERCEL === '1';

interface Job {
  runId: string;
  continuation: boolean;
  checkpoint?: RunCheckpoint;
}

const jobKey = (ticket: string) => 'origin:agent:job:' + ticket;
const inboxKey = (runId: string) => 'origin:agent:inbox:' + runId;
const RETENTION_SECONDS = 30 * 60;
// Allow for the time between reserving a run, publishing the ticket and delivery.
const TICKET_SECONDS = RETENTION_SECONDS + 60;
export const queueLease = () => new Date(Date.now() + TICKET_SECONDS * 1000);

// Keep model context out of queue messages. A ticket is single-use even on duplicate delivery.
// Replaying an interrupted shell command or PR operation could cause duplicate side effects.
export async function enqueue(job: Job) {
  const ticket = crypto.randomUUID();
  const [{ redis }, payload] = await Promise.all([
    chatStreams(),
    compressJson(job),
  ]);
  await redis.set(jobKey(ticket), payload, {
    EX: TICKET_SECONDS,
  });
  try {
    await send(
      'origin-agent',
      { ticket },
      { idempotencyKey: ticket, retentionSeconds: RETENTION_SECONDS },
    );
  } catch (error) {
    // A network timeout can occur after delivery. Only fail a run we still own.
    if (await redis.del(jobKey(ticket))) {
      throw error;
    }
  }
}

export async function claim(ticket: string): Promise<Job | null> {
  const { redis } = await chatStreams();
  const raw = await redis.getDel(
    commandOptions({ returnBuffers: true }),
    jobKey(ticket),
  );
  return raw ? ((await decompressJson(raw)) as Job) : null;
}

// The brief/report remains in Postgres until the receiving turn commits. Redis lets a
// different worker see it at the next step without waiting for that turn to finish.
export async function sendSteering(runId: string, id: string, content: string) {
  const { redis } = await chatStreams();
  await redis.eval(
    "redis.call('RPUSH',KEYS[1],ARGV[1]);return redis.call('EXPIRE',KEYS[1],ARGV[2])",
    {
      keys: [inboxKey(runId)],
      arguments: [JSON.stringify({ id, content }), String(RETENTION_SECONDS)],
    },
  );
}

export async function receiveSteering(runId: string, inbox: Inbox) {
  const { redis } = await chatStreams();
  const entries = (await redis.eval(
    "local values=redis.call('LRANGE',KEYS[1],0,-1);redis.call('DEL',KEYS[1]);return values",
    {
      keys: [inboxKey(runId)],
    },
  )) as string[];
  for (const raw of entries) {
    const { id, content } = JSON.parse(raw);
    inbox.steer(id, { role: 'user', content });
  }
}
