import { z } from 'zod';

import {
  HttpError,
  parseSearchParams,
  requireUserId,
  route,
} from '@/lib/http.server';
import { listRepositories } from '@/lib/github/repositories.server';

const querySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
});

export const GET = route(async request => {
  const userId = await requireUserId(request);
  const { page } = parseSearchParams(
    request,
    querySchema,
    'Invalid repository page',
  );
  const result = await listRepositories(userId, page).catch(error => {
    if (error instanceof HttpError && error.status === 409) {
      return { repositories: [], nextPage: null };
    }
    throw error;
  });
  return Response.json(result, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
});
