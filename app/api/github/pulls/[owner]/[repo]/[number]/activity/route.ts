import { getPullRequestActivity } from '@/lib/github/pull-request-review.server';
import { pullRoute } from '@/lib/github/pull-route.server';
import { privateJson } from '@/lib/http.server';

export const GET = pullRoute(async ({ request, userId, ref }) => {
  return privateJson(await getPullRequestActivity(userId, ref, request.signal));
});
