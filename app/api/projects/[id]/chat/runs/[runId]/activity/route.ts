import { HttpError, route } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { workGroups, type ChatPart } from '@/lib/project-chat/activity';
import { requireProject } from '@/lib/projects/access.server';

/** A finished run's steps, by group as the chat shows them; a failed run's, as one group. */
export const GET = route(
  async (
    request,
    { params }: RouteContext<'/api/projects/[id]/chat/runs/[runId]/activity'>,
  ) => {
    const { id, runId } = await params;
    const { project } = await requireProject(request, id);
    const run = await prisma.chatRun.findFirst({
      where: {
        id: runId,
        thread: { projectId: project.id },
        status: { not: 'RUNNING' },
      },
      select: {
        failedActivity: true,
        responseMessage: { select: { parts: true } },
      },
    });
    if (!run) {
      throw new HttpError(404, 'Run not found');
    }
    const groups = run.responseMessage
      ? workGroups(run.responseMessage.parts as ChatPart[], runId)
      : [(run.failedActivity as ChatPart[] | null) ?? []];
    return Response.json(
      { groups },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  },
);
