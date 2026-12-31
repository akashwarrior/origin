import { z } from 'zod';

import type { ToolOutput } from '@/ai/model/messages';

type ToolCallOptions = {
  toolCallId: string;
  signal?: AbortSignal;
};

/**
 * A tool the model can call. A tool without `execute` is answered by the client (the run stops
 * until it is). `toModelOutput` chooses what the model reads of the result; by default all of it.
 */
export type AgentTool<Input = unknown, Output = unknown> = {
  description: string;
  inputSchema: z.ZodType<Input>;
  execute?: (
    input: Input,
    options: ToolCallOptions,
  ) => Promise<Output> | Output;
  toModelOutput?: (options: {
    output: Output;
    toolCallId: string;
  }) => ToolOutput;
};

// Tools differ in their input and output types; a set holds any of them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolSet = Record<string, AgentTool<any, any>>;

export function tool<Input, Output>(
  definition: AgentTool<Input, Output>,
): AgentTool<Input, Output> {
  return definition;
}

const parameters = new WeakMap<z.ZodType, Record<string, unknown>>();

/** The parameters JSON schema the model sees, as the model API takes it; converted once per schema. */
export function toolParameters(schema: z.ZodType): Record<string, unknown> {
  let converted = parameters.get(schema);
  if (!converted) {
    converted = z.toJSONSchema(schema, {
      target: 'draft-7',
      io: 'input',
      unrepresentable: 'any',
    }) as Record<string, unknown>;
    parameters.set(schema, converted);
  }
  return converted;
}

/** A tool's result as the model reads it. */
export function modelOutputOf(
  tool: ToolSet[string],
  output: unknown,
  toolCallId: string,
): ToolOutput {
  if (tool.toModelOutput) {
    return tool.toModelOutput({ output, toolCallId });
  }
  return typeof output === 'string'
    ? { type: 'text', value: output }
    : { type: 'json', value: output ?? null };
}
