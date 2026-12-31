import { z } from 'zod';

import { commitSha, pullRoute } from '@/lib/github/pull-route.server';
import {
  discardPendingReview,
  submitPullRequestReview,
} from '@/lib/github/pull-request-review.server';
import { parseJson } from '@/lib/http.server';

const submitSchema = z.strictObject({
  commitSha,
  event: z.enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']),
  body: z.string().max(65_536).nullable().default(null),
});

export const POST = pullRoute(async ({ request, userId, ref }) => {
  const payload = await parseJson(request, submitSchema, 'Invalid review');
  await submitPullRequestReview(userId, ref, payload);
  return new Response(null, { status: 204 });
});

export const DELETE = pullRoute(async ({ userId, ref }) => {
  await discardPendingReview(userId, ref);
  return new Response(null, { status: 204 });
});
