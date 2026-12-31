import { z } from 'zod';

import {
  getPullRequestSummary,
  updatePullRequestFields,
} from '@/lib/github/pull-request-review.server';
import { pullRoute } from '@/lib/github/pull-route.server';
import { parseJson, privateJson } from '@/lib/http.server';

const patchSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(256).optional(),
    body: z.string().max(65_536).optional(),
    draft: z.boolean().optional(),
  })
  .refine(patch => Object.keys(patch).length > 0);

export const GET = pullRoute(async ({ userId, ref, request }) => {
  return privateJson(await getPullRequestSummary(userId, ref, request.signal));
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
