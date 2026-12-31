import { z } from 'zod';

import { pullRoute } from '@/lib/github/pull-route.server';
import { VIEWED_PATH_LIMIT } from '@/lib/github/pull-request-review';
import { setFilesViewed } from '@/lib/github/pull-request-review.server';
import { parseJson } from '@/lib/http.server';

const viewedSchema = z.strictObject({
  paths: z.array(z.string().min(1).max(4_096)).min(1).max(VIEWED_PATH_LIMIT),
  viewed: z.boolean(),
});

export const PATCH = pullRoute(async ({ request, userId, ref }) => {
  const { paths, viewed } = await parseJson(
    request,
    viewedSchema,
    'Invalid viewed update',
  );
  await setFilesViewed(userId, ref, paths, viewed);
  return new Response(null, { status: 204 });
});
