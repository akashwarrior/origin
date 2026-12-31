import { CONTEXT_BUDGET } from '@/ai/context/budget';
import {
  estimateTextTokens,
  estimateTokens,
  isRecord,
  readableJson,
} from '@/ai/context/estimate';
import type { AgentEnvironment } from '@/ai/environment';
import { generate, type LoopOptions } from '@/ai/loop';
import {
  messageText,
  type FilePart,
  type ModelMessage,
} from '@/ai/model/messages';
import {
  COMPACTION_SYSTEM,
  compactionRequest,
  type CheckpointPart,
} from '@/ai/prompts/compaction';
import { FILE_CHANGE_TOOLS, FILE_READ_TOOLS } from '@/ai/tools/machine';
import type { TraceLogger } from '@/ai/trace-logger';
import { errorMessage } from '@/lib/utils';

/**
 * Stage 2 of keeping a run within budget. Everything but the newest
 * part of the conversation is replaced by one checkpoint message:
 * - a model-written summary of progress, decisions and next steps, updated from the previous
 *   checkpoint's summary rather than rewritten, so early decisions survive repeated compactions;
 * - built without the model: every user message verbatim, their attachments, the files read and
 *   changed, and the machine's git state read fresh.
 * If the summary call fails, the checkpoint is built from the rest and the run carries on.
 */

/** Each tool input or output shown to the summary call; enough to see what happened. */
const TRANSCRIPT_ITEM_CHARACTERS = 6_000;
/** The whole transcript handed to the summary call (about 200k tokens); older entries go first. */
const TRANSCRIPT_CHARACTERS = 600_000;
const MACHINE_STATE_CHARACTERS = 8_000;

type CompactionResult = {
  messages: ModelMessage[];
  sourceTokens: number;
  compactedTokens: number;
  /** False when the summary call failed and the checkpoint has no summary. */
  summarized: boolean;
};

type CompactOptions = {
  messages: ModelMessage[];
  env: Pick<AgentEnvironment, 'workspace' | 'inspect'>;
  /** Attachments the checkpoint must keep, ahead of the newest others. */
  requiredAssetIds?: readonly string[];
  signal?: AbortSignal;
  logger?: TraceLogger;
  onUsage?: LoopOptions['onUsage'];
  keepRecentTokens?: number;
  textAttachmentBytes?: number;
};

export async function compactContext({
  messages,
  env,
  requiredAssetIds = [],
  signal,
  logger,
  onUsage,
  textAttachmentBytes,
  keepRecentTokens = CONTEXT_BUDGET.keepRecentTokens,
}: CompactOptions): Promise<CompactionResult> {
  const sourceTokens = estimateTokens(messages, textAttachmentBytes);
  const cut = recentTailStart(messages, keepRecentTokens, textAttachmentBytes);
  const head = messages.slice(0, cut);
  const tail = messages.slice(cut);
  const previous = head[0] && checkpointPart(head[0]);
  const earlier = previous ? head.slice(1) : head;
  const users = [...(previous?.userMessages ?? [])];
  const briefs = [...(previous?.briefs ?? [])];
  for (const message of earlier) {
    if (message.role !== 'user') {
      continue;
    }
    const text = messageText(message);
    if (!text) {
      continue;
    }
    if (!message.origin) {
      users.push(text);
    }
    if (message.origin === 'brief') {
      briefs.push(text);
    }
  }
  const kept = newestWithin(users, CONTEXT_BUDGET.userMessageTokens);
  const [summary, machine] = await Promise.all([
    summarize(earlier, previous?.summary ?? null, { signal, logger, onUsage }),
    machineState(env, signal),
  ]);
  const checkpoint: ModelMessage = {
    role: 'user',
    origin: 'checkpoint',
    content: [
      {
        type: 'checkpoint',
        summary,
        machine,
        userMessages: kept,
        omittedUserMessages:
          (previous?.omittedUserMessages ?? 0) + users.length - kept.length,
        briefs: newestWithin(briefs, CONTEXT_BUDGET.userMessageTokens),
        ...fileOperations(earlier, previous),
      },
      ...retainedAttachments(head, requiredAssetIds),
    ],
  };
  const compacted = [checkpoint, ...tail];
  const compactedTokens = estimateTokens(compacted, textAttachmentBytes);
  await logger?.write('context.compacted', {
    sourceTokenCount: sourceTokens,
    estimatedTokens: compactedTokens,
    messageCount: compacted.length,
    status: summary ? 'success' : 'error',
  });
  return {
    messages: compacted,
    sourceTokens,
    compactedTokens,
    summarized: Boolean(summary),
  };
}

function checkpointPart(message: ModelMessage) {
  if (message.role !== 'user' || typeof message.content === 'string') {
    return;
  }
  const part = message.content[0];
  return part?.type === 'checkpoint' ? part : undefined;
}

/**
 * Where the verbatim tail starts: the earliest user or assistant message (a step boundary, so no
 * tool result is separated from its call) from which the rest fits in `keepTokens`. When even the
 * newest step is larger, the tail is that step alone. Never 0, so there is always a head.
 */
function recentTailStart(
  messages: ModelMessage[],
  keepTokens: number,
  textAttachmentBytes?: number,
) {
  let tokens = 0;
  let start = messages.length;
  for (let i = messages.length - 1; i > 0; i--) {
    tokens += estimateTokens([messages[i]], textAttachmentBytes);
    const boundary =
      messages[i].role !== 'tool' && !checkpointPart(messages[i]);
    if (boundary && (tokens <= keepTokens || start === messages.length)) {
      start = i;
    }
    if (tokens > keepTokens && start < messages.length) {
      break;
    }
  }
  return start;
}

/** The newest items whose estimated size fits, oldest first. */
function newestWithin(items: string[], tokens: number) {
  const kept: string[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    used += estimateTextTokens(items[i]);
    if (used > tokens && kept.length) {
      break;
    }
    kept.unshift(items[i]);
  }
  return kept;
}

function fileOperations(
  messages: ModelMessage[],
  previous: CheckpointPart | undefined,
) {
  const read = new Set(previous?.read);
  const modified = new Set(previous?.modified);
  const writes = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'tool') {
      for (const result of message.content) {
        const path = writes.get(result.toolCallId);
        if (
          path &&
          result.output.type === 'json' &&
          isRecord(result.output.value) &&
          result.output.value.status === 'success'
        ) {
          modified.add(path);
        }
        writes.delete(result.toolCallId);
      }
    }
    if (message.role !== 'assistant') {
      continue;
    }
    for (const part of message.content) {
      if (
        part.type !== 'tool-call' ||
        !isRecord(part.input) ||
        typeof part.input.path !== 'string'
      ) {
        continue;
      }
      if (FILE_READ_TOOLS.has(part.toolName)) {
        read.add(part.input.path);
      }
      if (FILE_CHANGE_TOOLS.has(part.toolName)) {
        writes.set(part.toolCallId, part.input.path);
      }
    }
  }
  return {
    read: [...read].filter(path => !modified.has(path)).sort(),
    modified: [...modified].sort(),
  };
}

/** The user's attachments in the compacted part: required ones first, then the newest. */
function retainedAttachments(
  messages: ModelMessage[],
  requiredAssetIds: readonly string[],
) {
  const parts = new Map<string, FilePart>();
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content === 'string') {
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'file' && part.assetId) {
        parts.delete(part.assetId);
        parts.set(part.assetId, part);
      }
    }
  }
  const all = [...parts.values()];
  const requiredSet = new Set(requiredAssetIds);
  const required = all.filter(part =>
    Boolean(part.assetId && requiredSet.has(part.assetId)),
  );
  const others = all.filter(
    part => !(part.assetId && requiredSet.has(part.assetId)),
  );
  const room = Math.max(0, CONTEXT_BUDGET.attachments - required.length);
  return [...required, ...(room > 0 ? others.slice(-room) : [])];
}

function clip(text: string, limit: number) {
  if (text.length <= limit) {
    return text;
  }
  const half = Math.floor(limit / 2);
  return `${text.slice(0, half)}\n…[${text.length - limit} characters omitted]…\n${text.slice(-half)}`;
}

/** The conversation as plain text for the summary call; tool inputs and outputs are clipped. */
function transcript(messages: ModelMessage[]) {
  const entries = messages.flatMap((message): string[] => {
    const speaker = (
      message.role === 'user' ? (message.origin ?? 'user') : message.role
    ).toUpperCase();
    if (typeof message.content === 'string') {
      return [`${speaker}: ${message.content}`];
    }
    return message.content.flatMap((part): string[] => {
      switch (part.type) {
        case 'text':
          return [`${speaker}: ${part.text}`];
        case 'tool-call':
          return [
            `TOOL CALL ${part.toolName}: ${clip(readableJson(part.input), TRANSCRIPT_ITEM_CHARACTERS)}`,
          ];
        case 'tool-result':
          return [
            `TOOL RESULT ${part.toolName}: ${clip(readableJson(part.output), TRANSCRIPT_ITEM_CHARACTERS)}`,
          ];
        case 'file':
          return [`${speaker} ATTACHED: ${part.filename ?? part.mediaType}`];
        default:
          return [];
      }
    });
  });
  let length = 0;
  let first = entries.length;
  while (
    first > 0 &&
    length + entries[first - 1].length <= TRANSCRIPT_CHARACTERS
  ) {
    length += entries[--first].length + 2;
  }
  return (
    (first > 0 ? `[${first} earlier entries omitted]\n\n` : '') +
    entries.slice(first).join('\n\n')
  );
}

async function summarize(
  messages: ModelMessage[],
  previousSummary: string | null,
  {
    signal,
    logger,
    onUsage,
  }: Pick<CompactOptions, 'signal' | 'logger' | 'onUsage'>,
) {
  if (!messages.length) {
    return previousSummary;
  }
  try {
    const result = await generate({
      purpose: 'compaction',
      onUsage,
      maxOutputTokens: CONTEXT_BUDGET.summaryOutputTokens,
      signal,
      instructions: COMPACTION_SYSTEM,
      prompt: compactionRequest(transcript(messages), previousSummary),
    });
    // A summary cut off at the length limit is incomplete; better none than a misleading one.
    if (result.finishReason !== 'stop' || !result.text.trim()) {
      await logger?.write('context.summary_failed', {
        finishReason: result.finishReason,
      });
      return null;
    }
    return result.text.trim();
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    await logger?.write('context.summary_failed', { error });
    return null;
  }
}

/** Branch, changes and diff size of every repository on the machine. */
async function machineState(env: CompactOptions['env'], signal?: AbortSignal) {
  const script = `find "$WORKSPACE" -maxdepth 3 -name .git -prune -printf '%h\\n' 2>/dev/null | sort | while IFS= read -r d; do
  echo "## $d"; git -C "$d" status --short --branch 2>&1 | head -40; git -C "$d" diff --stat HEAD 2>/dev/null | tail -20; echo
done`;
  try {
    const { stdout } = await env.inspect(script, {
      signal,
      env: { WORKSPACE: env.workspace },
    });
    return (
      clip(stdout.trim(), MACHINE_STATE_CHARACTERS) ||
      'No git repositories on the machine.'
    );
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return `Could not read the machine: ${errorMessage(error, String(error))}`;
  }
}
