import { z } from 'zod';

import { resolveReviewThread } from '@/lib/github/pull-request-review.server';
import { pullRoute } from '@/lib/github/pull-route.server';
import { parseJson } from '@/lib/http.server';

const resolveSchema = z.strictObject({
  threadId: z.string().min(1).max(200),
  resolved: z.boolean(),
});

export const PATCH = pullRoute(async ({ request, userId, ref }) => {
  const { threadId, resolved } = await parseJson(
    request,
    resolveSchema,
    'Invalid thread update',
  );
  await resolveReviewThread(userId, ref, threadId, resolved);
  return new Response(null, { status: 204 });
});
