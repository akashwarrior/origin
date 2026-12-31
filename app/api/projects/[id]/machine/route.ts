import { z } from 'zod';

import { parseJson, route } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { requireProject } from '@/lib/projects/access.server';
import { sessionBusy } from '@/lib/project-chat/runs.server';
import { stopThreadTree } from '@/lib/project-chat/subagents.server';
import { threadSelect } from '@/lib/project-chat/threads.server';
import {
  ensureMachine,
  restoreWorkspace,
  sleepMachine,
} from '@/lib/sessions/machine.server';

export const maxDuration = 300;

const actionSchema = z.strictObject({
  action: z.enum(['resume', 'stop', 'restore']),
});

/** How long stopped runs get to save what they did before the machine shuts down. */
const SETTLE_MS = 10_000;

/**
 * Resumes the session's machine (creating it if needed), or stops the session: every agent at work
 * in it (the session's chat with its subagents, and side chats), then the machine.
 */
export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/machine'>) => {
    const project = await requireProject(request, (await params).id);
    const { action } = await parseJson(request, actionSchema);
    if (action === 'restore') {
      await restoreWorkspace(project.id);
      return new Response(null, { status: 204 });
    }
    if (action === 'resume') {
      await ensureMachine(project.id, request.signal);
      return new Response(null, { status: 204 });
    }
    const roots = await prisma.thread.findMany({
      where: { projectId: project.id, kind: { in: ['MAIN', 'SIDE'] } },
      select: threadSelect,
    });
    for (const thread of roots) {
      await stopThreadTree(thread);
    }
    for (
      let waited = 0;
      waited < SETTLE_MS && (await sessionBusy(project.id));
      waited += 250
    ) {
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    await sleepMachine(project.id);
    return new Response(null, { status: 204 });
  },
);
