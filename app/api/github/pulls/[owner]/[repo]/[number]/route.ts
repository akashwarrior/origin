import { z } from 'zod';

import { pullRoute } from '@/lib/github/pull-route.server';
import {
  getPullRequestSummary,
  updatePullRequestFields,
} from '@/lib/github/pull-request-review.server';
import { parseJson } from '@/lib/http.server';

const patchSchema = z.strictObject({
  title: z.string().trim().min(1).max(256).optional(),
  body: z.string().max(65_536).optional(),
  draft: z.boolean().optional(),
});

export const GET = pullRoute(async ({ userId, ref }) => {
  return Response.json(await getPullRequestSummary(userId, ref), {
    headers: { 'Cache-Control': 'private, no-store' },
  });
});

export const PATCH = pullRoute(async ({ request, userId, ref }) => {
  const patch = await parseJson(
    request,
    patchSchema,
    'Invalid pull request update',
  );
  await updatePullRequestFields(userId, ref, patch);
  return new Response(null, { status: 204 });
});
