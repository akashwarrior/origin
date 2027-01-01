import { z } from 'zod';
import { parseJson, route } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { requireProject } from '@/lib/projects/access.server';

const receipt = z.strictObject({
  runId: z.string().min(1).max(128),
});

/** A background tab acknowledging an older snapshot cannot clear a newer result. */
export const POST = route(
  async (request, { params }: RouteContext<'/api/projects/[id]/read'>) => {
    const { project: { id: projectId } } = await requireProject(request, (await params).id);
    const { runId } = await parseJson(request, receipt);
    await prisma.project.updateMany({
      where: { id: projectId, unreadRunId: runId },
      data: { unreadRunId: null },
    });
    return new Response(null, { status: 204 });
  },
);
