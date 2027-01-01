import 'server-only';

import type { NextRequest } from 'next/server';
import { HttpError, requireSession, route } from '@/lib/http.server';
import prisma from '@/lib/prisma';

export function getOwnedProject(projectId: string, userId: string) {
  return prisma.project.findFirst({
    where: { id: projectId, userId },
    select: { id: true, machineState: true },
  });
}

export async function requireProject(request: Request, projectId: string) {
  const { user, session } = await requireSession(request);
  const project = await getOwnedProject(projectId, user.id);
  if (!project) {
    throw new HttpError(404, 'Project not found');
  }
  return { project, session };
}

type OwnedProject = Awaited<ReturnType<typeof requireProject>>;

export function projectRoute(
  handler: (
    request: NextRequest,
    project: OwnedProject['project'],
    session: OwnedProject['session'],
  ) => Promise<Response>,
) {
  return route(
    async (request, { params }: RouteContext<'/api/projects/[id]'>) => {
      const { project, session } = await requireProject(
        request,
        (await params).id,
      );
      return handler(request, project, session);
    },
  );
}
