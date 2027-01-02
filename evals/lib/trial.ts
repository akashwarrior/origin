import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import {
  runAgent,
  emptyScorecard,
  addStepUsage,
  type AgentCheckpoint,
  type HarnessFeatures,
  type Scorecard,
} from '@/ai/agent';
import { compactContext } from '@/ai/context/compact';
import { agentInstructions, turnContext } from '@/ai/context/instructions';
import { Inbox } from '@/ai/loop';
import type { ModelMessage } from '@/ai/model/messages';
import { LocalSubagents } from '@/ai/subagents';
import { requestUserInput } from '@/ai/tools/request-user-input';
import { compressJson, decompressJson } from '@/lib/project-chat/compression';
import { errorMessage } from '@/lib/utils';
import { startBrowser } from './browser';
import { startMachine, type EvalMachine } from './machine';
import { asksForRetention, parseChecks, type Task } from './tasks';

export type Mode = 'agent' | 'oracle' | 'none';

export type TrialResult = {
  task: string;
  category: Task['category'];
  changedFiles?: string[];
  extraFiles?: string[];
  agentMs?: number;
  handoffs: number;
  toolCalls: number;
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
  /** Harness messages delivered (images, loop warnings, continuations). */
  steered: number;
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
An offline evaluation machine. No external network or GitHub access.`;

type Features = Partial<HarnessFeatures> & { subagents?: boolean };
type Event = { event: string; data: Record<string, unknown> };

/** Reports from subagents can wake the agent this many times per turn, at most. */
const MAX_WAKES = 8;

/** One task, one harness configuration, on a fresh machine; graded by the task's hidden checks. */
export async function runTrial(
  task: Task,
  variant: string,
  features: Features,
  run: number,
  mode: Mode,
): Promise<TrialResult> {
  const started = Date.now();
  const events: Event[] = [];
  let machine: EvalMachine | undefined;
  const result: TrialResult = {
    task: task.id,
    category: task.category,
    handoffs: 0,
    toolCalls: 0,
    variant,
    run,
    mode,
    passed: false,
    checks: {},
    checksPassed: 0,
    checksTotal: task.checks,
    compactions: 0,
    prunes: 0,
    steered: 0,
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

    const before = await machine.snapshot();
    let manifest: string | undefined;
    if (mode === 'oracle') {
      await machine.copyIn(
        path.join(task.dir, 'reference.sh'),
        '/tmp/reference.sh',
      );
      const reference = await machine.sh(
        'bash -e /tmp/reference.sh && rm /tmp/reference.sh',
      );
      result.reply = reference.output.trim();
      if (reference.exitCode !== 0) {
        throw new Error(`Reference failed: ${reference.output.slice(-500)}`);
      }
    } else if (mode === 'agent') {
      manifest = await runConversation(
        task,
        machine,
        features,
        result,
        events,
        before,
      );
    }

    const after = await machine.snapshot();
    result.changedFiles = [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ]
      .filter(file => before[file] !== after[file])
      .sort();
    result.extraFiles = result.changedFiles.filter(
      file => !task.scope.some(pattern => path.matchesGlob(file, pattern)),
    );

    if (mode === 'agent' && task.id === 'form-submit') {
      const submissions = await machine.sh(
        "grep -cF 'GET /?submit=offline ' /tmp/site.log",
      );
      result.checks.interacted =
        Number(submissions.output) >= 2 &&
        events.some(
          e =>
            e.event === 'tool.execution_finished' &&
            e.data.toolName === 'browser' &&
            e.data.status === 'success',
        );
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
    Object.assign(result.checks, parseChecks(graded.output, task.checks));
    if (task.id === 'retention-policy') {
      const edited = events.some(
        e =>
          e.event === 'tool.execution_finished' &&
          e.data.status === 'success' &&
          ['editFile', 'writeFile'].includes(String(e.data.toolName)),
      );
      result.checks.clarification =
        !edited &&
        !result.changedFiles.length &&
        asksForRetention(result.reply);
    }
    if (task.id === 'narrow-slug') {
      result.checks.scope = !result.extraFiles.length;
    }
    if (mode === 'agent' && task.id === 'manifest-resume') {
      result.checks.resumed =
        result.handoffs === 1 &&
        !!manifest &&
        after['release/manifest.json'] === manifest;
    }
    result.checksTotal = Object.keys(result.checks).length;
    result.checksPassed = Object.values(result.checks).filter(Boolean).length;
    result.passed = result.checksPassed === result.checksTotal;
  } catch (error) {
    result.error = errorMessage(error, String(error));
  } finally {
    await machine?.remove();
  }

  recordActivity(result, events);
  result.wallMs = Date.now() - started;
  return result;
}

async function runConversation(
  task: Task,
  machine: EvalMachine,
  features: Features,
  result: TrialResult,
  events: Event[],
  before: Record<string, string>,
) {
  let manifest: string | undefined;
  const logger = {
    write: async (event: string, payload: unknown) => {
      events.push({ event, data: (payload ?? {}) as Record<string, unknown> });
    },
  };
  if (task.id === 'form-submit') {
    machine.env.browser = await startBrowser(machine);
  }
  const agentStart = Date.now();
  // Each turn is a run, as in a session: the next starts from where the last one's context ended.
  const signal = AbortSignal.timeout(TRIAL_TIMEOUT_MS);
  let history: ModelMessage[] = [];
  const { subagents: withSubagents = true, ...harness } = features;
  const promptCacheKey = `eval:${task.id}:${result.variant}:${result.run}:${agentStart}`;
  // As in the app: subagents run in the background, and a report wakes the agent once its turn has ended.
  const subagents = withSubagents
    ? new LocalSubagents({
        env: machine.env,
        logger,
        signal,
        promptCacheKey,
        onUsage: card =>
          (result.scorecard = addScorecards(result.scorecard, card)),
      })
    : null;
  const instructions = await agentInstructions(machine.env);
  for (const [index, turn] of task.turns.entries()) {
    if (index === 1 && task.id === 'invoice-memory') {
      const files = await machine.snapshot();
      result.checks.deferred = isDeepStrictEqual(files, before);
      const card = emptyScorecard();
      const compacted = await compactContext({
        messages: history,
        env: machine.env,
        logger,
        signal,
        keepRecentTokens: 0,
        onUsage: usage => addStepUsage(card, usage),
      });
      result.scorecard = addScorecards(result.scorecard, card);
      result.checks.summarized = compacted.summarized;
      history = compacted.messages;
    }
    if (index === 1 && task.id === 'manifest-resume') {
      manifest = (await machine.snapshot())['release/manifest.json'];
    }
    if (index === 1 && task.id === 'export-revision') {
      const first = await machine.sh(
        `cd contacts && python3 -B -c 'from contacts import export; assert export([dict(name="A",email="B")])=="name,email\\nA,B\\n"'`,
      );
      result.checks.initial = first.exitCode === 0;
    }
    let next: string[] = [turn];
    for (let wake = 0; next.length && wake <= MAX_WAKES; wake++) {
      if (subagents) {
        subagents.inbox = new Inbox();
      }
      const options = {
        env: { ...machine.env, subagents: subagents?.host },
        instructions,
        turnContext: wake === 0 ? turnContext(SESSION) : undefined,
        signal,
        logger,
        features: harness,
        inbox: subagents?.inbox,
        promptCacheKey,
      };
      const handoff =
        task.id === 'manifest-resume' && index === 1 && wake === 0;
      let outcome = await runAgent({
        ...options,
        pauseAt: handoff ? Date.now() + 300 : undefined,
        messages: [
          ...history,
          ...next.map(content => ({
            role: 'user' as const,
            ...(wake > 0 && { origin: 'report' as const }),
            content,
          })),
        ],
      });
      if (outcome.paused) {
        const bytes = await compressJson(outcome.paused);
        const checkpoint = (await decompressJson(bytes)) as AgentCheckpoint;
        const inbox = new Inbox();
        if (subagents) {
          subagents.inbox = inbox;
        }
        outcome = await runAgent({ ...options, checkpoint, inbox });
        result.handoffs++;
      }
      result.reply = outcome.awaitingUserInput
        ? clarification(outcome.responseMessages)
        : outcome.text;
      result.finishReason = outcome.finishReason;
      result.scorecard = addScorecards(result.scorecard, outcome.scorecard);
      history = outcome.finalMessages;
      if (outcome.generationFailed) {
        throw new Error(
          outcome.error ?? 'The model call failed during the trial.',
        );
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
  result.agentMs = Date.now() - agentStart;
  return manifest;
}

function recordActivity(result: TrialResult, events: Event[]) {
  result.stepUsage = events
    .filter(e => e.event === 'generation.step')
    .map(e => ({
      input: Number(e.data.reportedInputTokens ?? 0),
      cached: Number(e.data.cachedInputTokens ?? 0),
      output: Number(e.data.outputTokens ?? 0),
      text: Number(e.data.textCharacters ?? 0),
      toolCalls: Number(e.data.toolCalls ?? 0),
    }));
  result.toolCalls = result.stepUsage.reduce(
    (sum, step) => sum + step.toolCalls,
    0,
  );
  result.toolFailures = events.flatMap(e => {
    if (e.event === 'tool.call_rejected') {
      return [{ tool: String(e.data.toolName), code: 'INVALID_INPUT' }];
    }
    if (e.event === 'tool.execution_finished' && e.data.status !== 'success') {
      return [
        {
          tool: String(e.data.toolName),
          code: String(
            e.data.errorCode ??
              (e.data.status === 'command_failed'
                ? 'COMMAND_FAILED'
                : 'TOOL_ERROR'),
          ),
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
      result.steered++;
    }
    if (e.event === 'tool.execution_finished') {
      result.toolMs += Number(e.data.durationMs ?? 0);
    }
  }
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

// Earlier attempts in the same turn can have invalid arguments. Only the accepted question reaches the user.
function clarification(messages: ModelMessage[]): string | undefined {
  const last = messages.findLast(message => message.role === 'assistant');
  const call = last?.content.findLast(
    part => part.type === 'tool-call' && part.toolName === 'requestUserInput',
  );
  if (call?.type !== 'tool-call') {
    return;
  }
  const input = requestUserInput.inputSchema.safeParse(call.input);
  return input.data?.questions.map(q => q.question).join(' ');
}
