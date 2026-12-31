import { z } from 'zod';

import { REVIEW_REPO_LIMIT } from '@/lib/github/pull-request-review';
import { listPullRequests } from '@/lib/github/pull-request-review.server';
import { isRepositoryName } from '@/lib/github/repository-name';
import {
  parseSearchParams,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';

const repository = z.string().max(200).refine(isRepositoryName);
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
    request.signal,
  );
  return privateJson(page);
});
