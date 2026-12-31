import { z } from 'zod';

import { listRepositories } from '@/lib/github/repositories.server';
import {
  decimalParam,
  parseSearchParams,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';

const querySchema = z.object({
  page: decimalParam.pipe(z.int().positive()).default(1),
});

export const GET = route(async request => {
  const userId = await requireUserId(request);
  const { page } = parseSearchParams(
    request,
    querySchema,
    'Invalid repository page',
  );
  return privateJson(await listRepositories(userId, page, request.signal));
});
