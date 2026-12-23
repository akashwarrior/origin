import { z } from "zod";

import { parseJson, route } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import { SIDE_CHAT_TITLE } from "@/lib/project-chat/protocol";
import { mainThread } from "@/lib/project-chat/threads.server";
import { requireProject } from "@/lib/projects/access.server";

const createSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  branchedFrom: z
    .strictObject({
      messageId: z.string().max(100).optional(),
      label: z.string().max(300),
    })
    .optional(),
});

/** The session's side chats that have a conversation, newest first. */
export const GET = route(async (request, { params }: RouteContext<"/api/projects/[id]/side-chats">) => {
  const project = await requireProject(request, (await params).id);
  const sideChats = await prisma.thread.findMany({
    where: { projectId: project.id, kind: "SIDE", messages: { some: {} } },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, createdAt: true },
  });
  return Response.json({
    sideChats: sideChats.map((chat) => ({ ...chat, createdAt: chat.createdAt.toISOString() })),
  });
});

/** A new side chat: a thread of the session (kind SIDE) about its main thread. It runs through the chat routes. */
export const POST = route(async (request, { params }: RouteContext<"/api/projects/[id]/side-chats">) => {
  const project = await requireProject(request, (await params).id);
  const { title, branchedFrom } = await parseJson(request, createSchema);
  const main = await mainThread(project.id);
  const sideChat = await prisma.thread.create({
    data: {
      projectId: project.id,
      kind: "SIDE",
      parentId: main.id,
      path: `side-${crypto.randomUUID()}`,
      title: title ?? SIDE_CHAT_TITLE,
      ...(branchedFrom && { branchedFrom }),
    },
    select: { id: true, title: true },
  });
  return Response.json(sideChat, { status: 201 });
});
