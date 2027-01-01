import { z } from 'zod';

import {
  parseJson,
  privateJson,
  requireUserId,
  route,
} from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { SIDE_CHAT_TITLE } from '@/lib/project-chat/protocol';
import { requireThread } from '@/lib/project-chat/threads.server';
import { projectRoute } from '@/lib/projects/access.server';

const openSchema = z.strictObject({
  resume: z.boolean().optional(),
  title: z.string().trim().min(1).max(120).optional(),
  branchLabel: z.string().trim().min(1).max(300).optional(),
});

const conversations = { kind: 'SIDE', messages: { some: {} } } as const;

export const GET = projectRoute(async (_request, project) => {
  const sideChats = await prisma.thread.findMany({
    where: { projectId: project.id, ...conversations },
    orderBy: { createdAt: 'desc' },
    select: { id: true, title: true, createdAt: true },
  });
  return privateJson({ sideChats });
});

export const POST = route(
  async (
    request,
    { params }: RouteContext<'/api/projects/[id]/side-chats'>,
  ) => {
    const userId = await requireUserId(request);
    const { id: projectId } = await params;
    const { resume, title, branchLabel } = await parseJson(request, openSchema);
    if (resume) {
      const latest = await prisma.thread.findFirst({
        where: { projectId, project: { userId }, ...conversations },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, title: true },
      });
      if (latest) {
        return privateJson(latest);
      }
    }
    const main = await requireThread(userId, projectId);
    const sideChat = await prisma.thread.create({
      data: {
        projectId,
        kind: 'SIDE',
        parentId: main.id,
        path: `side-${crypto.randomUUID()}`,
        title: title ?? SIDE_CHAT_TITLE,
        branchLabel,
      },
      select: { id: true, title: true },
    });
    return privateJson(sideChat, 201);
  },
);
