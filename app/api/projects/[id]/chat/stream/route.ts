import { route } from '@/lib/http.server';
import { getActiveChatRunId } from '@/lib/project-chat/runs.server';
import {
  chatUnavailable,
  resumeChatStream,
} from '@/lib/project-chat/streams.server';
import { requireThread, threadParam } from '@/lib/project-chat/threads.server';
import { requireProject } from '@/lib/projects/access.server';

/** Resume a user or background turn from any app process. */
export const GET = route(
  async (
    request,
    { params }: RouteContext<'/api/projects/[id]/chat/stream'>,
  ) => {
    const { project } = await requireProject(request, (await params).id);
    const thread = await requireThread(project.id, threadParam(request));
    const run = await getActiveChatRunId(thread.id);
    if (!run) {
      return new Response(null, { status: 204 });
    }
    return resumeChatStream(run.id, request.signal).catch(chatUnavailable);
  },
);
