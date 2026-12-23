import type { ModelMessage } from "@/ai/model/messages";

/**
 * Token estimates without a tokenizer (there is no synchronous one for the model): about 3
 * characters per token for text, which overestimates on purpose, plus a flat allowance per
 * attachment, counted wherever it sits (images can be nested in tool results).
 */

const CHARS_PER_TOKEN = 3;
const IMAGE_TOKENS = 2_048;
const FILE_TOKENS = 4_096;
const TOKENS_PER_MESSAGE = 8;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function binaryByteLength(value: unknown) {
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return null;
}

/** Calls `visit` on the value and everything nested in it, skipping binary data. */
export function visitContextValues(value: unknown, visit: (value: unknown) => void) {
  visit(value);
  if (value === null || typeof value !== "object") return;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof URL) return;
  for (const item of Array.isArray(value) ? value : Object.values(value)) visitContextValues(item, visit);
}

/** The value as the model would read it, with binary data, attachments and reasoning left out. */
function readableValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value instanceof URL) return value.toString();
  const byteLength = binaryByteLength(value);
  if (byteLength !== null) return `[binary data omitted: ${byteLength} bytes]`;
  if (typeof value === "string") {
    return /^data:[^,]*;base64,/i.test(value)
      ? `[base64 data URL omitted: ${value.length} characters]`
      : value;
  }
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular reference omitted]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => readableValue(item, seen));

  const record = value as Record<string, unknown>;
  if (record.type === "reasoning") return { type: "reasoning", text: "[reasoning omitted]" };
  if (record.type === "file") {
    return { type: "file", filename: record.filename, mediaType: record.mediaType, assetId: record.assetId };
  }
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key, item]) => item !== undefined && key !== "encrypted")
      .map(([key, item]) => [key, readableValue(item, seen)]),
  );
}

/** JSON of what the model reads, for estimates and for transcripts handed to a summary call. */
export function readableJson(value: unknown, indent?: number) {
  return JSON.stringify(readableValue(value, new WeakSet()), null, indent) ?? "";
}

export function estimateTextTokens(text: string) {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function estimateTokens(messages: ModelMessage[]) {
  let attachments = 0;
  visitContextValues(messages, (value) => {
    if (isRecord(value) && value.type === "file") {
      const mediaType = typeof value.mediaType === "string" ? value.mediaType : "";
      attachments += mediaType.startsWith("image/") ? IMAGE_TOKENS : FILE_TOKENS;
    }
  });
  return estimateTextTokens(readableJson(messages)) + attachments + messages.length * TOKENS_PER_MESSAGE;
}
