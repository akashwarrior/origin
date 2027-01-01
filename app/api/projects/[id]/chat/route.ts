import { z } from 'zod';

import {
  HttpError,
  parseJson,
  parseSearchParams,
  route,
} from '@/lib/http.server';
import { getChatSnapshot } from '@/lib/project-chat/messages.server';
import {
  chatRequestSchema,
  startProjectChat,
} from '@/lib/project-chat/run.server';
import { recoverInterruptedRuns } from '@/lib/project-chat/runs.server';
import { recoverSubagents } from '@/lib/project-chat/subagents.server';
import {
  isSubagent,
  requireThread,
  threadParam,
} from '@/lib/project-chat/threads.server';
import { requireProject } from '@/lib/projects/access.server';

export const maxDuration = 300;

const cursorSchema = z.object({
  after: z.string().max(100).optional(),
  updatedAt: z.coerce.number().int().nonnegative().max(8.64e15).optional(),
});

export const GET = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/chat'>) => {
    const { project: { id } } = await requireProject(request, (await params).id);
    const cursor = parseSearchParams(request, cursorSchema);
    const [recovered, thread] = await Promise.all([
      recoverInterruptedRuns(id),
      requireThread(id, threadParam(request)),
    ]);
    if (recovered) {
      await recoverSubagents(id);
    }
    const snapshot = await getChatSnapshot(thread, cursor);
    return Response.json(snapshot, {
      headers: { 'Cache-Control': 'no-store' },
    });
  },
);

export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/chat'>) => {
    const { project: { id } } = await requireProject(request, (await params).id);
    const body = await parseJson(request, chatRequestSchema, 'Invalid message');
    const thread = await requireThread(id, threadParam(request));
    if (isSubagent(thread)) {
      throw new HttpError(400, "This conversation doesn't take messages.");
    }
    return startProjectChat(thread, body, request.signal);
  },
);
