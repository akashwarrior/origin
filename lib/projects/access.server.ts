import 'server-only';

import prisma from '@/lib/prisma';
import { HttpError, requireUserId } from '@/lib/http.server';

export function getOwnedProject(projectId: string, userId: string) {
  return prisma.project.findFirst({
    where: { id: projectId, userId },
    select: { id: true, machineState: true },
  });
}

export async function requireProject(request: Request, projectId: string) {
  const project = await getOwnedProject(
    projectId,
    await requireUserId(request),
  );
  if (!project) {
    throw new HttpError(404, 'Project not found');
  }
  return project;
}
