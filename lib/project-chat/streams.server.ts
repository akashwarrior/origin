import 'server-only';

import { createClient } from 'redis';
import {
  createResumableStreamContext,
  type Publisher,
  type Subscriber,
} from 'resumable-stream';

import { UI_STREAM_HEADERS } from '@/ai/ui-stream';
import prisma from '@/lib/prisma';
import { liveRun } from './runs.server';
import { observeResumedStream } from './resumed-stream';

interface StreamConnection {
  redis: Pick<
    ReturnType<typeof createClient>,
    'eval' | 'set' | 'get' | 'getDel' | 'del'
  >;
  context: ReturnType<typeof createResumableStreamContext>;
  signal: AbortSignal;
}

const local = globalThis as typeof globalThis & {
  streamConnection?: Promise<StreamConnection>;
};

async function connectStreams(
  onDisconnect: () => void,
): Promise<StreamConnection> {
  const url = process.env.REDIS_URL;
  if (!url) {
    throw new Error('REDIS_URL is required for chat streaming');
  }
  const publisher = createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 5_000, reconnectStrategy: false },
  });
  const subscriber = publisher.duplicate();
  const disconnected = new AbortController();
  const { signal } = disconnected;
  const close = () => {
    if (signal.aborted) {
      return;
    }
    disconnected.abort();
    onDisconnect();
    void Promise.allSettled([publisher.disconnect(), subscriber.disconnect()]);
  };
  publisher.on('error', close).on('end', close);
  subscriber.on('error', close).on('end', close);
  try {
    await Promise.all([publisher.connect(), subscriber.connect()]);
    signal.throwIfAborted();
    const context = createResumableStreamContext({
      keyPrefix: 'chat',
      // The producer drains the stream itself. Subscription failures must not pin a function.
      waitUntil: null,
      publisher: {
        connect: () => publisher.connect(),
        get: async key => {
          try {
            return await publisher.get(key);
          } catch (error) {
            if (!signal.aborted) {
              throw error;
            }
            return null;
          }
        },
        incr: key => publisher.incr(key),
        set: async (key, value, options) => {
          try {
            return await publisher.set(key, value, options);
          } catch (error) {
            // Keep draining the original response after a Redis disconnect.
            if (value !== 'DONE') {
              throw error;
            }
            return undefined;
          }
        },
        publish: (channel, message) =>
          channel.includes(':request:')
            ? publisher.publish(channel, message)
            : publisher.publish(channel, message).catch(() => 0),
      } satisfies Publisher,
      subscriber: {
        connect: () => subscriber.connect(),
        subscribe: (channel, listener) =>
          subscriber.subscribe(channel, listener),
        unsubscribe: channel =>
          subscriber.unsubscribe(channel).catch(() => undefined),
      } satisfies Subscriber,
    });
    return { context, signal, redis: publisher };
  } catch (error) {
    close();
    throw error;
  }
}

export function chatStreams() {
  if (local.streamConnection) {
    return local.streamConnection;
  }
  const invalidate = () => {
    if (local.streamConnection === connection) {
      delete local.streamConnection;
    }
  };
  const connection = connectStreams(invalidate).catch(error => {
    invalidate();
    throw error;
  });
  local.streamConnection = connection;
  return connection;
}

export function streamResponse(stream: ReadableStream<string>) {
  return new Response(stream.pipeThrough(new TextEncoderStream()), {
    headers: UI_STREAM_HEADERS,
  });
}

export const streamKey = (runId: string) => 'origin:agent:stream:' + runId;

export async function resumeChatStream(
  runId: string,
  requestSignal: AbortSignal,
) {
  const { context, signal, redis } = await chatStreams();
  // Only a queued worker can replace the stream ID during a handoff.
  const streamId =
    process.env.NODE_ENV === 'production'
      ? ((await redis.get(streamKey(runId))) ?? runId)
      : runId;
  const stream = await observeResumedStream(
    context.resumeExistingStream(streamId),
    AbortSignal.any([signal, requestSignal]),
    {
      intervalMs: 5_000,
      isActive: async () =>
        Boolean(
          await prisma.chatRun.findFirst({
            where: { id: runId, ...liveRun() },
            select: { id: true },
          }),
        ),
    },
  );
  return stream ? streamResponse(stream) : new Response(null, { status: 204 });
}

export function chatUnavailable() {
  const message = process.env.REDIS_URL
    ? 'Chat streaming is unavailable. Try again shortly.'
    : 'Chat streaming needs Redis. Set REDIS_URL and restart the app.';
  return Response.json({ error: message }, { status: 503 });
}
