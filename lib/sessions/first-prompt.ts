import { z } from 'zod';
import { randomUuid } from '@/lib/utils';
import { filePartSchema, type ChatFilePart } from '@/lib/assets';

/** A message waiting to be sent when a chat opens: the text, and any files already uploaded for it. */
export interface PendingMessage {
  text: string;
  files?: ChatFilePart[];
  requestId?: string;
}

const storedPrompt = z.object({
  requestId: z.uuid(),
  text: z.string(),
  files: z
    .array(filePartSchema.extend({ size: z.number().optional() }))
    .optional(),
});

/** The home composer hands a new session its first message through sessionStorage under this key. */
function firstPromptKey(sessionId: string) {
  return `first-prompt:${sessionId}`;
}

export function leaveFirstPrompt(sessionId: string, message: PendingMessage) {
  sessionStorage.setItem(
    firstPromptKey(sessionId),
    JSON.stringify({ ...message, requestId: randomUuid() }),
  );
}

/** A reload before acceptance reuses the same request id. */
export function readFirstPrompt(sessionId: string): PendingMessage | undefined {
  const key = firstPromptKey(sessionId);
  try {
    const stored = sessionStorage.getItem(key);
    return stored ? storedPrompt.safeParse(JSON.parse(stored)).data : undefined;
  } catch {
    return undefined;
  }
}

export function acceptFirstPrompt(sessionId: string, requestId: string) {
  if (readFirstPrompt(sessionId)?.requestId === requestId) {
    sessionStorage.removeItem(firstPromptKey(sessionId));
  }
}
