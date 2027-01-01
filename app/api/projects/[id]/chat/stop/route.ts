import { z } from 'zod';

import {
  HttpError,
  parseJson,
  parseSearchParams,
  requireUserId,
  route,
} from '@/lib/http.server';
import { stopThreadTree } from '@/lib/project-chat/subagents.server';
import {
  isSubagent,
  requireThread,
  threadQuery,
} from '@/lib/project-chat/threads.server';

const stopSchema = z.strictObject({ runId: z.uuid().optional() });

export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/chat/stop'>) => {
    const userId = await requireUserId(request);
    const { runId } = await parseJson(request, stopSchema, 'Invalid run ID');
    const { thread: threadId } = parseSearchParams(request, threadQuery);
    const thread = await requireThread(userId, (await params).id, threadId);
    // Only the subagent control targets an entire thread without a run ID.
    if (!runId && !isSubagent(thread)) {
      throw new HttpError(
        400,
        'A run ID is required to stop this conversation.',
      );
    }
    await stopThreadTree(thread, runId);
    return new Response(null, { status: 204 });
  },
);
