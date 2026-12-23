import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { ChatMessageRole } from "@/generated/prisma/enums";
import { getAssetIdFromUrl } from "@/lib/assets";
import { rowModelMessages, type StoredRow } from "@/lib/project-chat/model-messages";
import { getMessageFiles } from "@/lib/project-chat/message";
import prisma from "@/lib/prisma";

import { replyParts } from "./activity";
import type { ProjectChatMessage } from "./protocol";

/** How the chat shows a thread's messages: briefs and reports read as user messages, with their role in metadata. */
export function toChatMessage(row: {
  id: string;
  role: ChatMessageRole;
  parts: unknown;
  metadata: unknown;
  createdAt?: Date;
  updatedAt?: Date;
}): ProjectChatMessage {
  const parts = row.parts as ProjectChatMessage["parts"];
  const kind =
    row.role === ChatMessageRole.BRIEF
      ? ("brief" as const)
      : row.role === ChatMessageRole.REPORT
        ? ("report" as const)
        : undefined;
  const metadata: NonNullable<ProjectChatMessage["metadata"]> = {
    ...(row.metadata as ProjectChatMessage["metadata"]),
    ...(kind && { kind }),
    ...(row.updatedAt && { updatedAt: row.updatedAt.getTime() }),
    ...(row.createdAt && { createdAt: row.createdAt.getTime() }),
  };
  return {
    id: row.id,
    role: row.role === ChatMessageRole.ASSISTANT ? "assistant" : "user",
    parts: row.role === ChatMessageRole.ASSISTANT ? replyParts(parts) : parts,
    ...(Object.keys(metadata).length ? { metadata } : {}),
  };
}

/** A thread's messages as the chat shows them. */
export async function getThreadMessages(
  threadId: string,
  db: Prisma.TransactionClient = prisma,
  after?: MessageBoundary,
): Promise<ProjectChatMessage[]> {
  const rows = await db.chatMessage.findMany({
    where: { threadId, ...(after && messageBoundaryFilter(after)) },
    orderBy: conversationOrder,
    select: { id: true, role: true, parts: true, metadata: true, createdAt: true, updatedAt: true },
  });
  return rows.map(toChatMessage);
}

/** Where a stretch of conversation starts or ends: a message, by its place in order. */
type MessageBoundary = { id: string; createdAt: Date };

/** Conversation order: time, then id. */
export const conversationOrder = [{ createdAt: "asc" as const }, { id: "asc" as const }];

/** Messages after `boundary`, in conversation order (time, then id). */
export function messageBoundaryFilter(boundary: MessageBoundary) {
  return {
    OR: [
      { createdAt: { gt: boundary.createdAt } },
      { createdAt: boundary.createdAt, id: { gt: boundary.id } },
    ],
  };
}

export function messageAssetIds(messages: Pick<ProjectChatMessage, "parts">[]) {
  return [
    ...new Set(
      messages.flatMap((message) =>
        getMessageFiles(message).flatMap((part) => {
          const assetId = getAssetIdFromUrl(part.url);
          return assetId ? [assetId] : [];
        }),
      ),
    ),
  ];
}

type StoredMessageRow = StoredRow & { id: string; createdAt: Date };

/**
 * The thread's conversation for the model, after `after` (a checkpoint's last message). Each
 * assistant turn replays exactly what was sent and received; each user message gets back the turn
 * context it was first sent with, so the provider's cached prefix still matches.
 */
export async function getModelMessages(threadId: string, { after }: { after?: MessageBoundary } = {}) {
  const rows: StoredMessageRow[] = await prisma.chatMessage.findMany({
    where: { threadId, ...(after ? messageBoundaryFilter(after) : {}) },
    orderBy: conversationOrder,
    select: {
      id: true,
      role: true,
      parts: true,
      metadata: true,
      modelParts: true,
      modelContext: true,
      createdAt: true,
    },
  });
  return { rows, messages: rows.flatMap(rowModelMessages) };
}
