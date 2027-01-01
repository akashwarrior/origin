import { setTimeout as delay } from 'node:timers/promises';
import type { ResponseStreamEvent } from 'openai/resources/responses/responses';

import {
  modelClient,
  requestSettings,
  type ModelPurpose,
  type ModelRequest,
  type ReasoningEffort,
} from '@/ai/config';
import { BRIEF_PREFIX } from '@/ai/environment';
import { chatToolData } from '@/ai/message/tools';
import {
  messageText,
  type AssistantPart,
  type ModelMessage,
  type ToolCallPart,
  type ToolResultPart,
} from '@/ai/model/messages';
import {
  responsesInput,
  responsesTools,
  type ReadAsset,
} from '@/ai/model/responses';
import { modelOutputOf, type ToolSet } from '@/ai/tools/tool';
import type { UIChunk } from '@/ai/ui-stream';
import { errorMessage } from '@/lib/utils';

/**
 * The agent loop: stream a step from the model, run the tools it calls as each call arrives, add
 * the results, and repeat until the model answers without tools and the inbox is empty.
 */

export type FinishReason = 'stop' | 'length' | 'tool-calls' | 'other';

export interface StepUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

interface LoopStep {
  stepNumber: number;
  modelId: string;
  content: AssistantPart[];
  finishReason: FinishReason;
  usage: StepUsage;
  /** The visible text the step wrote. */
  text: string;
}

interface ToolEnd {
  toolCall: ToolCallPart;
  /** False when the input was rejected before the tool ran. */
  executed: boolean;
  /** The tool's result (what it returned), or undefined when it threw or was rejected. */
  output?: unknown;
  error?: string;
  durationMs: number;
}

/** Messages to deliver before the next model step. */
export class Inbox {
  refresh?: () => Promise<void>;
  private steered: Array<{ id: string; message: ModelMessage }> = [];
  /** Ids of the messages handed over so far (whatever is still waiting was never read). */
  readonly handedOver = new Set<string>();

  steer(id: string, message: ModelMessage) {
    this.steered.push({ id, message });
  }

  take() {
    const taken = this.steered;
    this.steered = [];
    for (const { id } of taken) {
      this.handedOver.add(id);
    }
    return taken;
  }

  snapshot() {
    return { steered: this.steered, handedOver: [...this.handedOver] };
  }

  restore(state: ReturnType<Inbox['snapshot']>) {
    this.steered.unshift(...state.steered);
    for (const id of state.handedOver) {
      this.handedOver.add(id);
    }
  }

  get pending() {
    return this.steered.length;
  }
}

export interface LoopProgress {
  messages: ModelMessage[];
  responseMessages: ModelMessage[];
  stepCount: number;
  reportedInputTokens: number;
  /** A complete model response with only the first N tool calls settled, in emission order. */
  pending?: { step: LoopStep; results: (ToolResultPart | null)[] };
}

export interface LoopOptions {
  progress?: LoopProgress;
  pauseAt?: number;
  purpose: ModelPurpose;
  reasoningEffort?: ReasoningEffort;
  promptCacheKey?: string;
  instructions: string;
  messages: ModelMessage[];
  tools: ToolSet;
  maxSteps: number;
  maxOutputTokens?: number;
  signal: AbortSignal;
  write?: (chunk: UIChunk) => void;
  readAsset?: ReadAsset;
  textAttachmentBytes?: number;
  /** Images already captured by tools in this run, keyed by their stored asset id. */
  assetCache?: Map<string, string>;
  inbox?: Inbox;
  /** Before each step: replace the context (pruned, compacted) or turn tools off. */
  prepareStep?: (context: {
    messages: ModelMessage[];
    stepNumber: number;
    reportedInputTokens: number;
  }) => Promise<{
    messages?: ModelMessage[];
    toolChoice?: 'auto' | 'none';
  } | void>;
  /** Account for a model response even if a tool is interrupted afterwards. */
  onUsage?: (usage: StepUsage) => void;
  onStepEnd?: (step: LoopStep) => Promise<void> | void;
  onToolStart?: (toolCall: ToolCallPart) => void;
  onToolEnd?: (event: ToolEnd) => Promise<void> | void;
  /** Mends input that almost fits a tool's schema; null when it can't. */
  repairInput?: (toolName: string, input: unknown) => unknown;
}

type LoopResult = LoopProgress & {
  paused?: boolean;
  finishReason: FinishReason;
  /** The last step's text: the reply. */
  text: string;
  /** The run stopped on a tool the client answers (a question to the user). */
  awaitingClient: boolean;
};

const EMPTY_USAGE: StepUsage = {
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};
const STREAM_RETRIES = 2;

export async function runLoop(options: LoopOptions): Promise<LoopResult> {
  const { tools, signal, write = () => {}, inbox = new Inbox() } = options;
  let messages = (options.progress?.messages ?? options.messages).slice();
  const responseMessages = options.progress?.responseMessages.slice() ?? [];
  let stepCount = options.progress?.stepCount ?? 0;
  let reportedInputTokens = options.progress?.reportedInputTokens ?? 0;
  let text = '';
  const assetCache = options.assetCache ?? new Map<string, string>();
  const definitions = responsesTools(tools);
  const add = (message: ModelMessage) => {
    messages.push(message);
    responseMessages.push(message);
  };
  const deliver = () => {
    for (const { id, message } of inbox.take()) {
      const origin = id.startsWith(BRIEF_PREFIX)
        ? 'brief'
        : id.startsWith('subagent:')
          ? 'report'
          : 'steering';
      add(message.role === 'user' ? { ...message, origin } : message);
      write({
        type: 'steering-message',
        id,
        parts:
          origin === 'steering'
            ? []
            : [{ type: 'text', text: messageText(message) }],
      });
    }
  };

  let finishReason: FinishReason = 'other';
  let awaitingClient = false;
  const firstStep = stepCount;
  const timeToPause = () =>
    options.pauseAt !== undefined && Date.now() >= options.pauseAt;
  const pause = (pending?: LoopProgress['pending']): LoopResult => ({
    paused: true,
    messages,
    responseMessages,
    stepCount,
    reportedInputTokens,
    pending,
    finishReason,
    text: '',
    awaitingClient: false,
  });

  while (stepCount < options.maxSteps) {
    const stepNumber = stepCount;
    signal.throwIfAborted();
    const pending =
      stepNumber === firstStep ? options.progress?.pending : undefined;
    if (timeToPause()) {
      return pause(pending);
    }
    const executions: Promise<ToolResultPart | null>[] = [];
    let deferred = false;
    const start = (call: ToolCallPart) => {
      if (deferred || timeToPause()) {
        deferred = true;
        return;
      }
      const run = executeTool(call, options, write);
      // A tool can reject before the model finishes streaming its other calls.
      run.catch(() => undefined);
      executions.push(run);
    };

    let step: LoopStep | undefined;
    if (pending) {
      step = pending.step;
      const calls = step.content.filter(part => part.type === 'tool-call');
      for (const call of calls.slice(pending.results.length)) {
        start(call);
      }
    } else {
      if (stepNumber === firstStep) {
        await inbox.refresh?.();
      }
      deliver();
      try {
        step = await modelStep(stepNumber, start);
      } catch (error) {
        await Promise.allSettled(executions);
        // A timed-out model request can be retried on a fresh worker only before any tool ran.
        // Require progress so one oversized request cannot requeue itself indefinitely.
        if (
          !executions.length &&
          stepNumber > firstStep &&
          timeToPause() &&
          signal.reason instanceof Error &&
          signal.reason.name === 'TimeoutError'
        ) {
          return pause();
        }
        throw error;
      }
      if (!step) {
        return pause();
      }
      options.onUsage?.(step.usage);
    }
    const settled = [
      ...(pending?.results ?? []),
      ...(await Promise.all(executions)),
    ];
    signal.throwIfAborted();
    if (deferred) {
      return pause({ step, results: settled });
    }
    const results = settled.filter(result => result !== null);
    write({ type: 'finish-step' });

    if (step.content.length) {
      add({ role: 'assistant', content: step.content });
    }
    if (results.length) {
      add({ role: 'tool', content: results });
    }
    stepCount++;
    reportedInputTokens = step.usage.inputTokens + step.usage.cachedInputTokens;
    text = step.text;
    finishReason = step.finishReason;
    await options.onStepEnd?.(step);
    await inbox.refresh?.();

    // A call to a tool the client answers (a question for the user) ends the run until it does.
    if (settled.includes(null)) {
      awaitingClient = true;
      break;
    }
    // Only consume new messages when another step can answer them.
    if (!results.length && !inbox.pending) {
      break;
    }
  }

  return {
    messages,
    responseMessages,
    stepCount,
    reportedInputTokens,
    finishReason,
    text,
    awaitingClient,
  };

  async function modelStep(
    stepNumber: number,
    start: (call: ToolCallPart) => void,
  ) {
    const prepared =
      (await options.prepareStep?.({
        messages,
        stepNumber,
        reportedInputTokens,
      })) ?? {};
    if (prepared.messages) {
      messages = prepared.messages.slice();
    }

    if (timeToPause()) {
      return;
    }
    const input = await responsesInput(options.instructions, messages, {
      readAsset: options.readAsset,
      cache: assetCache,
      textAttachmentBytes: options.textAttachmentBytes,
    });
    const request: ModelRequest = {
      ...requestSettings(options.purpose, {
        promptCacheKey: options.promptCacheKey,
        reasoningEffort: options.reasoningEffort,
      }),
      input,
      ...(definitions.length && {
        tools: definitions,
        tool_choice: prepared.toolChoice ?? 'auto',
      }),
      ...(options.maxOutputTokens && {
        max_output_tokens: options.maxOutputTokens,
      }),
    };

    if (timeToPause()) {
      return;
    }
    write({ type: 'start-step' });
    for (let attempt = 0; ; attempt++) {
      let emittedOutput = false;
      let openReasoningId: string | null = null;
      const trackWrite = (chunk: UIChunk) => {
        if (chunk.type === 'text-delta' || chunk.type === 'tool-input-start') {
          emittedOutput = true;
        } else if (chunk.type === 'reasoning-start') {
          openReasoningId = chunk.id;
        } else if (
          chunk.type === 'reasoning-end' &&
          openReasoningId === chunk.id
        ) {
          openReasoningId = null;
        }
        write(chunk);
      };
      // The SDK retries connection and HTTP failures. Only retry interrupted streams here.
      const events = await modelClient().stream(request, signal);
      try {
        return await readStep(events, stepNumber, trackWrite, call => {
          emittedOutput = true;
          start(call);
        });
      } catch (error) {
        if (openReasoningId) {
          write({ type: 'reasoning-end', id: openReasoningId });
        }
        if (signal.aborted || attempt >= STREAM_RETRIES || emittedOutput) {
          throw error;
        }
        await delay(1_000 * (attempt + 1), undefined, { signal });
        if (timeToPause()) {
          return;
        }
      }
    }
  }
}

async function executeTool(
  call: ToolCallPart,
  options: LoopOptions,
  write: (chunk: UIChunk) => void,
): Promise<ToolResultPart | null> {
  const { tools, signal } = options;
  signal.throwIfAborted();
  const tool = Object.hasOwn(tools, call.toolName)
    ? tools[call.toolName]
    : undefined;
  const startedAt = Date.now();
  const reject = async (errorText: string) => {
    write({
      type: 'tool-input-error',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: chatToolData(call.toolName, 'invalid', call.input),
      errorText,
    });
    await options.onToolEnd?.({
      toolCall: call,
      executed: false,
      error: errorText,
      durationMs: 0,
    });
    return {
      type: 'tool-result' as const,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      output: { type: 'text' as const, value: errorText },
    };
  };
  if (!tool) {
    return reject(
      `No tool named ${call.toolName}. Use one of: ${Object.keys(tools).join(', ')}.`,
    );
  }
  let parsed = tool.inputSchema.safeParse(call.input);
  if (!parsed.success && options.repairInput) {
    const repaired = options.repairInput(call.toolName, call.input);
    if (repaired != null) {
      const second = tool.inputSchema.safeParse(repaired);
      if (second.success) {
        call.input = repaired;
        parsed = second;
      }
    }
  }
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ');
    return reject(`Invalid input for ${call.toolName}: ${issues}`);
  }
  write({
    type: 'tool-input-available',
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    input: chatToolData(call.toolName, 'input', parsed.data),
  });
  if (!tool.execute) {
    return null;
  }

  options.onToolStart?.(call);
  const { toolName, toolCallId } = call;
  let output: unknown;
  let errorText: string | undefined;
  try {
    output = await tool.execute(parsed.data, { toolCallId, signal });
  } catch (error) {
    signal.throwIfAborted();
    errorText = errorMessage(error, 'The tool failed.');
  }
  signal.throwIfAborted();
  const result =
    errorText === undefined
      ? modelOutputOf(tool, output)
      : { type: 'text' as const, value: `The tool failed: ${errorText}` };
  write(
    errorText === undefined
      ? {
          type: 'tool-output-available',
          toolCallId,
          output: chatToolData(toolName, 'output', output),
        }
      : { type: 'tool-output-error', toolCallId, errorText },
  );
  await options.onToolEnd?.({
    toolCall: call,
    executed: true,
    output,
    error: errorText,
    durationMs: Date.now() - startedAt,
  });
  return { type: 'tool-result', toolCallId, toolName, output: result };
}

/** Parses a tool call's arguments; a call that isn't valid JSON goes through as its raw text. */
function parseArguments(text: string): unknown {
  if (!text.trim()) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Reads one streamed response: writes it to the user as it arrives and returns the finished step. */
async function readStep(
  events: AsyncIterable<ResponseStreamEvent>,
  stepNumber: number,
  write: (chunk: UIChunk) => void,
  onToolCall: (call: ToolCallPart) => void,
): Promise<LoopStep> {
  const content: AssistantPart[] = [];
  let modelId = '';
  let usage = EMPTY_USAGE;
  let finishReason: FinishReason | undefined;
  let text = '';

  for await (const event of events) {
    switch (event.type) {
      case 'response.created':
        modelId = event.response.model;
        break;
      case 'response.output_item.added': {
        const item = event.item;
        if (item.type === 'reasoning') {
          write({ type: 'reasoning-start', id: item.id });
        } else if (item.type === 'message') {
          write({ type: 'text-start', id: item.id });
        } else if (item.type === 'function_call') {
          write({
            type: 'tool-input-start',
            toolCallId: item.call_id,
            toolName: item.name,
          });
        }
        break;
      }
      case 'response.reasoning_summary_part.added':
        if (event.summary_index > 0) {
          write({ type: 'reasoning-delta', id: event.item_id, delta: '\n\n' });
        }
        break;
      case 'response.reasoning_summary_text.delta':
        write({
          type: 'reasoning-delta',
          id: event.item_id,
          delta: event.delta,
        });
        break;
      case 'response.refusal.delta':
      case 'response.output_text.delta':
        write({ type: 'text-delta', id: event.item_id, delta: event.delta });
        break;
      case 'response.output_item.done': {
        const item = event.item;
        if (item.type === 'reasoning') {
          const summary = item.summary.map(part => part.text).join('\n\n');
          content.push({
            type: 'reasoning',
            id: item.id,
            text: summary,
            ...(item.encrypted_content && {
              encrypted: item.encrypted_content,
            }),
          });
          write({ type: 'reasoning-end', id: item.id });
        } else if (item.type === 'message') {
          const itemText = item.content
            .map(part =>
              part.type === 'output_text' ? part.text : part.refusal,
            )
            .join('');
          if (itemText) {
            content.push({ type: 'text', text: itemText });
          }
          text += itemText;
          write({ type: 'text-end', id: item.id });
        } else if (item.type === 'function_call') {
          if (item.status && item.status !== 'completed') {
            write({
              type: 'tool-input-error',
              toolCallId: item.call_id,
              toolName: item.name,
              input: chatToolData(item.name, 'invalid', item.arguments),
              errorText: 'The model did not finish the tool call.',
            });
            break;
          }
          const call: ToolCallPart = {
            type: 'tool-call',
            toolCallId: item.call_id,
            toolName: item.name,
            input: parseArguments(item.arguments),
          };
          content.push(call);
          onToolCall(call);
        }
        break;
      }
      case 'response.completed':
      case 'response.incomplete': {
        const reported = event.response.usage;
        if (reported) {
          const cached = reported.input_tokens_details?.cached_tokens ?? 0;
          usage = {
            inputTokens: Math.max(0, reported.input_tokens - cached),
            cachedInputTokens: cached,
            outputTokens: reported.output_tokens,
            reasoningTokens:
              reported.output_tokens_details?.reasoning_tokens ?? 0,
          };
        }
        modelId = event.response.model || modelId;
        if (event.type === 'response.completed') {
          finishReason = 'stop';
        } else {
          finishReason =
            event.response.incomplete_details?.reason === 'max_output_tokens'
              ? 'length'
              : 'other';
        }
        break;
      }
      case 'response.failed':
        throw new Error(
          event.response.error?.message ?? 'The model failed to respond.',
        );
      case 'error':
        throw new Error(event.message || 'The model stream failed.');
      default:
        continue;
    }
  }

  if (!finishReason) {
    throw new Error('The model stream ended before completion.');
  }
  const hasCalls = content.some(part => part.type === 'tool-call');
  return {
    stepNumber,
    modelId,
    content,
    finishReason: hasCalls ? 'tool-calls' : finishReason,
    usage,
    text,
  };
}

/** One model call without tools, for its text: summaries, titles. */
export async function generate(options: {
  purpose: ModelPurpose;
  instructions: string;
  prompt: string;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onUsage?: LoopOptions['onUsage'];
}) {
  const result = await runLoop({
    purpose: options.purpose,
    instructions: options.instructions,
    messages: [{ role: 'user', content: options.prompt }],
    tools: {},
    maxSteps: 1,
    maxOutputTokens: options.maxOutputTokens,
    signal: options.signal ?? new AbortController().signal,
    onUsage: options.onUsage,
  });
  return { text: result.text, finishReason: result.finishReason };
}
