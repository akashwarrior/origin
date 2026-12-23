import { expect, it } from "vitest";

import { responsesTools } from "@/ai/model/responses";
import agentPrompt from "@/ai/prompts/agent";
import { fakeEnv } from "@/ai/test/fakes";
import { agentTools } from "@/ai/tools";
import type { ToolSet } from "@/ai/tools/tool";

/**
 * The system prompt and tool definitions are sent on every step, so their size multiplies across a
 * run. For comparison: Claude Code about 16.6k tokens, OpenCode about 7k (arXiv 2610.04433).
 */
it("keeps the preamble small", async () => {
  const tools = agentTools(fakeEnv(), new AbortController().signal);
  const toolCharacters = responsesTools(tools as ToolSet).reduce(
    (total, tool) => total + (tool.description ?? "").length + JSON.stringify(tool.parameters).length,
    0,
  );
  const promptCharacters = agentPrompt.trim().length;
  // Roughly four characters per token. Keep the prompt to what the model can't infer.
  expect(promptCharacters).toBeLessThan(4_000);
  expect(toolCharacters).toBeLessThan(12_000);
});
