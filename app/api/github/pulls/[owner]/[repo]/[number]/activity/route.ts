import { pullRoute } from '@/lib/github/pull-route.server';
import { getPullRequestActivity } from '@/lib/github/pull-request-review.server';

export const GET = pullRoute(async ({ userId, ref }) => {
  return Response.json(await getPullRequestActivity(userId, ref), {
    headers: { 'Cache-Control': 'private, no-store' },
  });
});
