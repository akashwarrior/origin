import type { ModelMessage } from '@/ai/model/messages';

/**
 * Keeps only reasoning the API will accept back. Meta rejects a request whose
 * reasoning item has no encrypted content (an older reply that pointed at a
 * response stored on its side) or is not followed by the assistant's text or a
 * tool call (a run stopped while thinking). Dropping one is allowed; that turn
 * just loses its chain of thought.
 *
 * Reasoning from earlier turns (before the latest user message) is dropped too.
 */
export function replayableReasoning(
  messages: ModelMessage[],
  { earlierTurns = false }: { earlierTurns?: boolean } = {},
): ModelMessage[] {
  // Dropping earlier turns' reasoning shrinks the history but rewrites it, so the next request
  // re-reads it uncached; the agent replays it (see `replayEarlierReasoning` in ai/agent.ts).
  const currentTurn = earlierTurns
    ? -1
    : messages.findLastIndex(message => message.role === 'user');
  return messages.flatMap((message, position) => {
    if (message.role !== 'assistant' || typeof message.content === 'string') {
      return [message];
    }
    const content = message.content.filter(
      (part, index, parts) =>
        part.type !== 'reasoning' ||
        (position > currentTurn &&
          Boolean(part.type === 'reasoning' && part.encrypted && part.id) &&
          parts
            .slice(index + 1)
            .some(
              later => later.type === 'text' || later.type === 'tool-call',
            )),
    );
    if (content.length === message.content.length) {
      return [message];
    }
    return content.length > 0 ? [{ ...message, content }] : [];
  });
}
