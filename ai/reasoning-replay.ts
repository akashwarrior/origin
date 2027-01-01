import type { ModelMessage } from '@/ai/model/messages';

// The provider accepts encrypted reasoning only when a message or tool call follows it.
export function replayableReasoning(
  messages: ModelMessage[],
  { earlierTurns = false }: { earlierTurns?: boolean } = {},
): ModelMessage[] {
  // Dropping earlier turns' reasoning shrinks the history but rewrites it, so the next request
  // re-reads it uncached; the agent replays it (see `replayEarlierReasoning` in ai/agent.ts).
  const currentTurn = earlierTurns
    ? -1
    : messages.findLastIndex(message => message.role === 'user');
  return messages.flatMap((message, position): ModelMessage[] => {
    if (message.role !== 'assistant') {
      return [message];
    }
    const lastOutput = message.content.findLastIndex(
      part =>
        part.type === 'tool-call' ||
        (part.type === 'text' && part.text.length > 0),
    );
    const content = message.content.filter(
      (part, index) =>
        part.type !== 'reasoning' ||
        (position > currentTurn &&
          index < lastOutput &&
          part.encrypted &&
          part.id),
    );
    if (content.length === message.content.length) {
      return [message];
    }
    return content.length > 0 ? [{ ...message, content }] : [];
  });
}
