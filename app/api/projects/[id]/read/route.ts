import { z } from 'zod';

import { parseJson } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { projectRoute } from '@/lib/projects/access.server';

const receipt = z.strictObject({
  runId: z.string().min(1).max(128),
});

/** A background tab acknowledging an older snapshot cannot clear a newer result. */
export const POST = projectRoute(async (request, project) => {
  const { runId } = await parseJson(request, receipt);
  await prisma.project.updateMany({
    where: { id: project.id, unreadRunId: runId },
    data: { unreadRunId: null },
  });
  return new Response(null, { status: 204 });
});
