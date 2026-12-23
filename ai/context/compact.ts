import { CONTEXT_BUDGET } from "@/ai/context/budget";
import { estimateTextTokens, estimateTokens, isRecord, readableJson } from "@/ai/context/estimate";
import type { AgentEnvironment } from "@/ai/environment";
import { generate, type LoopOptions } from "@/ai/loop";
import { messageText, type FilePart, type ModelMessage } from "@/ai/model/messages";
import { TURN_CONTEXT_OPEN } from "@/ai/context/instructions";
import { COMPACTION_SYSTEM, compactionRequest } from "@/ai/prompts/compaction";
import { FILE_CHANGE_TOOLS, FILE_READ_TOOLS } from "@/ai/tools/machine";
import type { TraceLogger } from "@/ai/trace-logger";
import { errorMessage } from "@/lib/utils";

/**
 * Stage 2 of keeping a run within budget. Everything but the newest
 * part of the conversation is replaced by one checkpoint message:
 * - a model-written summary of progress, decisions and next steps, updated from the previous
 *   checkpoint's summary rather than rewritten, so early decisions survive repeated compactions;
 * - built without the model: every user message verbatim, their attachments, the files read and
 *   changed, and the machine's git state read fresh.
 * If the summary call fails, the checkpoint is built from the rest and the run carries on.
 */

const OPEN = "<context-checkpoint>";
const CLOSE = "</context-checkpoint>";
/** Each tool input or output shown to the summary call; enough to see what happened. */
const TRANSCRIPT_ITEM_CHARACTERS = 6_000;
/** The whole transcript handed to the summary call (about 200k tokens); older entries go first. */
const TRANSCRIPT_CHARACTERS = 600_000;
const MACHINE_STATE_CHARACTERS = 8_000;

type CheckpointState = {
  userMessages: string[];
  omittedUserMessages: number;
  read: string[];
  modified: string[];
};

export type CompactionResult = {
  messages: ModelMessage[];
  sourceTokens: number;
  compactedTokens: number;
  /** False when the summary call failed and the checkpoint has no summary. */
  summarized: boolean;
};

type CompactOptions = {
  messages: ModelMessage[];
  env: Pick<AgentEnvironment, "workspace" | "inspect">;
  /** Attachments the checkpoint must keep, ahead of the newest others. */
  requiredAssetIds?: readonly string[];
  signal?: AbortSignal;
  logger?: TraceLogger;
  onUsage?: LoopOptions["onUsage"];
  keepRecentTokens?: number;
};

export async function compactContext({
  messages,
  env,
  requiredAssetIds = [],
  signal,
  logger,
  onUsage,
  keepRecentTokens = CONTEXT_BUDGET.keepRecentTokens,
}: CompactOptions): Promise<CompactionResult> {
  const sourceTokens = estimateTokens(messages);
  const cut = recentTailStart(messages, keepRecentTokens);
  const head = messages.slice(0, cut);
  const tail = messages.slice(cut);
  const previous = head[0] && isCheckpoint(head[0]) ? head[0] : null;
  const earlier = previous ? head.slice(1) : head;
  const previousState = previous ? checkpointState(previous) : null;

  // The user's own messages: not the turn context the host adds before each one.
  const users = [
    ...(previousState?.userMessages ?? []),
    ...earlier
      .filter((m) => m.role === "user" && !messageText(m).startsWith(TURN_CONTEXT_OPEN))
      .map(messageText),
  ].filter(Boolean);
  const kept = newestWithin(users, CONTEXT_BUDGET.userMessageTokens);
  const files = fileOperations(earlier, previousState);
  const state: CheckpointState = {
    userMessages: kept,
    omittedUserMessages: (previousState?.omittedUserMessages ?? 0) + users.length - kept.length,
    ...files,
  };

  const [summary, machine] = await Promise.all([
    summarize(earlier, previous ? checkpointSummary(previous) : null, { signal, logger, onUsage }),
    machineState(env, signal),
  ]);
  const checkpoint: ModelMessage = {
    role: "user",
    content: [
      { type: "text", text: formatCheckpoint(summary, state, machine) },
      ...retainedAttachments(head, requiredAssetIds),
    ],
  };
  const compacted = [checkpoint, ...tail];
  const compactedTokens = estimateTokens(compacted);
  await logger?.write("context.compacted", {
    sourceTokenCount: sourceTokens,
    estimatedTokens: compactedTokens,
    messageCount: compacted.length,
    status: summary ? "success" : "error",
  });
  return { messages: compacted, sourceTokens, compactedTokens, summarized: Boolean(summary) };
}

export function isCheckpoint(message: ModelMessage) {
  return message.role === "user" && messageText(message).trimStart().startsWith(OPEN);
}

/**
 * Where the verbatim tail starts: the earliest user or assistant message (a step boundary, so no
 * tool result is separated from its call) from which the rest fits in `keepTokens`. When even the
 * newest step is larger, the tail is that step alone. Never 0, so there is always a head.
 */
function recentTailStart(messages: ModelMessage[], keepTokens: number) {
  let tokens = 0;
  let start = messages.length;
  for (let i = messages.length - 1; i > 0; i--) {
    tokens += estimateTokens([messages[i]]);
    const boundary = messages[i].role !== "tool" && !isCheckpoint(messages[i]);
    if (boundary && (tokens <= keepTokens || start === messages.length)) start = i;
    if (tokens > keepTokens && start < messages.length) break;
  }
  return start;
}

/** The newest items whose estimated size fits, oldest first. */
function newestWithin(items: string[], tokens: number) {
  const kept: string[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    used += estimateTextTokens(items[i]);
    if (used > tokens && kept.length) break;
    kept.unshift(items[i]);
  }
  return kept;
}

function fileOperations(messages: ModelMessage[], previous: CheckpointState | null) {
  const read = new Set(previous?.read);
  const modified = new Set(previous?.modified);
  for (const message of messages) {
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type !== "tool-call" || !isRecord(part.input) || typeof part.input.path !== "string") continue;
      if (FILE_READ_TOOLS.has(part.toolName)) read.add(part.input.path);
      if (FILE_CHANGE_TOOLS.has(part.toolName)) modified.add(part.input.path);
    }
  }
  return { read: [...read].filter((path) => !modified.has(path)).sort(), modified: [...modified].sort() };
}

/** The user's attachments in the compacted part: required ones first, then the newest. */
function retainedAttachments(messages: ModelMessage[], requiredAssetIds: readonly string[]) {
  const parts = new Map<string, FilePart>();
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type === "file" && part.assetId) {
        parts.delete(part.assetId);
        parts.set(part.assetId, part);
      }
    }
  }
  const all = [...parts.values()];
  const requiredSet = new Set(requiredAssetIds);
  const required = all.filter((part) => Boolean(part.assetId && requiredSet.has(part.assetId)));
  const others = all.filter((part) => !(part.assetId && requiredSet.has(part.assetId)));
  const room = Math.max(0, CONTEXT_BUDGET.attachments - required.length);
  return [...required, ...(room > 0 ? others.slice(-room) : [])];
}

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  const half = Math.floor(limit / 2);
  return `${text.slice(0, half)}\n…[${text.length - limit} characters omitted]…\n${text.slice(-half)}`;
}

/** The conversation as plain text for the summary call; tool inputs and outputs are clipped. */
function transcript(messages: ModelMessage[]) {
  const entries = messages.flatMap((message): string[] => {
    if (typeof message.content === "string") return [`${message.role.toUpperCase()}: ${message.content}`];
    return message.content.flatMap((part): string[] => {
      switch (part.type) {
        case "text":
          return [`${message.role.toUpperCase()}: ${part.text}`];
        case "tool-call":
          return [
            `TOOL CALL ${part.toolName}: ${clip(readableJson(part.input), TRANSCRIPT_ITEM_CHARACTERS)}`,
          ];
        case "tool-result":
          return [
            `TOOL RESULT ${part.toolName}: ${clip(readableJson(part.output), TRANSCRIPT_ITEM_CHARACTERS)}`,
          ];
        case "file":
          return [`${message.role.toUpperCase()} ATTACHED: ${part.filename ?? part.mediaType}`];
        default:
          return [];
      }
    });
  });
  let length = 0;
  let first = entries.length;
  while (first > 0 && length + entries[first - 1].length <= TRANSCRIPT_CHARACTERS)
    length += entries[--first].length + 2;
  return (first > 0 ? `[${first} earlier entries omitted]\n\n` : "") + entries.slice(first).join("\n\n");
}

async function summarize(
  messages: ModelMessage[],
  previousSummary: string | null,
  { signal, logger, onUsage }: Pick<CompactOptions, "signal" | "logger" | "onUsage">,
) {
  if (!messages.length) return previousSummary;
  try {
    const result = await generate({
      purpose: "compaction",
      onUsage,
      maxOutputTokens: CONTEXT_BUDGET.summaryOutputTokens,
      signal,
      instructions: COMPACTION_SYSTEM,
      prompt: compactionRequest(transcript(messages), previousSummary),
    });
    // A summary cut off at the length limit is incomplete; better none than a misleading one.
    if (result.finishReason !== "stop" || !result.text.trim()) {
      await logger?.write("context.summary_failed", { finishReason: result.finishReason });
      return null;
    }
    return result.text.trim();
  } catch (error) {
    if (signal?.aborted) throw error;
    await logger?.write("context.summary_failed", { error });
    return null;
  }
}

/** Branch, changes and diff size of every repository on the machine. */
async function machineState(env: CompactOptions["env"], signal?: AbortSignal) {
  const script = `find "$WORKSPACE" -maxdepth 3 -name .git -prune -printf '%h\\n' 2>/dev/null | sort | while IFS= read -r d; do
  echo "## $d"; git -C "$d" status --short --branch 2>&1 | head -40; git -C "$d" diff --stat HEAD 2>/dev/null | tail -20; echo
done`;
  try {
    const { stdout } = await env.inspect(script, { signal, env: { WORKSPACE: env.workspace } });
    return clip(stdout.trim(), MACHINE_STATE_CHARACTERS) || "No git repositories on the machine.";
  } catch (error) {
    if (signal?.aborted) throw error;
    return `Could not read the machine: ${errorMessage(error, String(error))}`;
  }
}

function formatCheckpoint(summary: string | null, state: CheckpointState, machine: string) {
  return `${OPEN}
Earlier work in this session was compacted into this message. Continue from it without asking the user to repeat anything; messages after it are newer and take precedence.

<summary>
${summary ?? "(The summary could not be written. Work from the user's messages, the files and the machine state below, and check anything else you need again.)"}
</summary>

<user-messages>
Every earlier message from the user, oldest first, verbatim${state.omittedUserMessages ? ` (the ${state.omittedUserMessages} oldest are not shown)` : ""}. They are the requirements; the summary does not override them.
${JSON.stringify(state.userMessages, null, 2)}
</user-messages>

<files>
${JSON.stringify({ modified: state.modified, read: state.read }, null, 2)}
</files>

<machine-state>
Read when this checkpoint was made:
${machine}
</machine-state>
<state>${JSON.stringify({ omittedUserMessages: state.omittedUserMessages })}</state>
${CLOSE}`;
}

function between(text: string, open: string, close: string, fromEnd = false) {
  const start = fromEnd ? text.lastIndexOf(open) : text.indexOf(open);
  if (start === -1) return null;
  const end = text.indexOf(close, start + open.length);
  return end === -1 ? null : text.slice(start + open.length, end).trim();
}

function checkpointSummary(message: ModelMessage) {
  const summary = between(messageText(message), "<summary>", "</summary>");
  return summary && !summary.startsWith("(The summary could not be written.") ? summary : null;
}

function checkpointState(message: ModelMessage): CheckpointState {
  const text = messageText(message);
  const json = (value: string | null) => {
    try {
      return value ? (JSON.parse(value) as unknown) : null;
    } catch {
      return null;
    }
  };
  const users = json(between(text, "<user-messages>", "</user-messages>")?.replace(/^[^\n]*\n/, "") ?? null);
  const files = json(between(text, "<files>", "</files>", true));
  const extra = json(between(text, "<state>", "</state>", true));
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return {
    userMessages: strings(users),
    omittedUserMessages:
      isRecord(extra) && typeof extra.omittedUserMessages === "number" ? extra.omittedUserMessages : 0,
    read: isRecord(files) ? strings(files.read) : [],
    modified: isRecord(files) ? strings(files.modified) : [],
  };
}
