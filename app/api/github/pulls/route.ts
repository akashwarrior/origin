import { z } from 'zod';

import { isRepositorySegment } from '@/lib/github/repository-name';
import { REVIEW_REPO_LIMIT } from '@/lib/github/pull-request-review';
import { listPullRequests } from '@/lib/github/pull-request-review.server';
import { parseSearchParams, requireUserId, route } from '@/lib/http.server';

const repository = z
  .string()
  .max(200)
  .refine(value => {
    const parts = value.split('/');
    return parts.length === 2 && parts.every(isRepositorySegment);
  });
const querySchema = z.object({
  repos: z
    .string()
    .transform(value => value.split(','))
    .pipe(z.array(repository).min(1).max(REVIEW_REPO_LIMIT)),
  cursor: z.string().min(1).max(1024).optional(),
  state: z.enum(['open', 'closed']),
});

export const GET = route(async request => {
  const userId = await requireUserId(request);
  const { repos, state, cursor } = parseSearchParams(
    request,
    querySchema,
    'Invalid query',
  );
  const page = await listPullRequests(
    userId,
    repos,
    state,
    cursor,
    AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
  );
  return Response.json(page, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
});
