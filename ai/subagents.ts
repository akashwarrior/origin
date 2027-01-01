import { runAgent, type Scorecard } from '@/ai/agent';
import type { ReasoningEffort } from '@/ai/config';
import { agentInstructions } from '@/ai/context/instructions';
import {
  BRIEF_PREFIX,
  type AgentEnvironment,
  type SubagentHandle,
  type SubagentHost,
  type SubagentKind,
} from '@/ai/environment';
import { Inbox } from '@/ai/loop';
import type { ModelMessage } from '@/ai/model/messages';
import { EXPLORE_PROMPT, WORKER_PROMPT } from '@/ai/prompts/subagent';
import { subagentReportMessage } from '@/ai/subagent-report';
import type { TraceLogger } from '@/ai/trace-logger';

import { DEFAULT_SUBAGENT_DEPTH } from '@/ai/subagent-limits';

/** What the model and the user call the subagent at `path` ("1.2"): `subagent-1.2`, "Subagent 1.2". */
export const subagentId = (path: string) => `subagent-${path}`;
export const subagentName = (path: string) => `Subagent ${path}`;
export const pathOfSubagentId = (id: string) => id.replace(/^subagent-/, '');
/** The path of a parent's `number`th subagent: "3" under the session's agent, "1.3" under Subagent 1. */
export const childPath = (parentPath: string, number: number) =>
  parentPath ? `${parentPath}.${number}` : String(number);

/** The subagent's instructions: its role's prompt, plus the memory and repository guidance the agent has. */
export function subagentInstructions(
  kind: SubagentKind,
  env: Pick<AgentEnvironment, 'workspace' | 'inspect' | 'memory'>,
  signal?: AbortSignal,
) {
  return agentInstructions(
    env,
    signal,
    kind === 'explore' ? EXPLORE_PROMPT : WORKER_PROMPT,
  );
}

/** The kinds a subagent at `depth` (1 is a child of the session's agent) may start under `maxDepth`. */
export function kindsAt(
  depth: number,
  maxDepth: number,
  parentKind: SubagentKind | 'main',
): SubagentKind[] {
  if (depth > maxDepth) {
    return [];
  }
  return parentKind === 'explore' ? ['explore'] : ['explore', 'worker'];
}

/** One worker at a time per session: workers share the machine's files. */
class WorkerSlot {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;

  get busy() {
    return this.pending > 0;
  }

  /** Runs `work` once the slot is free (`busy` says whether it would wait). */
  run<T>(work: () => Promise<T>): Promise<T> {
    this.pending++;
    const turn = this.tail.then(async () => {
      try {
        return await work();
      } finally {
        this.pending--;
      }
    });
    this.tail = turn.catch(() => undefined);
    return turn;
  }
}

interface Child {
  handle: SubagentHandle;
  kind: SubagentKind;
  effort: ReasoningEffort;
  title: string;
  messages: ModelMessage[];
  nested: LocalSubagents;
  running?: Promise<void>;
  /** Aborts its current run when its parent stops it. */
  stopper?: AbortController;
  /** Its running turn's inbox: where an interrupting message goes. */
  inbox?: Inbox;
  /** Messages that came in while it was busy; it takes them up once its turn ends. */
  followUps: string[];
}

/**
 * Subagents run in this process (tests, evals). The web app keeps them as threads instead
 * (lib/project-chat/subagents.server.ts), with the same rules.
 */
export class LocalSubagents {
  /** The parent's inbox while its turn runs; reports go there, or wait in `pending` to wake it. */
  inbox?: Inbox;
  pending: string[] = [];
  readonly children = new Map<string, Child>();
  private count = 0;
  private interrupts = 0;

  constructor(
    private options: {
      env: AgentEnvironment;
      logger: Pick<TraceLogger, 'write'>;
      signal: AbortSignal;
      maxDepth?: number;
      /** 1 for the session agent's own subagents. */
      depth?: number;
      path?: string;
      kind?: SubagentKind | 'main';
      promptCacheKey?: string;
      slot?: WorkerSlot;
      onUsage?: (scorecard: Scorecard) => void;
      /** Called when a report is held because the parent's turn has ended: it should wake. */
      onWake?: () => void;
    },
  ) {}

  get host(): SubagentHost | undefined {
    const depth = this.options.depth ?? 1;
    const kinds = kindsAt(
      depth,
      this.options.maxDepth ?? DEFAULT_SUBAGENT_DEPTH,
      this.options.kind ?? 'main',
    );
    if (!kinds.length) {
      return undefined;
    }
    return {
      kinds,
      start: async ({ kind, effort, title, task }) => {
        const number = ++this.count;
        const path = childPath(this.options.path ?? '', number);
        const slot =
          this.options.slot ?? (this.options.slot = new WorkerSlot());
        const child: Child = {
          handle: {
            id: subagentId(path),
            name: subagentName(path),
            status: kind === 'worker' && slot.busy ? 'queued' : 'running',
          },
          kind,
          effort,
          title,
          messages: [],
          followUps: [],
          nested: new LocalSubagents({
            ...this.options,
            depth: depth + 1,
            path,
            kind,
            slot,
            onWake: () => void this.continue(child),
          }),
        };
        this.children.set(child.handle.id, child);
        child.running = this.work(child, task);
        return child.handle;
      },
      message: async ({ id, message, interrupt }) => {
        const child = this.children.get(id);
        if (!child) {
          throw new Error(`No subagent ${id}.`);
        }
        // Finished: it runs again, its conversation intact.
        if (!child.running) {
          const queued = child.kind === 'worker' && this.options.slot?.busy;
          child.running = this.work(child, message);
          return {
            ...child.handle,
            status: queued ? 'queued' : 'running',
            delivery: queued ? 'on-start' : 'resumed',
          };
        }
        // An explicit follow-up may resume a stopped branch while its last turn is unwinding.
        if (child.stopper?.signal.aborted) {
          child.followUps.push(message);
          return { ...child.handle, status: 'queued', delivery: 'resumed' };
        }
        // Waiting for the worker slot: the message joins its first turn.
        if (!child.inbox) {
          child.messages.push({
            role: 'user',
            origin: 'brief',
            content: message,
          });
          return { ...child.handle, status: 'queued', delivery: 'on-start' };
        }
        if (interrupt) {
          child.inbox.steer(`${BRIEF_PREFIX}${++this.interrupts}`, {
            role: 'user',
            content: message,
          });
          return { ...child.handle, status: 'running', delivery: 'now' };
        }
        child.followUps.push(message);
        return { ...child.handle, status: 'running', delivery: 'after-turn' };
      },
      stop: async ({ id }) => {
        const child = this.children.get(id);
        if (!child) {
          throw new Error(`No subagent ${id}.`);
        }
        const active = this.active(child);
        this.stopTree(child);
        if (active) {
          this.report(child, 'stopped', '');
        }
        return { ...child.handle, status: 'stopped' };
      },
    };
  }

  /** Stops a subagent's run and every subagent below it. */
  private stopTree(child: Child) {
    child.followUps.length = 0;
    child.nested.pending.length = 0;
    child.stopper?.abort();
    for (const grandchild of child.nested.children.values()) {
      child.nested.stopTree(grandchild);
    }
  }

  /** Reports held for the parent, plus any that reached its inbox after its last step. */
  takeUndelivered() {
    const late =
      this.inbox
        ?.take()
        .filter(({ id }) => id.startsWith('subagent:'))
        .map(({ message }) => message.content as string) ?? [];
    const reports = [...this.pending, ...late];
    this.pending = [];
    return reports;
  }

  private active(child: Child): boolean {
    if (child.stopper?.signal.aborted) {
      return child.followUps.length > 0;
    }
    return (
      !!child.running ||
      [...child.nested.children.values()].some(nested => this.active(nested))
    );
  }

  private runningTurns(): Promise<void>[] {
    return [...this.children.values()].flatMap(child =>
      child.running ? [child.running] : child.nested.runningTurns(),
    );
  }

  /** Resolves once every subagent (and theirs) has finished. */
  async settled() {
    for (;;) {
      const running = this.runningTurns();
      if (!running.length) {
        return;
      }
      await Promise.all(running);
    }
  }

  private async continue(child: Child) {
    if (child.running || child.stopper?.signal.aborted) {
      return;
    }
    const reports = child.nested.takeUndelivered();
    if (reports.length) {
      child.running = this.work(child, reports.join('\n\n'), 'report');
    }
  }

  private async work(
    child: Child,
    message: string,
    origin: 'brief' | 'report' = 'brief',
  ) {
    child.messages.push({ role: 'user', origin, content: message });
    const { env, logger } = this.options;
    child.stopper = new AbortController();
    const signal = AbortSignal.any([this.options.signal, child.stopper.signal]);
    const run = async () => {
      signal.throwIfAborted();
      const inbox = new Inbox();
      child.inbox = inbox;
      child.nested.inbox = inbox;
      try {
        const outcome = await runAgent({
          env: { ...env, subagents: child.nested.host },
          role: child.kind,
          messages: child.messages,
          instructions: await subagentInstructions(child.kind, env, signal),
          signal,
          logger,
          reasoningEffort: child.effort,
          promptCacheKey:
            this.options.promptCacheKey &&
            `${this.options.promptCacheKey}:${child.kind}`,
          inbox,
        });
        child.messages.push(...outcome.responseMessages);
        this.options.onUsage?.(outcome.scorecard);
        return outcome;
      } finally {
        child.inbox = undefined;
        child.nested.inbox = undefined;
        if (!signal.aborted) {
          for (const { id, message } of inbox.take()) {
            if (id.startsWith(BRIEF_PREFIX)) {
              child.followUps.push(message.content as string);
            } else if (id.startsWith('subagent:')) {
              child.nested.pending.push(message.content as string);
            }
          }
        }
      }
    };
    let outcome: Awaited<ReturnType<typeof run>> | null = null;
    try {
      outcome =
        child.kind === 'worker'
          ? await this.options.slot!.run(run)
          : await run();
    } catch (error) {
      // The parent already sent a single stopped report for the entire branch.
      if (!child.stopper.signal.aborted || this.options.signal.aborted) {
        throw error;
      }
    }
    child.running = undefined;
    if (child.followUps.length) {
      child.running = this.work(child, child.followUps.splice(0).join('\n\n'));
      return;
    }
    if (!outcome || signal.aborted) {
      return;
    }
    // A subagent waiting on its own subagents reports once they have, and it has carried on.
    if (child.nested.pending.length) {
      return this.continue(child);
    }
    if (this.active(child)) {
      return;
    }
    this.report(
      child,
      outcome.generationFailed ? 'failed' : 'done',
      outcome.generationFailed
        ? (outcome.error ?? 'unknown error')
        : outcome.text.trim() || '(no report)',
    );
  }

  /** Hands the parent a subagent's report: into its running turn, or held to wake it. */
  private report(
    child: Child,
    status: 'done' | 'stopped' | 'failed',
    body: string,
  ) {
    const text = subagentReportMessage({
      id: child.handle.id,
      name: child.handle.name,
      title: child.title,
      status,
      text: body,
      stillRunning: [...this.children.values()]
        .filter(other => other !== child && this.active(other))
        .map(other => ({ ...other.handle, title: other.title })),
    });
    if (this.inbox) {
      this.inbox.steer(`subagent:${child.handle.id}`, {
        role: 'user',
        content: text,
      });
    } else {
      this.pending.push(text);
      this.options.onWake?.();
    }
  }
}
