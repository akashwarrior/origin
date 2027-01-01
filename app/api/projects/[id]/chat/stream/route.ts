import { parseSearchParams, requireUserId, route } from '@/lib/http.server';
import { getActiveChatRunId } from '@/lib/project-chat/runs.server';
import {
  chatUnavailable,
  resumeChatStream,
} from '@/lib/project-chat/streams.server';
import { requireThread, threadQuery } from '@/lib/project-chat/threads.server';

/** Resume a user or background turn from any app process. */
export const GET = route(
  async (
    request,
    { params }: RouteContext<'/api/projects/[id]/chat/stream'>,
  ) => {
    const userId = await requireUserId(request);
    const { thread: threadId } = parseSearchParams(request, threadQuery);
    const thread = await requireThread(userId, (await params).id, threadId);
    const run = await getActiveChatRunId(thread.id);
    if (!run) {
      return new Response(null, { status: 204 });
    }
    return resumeChatStream(run.id, request.signal).catch(chatUnavailable);
  },
);
