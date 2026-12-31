import { z } from 'zod';

import { isRepositorySegment } from '@/lib/github/repository-name';
import {
  HttpError,
  parseSearchParams,
  requireUserId,
  route,
} from '@/lib/http.server';
import { listBranches } from '@/lib/github/repositories.server';

const querySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
});

/** A repository's branches, its default branch first, for choosing where a session starts. */
export const GET = route(
  async (
    request,
    { params }: RouteContext<'/api/github/repos/[owner]/[repo]/branches'>,
  ) => {
    const userId = await requireUserId(request);
    const { page } = parseSearchParams(
      request,
      querySchema,
      'Invalid branch page',
    );
    const { owner, repo } = await params;
    if (!isRepositorySegment(owner) || !isRepositorySegment(repo)) {
      throw new HttpError(400, 'Invalid repository');
    }
    return Response.json(await listBranches(userId, `${owner}/${repo}`, page), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  },
);
