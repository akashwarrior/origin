import { basename } from 'node:path';
import { PRICE_PER_MILLION, type ReasoningEffort } from '@/ai/config';
import {
  CONTEXT_BUDGET,
  MODEL_CONTEXT_WINDOW,
  type ContextBudget,
} from '@/ai/context/budget';
import { compactContext } from '@/ai/context/compact';
import { estimateTokens } from '@/ai/context/estimate';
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
import type { DataPart } from '@/ai/message/data-part';
import type { ModelMessage } from '@/ai/model/messages';
import { responsesTools } from '@/ai/model/responses';
import {
  COMPLETION_CHECK,
  CONTINUE_CUT_OFF,
  incompletePlanMessage,
  stuckMessage,
} from '@/ai/prompts/completion-check';
import { replayableReasoning } from '@/ai/reasoning-replay';
import { repairToolInput } from '@/ai/tool-input-repair';
import { agentTools, type AgentRole } from '@/ai/tools';
import { FILE_CHANGE_TOOLS } from '@/ai/tools/machine';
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
export type HarnessFeatures = {
  /** One review request after the run changed files (the session's agent only). */
  completionCheck: boolean;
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
};

export const DEFAULT_FEATURES: HarnessFeatures = {
  completionCheck: true,
  loopWarning: true,
  continueCutOff: true,
  replayEarlierReasoning: true,
  budget: CONTEXT_BUDGET,
};

/** Run costs and activity counters shared by the app and evals. */
export type Scorecard = {
  steps: number;
  toolCalls: number;
  /** Calls the harness failed or rejected: wasted steps it can fix. */
  toolErrors: number;
  /** Shell commands that ran and exited non-zero (a failing test, grep finding nothing): normal work. */
  commandFailures: number;
  /** Subagents this run started (their own runs keep their own scorecards). */
  subagentRuns: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  durationMs: number;
};

export const emptyScorecard = (): Scorecard => ({
  steps: 0,
  toolCalls: 0,
  toolErrors: 0,
  commandFailures: 0,
  subagentRuns: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  costUsd: 0,
  durationMs: 0,
});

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

export type AgentCheckpoint = {
  progress: LoopProgress;
  inbox: ReturnType<Inbox['snapshot']>;
  scorecard: Scorecard;
  compacted: boolean;
  checkedWork: boolean;
  lastFailure: { signature: string; count: number };
  warnedLoops: string[];
  latestPlan: PlanItem[] | null;
  calledTools: boolean;
  usedShell: boolean;
  startState: string | null;
  planReminders: number;
  lastRemindedPlan: string;
};

/** What a run did. */
export type AgentOutcome = {
  paused?: AgentCheckpoint;
  /** The model or the stream failed (not a stop). */
  generationFailed: boolean;
  error?: string;
  /** The model's working context at the end, for storing as a checkpoint. */
  finalMessages: ModelMessage[];
  /** Everything the run added to the conversation, in order: stored and replayed as the turn. */
  responseMessages: ModelMessage[];
  compacted: boolean;
  /** The agent changed files and was asked to check its work before finishing. */
  checkedWork: boolean;
  /** The run stopped on a question to the user. */
  awaitingUserInput: boolean;
  /** The reply: the last step's text. */
  text: string;
  scorecard: Scorecard;
  finishReason?: FinishReason;
};

export type AgentRunOptions = {
  checkpoint?: AgentCheckpoint;
  pauseAt?: number;
  env: AgentEnvironment;
  role?: AgentRole;
  /** The conversation so far, ending with the message to act on. */
  messages: ModelMessage[];
  /** Everything before the conversation: prompt, memory, guidance (`agentInstructions`). */
  instructions: string;
  /** This turn's facts (`turnContext`), sent just before the latest message so the history stays cached. */
  turnContext?: string;
  signal: AbortSignal;
  logger: TraceLogger;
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
};

/** Returns true for local `.env*` config writes so setup-only tasks don't trigger code-change audits. */
function isSetupOnlyWrite(path: string): boolean {
  const base = basename(path);
  return base === '.env' || base.startsWith('.env.');
}

/**
 * Each repository's HEAD and a hash of its changes. Different at the end of a run means the run
 * changed code, including through the shell (sed, git apply, codegen). Null when it can't be read.
 */
async function workspaceState(env: AgentEnvironment, signal: AbortSignal) {
  const script = `find "$WORKSPACE" -maxdepth 3 -name .git -prune -printf '%h\\n' 2>/dev/null | sort | while IFS= read -r d; do
  head=$(git -C "$d" rev-parse --verify HEAD 2>/dev/null)
  state=changed
  if [ -n "$head" ] && [ "$head" = "$(git -C "$d" rev-parse --verify '@{upstream}' 2>/dev/null)" ] && [ -z "$(git -C "$d" status --porcelain)" ]; then
    state=clean
    hash=""
  else
    hash=$({ git -C "$d" status --porcelain; git -C "$d" diff HEAD; } 2>/dev/null | md5sum)
  fi
  printf '%s\\t%s\\t%s\\t%s\\n' "$d" "$state" "$head" "$hash"
done`;
  try {
    const { stdout } = await env.inspect(script, {
      signal,
      env: { WORKSPACE: env.workspace },
    });
    return stdout;
  } catch {
    return null;
  }
}

// A fresh checkout at its upstream commit is setup. Keep checking edits, new commits and deletions.
function changedCode(before: string, after: string) {
  const previous = new Set(before.split('\n').map(line => line.split('\t')[0]));
  const relevant = after.split('\n').filter(line => {
    const [path, state] = line.split('\t');
    return state !== 'clean' || previous.has(path);
  });
  return before.trimEnd() !== relevant.join('\n').trimEnd();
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
  const steer = (id: string, message: ModelMessage, queued = false) => {
    if (queued) {
      inbox.queue(id, message);
    } else {
      inbox.steer(id, message);
    }
    void logger.write('generation.steered', { detail: id.split(':')[0] });
  };
  // Reuse captured bytes for this run and replay saved images by ID on later turns.
  const assetCache = new Map<string, string>();
  const tools = agentTools(env, signal, role, {
    attachImage: ({ path, mediaType, base64, assetId }) => {
      if (assetId) {
        assetCache.set(assetId, base64);
      }
      steer(`image:${path}:${Date.now()}`, {
        role: 'user',
        content: [
          { type: 'text', text: `The image ${path}, as you asked to read:` },
          {
            type: 'file',
            mediaType,
            ...(assetId && env.assets ? { assetId } : { data: base64 }),
          },
        ],
      });
    },
  });
  const replayable = replayableReasoning(history, {
    earlierTurns: features.replayEarlierReasoning,
  });
  const messages: ModelMessage[] = turnContext
    ? [
        ...replayable.slice(0, -1),
        { role: 'user', origin: 'context', content: turnContext },
        ...replayable.slice(-1),
      ]
    : replayable;
  const outcome: AgentOutcome = {
    generationFailed: false,
    finalMessages: messages,
    responseMessages: [],
    compacted: checkpoint?.compacted ?? false,
    checkedWork: checkpoint?.checkedWork ?? false,
    awaitingUserInput: false,
    text: '',
    scorecard,
  };
  const startedAt = Date.now() - scorecard.durationMs;
  const preamble = measurePreamble(instructions, turnContext, tools);
  // Once the run has changed files, its first final answer is followed by one review pass:
  // agents tend to stop at their own happy-path tests.
  const queueCompletionCheck = () => {
    if (outcome.checkedWork || role !== 'main' || !features.completionCheck) {
      return;
    }
    outcome.checkedWork = true;
    steer(
      'completion-check',
      { role: 'user', content: COMPLETION_CHECK },
      true,
    );
  };
  // The same failing call again and again: say so once, instead of letting it burn the run.
  let lastFailure = checkpoint?.lastFailure ?? { signature: '', count: 0 };
  const warnedLoops = new Set<string>(checkpoint?.warnedLoops);
  // The plan set in this run; until then, the one left from an earlier turn counts once the run works.
  let latestPlan: PlanItem[] | null = checkpoint?.latestPlan ?? null;
  const earlierPlan =
    role === 'main' && env.readPlan
      ? env.readPlan().catch(() => [])
      : Promise.resolve([]);
  let calledTools = checkpoint?.calledTools ?? false;
  // Edits through the shell don't show up as editFile/writeFile calls: compare the repositories instead.
  const startState = checkpoint
    ? Promise.resolve(checkpoint.startState)
    : role === 'main' && features.completionCheck
      ? workspaceState(env, signal)
      : null;
  let usedShell = checkpoint?.usedShell ?? false;
  let planReminders = checkpoint?.planReminders ?? 0;
  let lastRemindedPlan = checkpoint?.lastRemindedPlan ?? '';
  // One part per reply, replaced after each step: the provider's count for the latest step.
  const usage = (data: DataPart['context-usage']) =>
    write({ type: 'data-context-usage', id: 'context-usage', data });

  void logger.write('generation.started', {
    messageCount: messages.length,
    detail: role,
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
      readAsset: env.assets ? id => env.assets!.read(id) : undefined,
      // A large call sometimes arrives with a nested array as a JSON string, raw line breaks in a string,
      // or a key the tool does not take; mend it instead of rejecting a whole page of source.
      repairInput: (toolName, input) => {
        const repaired = repairToolInput(
          typeof input === 'string' ? input : JSON.stringify(input),
          toolProperties(tools, toolName),
        );
        if (repaired) {
          void logger.write('tool.call_repaired', { toolName });
        }
        return repaired;
      },

      prepareStep: async ({ messages: stepMessages, steps }) => {
        await checkBudget?.();
        let prepared = stepMessages;
        const stepsLeft = stepLimit - steps.length;
        const estimatedTokens = estimateTokens(
          prepared,
          budget.textAttachmentBytes,
        );
        const previous = steps.at(-1);
        const reportedInputTokens = previous
          ? previous.usage.inputTokens + previous.usage.cachedInputTokens
          : 0;
        // The provider's count covers the last step; the estimate also covers its new tool results.
        const sourceTokenCount = Math.max(estimatedTokens, reportedInputTokens);
        await logger.write('context.token_check', {
          stepNumber: steps.length,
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
              env,
              requiredAssetIds,
              signal,
              logger,
              keepRecentTokens: budget.keepRecentTokens,
              textAttachmentBytes: budget.textAttachmentBytes,
            });
            prepared = compacted.messages;
            outcome.compacted = true;
            write({
              type: 'data-context-compaction',
              data: {
                sourceTokenCount: compacted.sourceTokens,
                compactedTokenCount: compacted.compactedTokens,
              },
            });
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
              estimatedTokens: estimateTokens(
                prepared,
                budget.textAttachmentBytes,
              ),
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
        const {
          inputTokens,
          cachedInputTokens,
          outputTokens,
          reasoningTokens,
        } = step.usage;
        const used = inputTokens + cachedInputTokens + outputTokens;
        usage({
          model: step.modelId,
          used,
          limit: budget.compactAt,
          window: MODEL_CONTEXT_WINDOW,
          composition: compositionOf(preamble, used),
          breakdown: {
            input: inputTokens,
            cached: cachedInputTokens,
            output: Math.max(0, outputTokens - reasoningTokens),
            reasoning: reasoningTokens,
          },
        });
        const card = outcome.scorecard;
        card.durationMs = Date.now() - startedAt;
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
        if (toolCalls) {
          calledTools = true;
        }
        const finalAnswer = step.finishReason === 'stop' && toolCalls === 0;
        if (finalAnswer && startState && usedShell && !outcome.checkedWork) {
          const [before, after] = await Promise.all([
            startState,
            workspaceState(env, signal),
          ]);
          if (before !== null && after !== null && changedCode(before, after)) {
            queueCompletionCheck();
          }
        }
        // If the agent stops without tool calls (and isn't asking a question) while its own plan
        // still has unfinished steps, steer it to complete or close them out.
        if (
          finalAnswer &&
          !step.text.trim().endsWith('?') &&
          planReminders < 2
        ) {
          const plan = latestPlan ?? (calledTools ? await earlierPlan : []);
          const remaining = plan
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

      onToolStart: toolCall =>
        void logger.write('tool.execution_started', {
          toolCallId: toolCall.toolCallId,
          toolName: toolCall.toolName,
        }),
      onToolEnd: async ({ toolCall, executed, output, error, durationMs }) => {
        const card = outcome.scorecard;
        if (!executed) {
          card.toolErrors += 1;
          await logger.write('tool.call_rejected', {
            toolCallId: toolCall.toolCallId,
            toolName: toolCall.toolName,
            errorCode: 'INVALID_INPUT',
          });
          return;
        }
        if (toolCall.toolName === 'shell') {
          usedShell = true;
        }
        const object =
          output && typeof output === 'object'
            ? (output as Record<string, unknown>)
            : null;
        if (toolCall.toolName === 'subagent' && object && 'note' in object) {
          card.subagentRuns += 1;
        }
        const failure = object?.error;
        const exitCode = object?.exitCode;
        const commandFailed =
          !error && !failure && typeof exitCode === 'number' && exitCode !== 0;
        const failed =
          !commandFailed &&
          (Boolean(error) ||
            Boolean(failure) ||
            object?.status === 'error' ||
            object?.status === 'failed');
        if (toolCall.toolName === 'updatePlan' && !failed) {
          latestPlan = (toolCall.input as { items: PlanItem[] }).items;
        }
        if (
          FILE_CHANGE_TOOLS.has(toolCall.toolName) &&
          object?.status === 'success' &&
          !isSetupOnlyWrite((toolCall.input as { path: string }).path)
        ) {
          queueCompletionCheck();
        }
        card.toolCalls += 1;
        if (commandFailed) {
          card.commandFailures += 1;
        }
        if (failed) {
          card.toolErrors += 1;
        }
        if (failed || commandFailed) {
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
        const code =
          failure && typeof failure === 'object' && 'code' in failure
            ? (failure as { code: unknown }).code
            : undefined;
        await logger.write('tool.execution_finished', {
          toolCallId: toolCall.toolCallId,
          toolName: toolCall.toolName,
          durationMs,
          status: failed
            ? 'error'
            : commandFailed
              ? 'command_failed'
              : 'success',
          errorCode:
            typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(code)
              ? code
              : failed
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
          steps: result.steps,
          pending: result.pending,
        },
        inbox: inbox.snapshot(),
        scorecard,
        checkedWork: outcome.checkedWork,
        compacted: outcome.compacted,
        lastFailure,
        warnedLoops: [...warnedLoops],
        latestPlan,
        calledTools,
        usedShell,
        startState: await startState,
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
    outcome.scorecard.durationMs = Date.now() - startedAt;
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

function toolProperties(tools: ToolSet, toolName: string) {
  const tool = tools[toolName];
  return (
    (toolParameters(tool.inputSchema).properties as Parameters<
      typeof repairToolInput
    >[1]) ?? null
  );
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
