import { z } from 'zod';

import { listBranches } from '@/lib/github/repositories.server';
import { isRepositoryName } from '@/lib/github/repository-name';
import {
  decimalParam,
  HttpError,
  parseSearchParams,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';

const querySchema = z.object({
  page: decimalParam.pipe(z.int().positive()).default(1),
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
    const repository = `${owner}/${repo}`;
    if (!isRepositoryName(repository)) {
      throw new HttpError(400, 'Invalid repository');
    }
    return privateJson(
      await listBranches(userId, repository, page, request.signal),
    );
  },
);
