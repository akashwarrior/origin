import { z } from 'zod';

import { pullRoute } from '@/lib/github/pull-route.server';
import { PR_CHAT_MESSAGE_LIMIT } from '@/lib/github/pull-request-review';
import { streamPrChat } from '@/lib/github/pr-chat.server';
import { parseJson } from '@/lib/http.server';

export const maxDuration = 120;

const chatSchema = z.strictObject({
  messages: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'assistant']),
        text: z.string().trim(),
      }),
    )
    .min(1)
    .max(PR_CHAT_MESSAGE_LIMIT),
});

export const POST = pullRoute(async ({ request, userId, ref }) => {
  const { messages } = await parseJson(
    request,
    chatSchema,
    'Invalid chat request',
  );
  const history = messages.filter(m => m.text);
  if (!history.length) {
    return Response.json({ error: 'Message is empty' }, { status: 400 });
  }
  return streamPrChat(userId, ref, history, request.signal);
});
