import { z } from 'zod';

import { compactAtSchema } from '@/ai/context/budget';
import {
  HttpError,
  parseJson,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { deleteWorkspace } from '@/lib/project-chat/workspace-owner.server';
import { projectRoute } from '@/lib/projects/access.server';
import { getAgentSessionDetails } from '@/lib/sessions/sessions.server';

const updateSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(120).optional(),
    pinned: z.boolean().optional(),
    compactAt: compactAtSchema.nullable().optional(),
  })
  .refine(patch => Object.keys(patch).length > 0);

export const GET = route(
  async (request, { params }: RouteContext<'/api/projects/[id]'>) => {
    const userId = await requireUserId(request);
    return privateJson(await getAgentSessionDetails(userId, (await params).id));
  },
);

export const PATCH = route(
  async (request, { params }: RouteContext<'/api/projects/[id]'>) => {
    const userId = await requireUserId(request);
    const { id } = await params;
    const { pinned, ...changes } = await parseJson(request, updateSchema);
    const { count } = await prisma.project.updateMany({
      where: { id, userId },
      data: {
        ...changes,
        ...(pinned !== undefined && { pinnedAt: pinned ? new Date() : null }),
        ...(Object.keys(changes).length > 0 && { updatedAt: new Date() }),
      },
    });
    if (!count) {
      throw new HttpError(404, 'Project not found');
    }
    return privateJson(await getAgentSessionDetails(userId, id));
  },
);

export const DELETE = projectRoute((_request, project) =>
  deleteWorkspace(project.id),
);
