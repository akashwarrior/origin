import type { FilePart, ModelMessage, TextPart } from '@/ai/model/messages';
import { ChatMessageRole } from '@/generated/prisma/enums';
import { getAssetIdFromUrl, type ChatFilePart } from '@/lib/assets';

import type { ProjectChatMessage } from './protocol';

type StoredRow = {
  role: ChatMessageRole;
  parts: unknown;
  metadata?: unknown;
  modelParts: unknown;
  modelContext: string | null;
};

/** A user, brief or report message as the model reads it: its text and attachments. */
function userModelMessage(
  parts: ProjectChatMessage['parts'],
  metadata?: ProjectChatMessage['metadata'] | null,
): Extract<ModelMessage, { role: 'user' }> {
  const content: Array<TextPart | FilePart> = [];
  const reply = metadata?.replyTo;
  if (reply) {
    const who =
      reply.role === 'assistant'
        ? 'your earlier reply'
        : 'their earlier message';
    content.push({
      type: 'text',
      text: `<reply-to source="${who}">\n${reply.text}\n</reply-to>`,
    });
  }
  for (const part of parts) {
    if (part.type === 'text' && part.text) {
      content.push({ type: 'text', text: part.text });
    }
    if (part.type === 'file') {
      const assetId = getAssetIdFromUrl(part.url);
      if (assetId) {
        content.push({
          type: 'file',
          assetId,
          mediaType: part.mediaType,
          filename: part.filename,
          size: (part as ChatFilePart).size,
        });
      }
    }
  }
  return { role: 'user', content };
}

export function rowModelMessages(row: StoredRow): ModelMessage[] {
  if (row.role === ChatMessageRole.ASSISTANT) {
    return Array.isArray(row.modelParts)
      ? (row.modelParts as ModelMessage[])
      : [];
  }
  const message = userModelMessage(
    row.parts as ProjectChatMessage['parts'],
    row.metadata as ProjectChatMessage['metadata'],
  );
  if (row.role === ChatMessageRole.BRIEF) {
    message.origin = 'brief';
  }
  if (row.role === ChatMessageRole.REPORT) {
    message.origin = 'report';
  }
  return row.modelContext
    ? [{ role: 'user', origin: 'context', content: row.modelContext }, message]
    : [message];
}

/**
 * The answers the user gave to the agent's questions at the end of a turn, as the tool results the
 * model reads before it continues.
 */
export function answeredQuestions(
  modelParts: ModelMessage[],
  parts: ProjectChatMessage['parts'],
): ModelMessage | null {
  const answered = new Set(
    modelParts.flatMap(message =>
      message.role === 'tool'
        ? message.content.map(part => part.toolCallId)
        : [],
    ),
  );
  const results = parts.flatMap(part =>
    part.type === 'tool-requestUserInput' &&
    part.state === 'output-available' &&
    !answered.has(part.toolCallId)
      ? [
          {
            type: 'tool-result' as const,
            toolCallId: part.toolCallId,
            toolName: 'requestUserInput',
            output: { type: 'json' as const, value: part.output },
          },
        ]
      : [],
  );
  return results.length ? { role: 'tool', content: results } : null;
}
