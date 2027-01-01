import type { ModelMessage } from '@/ai/model/messages';
import { describe, expect, it } from 'vitest';

import { CLEARED_TOOL_OUTPUT, pruneToolOutputs } from '@/ai/context/prune';
import { text, toolStep } from '@/ai/test/fakes';

const outputOf = (messages: ModelMessage[], id: string) => {
  for (const message of messages) {
    if (message.role !== 'tool') {
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'tool-result' && part.toolCallId === id) {
        return part.output;
      }
    }
  }
  return undefined;
};

describe('pruneToolOutputs', () => {
  const history: ModelMessage[] = [
    { role: 'user', content: 'Fix the bug' },
    ...toolStep('a', 'readFile', { path: '/w/a.ts' }, text(30_000, 'a')),
    ...toolStep('b', 'shell', { command: 'npm test' }, text(30_000, 'b')),
    ...toolStep('c', 'readFile', { path: '/w/c.ts' }, text(30_000, 'c')),
  ];

  it('clears the oldest outputs and keeps the newest within budget', () => {
    const { messages, clearedCount } = pruneToolOutputs(history, {
      keepTokens: 40_000,
      minGain: 1_000,
    });
    expect(clearedCount).toBe(2);
    expect(outputOf(messages, 'a')).toEqual({
      type: 'text',
      value: CLEARED_TOOL_OUTPUT,
    });
    expect(outputOf(messages, 'b')).toEqual({
      type: 'text',
      value: CLEARED_TOOL_OUTPUT,
    });
    expect(outputOf(messages, 'c')).toEqual(outputOf(history, 'c'));
    // The calls themselves, and the user's message, stay.
    expect(messages.filter(m => m.role === 'assistant')).toEqual(
      history.filter(m => m.role === 'assistant'),
    );
    expect(messages[0]).toBe(history[0]);
  });

  it('protects the entire newest parallel step even when it exceeds the keep budget', () => {
    const calls = ['read1', 'read2'].map(toolCallId => ({
      type: 'tool-call' as const,
      toolCallId,
      toolName: 'readFile',
      input: { path: toolCallId },
    }));
    const results = calls.map(({ toolCallId, toolName }) => ({
      type: 'tool-result' as const,
      toolCallId,
      toolName,
      output: { type: 'text' as const, value: text(17_000) },
    }));
    const latest: ModelMessage[] = [
      { role: 'assistant', content: calls },
      { role: 'tool', content: results },
      { role: 'user', origin: 'steering', content: 'Note' },
    ];
    const result = pruneToolOutputs([...history, ...latest], {
      keepTokens: 6_000,
      minGain: 4_000,
    });
    expect(result.clearedCount).toBe(3);
    expect(result.messages.slice(-3)).toEqual(latest);
  });

  it('does nothing when the gain is too small to be worth breaking the cache', () => {
    const result = pruneToolOutputs(history, {
      keepTokens: 40_000,
      minGain: 200_000,
    });
    expect(result.clearedCount).toBe(0);
    expect(result.messages).toBe(history);
  });

  it("never clears the user's answers", () => {
    const answered = [
      ...toolStep('q', 'requestUserInput', {}, text(50_000)),
      ...history,
    ];
    const { messages } = pruneToolOutputs(answered, {
      keepTokens: 10_000,
      minGain: 1_000,
    });
    expect(outputOf(messages, 'q')).toEqual(outputOf(answered, 'q'));
  });

  it('does not count already-cleared outputs again', () => {
    const once = pruneToolOutputs(history, {
      keepTokens: 40_000,
      minGain: 1_000,
    }).messages;
    expect(
      pruneToolOutputs(once, { keepTokens: 40_000, minGain: 1_000 })
        .clearedCount,
    ).toBe(0);
  });

  it('drops the replayed reasoning of old steps along with their output', () => {
    const thinking = (id: string) => ({
      type: 'reasoning' as const,
      text: '',
      id: 'rs',
      encrypted: text(10_000, id),
    });
    const withReasoning: ModelMessage[] = history.map(message =>
      message.role === 'assistant' && typeof message.content !== 'string'
        ? { ...message, content: [thinking('r'), ...message.content] }
        : message,
    );
    const { messages } = pruneToolOutputs(withReasoning, {
      keepTokens: 40_000,
      minGain: 1_000,
    });
    const reasoningIn = messages
      .filter(m => m.role === 'assistant')
      .map(
        m =>
          Array.isArray(m.content) &&
          m.content.some(p => p.type === 'reasoning'),
      );
    expect(reasoningIn).toEqual([false, false, true]);
  });
});
