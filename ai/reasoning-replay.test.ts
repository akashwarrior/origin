import type { ModelMessage } from '@/ai/model/messages';
import { expect, it } from 'vitest';

import { replayableReasoning } from '@/ai/reasoning-replay';

const reasoning = {
  type: 'reasoning' as const,
  text: '',
  id: 'rs',
  encrypted: 'enc',
};

it('replays reasoning only within the current turn', () => {
  const messages: ModelMessage[] = [
    { role: 'user', content: 'first' },
    {
      role: 'assistant',
      content: [reasoning, { type: 'text', text: 'answer one' }],
    },
    { role: 'user', content: 'second' },
    {
      role: 'assistant',
      content: [
        reasoning,
        { type: 'tool-call', toolCallId: '1', toolName: 'shell', input: {} },
      ],
    },
  ];
  const kept = replayableReasoning(messages).map(
    m =>
      Array.isArray(m.content) && m.content.some(p => p.type === 'reasoning'),
  );
  expect(kept).toEqual([false, false, false, true]);
});
