import { z } from 'zod';

import { HttpError, parseJson } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { sessionBusy } from '@/lib/project-chat/runs.server';
import { stopThreadTree } from '@/lib/project-chat/subagents.server';
import { threadSelect } from '@/lib/project-chat/threads.server';
import { claimIdleStop } from '@/lib/project-chat/workspace-owner.server';
import { projectRoute } from '@/lib/projects/access.server';
import {
  ensureMachine,
  restoreWorkspace,
  sleepMachine,
} from '@/lib/sessions/machine.server';

export const maxDuration = 300;

const actionSchema = z.strictObject({
  action: z.enum(['resume', 'stop', 'restore']),
});
const SETTLE_MS = 10_000;

async function stopSession(projectId: string) {
  const roots = await prisma.thread.findMany({
    where: { projectId, kind: { in: ['MAIN', 'SIDE'] } },
    select: threadSelect,
  });
  for (const thread of roots) {
    await stopThreadTree(thread);
  }

  const deadline = Date.now() + SETTLE_MS;
  while (await sessionBusy(projectId)) {
    if (Date.now() >= deadline) {
      throw new HttpError(
        409,
        'The agent is still stopping. Try again shortly.',
      );
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  await sleepMachine(projectId, async () => {
    if (!(await claimIdleStop({ id: projectId }))) {
      throw new HttpError(
        409,
        'A new run started. The machine is still running.',
      );
    }
    return true;
  });
}

export const POST = projectRoute(async (request, { id }) => {
  const { action } = await parseJson(request, actionSchema);
  switch (action) {
    case 'restore':
      await restoreWorkspace(id);
      break;
    case 'resume':
      await ensureMachine(id, request.signal);
      break;
    case 'stop':
      await stopSession(id);
      break;
  }
  return new Response(null, { status: 204 });
});
