import type { UIMessage } from "ai";
import type { DataPart } from "@/ai/message/data-part";
import type { Metadata } from "@/ai/message/metadata";
import type { ToolSet } from "@/ai/tools";
import type { ChatRunStatus, ThreadKind, ThreadStatus } from "@/generated/prisma/enums";

export type ProjectChatMessage = UIMessage<Metadata, DataPart, ToolSet>;

export type ChatRun = {
  id: string;
  requestId: string;
  status: ChatRunStatus;
  error: string | null;
  canRetry: boolean;
  startedAt: number;
  finishedAt: number | null;
};

export type FailedChatRun = Pick<ChatRun, "id" | "startedAt" | "status" | "error"> & {
  targetMessageId: string;
  finishedAt: number;
  /** How many steps it got through before it ended. */
  steps: number;
};

/** The thread a chat shows: the session's own, or a subagent's (read-only). */
export type ChatThread = {
  id: string;
  kind: ThreadKind;
  /** "Main", "Subagent 1.2", "Side chat". */
  name: string;
  title: string | null;
  status: ThreadStatus;
  /** For a subagent: the thread that started it. */
  parentName: string | null;
  /** For a side chat: where in the session it was opened. */
  branchedFrom: { messageId?: string; label: string } | null;
};

export type ProjectChatSnapshot = {
  run: ChatRun | null;
  failedRuns: FailedChatRun[];
  /** When present, append messages to the confirmed snapshot ending with this id. */
  after?: string;
  messages: ProjectChatMessage[];
  thread: ChatThread;
};

/** A side chat's name until its first question names it. */
export const SIDE_CHAT_TITLE = "Side chat";

export { BRIEF_PREFIX } from "@/ai/environment";
