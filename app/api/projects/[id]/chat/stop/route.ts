import { z } from 'zod';

import { parseJson, route } from '@/lib/http.server';
import { stopThreadTree } from '@/lib/project-chat/subagents.server';
import { requireThread, threadParam } from '@/lib/project-chat/threads.server';
import { requireProject } from '@/lib/projects/access.server';

const stopSchema = z.strictObject({ runId: z.uuid().optional() });

/**
 * Stops a thread (`?thread=`, the session's chat by default) and every subagent below it. A stopped
 * subagent tells its parent, which carries on without it.
 */
export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/chat/stop'>) => {
    const { project } = await requireProject(request, (await params).id);
    const { runId } = await parseJson(request, stopSchema, 'Invalid run ID');
    const thread = await requireThread(project.id, threadParam(request));
    await stopThreadTree(thread, runId);
    return new Response(null, { status: 204 });
  },
);
