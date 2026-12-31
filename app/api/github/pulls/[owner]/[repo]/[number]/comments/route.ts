import { z } from 'zod';

import {
  addConversationComment,
  createInlineComment,
  replyToInlineComment,
} from '@/lib/github/pull-request-review.server';
import { commitSha, pullRoute } from '@/lib/github/pull-route.server';
import { parseJson } from '@/lib/http.server';

const body = z.string().trim().min(1).max(65_536);
const commentSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('conversation'),
    body,
  }),
  z
    .strictObject({
      kind: z.literal('inline'),
      body,
      commitSha,
      path: z.string().min(1).max(4_096),
      line: z.int().positive(),
      side: z.enum(['additions', 'deletions']),
      startLine: z.int().positive().nullable().default(null),
      pending: z.boolean().default(true),
    })
    .refine(({ startLine, line }) => startLine === null || startLine <= line),
  z.strictObject({
    kind: z.literal('reply'),
    commentId: z.string().min(1).max(100),
    body,
  }),
]);

export const POST = pullRoute(async ({ request, userId, ref }) => {
  const payload = await parseJson(request, commentSchema, 'Invalid comment');
  if (payload.kind === 'conversation') {
    await addConversationComment(userId, ref, payload.body);
  } else if (payload.kind === 'reply') {
    await replyToInlineComment(userId, ref, payload.commentId, payload.body);
  } else {
    await createInlineComment(userId, ref, payload);
  }
  return new Response(null, { status: 204 });
});
