import { z } from 'zod';
import { randomUuid } from '@/lib/utils';
import type { ChatFilePart } from '@/lib/assets';

/** A message waiting to be sent when a chat opens: the text, and any files already uploaded for it. */
export type PendingMessage = {
  text: string;
  files?: ChatFilePart[];
  requestId?: string;
};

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
    if (!stored) {
      return undefined;
    }
    const pending = JSON.parse(stored) as PendingMessage;
    if (
      typeof pending.text !== 'string' ||
      !z.uuid().safeParse(pending.requestId).success
    ) {
      return;
    }
    if (pending.files !== undefined && !Array.isArray(pending.files)) {
      return;
    }
    return pending;
  } catch {
    return undefined;
  }
}

export function acceptFirstPrompt(sessionId: string, requestId: string) {
  if (readFirstPrompt(sessionId)?.requestId === requestId) {
    sessionStorage.removeItem(firstPromptKey(sessionId));
  }
}
