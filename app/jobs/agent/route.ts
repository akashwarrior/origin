import { handleCallback } from '@vercel/queue';
import { z } from 'zod';

import { queuedRuns } from '@/lib/project-chat/queue.server';
import { consumeAgentJob } from '@/lib/project-chat/run.server';

export const maxDuration = 300;
const job = z.strictObject({ ticket: z.uuid() });
export const POST = handleCallback(
  async (message, metadata) => {
    if (!queuedRuns || metadata.topicName !== 'origin-agent') {
      return;
    }
    await consumeAgentJob(job.parse(message).ticket);
  },
  { visibilityTimeoutSeconds: maxDuration },
);
