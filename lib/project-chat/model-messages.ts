import type { AssetStore } from '@/ai/environment';
import {
  storedAttachments,
  type FilePart,
  type ModelMessage,
  type TextPart,
  type ToolResultPart,
} from '@/ai/model/messages';
import { ChatMessageRole } from '@/generated/prisma/enums';
import { getAssetIdFromUrl, type ChatFilePart } from '@/lib/assets';

import { decompressMessages } from './compression';
import type { ProjectChatMessage } from './protocol';

export type HistoryRow =
  | { role: 'ASSISTANT'; modelParts: string | null }
  | {
      role: Exclude<ChatMessageRole, 'ASSISTANT'>;
      parts: ProjectChatMessage['parts'];
      metadata?: ProjectChatMessage['metadata'] | null;
      modelContext: string | null;
    };

export function messageOrigin(role: ChatMessageRole) {
  if (role === ChatMessageRole.BRIEF) {
    return 'brief';
  }
  return role === ChatMessageRole.REPORT ? 'report' : undefined;
}

export async function checkpointMessages(
  encoded: string,
  assets: Pick<AssetStore, 'describe'>,
) {
  const messages = await decompressMessages(encoded);
  const ids = [...storedAttachments(messages).keys()];
  if (ids.length && (await assets.describe(ids)).length !== ids.length) {
    throw new Error('Stored context checkpoint references unavailable assets');
  }
  return messages;
}

export async function rowModelMessages(
  row: HistoryRow,
): Promise<ModelMessage[]> {
  if (row.role === ChatMessageRole.ASSISTANT) {
    if (!row.modelParts) {
      throw new Error('Assistant reply is missing its model history.');
    }
    return decompressMessages(row.modelParts);
  }
  const content: Array<TextPart | FilePart> = [];
  const reply = row.metadata?.replyTo;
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
  for (const part of row.parts) {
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
  const message: ModelMessage = {
    role: 'user',
    origin: messageOrigin(row.role),
    content,
  };
  return row.modelContext
    ? [{ role: 'user', origin: 'context', content: row.modelContext }, message]
    : [message];
}

// Only append answers that haven't already been saved by a prior continuation.
export function answeredQuestions(
  modelParts: ModelMessage[],
  parts: ProjectChatMessage['parts'],
): ModelMessage | null {
  const answered = new Set<string>();
  for (const message of modelParts) {
    if (message.role === 'tool') {
      for (const result of message.content) {
        answered.add(result.toolCallId);
      }
    }
  }
  const results: ToolResultPart[] = [];
  for (const part of parts) {
    if (
      part.type === 'tool-requestUserInput' &&
      part.state === 'output-available' &&
      !answered.has(part.toolCallId)
    ) {
      results.push({
        type: 'tool-result',
        toolCallId: part.toolCallId,
        toolName: 'requestUserInput',
        output: { type: 'json', value: part.output },
      });
    }
  }
  return results.length ? { role: 'tool', content: results } : null;
}
