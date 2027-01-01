import { formatCheckpoint, type CheckpointPart } from '@/ai/prompts/compaction';

/**
 * The agent keeps provider-neutral JSON messages for replay and checkpoints.
 * `ai/model/responses.ts` turns them into the Responses API's input items.
 *
 * Attachments are references: a stored asset by id, or (for an image a tool just read) inline
 * base64. Bytes are fetched only when a request is built.
 */

export type TextPart = { type: 'text'; text: string };

export type FilePart = {
  type: 'file';
  mediaType: string;
  filename?: string;
  /** Validated byte size of an uploaded file. */
  size?: number;
  /** A stored attachment, read when the request is built. */
  assetId?: string;
  /** Inline content, base64. */
  data?: string;
};

type ReasoningPart = {
  type: 'reasoning';
  /** The provider's item id, sent back with the encrypted content. */
  id?: string;
  /** The summary the provider shared, if any. */
  text: string;
  /** The reasoning itself, encrypted by the provider; replayed so the model keeps its chain of thought. */
  encrypted?: string;
};

export type ToolCallPart = {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
};

export type ToolOutput =
  { type: 'text'; value: string } | { type: 'json'; value: unknown };

export type ToolResultPart = {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: ToolOutput;
};

type UserMessage = {
  role: 'user';
  /** The API takes all of these as user messages. Only unmarked messages came from the person. */
  origin?: 'context' | 'steering' | 'brief' | 'report' | 'checkpoint';
  content: string | Array<TextPart | FilePart | CheckpointPart>;
};
type AssistantMessage = {
  role: 'assistant';
  content: Array<TextPart | ReasoningPart | ToolCallPart>;
};
type ToolMessage = { role: 'tool'; content: ToolResultPart[] };

export type ModelMessage = UserMessage | AssistantMessage | ToolMessage;

export type AssistantPart = AssistantMessage['content'][number];

// Repeated attachments take their most recent position for compaction.
export function storedAttachments(messages: ModelMessage[]) {
  const parts = new Map<string, FilePart>();
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content === 'string') {
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'file' && part.assetId) {
        parts.delete(part.assetId);
        parts.set(part.assetId, part);
      }
    }
  }
  return parts;
}

export function messageText(message: ModelMessage) {
  if (typeof message.content === 'string') {
    return message.content;
  }
  return message.content
    .flatMap(part =>
      part.type === 'text'
        ? [part.text]
        : part.type === 'checkpoint'
          ? [formatCheckpoint(part)]
          : [],
    )
    .join('\n');
}
