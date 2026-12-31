import { z } from 'zod';

import { commitSha, pullRoute } from '@/lib/github/pull-route.server';
import { MAX_GITHUB_FILE_PAGES } from '@/lib/github/pull-request-review';
import {
  getPullRequestFileContent,
  getPullRequestFiles,
} from '@/lib/github/pull-request-review.server';
import { parseSearchParams } from '@/lib/http.server';

const querySchema = z.union([
  z.strictObject({ path: z.string().min(1).max(4_096), sha: commitSha }),
  z.strictObject({
    base: commitSha,
    head: commitSha,
    page: z.coerce.number().int().min(1).max(MAX_GITHUB_FILE_PAGES),
  }),
]);

export const GET = pullRoute(async ({ request, userId, ref }) => {
  const query = parseSearchParams(request, querySchema, 'Invalid file query');
  if ('path' in query) {
    const content = await getPullRequestFileContent(
      userId,
      ref,
      query.path,
      query.sha,
    );
    return Response.json(
      { content },
      { headers: { 'Cache-Control': 'private, max-age=3600, immutable' } },
    );
  }
  return Response.json(
    await getPullRequestFiles(userId, ref, query, query.page),
    {
      headers: { 'Cache-Control': 'private, no-store' },
    },
  );
});
