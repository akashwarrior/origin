import type { MachineState, SessionStatus } from '@/generated/prisma/enums';
import type { PlanItem } from '@/ai/environment';
import type { MachineConfig } from './machines';

export interface SessionSummary {
  id: string;
  title: string;
  /** The machine asked for; a smaller host gives what it has. */
  machine: MachineConfig;
  machineState: MachineState;
  /** The repository and branch the session started from, if any. */
  repository: { fullName: string; branch: string } | null;
  status: SessionStatus;
  unreadRunId: string | null;
  /** Pinned to the top of the session list. */
  pinned: boolean;
  updatedAt: string;
}

export type { PlanItem };

export interface SessionDetails extends SessionSummary {
  machineError: string | null;
  backupAt: string | null;
  backupFailed: boolean;
  /** This session's compaction threshold (tokens), or null to follow `defaultCompactAt`. */
  compactAt: number | null;
  /** The user's default threshold, or the built-in one. */
  defaultCompactAt: number;
  plan: PlanItem[] | null;
  subagents: SubagentSummary[];
  /** The latest run of each thread, by thread id. */
  latestRuns: Record<string, string>;
}

export interface RepoDiff {
  repo: string;
  branch: string;
  base: string;
  files: Array<{
    path: string;
    added: number;
    removed: number;
    untracked?: boolean;
  }>;
}

/** A repository the person can use through the app. */
export interface GitHubRepository {
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export const MEMORY_NOTE_MAX = 500;

/** A memory note as Settings shows it: about the user (`repository` null) or about one repository. */
export interface MemoryNoteView {
  id: string;
  repository: string | null;
  content: string;
  updatedAt: string;
  /** The session that saved or last changed it, if it still exists. */
  source: { id: string; title: string | null } | null;
}

/** The person's connected GitHub account, and the app installations (accounts and organizations) they can use. */
export interface GitHubAccount {
  login: string;
  avatarUrl: string;
  installations: Array<{
    id: number;
    accountLogin: string;
    accountType: string;
    repositorySelection: string;
  }>;
  /** Where to install the app on another account, or change its repositories. */
  installUrl: string;
}

/** This month's model and workspace usage, including subagents. */
export interface UsageSummary {
  since: string;
  runs: number;
  sessions: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  modelCostUsd: number;
  daytonaCostUsd: number;
  costUsd: number;
  /** The monthly spending cap (MONTHLY_USAGE_LIMIT_USD). */
  limitUsd: number;
}

/** A subagent of the session, for the chat's links and status (its conversation opens in a tab). */
export interface SubagentSummary {
  threadId: string;
  /** The thread that started it: the session's chat, or another subagent. */
  parentThreadId: string | null;
  /** "Subagent 1.2". */
  name: string;
  title: string;
  kind: 'explore' | 'worker';
  status: 'running' | 'queued' | 'waiting' | 'done' | 'stopped' | 'failed';
  /** The tool call that started it, in its parent's reply. */
  toolCallId: string | null;
}

/** What the session has open besides its chat, for the new tab page. */
export interface SideChatSummary {
  id: string;
  title: string;
  createdAt: string;
}
export interface TerminalSummary {
  id: string;
  createdAt: number;
}

export type { ActivePort } from '@/ai/environment';

/** A box in the session browser's viewport, in CSS pixels. */
export type ElementRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** The element under the pointer in the session browser, for the inspector overlay. */
export type InspectedElement = {
  rect: ElementRect;
  tagName: string;
  selector: string;
  text: string;
  isMedia: boolean;
  componentHint?: string;
  styles: {
    fontFamily: string;
    fontSize: string;
    color: string;
    opacity: string;
    backgroundColor: string;
    objectFit: string;
    width: string;
    height: string;
    minWidth: string;
  };
};
