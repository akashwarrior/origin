import {
  HttpError,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import prisma from '@/lib/prisma';

export const GET = route(
  async (
    request,
    { params }: RouteContext<'/api/projects/[id]/chat/runs/[runId]/activity'>,
  ) => {
    const { id, runId } = await params;
    const userId = await requireUserId(request);
    const run = await prisma.chatRun.findFirst({
      where: {
        id: runId,
        thread: { projectId: id, project: { userId } },
        status: { not: 'RUNNING' },
      },
      select: { activity: true },
    });
    if (!run) {
      throw new HttpError(404, 'Run not found');
    }
    return privateJson({ parts: run.activity ?? [] });
  },
);
