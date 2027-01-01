import { z } from 'zod';

import type { ToolOutput } from '@/ai/model/messages';

interface ToolCallOptions {
  toolCallId: string;
  signal?: AbortSignal;
}

/**
 * A tool the model can call. A tool without `execute` is answered by the client (the run stops
 * until it is). `toModelOutput` chooses what the model reads of the result; by default all of it.
 */
export interface AgentTool<Input = unknown, Output = unknown> {
  description: string;
  inputSchema: z.ZodType<Input>;
  execute?: (
    input: Input,
    options: ToolCallOptions,
  ) => Promise<Output> | Output;
  toModelOutput?: (output: Output) => ToolOutput;
}

// Tools differ in their input and output types; a set holds any of them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolSet = Record<string, AgentTool<any, any>>;

export function tool<Input, Output>(
  definition: AgentTool<Input, Output>,
): AgentTool<Input, Output> {
  return definition;
}

const parameters = new WeakMap<z.ZodType, z.core.JSONSchema.BaseSchema>();

/** The parameters JSON schema the model sees, as the model API takes it; converted once per schema. */
export function toolParameters(schema: z.ZodType) {
  let converted = parameters.get(schema);
  if (!converted) {
    converted = z.toJSONSchema(schema, {
      target: 'draft-7',
      io: 'input',
      unrepresentable: 'any',
    });
    parameters.set(schema, converted);
  }
  return converted;
}

/** A tool's result as the model reads it. */
export function modelOutputOf(
  tool: ToolSet[string],
  output: unknown,
): ToolOutput {
  if (tool.toModelOutput) {
    return tool.toModelOutput(output);
  }
  return typeof output === 'string'
    ? { type: 'text', value: output }
    : { type: 'json', value: output ?? null };
}
