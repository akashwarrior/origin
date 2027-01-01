import type { ModelMessage, ToolResultPart } from '@/ai/model/messages';

import { FILE_CHANGE_TOOLS } from '@/ai/tools/machine';
import { CONTEXT_BUDGET } from '@/ai/context/budget';
import { estimateTextTokens, readableJson } from '@/ai/context/estimate';

export const CLEARED_TOOL_OUTPUT =
  '[Output cleared to save context. Run the tool again if you need it.]';

/** Keep user answers and the small write receipts compaction uses to verify file changes. */
const KEPT_TOOLS = new Set(['requestUserInput', ...FILE_CHANGE_TOOLS]);

interface Options {
  keepTokens?: number;
  minGain?: number;
}

export function pruneToolOutputs(
  messages: ModelMessage[],
  {
    keepTokens = CONTEXT_BUDGET.keepToolOutputTokens,
    minGain = CONTEXT_BUDGET.minPruneGain,
  }: Options = {},
) {
  // Newest first: the first `keepTokens` of tool output stay, everything older is a candidate.
  // All results from the latest step must reach the model, even after a steering message.
  const lastStep = messages.findLastIndex(
    message => message.role === 'assistant',
  );
  const cleared = new Set<ToolResultPart>();
  let kept = 0;
  let gain = 0;
  /** Steps before this message are old: their outputs are cleared, and so is their reasoning. */
  let oldBefore = 0;
  for (let m = messages.length - 1; m >= 0; m--) {
    const message = messages[m];
    if (message.role !== 'tool') {
      continue;
    }
    for (let p = message.content.length - 1; p >= 0; p--) {
      const part = message.content[p];
      if (KEPT_TOOLS.has(part.toolName)) {
        continue;
      }
      if (
        part.output.type === 'text' &&
        part.output.value === CLEARED_TOOL_OUTPUT
      ) {
        continue;
      }
      const tokens = estimateTextTokens(readableJson(part.output));
      if (m > lastStep || kept + tokens <= keepTokens) {
        kept += tokens;
        continue;
      }
      // Once the budget is spent, every older output goes, so the kept ones are a contiguous tail.
      kept = keepTokens;
      oldBefore = Math.max(oldBefore, m);
      cleared.add(part);
      gain += tokens - estimateTextTokens(CLEARED_TOOL_OUTPUT);
    }
  }
  // Old reasoning goes too, but isn't counted: its encrypted form says little about its token count.
  if (!cleared.size || gain < minGain) {
    return { messages, clearedCount: 0 };
  }

  return {
    clearedCount: cleared.size,
    messages: messages.flatMap((message, m): ModelMessage[] => {
      if (message.role === 'assistant' && m < oldBefore) {
        const content = message.content.filter(
          part => part.type !== 'reasoning',
        );
        if (content.length === message.content.length) {
          return [message];
        }
        return content.length ? [{ ...message, content }] : [];
      }
      if (
        message.role !== 'tool' ||
        !message.content.some(part => cleared.has(part))
      ) {
        return [message];
      }
      return [
        {
          ...message,
          content: message.content.map(part =>
            cleared.has(part)
              ? {
                  ...part,
                  output: { type: 'text' as const, value: CLEARED_TOOL_OUTPUT },
                }
              : part,
          ),
        },
      ];
    }),
  };
}
