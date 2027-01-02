import { z } from 'zod';

import {
  decimalParam,
  HttpError,
  parseJson,
  parseSearchParams,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import {
  getChatHistory,
  getChatSnapshot,
} from '@/lib/project-chat/messages.server';
import {
  chatRequestSchema,
  startProjectChat,
} from '@/lib/project-chat/run.server';
import prisma from '@/lib/prisma';
import { recoverInterruptedRuns } from '@/lib/project-chat/runs.server';
import { recoverSubagents } from '@/lib/project-chat/subagents.server';
import {
  isSubagent,
  requireThread,
  threadQuery,
} from '@/lib/project-chat/threads.server';

export const maxDuration = 300;

const cursorSchema = threadQuery
  .extend({
    before: z.string().min(1).max(100).optional(),
    after: z.string().min(1).max(100).optional(),
    updatedAt: decimalParam.pipe(z.int().nonnegative().max(8.64e15)).optional(),
  })
  .refine(({ before, after, updatedAt }) =>
    after ? !before && updatedAt !== undefined : updatedAt === undefined,
  );

export const GET = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/chat'>) => {
    const { id } = await params;
    const userId = await requireUserId(request);
    const { thread: threadId, ...cursor } = parseSearchParams(
      request,
      cursorSchema,
    );
    if (cursor.before) {
      const history = await getChatHistory(
        userId,
        id,
        threadId ?? null,
        cursor.before,
      );
      return privateJson(history);
    }
    const thread = await requireThread(userId, id, threadId);
    if (await recoverInterruptedRuns(id)) {
      await recoverSubagents(id);
    }
    const snapshot = await getChatSnapshot(thread, cursor);
    return privateJson(snapshot);
  },
);

export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/chat'>) => {
    const userId = await requireUserId(request);
    const body = await parseJson(request, chatRequestSchema, 'Invalid message');
    const { thread: threadId } = parseSearchParams(request, threadQuery);
    const thread = await requireThread(userId, (await params).id, threadId);
    if (isSubagent(thread)) {
      throw new HttpError(400, "This conversation doesn't take messages.");
    }
    return startProjectChat(userId, thread, body, request.signal);
  },
);

// A queued follow-up supersedes the active request before the next turn can start.
export const PATCH = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/chat'>) => {
    const userId = await requireUserId(request);
    const { runId } = await parseJson(
      request,
      z.strictObject({ runId: z.uuid() }),
      'Invalid run ID',
    );
    const thread = await requireThread(userId, (await params).id);
    await prisma.chatRun.updateMany({
      where: {
        id: runId,
        threadId: thread.id,
        status: { in: ['RUNNING', 'FAILED'] },
      },
      data: { publishIntent: null },
    });
    return new Response(null, { status: 204 });
  },
);
