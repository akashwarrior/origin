import { PRICE_PER_MILLION, type ReasoningEffort } from '@/ai/config';
import {
  CONTEXT_BUDGET,
  MODEL_CONTEXT_WINDOW,
  type ContextBudget,
} from '@/ai/context/budget';
import { compactContext } from '@/ai/context/compact';
import { estimateTokens, isRecord } from '@/ai/context/estimate';
import { instructionSections } from '@/ai/context/instructions';
import { pruneToolOutputs } from '@/ai/context/prune';
import type { AgentEnvironment, PlanItem } from '@/ai/environment';
import {
  Inbox,
  runLoop,
  type FinishReason,
  type LoopProgress,
  type StepUsage,
} from '@/ai/loop';
import type { ModelMessage } from '@/ai/model/messages';
import { responsesTools } from '@/ai/model/responses';
import {
  CONTINUE_CUT_OFF,
  incompletePlanMessage,
  stuckMessage,
} from '@/ai/prompts/steering';
import { replayableReasoning } from '@/ai/reasoning-replay';
import { repairToolInput } from '@/ai/tool-input-repair';
import { agentTools, type AgentRole } from '@/ai/tools';
import { toolParameters, type ToolSet } from '@/ai/tools/tool';
import type { TraceLogger } from '@/ai/trace-logger';
import type { UIChunk } from '@/ai/ui-stream';
import { errorMessage } from '@/lib/utils';

/** Steps per run, by role. A subagent's last step has no tools, so it always ends with a report. */
const STEP_LIMITS: Record<AgentRole, number> = {
  main: 400,
  explore: 25,
  worker: 40,
  side: 12,
};
/** From here on the agent is told to finish instead of being cut off mid-edit. */
const WRAP_UP_STEPS = 10;
/** The same failing call this many times in a row means the agent is stuck in a loop. */
const STUCK_REPEATS = 3;

/**
 * Parts of the harness that can be switched off, so an eval can measure what each one is worth
 * (evals/). Everything is on by default.
 */
export interface HarnessFeatures {
  /** A warning after the same call failed several times in a row. */
  loopWarning: boolean;
  /** Carry on after a reply cut off at the output limit. */
  continueCutOff: boolean;
  /**
   * Replay reasoning from earlier turns too. On (measured 2026-11-28): dropping it rewrites the previous
   * turn, so each new message re-reads it uncached, which cost more than replaying it from the cache.
   */
  replayEarlierReasoning: boolean;
  /** Context thresholds (ai/context/budget.ts). */
  budget: ContextBudget;
}

export const DEFAULT_FEATURES: HarnessFeatures = {
  loopWarning: true,
  continueCutOff: true,
  replayEarlierReasoning: true,
  budget: CONTEXT_BUDGET,
};

/** Run costs and activity counters shared by the app and evals. */
export type Scorecard = ReturnType<typeof emptyScorecard>;

export const emptyScorecard = () => ({
  steps: 0,
  toolCalls: 0,
  /** Calls the harness failed or rejected. */
  toolErrors: 0,
  /** Non-zero shell exits, including expected ones such as grep misses. */
  commandFailures: 0,
  subagentRuns: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  costUsd: 0,
  durationMs: 0,
});

function toolStatus(
  output: Record<string, unknown> | undefined,
  error?: string,
) {
  if (error || output?.error) {
    return 'error';
  }
  if (
    output?.timedOut === true ||
    (typeof output?.exitCode === 'number' && output.exitCode !== 0)
  ) {
    return 'command_failed';
  }
  return output?.status === 'error' || output?.status === 'failed'
    ? 'error'
    : 'success';
}

function costOf(
  card: Pick<Scorecard, 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>,
) {
  return (
    (card.inputTokens * PRICE_PER_MILLION.input +
      card.cachedInputTokens * PRICE_PER_MILLION.cachedInput +
      card.outputTokens * PRICE_PER_MILLION.output) /
    1e6
  );
}

export function addStepUsage(card: Scorecard, usage: StepUsage) {
  card.steps += 1;
  card.inputTokens += usage.inputTokens;
  card.cachedInputTokens += usage.cachedInputTokens;
  card.outputTokens += usage.outputTokens;
  card.reasoningTokens += usage.reasoningTokens;
  card.costUsd = costOf(card);
}

export interface AgentCheckpoint {
  progress: LoopProgress;
  inbox: ReturnType<Inbox['snapshot']>;
  scorecard: Scorecard;
  compacted: boolean;
  lastFailure: { signature: string; count: number };
  warnedLoops: string[];
  latestPlan: PlanItem[] | null;
  calledTools: boolean;
  planReminders: number;
  lastRemindedPlan: string;
}

/** What a run did. */
export interface AgentOutcome {
  paused?: AgentCheckpoint;
  /** The model or the stream failed (not a stop). */
  generationFailed: boolean;
  error?: string;
  /** The model's working context at the end, for storing as a checkpoint. */
  finalMessages: ModelMessage[];
  /** Everything the run added to the conversation, in order: stored and replayed as the turn. */
  responseMessages: ModelMessage[];
  compacted: boolean;
  /** The run stopped on a question to the user. */
  awaitingUserInput: boolean;
  /** The reply: the last step's text. */
  text: string;
  scorecard: Scorecard;
  finishReason?: FinishReason;
}

export type AgentRunOptions = AgentOptions &
  (
    | { messages: ModelMessage[]; checkpoint?: never }
    | { checkpoint: AgentCheckpoint; messages?: never }
  );

interface AgentOptions {
  pauseAt?: number;
  env: AgentEnvironment;
  role?: AgentRole;
  /** Everything before the conversation: prompt, memory, guidance (`agentInstructions`). */
  instructions: string;
  /** This turn's facts (`turnContext`), sent just before the latest message so the history stays cached. */
  turnContext?: string;
  signal: AbortSignal;
  logger: Pick<TraceLogger, 'write'>;
  /** Updated in place so callers retain usage when the run aborts. */
  scorecard?: Scorecard;
  checkBudget?: () => Promise<void>;
  /** Keeps one conversation's requests on the provider backend that holds its prompt prefix. */
  promptCacheKey?: string;
  /** How hard a subagent thinks (the agent's own setting otherwise). */
  reasoningEffort?: ReasoningEffort;
  /** Attachments compaction must keep (the ones the latest message sent). */
  requiredAssetIds?: string[];
  /** Receives the run as the chat stream's chunks. */
  write?: (chunk: UIChunk) => void;
  /** Messages for the agent while it runs (a subagent's report); the host keeps it. */
  inbox?: Inbox;
  /** Switch parts of the harness off, for evals. */
  features?: Partial<HarnessFeatures>;
}

export async function runAgent({
  env,
  role = 'main',
  messages: history,
  instructions,
  turnContext,
  signal,
  logger,
  promptCacheKey,
  reasoningEffort,
  requiredAssetIds = [],
  write = () => {},
  inbox = new Inbox(),
  features: overrides,
  checkpoint,
  pauseAt,
  scorecard = checkpoint?.scorecard ?? emptyScorecard(),
  checkBudget,
}: AgentRunOptions): Promise<AgentOutcome> {
  if (checkpoint) {
    inbox.restore(checkpoint.inbox);
  }
  const features = { ...DEFAULT_FEATURES, ...overrides };
  const budget = features.budget;
  const stepLimit = STEP_LIMITS[role];
  const steer = (id: string, message: ModelMessage) => {
    inbox.steer(id, message);
    void logger.write('generation.steered');
  };
  // Reuse captured bytes for this run and replay saved images by ID on later turns.
  const assetCache = new Map<string, string>();
  const { assets } = env;
  const tools: ToolSet = agentTools(env, signal, role, {
    attachImage: ({ path, mediaType, base64, assetId }) => {
      if (assetId && assets) {
        assetCache.set(assetId, base64);
      }
      steer(`image:${path}:${Date.now()}`, {
        role: 'user',
        content: [
          { type: 'text', text: `The image ${path}, as you asked to read:` },
          {
            type: 'file',
            mediaType,
            ...(assetId && assets ? { assetId } : { data: base64 }),
          },
        ],
      });
    },
  });
  const messages = checkpoint
    ? checkpoint.progress.messages
    : replayableReasoning(history, {
        earlierTurns: features.replayEarlierReasoning,
      });
  if (!checkpoint && turnContext) {
    messages.splice(-1, 0, {
      role: 'user',
      origin: 'context',
      content: turnContext,
    });
  }
  const messageLengths = new WeakMap<ModelMessage, number>();
  const estimate = (messages: ModelMessage[]) =>
    estimateTokens(messages, budget.textAttachmentBytes, messageLengths);
  const outcome: AgentOutcome = {
    generationFailed: false,
    finalMessages: messages,
    responseMessages: [],
    compacted: checkpoint?.compacted ?? false,
    awaitingUserInput: false,
    text: '',
    scorecard,
  };
  const startedAt = Date.now() - scorecard.durationMs;
  const preamble = measurePreamble(instructions, turnContext, tools);
  // The same failing call again and again: say so once, instead of letting it burn the run.
  let lastFailure = checkpoint?.lastFailure ?? { signature: '', count: 0 };
  const warnedLoops = new Set<string>(checkpoint?.warnedLoops);
  // The plan set in this run; until then, the one left from an earlier turn counts once the run works.
  let latestPlan: PlanItem[] | null = checkpoint?.latestPlan ?? null;
  let calledTools = checkpoint?.calledTools ?? false;
  let earlierPlan: Promise<PlanItem[]> | undefined;
  const readPlan = () =>
    (earlierPlan ??= env.readPlan?.().catch(() => []) ?? Promise.resolve([]));
  let planReminders = checkpoint?.planReminders ?? 0;
  let lastRemindedPlan = checkpoint?.lastRemindedPlan ?? '';

  void logger.write('generation.started', {
    messageCount: messages.length,
  });
  try {
    const result = await runLoop({
      pauseAt,
      progress: checkpoint?.progress,
      purpose:
        role === 'main' ? 'agent' : role === 'side' ? 'sideChat' : 'subagent',
      reasoningEffort,
      promptCacheKey,
      instructions,
      messages,
      tools,
      maxSteps: stepLimit,
      signal,
      write,
      inbox,
      assetCache,
      textAttachmentBytes: budget.textAttachmentBytes,
      readAsset: assets ? id => assets.read(id) : undefined,
      // A large call sometimes arrives with a nested array as a JSON string, raw line breaks in a string,
      // or a key the tool does not take; mend it instead of rejecting a whole page of source.
      repairInput: (toolName, input) => {
        const repaired = repairToolInput(
          input,
          toolParameters(tools[toolName].inputSchema).properties ?? null,
        );
        if (repaired) {
          void logger.write('tool.call_repaired', { toolName });
        }
        return repaired;
      },

      prepareStep: async ({
        messages: stepMessages,
        stepNumber,
        reportedInputTokens,
      }) => {
        await checkBudget?.();
        let prepared = stepMessages;
        const stepsLeft = stepLimit - stepNumber;
        const estimatedTokens = estimate(prepared);
        // The provider's count covers the last step; the estimate also covers its new tool results.
        const sourceTokenCount = Math.max(estimatedTokens, reportedInputTokens);
        await logger.write('context.token_check', {
          stepNumber,
          estimatedTokens,
          reportedInputTokens,
          sourceTokenCount,
          tokenLimit: budget.compactAt,
        });

        if (sourceTokenCount >= budget.compactAt) {
          try {
            const compacted = await compactContext({
              onUsage: usage => addStepUsage(scorecard, usage),
              messages: prepared,
              sourceTokens: sourceTokenCount,
              env,
              requiredAssetIds,
              signal,
              logger,
              keepRecentTokens: budget.keepRecentTokens,
              textAttachmentBytes: budget.textAttachmentBytes,
            });
            prepared = compacted.messages;
            outcome.compacted = true;
            write({ type: 'data-context-compaction', data: null });
          } catch (error) {
            if (signal.aborted) {
              throw error;
            }
            await logger.write('context.compaction_bypassed', {
              error,
              sourceTokenCount,
            });
          }
        } else if (sourceTokenCount >= budget.pruneAt) {
          const pruned = pruneToolOutputs(prepared, {
            keepTokens: budget.keepToolOutputTokens,
            minGain: budget.minPruneGain,
          });
          if (pruned.clearedCount) {
            prepared = pruned.messages;
            await logger.write('context.pruned', {
              sourceTokenCount,
              estimatedTokens: estimate(prepared),
              messageCount: pruned.clearedCount,
            });
          }
        }

        // Sent once, and kept by later steps like any other message.
        if (role === 'main' && stepsLeft === WRAP_UP_STEPS) {
          prepared = [
            ...prepared,
            {
              role: 'user',
              origin: 'steering',
              content: `Only ${stepsLeft} steps remain in this run before it is cut off. Finish what you can within the requested scope. Respect all limits on committing and publishing. Report the result and anything unfinished.`,
            },
          ];
        }
        outcome.finalMessages = prepared;
        return {
          ...(prepared !== stepMessages && { messages: prepared }),
          // A subagent's last step writes its report.
          ...(role !== 'main' &&
            stepsLeft <= 1 && { toolChoice: 'none' as const }),
        };
      },

      onUsage: usage => addStepUsage(scorecard, usage),
      onStepEnd: async step => {
        const { inputTokens, cachedInputTokens, outputTokens } = step.usage;
        const used = inputTokens + cachedInputTokens + outputTokens;
        write({
          type: 'data-context-usage',
          id: 'context-usage',
          data: {
            used,
            limit: budget.compactAt,
            window: MODEL_CONTEXT_WINDOW,
            composition: compositionOf(preamble, used),
          },
        });
        scorecard.durationMs = Date.now() - startedAt;
        // A reply cut off at the output limit loses the task unless the run carries on.
        if (step.finishReason === 'length' && features.continueCutOff) {
          steer(`continue:${step.stepNumber}`, {
            role: 'user',
            content: CONTINUE_CUT_OFF,
          });
        }
        const toolCalls = step.content.filter(
          part => part.type === 'tool-call',
        ).length;
        calledTools ||= toolCalls > 0;
        const finalAnswer = step.finishReason === 'stop' && toolCalls === 0;
        // If the agent stops without tool calls (and isn't asking a question) while its own plan
        // still has unfinished steps, steer it to complete or close them out.
        if (
          finalAnswer &&
          !step.text.trim().endsWith('?') &&
          planReminders < 2
        ) {
          if (!latestPlan && calledTools && role === 'main') {
            latestPlan = await readPlan();
          }
          const remaining = (latestPlan ?? [])
            .filter(item => item.status !== 'done')
            .map(item => item.title);
          const planKey = remaining.join('\n');
          if (remaining.length > 0 && planKey !== lastRemindedPlan) {
            planReminders += 1;
            lastRemindedPlan = planKey;
            steer(`incomplete-plan:${step.stepNumber}`, {
              role: 'user',
              content: incompletePlanMessage(remaining),
            });
          }
        }
        await logger.write('generation.step', {
          stepNumber: step.stepNumber,
          modelId: step.modelId,
          finishReason: step.finishReason,
          reportedInputTokens: inputTokens + cachedInputTokens,
          cachedInputTokens,
          outputTokens,
          // Visible text the step wrote; on a step that also calls tools, it's narration nobody reads.
          textCharacters: step.text.length,
          toolCalls,
        });
      },

      onToolStart: ({ toolName, toolCallId }) => {
        if (role === 'main' && !latestPlan && toolName !== 'updatePlan') {
          void readPlan();
        }
        void logger.write('tool.execution_started', { toolCallId, toolName });
      },
      onToolEnd: async ({ toolCall, executed, output, error, durationMs }) => {
        if (!executed) {
          scorecard.toolErrors += 1;
          await logger.write('tool.call_rejected', {
            toolCallId: toolCall.toolCallId,
            toolName: toolCall.toolName,
            errorCode: 'INVALID_INPUT',
          });
          return;
        }
        const object = isRecord(output) ? output : undefined;
        if (toolCall.toolName === 'subagent' && object && 'note' in object) {
          scorecard.subagentRuns += 1;
        }
        const failure = object?.error;
        const status = toolStatus(object, error);
        if (toolCall.toolName === 'updatePlan' && status === 'success') {
          latestPlan = (toolCall.input as { items: PlanItem[] }).items;
        }
        scorecard.toolCalls += 1;
        if (status === 'command_failed') {
          scorecard.commandFailures += 1;
        }
        if (status === 'error') {
          scorecard.toolErrors += 1;
        }
        if (status !== 'success') {
          const signature = `${toolCall.toolName}:${JSON.stringify(toolCall.input)}`;
          lastFailure = {
            signature,
            count:
              lastFailure.signature === signature ? lastFailure.count + 1 : 1,
          };
          if (
            features.loopWarning &&
            lastFailure.count >= STUCK_REPEATS &&
            !warnedLoops.has(signature)
          ) {
            warnedLoops.add(signature);
            steer(`stuck:${toolCall.toolCallId}`, {
              role: 'user',
              content: stuckMessage(toolCall.toolName, lastFailure.count),
            });
          }
        } else {
          lastFailure = { signature: '', count: 0 };
        }
        const code = isRecord(failure) ? failure.code : undefined;
        await logger.write('tool.execution_finished', {
          toolCallId: toolCall.toolCallId,
          toolName: toolCall.toolName,
          durationMs,
          status,
          errorCode:
            typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(code)
              ? code
              : status === 'error'
                ? 'FAILED'
                : undefined,
        });
      },
    });
    if (result.paused) {
      outcome.paused = {
        progress: {
          messages: result.messages,
          responseMessages: result.responseMessages,
          stepCount: result.stepCount,
          reportedInputTokens: result.reportedInputTokens,
          pending: result.pending,
        },
        inbox: inbox.snapshot(),
        scorecard,
        compacted: outcome.compacted,
        lastFailure,
        warnedLoops: [...warnedLoops],
        latestPlan,
        calledTools,
        planReminders,
        lastRemindedPlan,
      };
    }
    outcome.finalMessages = result.messages;
    outcome.responseMessages = result.responseMessages;
    outcome.text = result.text;
    outcome.finishReason = result.finishReason;
    outcome.awaitingUserInput = result.awaitingClient;
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    outcome.generationFailed = true;
    outcome.error = errorMessage(error, String(error));
    await logger.write('generation.source_error', { error });
  } finally {
    scorecard.durationMs = Date.now() - startedAt;
    await logger.write('generation.scorecard', outcome.scorecard);
    await logger.write(
      outcome.paused ? 'generation.paused' : 'generation.finished',
      {
        finishReason: outcome.finishReason,
        finalTextCharacters: outcome.text.length,
      },
    );
  }
  return outcome;
}

/** About 4 characters per token: a display estimate (the budget's own estimate errs high). */
const displayTokens = (characters: number) => Math.round(characters / 4);

function measurePreamble(
  instructions: string,
  turnContext: string | undefined,
  tools: ToolSet,
) {
  const sections = instructionSections(instructions);
  const definitions = responsesTools(tools).reduce(
    (total, tool) => total + JSON.stringify(tool).length,
    0,
  );
  return {
    system: displayTokens(sections.system.length),
    tools: displayTokens(definitions),
    memory: displayTokens(sections.memory.length),
    guidance: displayTokens(sections.guidance.length),
    session: displayTokens(turnContext?.length ?? 0),
  };
}

/** The context by part; the conversation is whatever the model's own count leaves after the rest. */
function compositionOf(
  preamble: ReturnType<typeof measurePreamble>,
  used: number,
) {
  const fixed =
    preamble.system +
    preamble.tools +
    preamble.memory +
    preamble.guidance +
    preamble.session;
  return { ...preamble, conversation: Math.max(0, used - fixed) };
}
