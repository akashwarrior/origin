import { z } from "zod";

import { compactAtSchema } from "@/ai/context/budget";

import { parseJson, route } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import { requireProject } from "@/lib/projects/access.server";
import { deleteWorkspace } from "@/lib/project-chat/workspace-owner.server";
import { getSessionDetails } from "@/lib/sessions/sessions.server";

const updateSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  pinned: z.boolean().optional(),
  /** This session's compaction threshold; null follows the user's default. */
  compactAt: compactAtSchema.nullable().optional(),
});

export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]">) => {
  const project = await requireProject(request, (await params).id);
  return Response.json(await getSessionDetails(project.id), {
    headers: { "Cache-Control": "private, no-store" },
  });
});

export const PATCH = route(async (request, { params }: RouteContext<"/api/projects/[id]">) => {
  const project = await requireProject(request, (await params).id);
  const { title, pinned, compactAt } = await parseJson(request, updateSchema);
  await prisma.project.update({
    where: { id: project.id },
    data: {
      ...(title !== undefined && { title }),
      ...(compactAt !== undefined && { compactAt }),
      // Pinning isn't activity: the session keeps its place among recent sessions when unpinned.
      ...(pinned !== undefined && { pinnedAt: pinned ? new Date() : null, updatedAt: project.updatedAt }),
    },
  });
  return Response.json(await getSessionDetails(project.id));
});

/** Deletes the session, its machine and its stored attachments. */
export const DELETE = route(async (request, { params }: RouteContext<"/api/projects/[id]">) => {
  const project = await requireProject(request, (await params).id);
  return deleteWorkspace(project.id);
});
