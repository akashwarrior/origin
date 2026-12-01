import "server-only";

import prisma from "@/lib/prisma";
import { HttpError, requireUserId } from "@/lib/http.server";

export function getOwnedProject(projectId: string, userId: string) {
  return prisma.project.findFirst({
    where: { id: projectId, userId },
    select: { id: true, userId: true, title: true, machineState: true, updatedAt: true },
  });
}

/** The signed-in user's project, or null when there is no session or the project is not theirs. */
export async function requireProject(request: Request, projectId: string) {
  const project = await getOwnedProject(projectId, await requireUserId(request));
  if (!project) throw new HttpError(404, "Project not found");
  return project;
}
