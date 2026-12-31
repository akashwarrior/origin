import path from 'node:path';

import type { ModelMessage } from '@/ai/model/messages';

import { runAgent, type HarnessFeatures, type Scorecard } from '@/ai/agent';
import { Inbox } from '@/ai/loop';
import { LocalSubagents } from '@/ai/subagents';
import { agentInstructions, turnContext } from '@/ai/context/instructions';
import { FILE_CHANGE_TOOLS } from '@/ai/tools/machine';
import type { TraceLogger } from '@/ai/trace-logger';
import { startMachine } from './machine';
import { parseChecks, type Task } from './tasks';
import { errorMessage } from '@/lib/utils';

export type Mode = 'agent' | 'oracle' | 'none';

export type TrialResult = {
  task: string;
  variant: string;
  run: number;
  mode: Mode;
  passed: boolean;
  checks: Record<string, boolean>;
  checksPassed: number;
  checksTotal: number;
  scorecard?: Scorecard;
  /** Input tokens of the first model call: the preamble plus the task. */
  firstStepInputTokens?: number;
  /** The largest input any one step sent. */
  peakInputTokens?: number;
  compactions: number;
  prunes: number;
  /** Harness messages delivered (completion check, images, loop warnings, continuations). */
  steered: string[];
  /** Files the agent changed after its completion check: what the check bought. */
  changesAfterCheck: number;
  /** Time spent running tools, summed (they can overlap). */
  toolMs: number;
  /** Each model call's input and how much of it the provider served from its cache. */
  stepUsage: Array<{
    input: number;
    cached: number;
    output: number;
    text: number;
    toolCalls: number;
  }>;
  /** Every failed or rejected tool call. */
  toolFailures: Array<{ tool: string; code: string }>;
  finishReason?: string;
  reply?: string;
  error?: string;
  wallMs: number;
};

const TRIAL_TIMEOUT_MS = 20 * 60_000;
const SESSION = `# This session
An evaluation machine without network access. Nobody will answer questions, so make reasonable choices yourself and finish the task.`;

type Event = {
  afterCheck: boolean;
  event: string;
  data: Record<string, unknown>;
};

/** Reports from subagents can wake the agent this many times per turn, at most. */
const MAX_WAKES = 8;

/** One task, one harness configuration, on a fresh machine; graded by the task's hidden checks. */
export async function runTrial(
  task: Task,
  variant: string,
  features: Partial<HarnessFeatures> & { subagents?: boolean },
  run: number,
  mode: Mode,
): Promise<TrialResult> {
  const started = Date.now();
  const events: Event[] = [];
  function trialLogger(mainRun: boolean) {
    let afterCheck = false;
    return {
      write: async (event: string, payload: unknown) => {
        const data = (payload ?? {}) as Record<string, unknown>;
        if (
          mainRun &&
          event === 'generation.steered' &&
          data.detail === 'completion-check'
        ) {
          afterCheck = true;
        }
        events.push({ event, data, afterCheck });
      },
    } as unknown as TraceLogger;
  }
  let machine: Awaited<ReturnType<typeof startMachine>> | undefined;
  const result: TrialResult = {
    task: task.id,
    variant,
    run,
    mode,
    passed: false,
    checks: {},
    checksPassed: 0,
    checksTotal: task.checks,
    compactions: 0,
    prunes: 0,
    steered: [],
    changesAfterCheck: 0,
    toolMs: 0,
    wallMs: 0,
    stepUsage: [],
    toolFailures: [],
  };
  try {
    machine = await startMachine();
    await machine.copyIn(path.join(task.dir, 'setup.sh'), '/tmp/setup.sh');
    const setup = await machine.sh('bash -e /tmp/setup.sh && rm /tmp/setup.sh');
    if (setup.exitCode !== 0) {
      throw new Error(`Setup failed: ${setup.output.slice(-500)}`);
    }

    if (mode === 'oracle') {
      await machine.copyIn(
        path.join(task.dir, 'reference.sh'),
        '/tmp/reference.sh',
      );
      const reference = await machine.sh(
        'bash -e /tmp/reference.sh && rm /tmp/reference.sh',
      );
      if (reference.exitCode !== 0) {
        throw new Error(`Reference failed: ${reference.output.slice(-500)}`);
      }
    } else if (mode === 'agent') {
      // Each turn is a run, as in a session: the next starts from where the last one's context ended.
      const signal = AbortSignal.timeout(TRIAL_TIMEOUT_MS);
      let history: ModelMessage[] = [];
      const { subagents: withSubagents = true, ...harness } = features;
      const promptCacheKey = `eval:${task.id}:${variant}:${run}:${started}`;
      // As in the app: subagents run in the background, and a report wakes the agent once its turn has ended.
      const subagents = withSubagents
        ? new LocalSubagents({
            env: machine.env,
            logger: trialLogger(false),
            signal,
            promptCacheKey,
            onUsage: card =>
              (result.scorecard = addScorecards(result.scorecard, card)),
          })
        : null;
      const instructions = await agentInstructions(machine.env);
      for (const turn of task.turns) {
        let next: string[] = [turn];
        for (let wake = 0; next.length && wake <= MAX_WAKES; wake++) {
          if (subagents) {
            subagents.inbox = new Inbox();
          }
          const outcome = await runAgent({
            env: { ...machine.env, subagents: subagents?.host },
            messages: [
              ...history,
              ...next.map(content => ({
                role: 'user' as const,
                ...(wake > 0 && { origin: 'report' as const }),
                content,
              })),
            ],
            instructions,
            turnContext: wake === 0 ? turnContext(SESSION) : undefined,
            signal,
            logger: trialLogger(true),
            features: harness,
            inbox: subagents?.inbox,
            promptCacheKey,
          });
          result.reply = outcome.text;
          result.finishReason = outcome.finishReason;
          result.scorecard = addScorecards(result.scorecard, outcome.scorecard);
          history = outcome.finalMessages;
          if (outcome.generationFailed) {
            throw new Error('The model call failed during the trial.');
          }
          if (!subagents) {
            break;
          }
          const late = subagents.takeUndelivered();
          subagents.inbox = undefined;
          await subagents.settled();
          next = [...late, ...subagents.takeUndelivered()];
        }
      }
    }

    // The graders arrive only now, so the agent never saw them.
    await machine.copyIn(path.join(task.dir, 'grade'), '/grader');
    await machine.copyIn(
      path.join(import.meta.dirname, 'regression.sh'),
      '/grader/regression.sh',
    );
    const graded = await machine.sh('bash /grader/grade.sh');
    if (graded.exitCode !== 0) {
      throw new Error(
        `Grader exited ${graded.exitCode}: ${graded.output.slice(-500)}`,
      );
    }
    result.checks = parseChecks(graded.output, task.checks);
    result.checksPassed = Object.values(result.checks).filter(Boolean).length;
    result.passed = result.checksPassed === result.checksTotal;
  } catch (error) {
    result.error = errorMessage(error, String(error));
  } finally {
    await machine?.remove();
  }

  result.stepUsage = events
    .filter(e => e.event === 'generation.step')
    .map(e => ({
      input: Number(e.data.reportedInputTokens ?? 0),
      cached: Number(e.data.cachedInputTokens ?? 0),
      output: Number(e.data.outputTokens ?? 0),
      text: Number(e.data.textCharacters ?? 0),
      toolCalls: Number(e.data.toolCalls ?? 0),
    }));
  result.toolFailures = events.flatMap(e => {
    if (e.event === 'tool.call_rejected') {
      return [{ tool: String(e.data.toolName), code: 'INVALID_INPUT' }];
    }
    if (e.event === 'tool.execution_finished' && e.data.status === 'error') {
      return [
        {
          tool: String(e.data.toolName),
          code: String(e.data.errorCode ?? 'FAILED'),
        },
      ];
    }
    return [];
  });
  const steps = result.stepUsage.map(s => s.input);
  result.firstStepInputTokens = steps[0];
  result.peakInputTokens = steps.length ? Math.max(...steps) : undefined;
  result.compactions = events.filter(
    e => e.event === 'context.compacted',
  ).length;
  result.prunes = events.filter(e => e.event === 'context.pruned').length;
  for (const e of events) {
    if (e.event === 'generation.steered') {
      result.steered.push(String(e.data.detail).split(':')[0]);
    }
    if (e.event === 'tool.execution_finished') {
      result.toolMs += Number(e.data.durationMs ?? 0);
      if (
        e.afterCheck &&
        e.data.status === 'success' &&
        FILE_CHANGE_TOOLS.has(String(e.data.toolName))
      ) {
        result.changesAfterCheck += 1;
      }
    }
  }
  result.wallMs = Date.now() - started;
  return result;
}

function addScorecards(a: Scorecard | undefined, b: Scorecard): Scorecard {
  if (!a) {
    return { ...b };
  }
  return Object.fromEntries(
    Object.entries(b).map(([key, value]) => [
      key,
      a[key as keyof Scorecard] + value,
    ]),
  ) as Scorecard;
}
