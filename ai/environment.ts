import type { ReasoningEffort } from '@/ai/config';

/**
 * Everything the agent can reach outside the model: a machine to work on, plus optional hooks into
 * whatever is watching. The web app runs the agent on a session's machine and records its plan and
 * pull requests (`lib/sessions/agent-environment.server.ts`); anything else that runs the agent, such as
 * a worker or a benchmark, provides its own environment and can leave the hooks out.
 */

export const BACKGROUND_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export type ShellOptions = {
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Full output retained for later inspection when the result is truncated. */
  logFile?: string;
};

export type CommandResult = {
  exitCode: number;
  output: string;
  timedOut: boolean;
};

export type PlanItem = {
  title: string;
  status: 'pending' | 'in_progress' | 'done';
};

type PullRequestRequest = {
  repoPath: string;
  signal: AbortSignal;
  /** "owner/name" on GitHub. */
  repository: string;
  branch: string;
  base?: string;
  title: string;
  body: string;
  draft: boolean;
};

export type PullRequestResult = {
  status: 'opened' | 'updated';
  state: 'OPEN' | 'DRAFT' | 'CLOSED' | 'MERGED';
  number: number;
  url: string;
};

/** Files attached to the conversation or saved by tools for sharing in chat. */
export type AssetStore = {
  describe(
    ids: string[],
  ): Promise<Array<{ id: string; filename: string; mediaType: string }>>;
  read(id: string): Promise<Uint8Array>;
  save?(file: {
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
  }): Promise<{ id: string; url: string }>;
};

/** A note saved for later sessions: about the user (`repository` null) or about one repository. */
export type MemoryNote = {
  id: string;
  repository: string | null;
  content: string;
  updatedAt: Date;
};

/** The user's memory, kept by whatever runs the agent. */
export type MemoryStore = {
  /** Notes about the user, and about any of these repositories ("owner/name"), newest first. */
  list(repositories: string[]): Promise<MemoryNote[]>;
  /** Saves a new note, or replaces the content of the note with this id. */
  save(note: {
    id?: string;
    repository: string | null;
    content: string;
  }): Promise<MemoryNote>;
  /** Whether a note with this id existed. */
  delete(id: string): Promise<boolean>;
};

export type AgentEnvironment = {
  /** Where the code lives; relative paths resolve from here. */
  workspace: string;
  /** Upper bound for a foreground shell command on a time-limited worker. */
  shellTimeoutSeconds?: number;
  /** A command the agent runs, in a login shell. */
  run(command: string, options: ShellOptions): Promise<CommandResult>;
  /** A process that keeps running (a dev server, a watcher), logging to a file. */
  startBackground(
    name: string,
    command: string,
    options: { cwd?: string },
  ): Promise<{ logFile: string; output: string }>;
  stopBackground(name: string): Promise<void>;
  /** A quiet helper command for the tools themselves (search, git checks). */
  inspect(
    script: string,
    options?: {
      cwd?: string;
      signal?: AbortSignal;
      env?: Record<string, string>;
      outputLimit?: number;
    },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  readFileBytes(
    path: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<Buffer>;
  readFile(
    path: string,
    signal?: AbortSignal,
  ): Promise<{ path: string; content: string; revision?: string }>;
  writeFile(
    path: string,
    content: string,
    signal?: AbortSignal,
    expectedRevision?: string,
  ): Promise<{ path: string }>;

  /** Shows the agent's plan to the user. */
  savePlan?(items: PlanItem[]): Promise<void>;
  /** The plan as last saved, from an earlier turn too. */
  readPlan?(): Promise<PlanItem[]>;
  /** Publishes committed changes and opens a pull request, or updates the one already open. */
  openPullRequest?(request: PullRequestRequest): Promise<PullRequestResult>;
  assets?: AssetStore;
  memory?: MemoryStore;
  /** Starts subagents for this agent; absent where there are none (or the depth limit is reached). */
  subagents?: SubagentHost;
  /** Controls the session machine's headless Chromium browser; absent where no browser is configured. */
  browser?: BrowserHost;
};

export type BrowserLogEntry = {
  level: 'log' | 'info' | 'warn' | 'error' | 'pageerror' | 'network';
  text: string;
  at: number;
};

export type BrowserPageState = {
  url: string;
  title: string;
  snapshot: string;
  recentErrors: string[];
  /** External user-accessible preview URL when viewing a local dev server inside the machine. */
  previewUrl?: string;
};

export type BrowserScreenshot = {
  url: string;
  title: string;
  mediaType: 'image/jpeg';
  base64: string;
  width: number;
  height: number;
  /** Persistent `/api/assets/<id>` URL the user can view in chat when embedded in Markdown. */
  imageUrl?: string;
  assetId?: string;
};

/** A server listening on the session's machine. */
export type ActivePort = {
  port: number;
  process?: string;
  /** URL inside the machine/browser (`http://localhost:<port>`). */
  url: string;
  /** Owner-only URL when the external preview service is configured. */
  previewUrl?: string;
};

type BrowserPreview = {
  url: string;
  title: string;
  port?: number;
  previewUrl?: string;
};

type BrowserRunResult = BrowserPageState & {
  /** Return value of the Playwright script, if any. */
  value?: unknown;
  /** Optional screenshot captured right after the script when requested. */
  screenshot?: BrowserScreenshot;
};

export type BrowserHost = {
  open(url: string, signal?: AbortSignal): Promise<BrowserPageState>;
  preview(
    options: { port?: number; url?: string; title?: string },
    signal?: AbortSignal,
  ): Promise<BrowserPreview>;
  snapshot(signal?: AbortSignal): Promise<BrowserPageState>;
  screenshot(options?: {
    url?: string;
    fullPage?: boolean;
    signal?: AbortSignal;
  }): Promise<BrowserScreenshot>;
  /** Executes an async Playwright script with `(page, context, browser)` inside the sandboxed container. */
  run(
    script: string,
    options?: {
      screenshot?: boolean;
      fullPage?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<BrowserRunResult>;
  console(
    signal?: AbortSignal,
  ): Promise<{ url: string; title: string; entries: BrowserLogEntry[] }>;
  ports(
    signal?: AbortSignal,
  ): Promise<{ ports: ActivePort[]; currentUrl: string; title: string }>;
  close(): Promise<void>;
};

export type SubagentKind = 'explore' | 'worker';

/** A subagent as its parent knows it: `id` is what the parent passes to send it a follow-up. */
export type SubagentHandle = {
  /** "subagent-1.2". */
  id: string;
  /** "Subagent 1.2". */
  name: string;
  /** Where its conversation is kept, for the user to open; absent where none is kept. */
  threadId?: string;
  /** "queued" when it waits for the machine (one worker runs at a time). */
  status: 'running' | 'queued' | 'stopped';
};

/**
 * How a message to a subagent reaches it: `now` before its next step (it was interrupted),
 * `after-turn` once its current turn ends, `on-start` with its first turn (it waits for the machine),
 * or `resumed`: it had finished, and runs again with the message.
 */
export type SubagentDelivery = 'now' | 'after-turn' | 'on-start' | 'resumed';

/** The inbox id of a parent's message steered into a subagent's running turn: this, then an id of its own. */
export const BRIEF_PREFIX = 'brief:';

/**
 * Runs subagents in the background, each in its own thread. A subagent's report reaches the parent
 * as a message: in the parent's running turn if there is one, otherwise it wakes the parent.
 */
export type SubagentHost = {
  /** The kinds this agent may start (explore subagents only start explore subagents). */
  kinds: SubagentKind[];
  start(request: {
    kind: SubagentKind;
    effort: ReasoningEffort;
    title: string;
    task: string;
    toolCallId: string;
  }): Promise<SubagentHandle>;
  /**
   * Sends one of this agent's subagents a message, running or finished; it continues with what it
   * already learned. `interrupt` delivers it to a running subagent before its next step.
   */
  message(request: {
    id: string;
    message: string;
    interrupt: boolean;
    toolCallId: string;
  }): Promise<SubagentHandle & { delivery: SubagentDelivery }>;
  /** Stops one of this agent's subagents, and any it started; its report then says it was stopped. */
  stop(request: { id: string }): Promise<SubagentHandle>;
};
