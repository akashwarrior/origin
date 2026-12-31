import 'server-only';

import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { HttpError, requireUserId, route } from '@/lib/http.server';

import {
  parsePullRequestRef,
  type PullRequestRef,
} from './pull-request-review';

export const commitSha = z.string().regex(/^[0-9a-f]{40}$/i);

interface PullRequestContext {
  request: NextRequest;
  userId: string;
  ref: PullRequestRef;
}

export function pullRoute(
  handler: (context: PullRequestContext) => Promise<Response>,
) {
  return route(
    async (
      request,
      { params }: RouteContext<'/api/github/pulls/[owner]/[repo]/[number]'>,
    ) => {
      const userId = await requireUserId(request);
      const ref = parsePullRequestRef(await params);
      if (!ref) {
        throw new HttpError(400, 'Invalid pull request reference');
      }
      return handler({ request, userId, ref });
    },
  );
}
