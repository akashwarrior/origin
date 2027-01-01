import type { UIMessage } from 'ai';
import type { DataPart } from '@/ai/message/data-part';
import type { Metadata } from '@/ai/message/metadata';
import type { ChatTools } from '@/ai/message/tools';
import type { ChatRunStatus } from '@/generated/prisma/enums';

export const MAX_CHAT_BATCH = 100;

export type ProjectChatMessage = UIMessage<Metadata, DataPart, ChatTools>;

export interface ChatRun {
  id: string;
  requestId: string;
  status: ChatRunStatus;
  error: string | null;
  canRetry: boolean;
}

export type FailedChatRun = Pick<ChatRun, 'id' | 'status' | 'error'> & {
  startedAt: number;
  targetMessageId: string;
  finishedAt: number;
  steps: number;
};

export interface ChatThread {
  id: string;
  /** "Main", "Subagent 1.2", "Side chat". */
  name: string;
  title: string | null;
  /** For a side chat: where in the session it was opened. */
  branchLabel: string | null;
}

export interface ChatPage {
  messages: ProjectChatMessage[];
  failedRuns: FailedChatRun[];
  /** Fetch older messages before this ID, or null at the beginning. */
  before: string | null;
}

export interface ProjectChatSnapshot extends ChatPage {
  run: ChatRun | null;
  /** When present, append messages to the confirmed snapshot ending with this id. */
  after?: string;
  thread: ChatThread;
}

/** A side chat's name until its first question names it. */
export const SIDE_CHAT_TITLE = 'Side chat';

export { BRIEF_PREFIX } from '@/ai/environment';
