import type { ModelMessage } from "@/ai/model/messages";

import { CONTEXT_BUDGET } from "@/ai/context/budget";
import { estimateTextTokens, readableJson } from "@/ai/context/estimate";

/**
 * Stage 1 of keeping a run within budget: old tool output (file contents, command logs, search
 * hits) is most of a long context and is rarely needed again, so it is replaced by a short note
 * the agent can act on. The model's replayed reasoning from those same old steps goes too. The newest tool output, user messages, the model's own text and the user's
 * answers to questions are never touched. No model call.
 */

export const CLEARED_TOOL_OUTPUT = "[Output cleared to save context. Run the tool again if you need it.]";

/** Answers the user gave; clearing them would lose what only the user knows. */
const KEPT_TOOLS = new Set(["requestUserInput"]);

type Options = { keepTokens?: number; minGain?: number };

export function pruneToolOutputs(
  messages: ModelMessage[],
  { keepTokens = CONTEXT_BUDGET.keepToolOutputTokens, minGain = CONTEXT_BUDGET.minPruneGain }: Options = {},
) {
  // Newest first: the first `keepTokens` of tool output stay, everything older is a candidate.
  const cleared = new Set<string>();
  let kept = 0;
  let gain = 0;
  /** Steps before this message are old: their outputs are cleared, and so is their reasoning. */
  let oldBefore = 0;
  for (let m = messages.length - 1; m >= 0; m--) {
    const message = messages[m];
    if (message.role !== "tool") continue;
    for (let p = message.content.length - 1; p >= 0; p--) {
      const part = message.content[p];
      if (part.type !== "tool-result" || KEPT_TOOLS.has(part.toolName)) continue;
      if (part.output.type === "text" && part.output.value === CLEARED_TOOL_OUTPUT) continue;
      const tokens = estimateTextTokens(readableJson(part.output));
      if (kept + tokens <= keepTokens) {
        kept += tokens;
        continue;
      }
      // Once the budget is spent, every older output goes, so the kept ones are a contiguous tail.
      kept = keepTokens;
      oldBefore = Math.max(oldBefore, m);
      cleared.add(part.toolCallId);
      gain += tokens - estimateTextTokens(CLEARED_TOOL_OUTPUT);
    }
  }
  // Old reasoning goes too, but isn't counted: its encrypted form says little about its token count.
  if (gain < minGain) return { messages, clearedCount: 0, gain: 0 };

  return {
    clearedCount: cleared.size,
    gain,
    messages: messages.flatMap((message, m): ModelMessage[] => {
      if (message.role === "assistant" && m < oldBefore && typeof message.content !== "string") {
        const content = message.content.filter((part) => part.type !== "reasoning");
        return content.length ? [{ ...message, content }] : [];
      }
      if (message.role !== "tool") return [message];
      return [
        {
          ...message,
          content: message.content.map((part) =>
            part.type === "tool-result" && cleared.has(part.toolCallId)
              ? { ...part, output: { type: "text" as const, value: CLEARED_TOOL_OUTPUT } }
              : part,
          ),
        },
      ];
    }),
  };
}
