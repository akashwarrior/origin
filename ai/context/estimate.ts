import { CONTEXT_BUDGET } from '@/ai/context/budget';
import type { FilePart, ModelMessage } from '@/ai/model/messages';

/**
 * Token estimates without a tokenizer (there is no synchronous one for the model): about 3
 * characters per token for ordinary text. Count a full token per byte of possibly dense text
 * uploads and a flat allowance per image or document.
 */

const CHARS_PER_TOKEN = 3;
const IMAGE_TOKENS = 2_048;
const FILE_TOKENS = 4_096;
const TOKENS_PER_MESSAGE = 8;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value as the model would read it, with binary data, attachments and reasoning left out. */
function readableValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value instanceof URL) {
    return value.toString();
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return `[binary data omitted: ${value.byteLength} bytes]`;
  }
  if (typeof value === 'string') {
    return /^data:[^,]*;base64,/i.test(value)
      ? `[base64 data URL omitted: ${value.length} characters]`
      : value;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[circular reference omitted]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map(item => readableValue(item, seen));
  }

  const record = value as Record<string, unknown>;
  if (record.type === 'reasoning') {
    return { type: 'reasoning', text: '[reasoning omitted]' };
  }
  if (record.type === 'file') {
    return {
      type: 'file',
      filename: record.filename,
      mediaType: record.mediaType,
      assetId: record.assetId,
    };
  }
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key, item]) => item !== undefined && key !== 'encrypted')
      .map(([key, item]) => [key, readableValue(item, seen)]),
  );
}

/** JSON of what the model reads, for estimates and for transcripts handed to a summary call. */
export function readableJson(value: unknown) {
  return JSON.stringify(readableValue(value, new WeakSet())) ?? '';
}

export function estimateTextTokens(text: string) {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Small files fit in full. Split the remaining space evenly among larger uploads. */
export function textAttachmentLimits(
  messages: ModelMessage[],
  budget = CONTEXT_BUDGET.textAttachmentBytes,
) {
  const files: { part: FilePart; size: number }[] = [];
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content === 'string') {
      continue;
    }
    for (const part of message.content) {
      if (part.type !== 'file' || !part.mediaType.startsWith('text/')) {
        continue;
      }
      const size = part.data
        ? Buffer.byteLength(part.data, 'base64')
        : (part.size ?? budget);
      files.push({
        part,
        size: Number.isSafeInteger(size) && size >= 0 ? size : budget,
      });
    }
  }
  const limits = new Map<FilePart, number>();
  let remaining = budget;
  files.sort((a, b) => a.size - b.size);
  for (const [i, { part, size }] of files.entries()) {
    const limit = Math.min(size, Math.floor(remaining / (files.length - i)));
    limits.set(part, limit);
    remaining -= limit;
  }
  return { limits, bytes: budget - remaining };
}

export function estimateTokens(
  messages: ModelMessage[],
  textAttachmentBytes = CONTEXT_BUDGET.textAttachmentBytes,
  lengths?: WeakMap<ModelMessage, number>,
) {
  // Messages are immutable once appended. Pruning and compaction replace changed messages.
  let characters = 2 + Math.max(0, messages.length - 1);
  let attachments = 0;
  for (const message of messages) {
    let length = lengths?.get(message);
    if (length === undefined) {
      length = readableJson(message).length;
      lengths?.set(message, length);
    }
    characters += length;
    if (message.role !== 'user' || typeof message.content === 'string') {
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'file' && !part.mediaType.startsWith('text/')) {
        attachments += part.mediaType.startsWith('image/')
          ? IMAGE_TOKENS
          : FILE_TOKENS;
      }
    }
  }
  const { bytes } = textAttachmentLimits(messages, textAttachmentBytes);
  return (
    Math.ceil(characters / CHARS_PER_TOKEN) +
    bytes +
    attachments +
    messages.length * TOKENS_PER_MESSAGE
  );
}
