import { z } from 'zod';

import { commitSha, pullRoute } from '@/lib/github/pull-route.server';
import { mergePullRequest } from '@/lib/github/pull-request-review.server';
import { parseJson } from '@/lib/http.server';

const mergeSchema = z.strictObject({
  sha: commitSha,
  method: z.enum(['squash', 'merge', 'rebase']).default('squash'),
});

export const POST = pullRoute(async ({ request, userId, ref }) => {
  const { method, sha } = await parseJson(
    request,
    mergeSchema,
    'Invalid merge options',
  );
  await mergePullRequest(userId, ref, sha, method);
  return new Response(null, { status: 204 });
});
