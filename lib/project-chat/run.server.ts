import "server-only";

import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { emptyScorecard, runAgent, type AgentOutcome } from "@/ai/agent";
import type { ReasoningEffort } from "@/ai/config";
import { budgetFor, resolveCompactAt } from "@/ai/context/budget";
import { agentInstructions, turnContext } from "@/ai/context/instructions";
import { metadataSchema } from "@/ai/message/metadata";
import type { ModelMessage } from "@/ai/model/messages";
import { subagentInstructions } from "@/ai/subagents";
import { validateUserInputResponse } from "@/ai/tools/request-user-input";
import { TraceLogger } from "@/ai/trace-logger";
import {
  sseStream,
  UIMessageBuilder,
  type UIChunk,
  type UIPart,
} from "@/ai/ui-stream";
import { Prisma } from "@/generated/prisma/client";
import { AssetStatus, ChatMessageRole } from "@/generated/prisma/enums";
import { HttpError, parseJson, parseSearchParams } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import { errorMessage } from "@/lib/utils";
import { requireProject } from "@/lib/projects/access.server";
import { sessionEnvironment } from "@/lib/sessions/agent-environment.server";
import { ensureMachine, touchMachine } from "@/lib/sessions/machine.server";
import { buildSessionContext } from "@/lib/sessions/session-context.server";
import {
  titleSessionFromMessage,
  UNTITLED_SESSION,
} from "@/lib/sessions/session-title.server";
import { sideChatInstructions } from "@/lib/sessions/side-chat.server";
import { checkFrequency } from "@/lib/sessions/limits.server";
import { checkRunBudget, recordUsage, usageLimitReached } from "@/lib/sessions/usage.server";

import {
  failedRunActivity,
  getRunParts,
  stepCount,
  type ActivityMarker,
} from "./activity";
import { checkpointForStorage, checkpointMessages } from "./checkpoint.server";
import { getMessageText, visibleAssistantParts } from "./message";
import { normalizeSubmittedMessageAssets } from "./message-assets.server";
import {
  conversationOrder,
  getModelMessages,
  getThreadMessages,
  messageAssetIds,
  messageBoundaryFilter,
  toChatMessage,
} from "./messages.server";
import { answeredQuestions } from "./model-messages";
import {
  BRIEF_PREFIX,
  SIDE_CHAT_TITLE,
  type ChatThread,
  type ProjectChatMessage,
  type ProjectChatSnapshot,
} from "./protocol";
import {
  getActiveChatRunId,
  liveRun,
  nextChatRunLease,
  recoverInterruptedRuns,
  registerChatRun,
  settleFailedRun,
  type ActiveRun,
} from "./runs.server";
import {
  chatStreams,
  chatUnavailable,
  resumeChatStream,
  streamResponse,
} from "./streams.server";
import {
  afterThreadRun,
  recoverSubagents,
  subagentHost,
  type RunEnd,
} from "./subagents.server";
import {
  agentRole,
  isSubagent,
  requireThread,
  threadName,
  threadParam,
  type ThreadRef,
} from "./threads.server";
import { lockWorkspace, workspaceBusy } from "./workspace-owner.server";

/**
 * Runs the agent on a thread: the session's chat or a side chat when the person sends a message, a
 * subagent when its parent briefs it, any thread when a subagent's report wakes it. All turns
 * use resumable streams so another server can join them. Each run is saved as one assistant message whose model items replay
 * exactly on later turns.
 */

const latestRunOrder = [
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.ChatRunOrderByWithRelationInput[];
/** What a turn was started with, kept on the run so a failed turn can be retried. */
const submissionSchema = z.strictObject({ message: z.unknown() });
type ChatSubmission = z.infer<typeof submissionSchema>;
const chatRequestSchema = z.union([
  z.strictObject({ requestId: z.uuid(), submission: submissionSchema }),
  z.strictObject({ requestId: z.uuid(), retryRunId: z.uuid() }),
]);

const textPartSchema = z.object({
  type: z.literal("text"),
  text: z.string().max(200_000),
});
const filePartSchema = z
  .object({
    type: z.literal("file"),
    url: z.string().max(2_000),
    mediaType: z.string().max(200),
    filename: z.string().max(500).optional(),
  })
  .passthrough();
const userMessageSchema = z.object({
  id: z.string().min(1).max(100),
  role: z.literal("user"),
  parts: z
    .array(z.union([textPartSchema, filePartSchema]))
    .min(1)
    .max(40),
  metadata: metadataSchema,
});
const continuationSchema = z.object({
  id: z.string().min(1).max(100),
  role: z.literal("assistant"),
  parts: z.array(z.record(z.string(), z.unknown())).max(2_000),
});

type RouteContext = { params: Promise<{ id: string }> };

const invalidMessage = () => new HttpError(400, "Invalid message");

function canRetryRun(run: {
  status: string;
  targetMessageId: string | null;
  submission: unknown;
}) {
  return Boolean(
    run.targetMessageId &&
    run.submission &&
    (run.status === "FAILED" || run.status === "STOPPED"),
  );
}

/** What starts a run. */
type Trigger =
  /** The person sent a message (or answered the agent's questions, which continues its last reply). */
  | { kind: "user"; message: ProjectChatMessage; continuation: boolean }
  /** A brief, or reports from subagents, are already stored as the thread's latest messages. */
  | { kind: "background" };

/** The thread's messages and run, as the chat loads them. */
export async function getProjectChat(
  request: NextRequest,
  { params }: RouteContext,
) {
  const { id } = await requireProject(request, (await params).id);
  const cursor = parseSearchParams(request, z.object({
    after: z.string().max(100).optional(),
    updatedAt: z.coerce.number().int().nonnegative().max(8.64e15).optional(),
  }));
  // The chat polls this; recovery after a restart runs at most every few seconds per session.
  const [recovered, thread] = await Promise.all([
    recoverInterruptedRuns(id),
    requireThread(id, threadParam(request)),
  ]);
  if (recovered) await recoverSubagents(id);
  const result = await prisma.$transaction(
    async (tx) => {
      const [run, attempts, parent] = await Promise.all([
        tx.chatRun.findFirst({
          where: { threadId: thread.id },
          orderBy: latestRunOrder,
          select: {
            id: true,
            requestId: true,
            status: true,
            error: true,
            submission: true,
            targetMessageId: true,
            createdAt: true,
            finishedAt: true,
          },
        }),
        tx.chatRun.findMany({
          where: {
            threadId: thread.id,
            status: { in: ["FAILED", "STOPPED"] },
            targetMessageId: { not: null },
            finishedAt: { not: null },
          },
          orderBy: conversationOrder,
          select: {
            id: true,
            targetMessageId: true,
            createdAt: true,
            finishedAt: true,
            status: true,
            error: true,
            failedActivity: true,
          },
        }),
        thread.parentId
          ? tx.thread.findUnique({
              where: { id: thread.parentId },
              select: { kind: true, path: true },
            })
          : null,
      ]);
      // Question answers can rewrite the last reply. Only append if its revision still matches.
      const boundary = cursor.after && cursor.updatedAt && !isSubagent(thread)
        ? await tx.chatMessage.findFirst({
            where: { threadId: thread.id, id: cursor.after, updatedAt: new Date(cursor.updatedAt) },
            select: { id: true, createdAt: true },
          })
        : null;
      return {
        ...(boundary && { after: boundary.id }),
        messages: await getThreadMessages(thread.id, tx, boundary ?? undefined),
        failedRuns: attempts.flatMap((attempt) =>
          attempt.targetMessageId && attempt.finishedAt
            ? [
                {
                  id: attempt.id,
                  targetMessageId: attempt.targetMessageId,
                  status: attempt.status,
                  error: attempt.error,
                  startedAt: attempt.createdAt.getTime(),
                  finishedAt: attempt.finishedAt.getTime(),
                  steps: Array.isArray(attempt.failedActivity)
                    ? attempt.failedActivity.length
                    : 0,
                },
              ]
            : [],
        ),
        run: run && {
          id: run.id,
          requestId: run.requestId,
          status: run.status,
          error: run.error,
          canRetry: canRetryRun(run),
          startedAt: run.createdAt.getTime(),
          finishedAt: run.finishedAt?.getTime() ?? null,
        },
        thread: {
          id: thread.id,
          kind: thread.kind,
          name: threadName(thread),
          title: thread.title,
          status: thread.status,
          parentName: parent ? threadName(parent) : null,
          branchedFrom:
            (thread.branchedFrom as ChatThread["branchedFrom"]) ?? null,
        },
      } satisfies ProjectChatSnapshot;
    },
    { isolationLevel: "RepeatableRead" },
  );
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}

/** The person sends a message, answers the agent's questions, or retries a failed turn: in the session's chat or a side chat. */
export async function startProjectChat(
  request: Request,
  { params }: RouteContext,
) {
  const project = await requireProject(request, (await params).id);
  const id = project.id;
  const parsedBody = await parseJson(request, chatRequestSchema, "Invalid message");
  const thread = await requireThread(id, threadParam(request)).catch(
    () => null,
  );
  // Subagents' conversations are read-only: only their parent agent writes to them.
  if (!thread || isSubagent(thread))
    throw new HttpError(400, "This conversation doesn't take messages.");

  const { requestId } = parsedBody;
  await recoverInterruptedRuns(id);
  const existing = await prisma.chatRun.findUnique({
    where: { threadId_requestId: { threadId: thread.id, requestId } },
    select: { id: true, status: true },
  });
  if (existing) {
    if (existing.status === "RUNNING") {
      try {
        const response = await resumeChatStream(existing.id, request.signal);
        if (response.status !== 204) return response;
      } catch {
        return chatUnavailable();
      }
    }
    throw new HttpError(409, "This request was already accepted.", {
      runId: existing.id,
    });
  }
  if (await getActiveChatRunId(thread.id)) return workspaceBusy();

  let body: ChatSubmission;
  if ("retryRunId" in parsedBody) {
    const latestRun = await prisma.chatRun.findFirst({
      where: { threadId: thread.id },
      orderBy: latestRunOrder,
      select: {
        id: true,
        status: true,
        targetMessageId: true,
        submission: true,
      },
    });
    const retry =
      latestRun?.id === parsedBody.retryRunId && canRetryRun(latestRun)
        ? submissionSchema.safeParse(latestRun.submission)
        : null;
    if (!retry?.success)
      throw new HttpError(409, "This turn is no longer available to retry.");
    body = retry.data;
  } else {
    body = parsedBody.submission;
  }

  const logger = new TraceLogger(path.join(process.cwd(), "logs", id));
  const trigger = await submissionTrigger(id, thread.id, body.message, logger);
  if (!trigger) throw invalidMessage();
  try {
    const stream = await startRun({ thread, requestId, trigger, logger });
    return stream ? streamResponse(stream) : chatUnavailable();
  } catch (error) {
    // Two requests raced for the same message or run.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    )
      return workspaceBusy();
    throw error;
  }
}

/** Validates what the person sent: a new message, or their answers to the agent's questions. */
async function submissionTrigger(
  projectId: string,
  threadId: string,
  message: unknown,
  logger: TraceLogger,
): Promise<Trigger | null> {
  const user = userMessageSchema.safeParse(message);
  if (user.success) {
    const normalized = await normalizeSubmittedMessageAssets(
      projectId,
      user.data as ProjectChatMessage,
    );
    return normalized
      ? { kind: "user", message: normalized, continuation: false }
      : null;
  }
  const continuation = continuationSchema.safeParse(message);
  if (!continuation.success) {
    await logger.write("request.rejected", { errorCode: "INVALID_MESSAGE" });
    return null;
  }
  // The answers go into the stored reply's open questions; everything else comes from storage.
  const stored = await prisma.chatMessage.findFirst({
    where: {
      id: continuation.data.id,
      threadId,
      role: ChatMessageRole.ASSISTANT,
    },
    select: { id: true, role: true, parts: true, metadata: true },
  });
  if (!stored) return null;
  const parts = stored.parts as ProjectChatMessage["parts"];
  const submitted = new Map(
    continuation.data.parts.flatMap((part) =>
      part.type === "tool-requestUserInput" && part.state === "output-available"
        ? [[part.toolCallId as string, part.output] as const]
        : [],
    ),
  );
  const pending = parts.filter(
    (part) =>
      part.type === "tool-requestUserInput" && part.state === "input-available",
  );
  if (
    !pending.length ||
    pending.some(
      (part) => !submitted.has((part as { toolCallId: string }).toolCallId),
    )
  )
    return null;
  try {
    const answered = parts.map((part) =>
      part.type === "tool-requestUserInput" && part.state === "input-available"
        ? {
            ...part,
            state: "output-available" as const,
            output: validateUserInputResponse(
              part.input,
              submitted.get(part.toolCallId),
            ),
          }
        : part,
    );
    return {
      kind: "user",
      message: {
        ...toChatMessage({ ...stored, parts: answered }),
        parts: answered,
      },
      continuation: true,
    };
  } catch {
    return null;
  }
}

/** Starts a queued thread whose latest brief or reports are already stored. */
export async function startBackgroundRun(thread: ThreadRef): Promise<void> {
  const logger = new TraceLogger(
    path.join(process.cwd(), "logs", thread.projectId),
  );
  await startRun({
    thread,
    requestId: crypto.randomUUID(),
    trigger: { kind: "background" },
    logger,
  });
}

/** Redis must accept the stream before we claim a queued thread or start any tools. */
async function openRunStream(id: string) {
  const { context } = await chatStreams();
  let output: ReadableStreamDefaultController<UIChunk> | undefined;
  const stream = await context.createNewResumableStream(id, () => {
    const chunks = new ReadableStream<UIChunk>({
      start(controller) { output = controller; },
      cancel() { output = undefined; },
    });
    return sseStream(chunks);
  });
  if (!stream) return null;
  return {
    stream,
    write(chunk: UIChunk) { output?.enqueue(chunk); },
    close() {
      output?.close();
      output = undefined;
    },
  };
}

async function startRun({
  thread,
  requestId,
  trigger,
  logger,
}: {
  thread: ThreadRef;
  requestId: string;
  trigger: Trigger;
  logger: TraceLogger;
}): Promise<ReadableStream<string> | null> {
  const { userId } = await prisma.project.findUniqueOrThrow({
    where: { id: thread.projectId },
    select: { userId: true },
  });
  const overLimit = await usageLimitReached(userId);
  if (overLimit) throw new HttpError(429, overLimit);
  await checkFrequency(userId, "runs");
  const registered = registerChatRun(thread.id);
  if (!registered)
    throw new HttpError(
      409,
      "The thread is busy. Try again when the current run finishes.",
    );
  const { run, unregister } = registered;
  const runId = crypto.randomUUID();
  const feed = await openRunStream(runId).catch((error) => {
    console.error("Could not open chat stream", error);
    return null;
  });
  if (!feed) {
    // The next recovery pass will retry background work with its original brief or reports.
    unregister();
    return null;
  }
  let started = false;
  try {
    const message = trigger.kind === "user" ? trigger.message : null;
    // A new message is stored with the run; answers to the agent's questions update its stored reply instead.
    const newMessage =
      trigger.kind === "user" && !trigger.continuation ? trigger.message : null;
    const leaseExpiresAt = nextChatRunLease();
    const runRecord = await prisma.$transaction(async (tx) => {
      await lockWorkspace(tx, thread.projectId);
      const busy = await tx.chatRun.findFirst({
        where: {
          ...liveRun(),
          ...(thread.kind === "WORKER"
            ? { thread: { projectId: thread.projectId, kind: "WORKER" } }
            : { threadId: thread.id }),
        },
        select: { id: true },
      });
      if (busy) {
        if (trigger.kind === "background") return null;
        throw new HttpError(409, "The thread is busy. Try again when the current run finishes.");
      }
      if (trigger.kind === "background") {
        const queued = await tx.thread.findFirst({
          where: { id: thread.id, status: "QUEUED" },
          select: { id: true },
        });
        if (!queued) return null;
      }
      const target = message?.id ?? (await tx.chatMessage.findFirst({
        where: { threadId: thread.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      }))?.id ?? null;
      if (newMessage)
        await storeUserMessage(
          tx,
          thread,
          newMessage,
          messageAssetIds([newMessage]),
        );
      await tx.thread.update({
        where: { id: thread.id },
        data: { status: "RUNNING", finishedAt: null },
      });
      return tx.chatRun.create({
        data: {
          id: runId,
          threadId: thread.id,
          requestId,
          leaseExpiresAt,
          targetMessageId: target,
          submission: message
            ? (JSON.parse(
                JSON.stringify({ message } satisfies ChatSubmission),
              ) as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
        select: { id: true, createdAt: true },
      });
    });
    if (!runRecord) return null;
    run.startHeartbeat(runRecord.id, leaseExpiresAt);
    if (newMessage)
      void nameFromFirstMessage(thread, getMessageText(newMessage)).catch(
        () => undefined,
      );

    started = true;
    void execute({
      userId,
      thread,
      trigger,
      run,
      runId,
      startedAt: runRecord.createdAt,
      requestId,
      logger,
      write: feed.write,
    })
      .catch((error): RunEnd => {
        console.error("Chat generation failed", error);
        feed.write({ type: "error", errorText: "The run was interrupted. You can retry it." });
        return {
          status: "failed",
          text: errorMessage(error, "The run was interrupted."),
          startedAt: runRecord.createdAt,
        };
      })
      .then((end) => {
        feed.close();
        unregister();
        return afterThreadRun(thread, end);
      })
      .catch(console.error);
    if (trigger.kind === "background") {
      // The resumable stream publishes to subscribers even without a connected browser.
      void feed.stream.pipeTo(new WritableStream()).catch(console.error);
      return null;
    }
    return feed.stream;
  } finally {
    if (!started) {
      feed.close();
      unregister();
    }
  }
}

/** The session is named by its first message, a side chat by its first question; later ones leave the name alone. */
async function nameFromFirstMessage(thread: ThreadRef, text: string) {
  if (thread.kind === "SIDE" && thread.title === SIDE_CHAT_TITLE) {
    await prisma.thread.update({
      where: { id: thread.id },
      data: { title: text.trim().slice(0, 60) || SIDE_CHAT_TITLE },
    });
  } else if (thread.kind === "MAIN") {
    const project = await prisma.project.findUnique({
      where: { id: thread.projectId },
      select: { title: true },
    });
    if (project?.title === UNTITLED_SESSION)
      await titleSessionFromMessage(thread.projectId, text);
  }
}

/** Stores the person's new message, or checks that a retried one is unchanged and still the latest. */
async function storeUserMessage(
  tx: Prisma.TransactionClient,
  thread: ThreadRef,
  message: ProjectChatMessage,
  assetIds: string[],
) {
  if (assetIds.length) {
    const claimed = await tx.asset.updateMany({
      where: {
        id: { in: assetIds },
        projectId: thread.projectId,
        status: AssetStatus.READY,
      },
      data: { claimedAt: new Date() },
    });
    if (claimed.count !== assetIds.length)
      throw new HttpError(400, "One or more attachments are unavailable");
  }
  const existing = await tx.chatMessage.findUnique({
    where: { id: message.id },
    select: {
      id: true,
      createdAt: true,
      threadId: true,
      role: true,
      parts: true,
      metadata: true,
    },
  });
  if (!existing) {
    await tx.chatMessage.create({
      data: {
        id: message.id,
        threadId: thread.id,
        role: ChatMessageRole.USER,
        parts: message.parts as unknown as Prisma.InputJsonValue,
        metadata:
          message.metadata == null
            ? Prisma.DbNull
            : (message.metadata as Prisma.InputJsonValue),
      },
    });
    return;
  }
  if (
    existing.threadId !== thread.id ||
    existing.role !== ChatMessageRole.USER ||
    !isDeepStrictEqual(existing.parts, message.parts)
  ) {
    throw new HttpError(409, "Message already exists");
  }
  const newer = await tx.chatMessage.findFirst({
    where: { threadId: thread.id, ...messageBoundaryFilter(existing) },
    select: { id: true },
  });
  if (newer) throw new HttpError(409, "This message already has a later turn");
}

async function execute({
  userId,
  thread,
  trigger,
  run,
  runId,
  startedAt,
  requestId,
  logger,
  write: send,
}: {
  userId: string;
  thread: ThreadRef;
  trigger: Trigger;
  run: ActiveRun;
  runId: string;
  startedAt: Date;
  requestId: string;
  logger: TraceLogger;
  write: (chunk: UIChunk) => void;
}) {
  const signal = run.controller.signal;
  const continuation =
    trigger.kind === "user" && trigger.continuation ? trigger.message : null;
  const responseId = continuation?.id ?? crypto.randomUUID();
  const builder = new UIMessageBuilder(
    continuation ? (continuation.parts as UIPart[]) : [],
  );
  // The reply's text is held back until it is saved, then sent whole (so a reload never shows a reply that was lost).
  const write = (chunk: UIChunk) => {
    builder.apply(chunk);
    if (!chunk.type.startsWith("text-")) send(chunk);
  };
  const activity: ActivityMarker = {
    type: "data-activity",
    id: runId,
    data: { runId, startedAt: startedAt.getTime(), finishedAt: null, steps: 0 },
  };
  send({ type: "data-run", data: { id: runId, requestId }, transient: true });
  send({ type: "start", messageId: responseId });
  write(activity as UIChunk);

  const env = sessionEnvironment(thread.projectId);
  const scorecard = emptyScorecard();
  let outcome: AgentOutcome | undefined;
  let aborted = false;
  let failure = "The run ended before completion. You can retry it.";
  let saved: { reply: string; finishedAt: number; steps: number } | null = null;
  try {
    const prepared = await prepareContext(thread, trigger, env, signal, logger);
    signal.throwIfAborted();
    outcome = await runAgent({
      checkBudget: async () => {
        try {
          await checkRunBudget(userId, thread.projectId, runId, startedAt, scorecard);
        } catch (error) {
          if (error instanceof HttpError) failure = error.message;
          throw error;
        }
      },
      scorecard,
      env: { ...env, subagents: await subagentHost(thread, runId) },
      role: agentRole(thread),
      ...prepared,
      signal,
      logger,
      reasoningEffort: isSubagent(thread)
        ? ((thread.effort as ReasoningEffort | null) ?? undefined)
        : undefined,
      promptCacheKey: isSubagent(thread)
        ? `${thread.projectId}:${agentRole(thread)}`
        : thread.id,
      inbox: run.inbox,
      write,
    });
    signal.throwIfAborted();
    const finalText = outcome.text.trim();
    const complete =
      outcome.awaitingUserInput ||
      (!outcome.generationFailed &&
        outcome.finishReason === "stop" &&
        finalText.length > 0);
    if (!complete) {
      await logger.write("generation.incomplete", {
        finishReason: outcome.finishReason,
        finalTextCharacters: finalText.length,
      });
      throw new Error("The agent did not finish.");
    }
    saved = await saveTurn({
      thread,
      runId,
      responseId,
      continuation,
      prepared,
      outcome,
      builder,
      activity,
      run,
      signal,
    });
    await logger.write("response.persisted", {});
  } catch (error) {
    aborted = signal.aborted;
    await logger.write("response.incomplete", { error });
    await prisma.chatRun
      .updateMany({
        where: { id: runId, status: "RUNNING" },
        data: {
          failedActivity: failedRunActivity(
            builder.parts as ProjectChatMessage["parts"],
            runId,
          ) as unknown as Prisma.InputJsonValue,
        },
      })
      .catch(console.error);
    await settleFailedRun(
      runId,
      aborted
        ? "You stopped this run."
        : failure,
    ).catch(console.error);
  } finally {
    // What the run cost, however it ended: failed and stopped runs spend tokens too.
    if (outcome || scorecard.steps)
      await recordUsage(
        userId,
        thread.projectId,
        runId,
        startedAt,
        scorecard,
      ).catch(console.error);
    touchMachine(thread.projectId);
    await logger.flush();
  }

  if (saved) {
    send({
      ...activity,
      data: {
        ...activity.data,
        finishedAt: saved.finishedAt,
        steps: saved.steps,
      },
    } as UIChunk);
    if (saved.reply) {
      send({ type: "text-start", id: "final-reply" });
      send({ type: "text-delta", id: "final-reply", delta: saved.reply });
      send({ type: "text-end", id: "final-reply" });
    }
    send({
      type: "finish",
      finishReason: outcome?.awaitingUserInput ? "tool-calls" : "stop",
    });
  } else {
    send({
      type: aborted ? "abort" : "error",
      ...(aborted
        ? {}
        : { errorText: failure }),
    } as UIChunk);
  }
  return {
    status: saved
      ? outcome?.awaitingUserInput
        ? "awaiting"
        : "done"
      : aborted
        ? "stopped"
        : "failed",
    text: saved?.reply ?? outcome?.error ?? "",
    startedAt,
    ...(saved && { finishedAt: new Date(saved.finishedAt) }),
  } satisfies RunEnd;
}

type Prepared = Awaited<ReturnType<typeof prepareContext>>;

/** The run's context: the thread's compacted checkpoint (if any), the turns since, and the instructions. */
async function prepareContext(
  thread: ThreadRef,
  trigger: Trigger,
  env: ReturnType<typeof sessionEnvironment>,
  signal: AbortSignal,
  logger: TraceLogger,
) {
  const continuation =
    trigger.kind === "user" && trigger.continuation ? trigger.message : null;
  const checkpoint = await prisma.contextCheckpoint.findUnique({
    where: { threadId: thread.id },
    select: {
      throughMessageId: true,
      checkpointMessages: true,
      retainedAssetIds: true,
      throughMessage: { select: { id: true, createdAt: true } },
    },
  });
  // A continuation rewrites the checkpointed reply's ending, so its checkpoint no longer holds.
  const usable =
    checkpoint &&
    (!continuation || checkpoint.throughMessageId !== continuation.id)
      ? checkpoint
      : null;
  const { rows, messages: history } = await getModelMessages(thread.id, {
    after: usable?.throughMessage,
  });
  const messages: ModelMessage[] = [
    ...(usable ? await checkpointMessages(usable, env.assets) : []),
    ...history,
  ];
  let storedModelParts: ModelMessage[] = [];
  if (continuation) {
    const last = rows.at(-1);
    if (last?.id !== continuation.id)
      throw new Error("The questionnaire is no longer the latest message.");
    storedModelParts = Array.isArray(last.modelParts)
      ? (last.modelParts as ModelMessage[])
      : [];
    const answers = answeredQuestions(storedModelParts, continuation.parts);
    if (answers) {
      messages.push(answers);
      storedModelParts = [...storedModelParts, answers];
    }
  }
  // Boot or wake the session's machine before the agent starts, so the first tool call does not pay for it.
  await ensureMachine(thread.projectId, signal);
  const latestUser = rows.findLast(
    (row) => row.role !== ChatMessageRole.ASSISTANT,
  );
  // A new message from the person gets this turn's context, stored with it so later turns resend the same history.
  let currentTurnContext: string | undefined;
  // The session's own turns only: a side chat reads the session, it doesn't change it.
  // Skip when retrying a message that already stored its turn context (rowModelMessages already included it).
  if (
    trigger.kind === "user" &&
    !trigger.continuation &&
    thread.kind === "MAIN" &&
    !(latestUser?.id === trigger.message.id && latestUser.modelContext)
  ) {
    currentTurnContext = turnContext(
      await buildSessionContext(thread.projectId, signal),
    );
    await prisma.chatMessage.update({
      where: { id: trigger.message.id },
      data: { modelContext: currentTurnContext },
    });
  }
  const settings = await prisma.project.findUniqueOrThrow({
    where: { id: thread.projectId },
    select: { compactAt: true, user: { select: { compactAt: true } } },
  });
  const compactAt = resolveCompactAt(
    settings.compactAt,
    settings.user.compactAt,
  );
  await logger.write("generation.prepared", { messageCount: messages.length });
  return {
    messages,
    storedModelParts,
    checkpointed: Boolean(usable),
    instructions: await instructionsFor(thread, env, signal),
    turnContext: currentTurnContext,
    requiredAssetIds: latestUser
      ? messageAssetIds([
          { parts: latestUser.parts as ProjectChatMessage["parts"] },
        ])
      : [],
    features: { budget: budgetFor(compactAt) },
  };
}

/** Saves the run's reply (its parts for the chat, its model items for replay) and commits the run. */
async function saveTurn({
  thread,
  runId,
  responseId,
  continuation,
  prepared,
  outcome,
  builder,
  activity,
  run,
  signal,
}: {
  thread: ThreadRef;
  runId: string;
  responseId: string;
  continuation: ProjectChatMessage | null;
  prepared: Prepared;
  outcome: AgentOutcome;
  builder: UIMessageBuilder;
  activity: ActivityMarker;
  run: ActiveRun;
  signal: AbortSignal;
}) {
  const checkpoint =
    outcome.compacted && outcome.completedStep
      ? checkpointForStorage(outcome.finalMessages)
      : null;
  return prisma.$transaction(async (tx) => {
    signal.throwIfAborted();
    const committed = await tx.chatRun.updateMany({
      where: {
        id: runId,
        status: "RUNNING",
        stopRequestedAt: null,
        leaseExpiresAt: { gt: new Date() },
      },
      data: { status: "COMMITTED", leaseExpiresAt: null },
    });
    if (committed.count !== 1) throw new Error("The run has already ended.");
    const now = new Date();
    const kept = builder.parts.filter(
      (part) => !(part.type === "reasoning" && !String(part.text ?? "").trim()),
    ) as ProjectChatMessage["parts"];
    const steps = stepCount(kept, runId);
    const parts = kept.map((part) =>
      part.type === "data-activity" && part.id === activity.id
        ? {
            ...part,
            data: { ...activity.data, finishedAt: now.getTime(), steps },
          }
        : part,
    );
    const data = {
      parts: parts as unknown as Prisma.InputJsonValue,
      modelParts: [
        ...prepared.storedModelParts,
        ...outcome.responseMessages,
      ] as unknown as Prisma.InputJsonValue,
    };
    if (continuation)
      await tx.chatMessage.update({ where: { id: continuation.id }, data });
    else
      await tx.chatMessage.create({
        data: {
          id: responseId,
          threadId: thread.id,
          role: ChatMessageRole.ASSISTANT,
          ...data,
        },
      });
    if (checkpoint) {
      const stored = { throughMessageId: responseId, ...checkpoint };
      await tx.contextCheckpoint.upsert({
        where: { threadId: thread.id },
        create: { threadId: thread.id, ...stored },
        update: stored,
      });
    } else if (continuation && prepared.checkpointed === false) {
      await tx.contextCheckpoint.deleteMany({
        where: { threadId: thread.id, throughMessageId: continuation.id },
      });
    }
    // Reports this run's agent read are delivered; any it never read wake the thread once it ends.
    const read = [...run.inbox.handedOver].flatMap((id) =>
      id.startsWith("subagent:") ? [id.slice("subagent:".length)] : [],
    );
    if (read.length) {
      await tx.thread.updateMany({
        where: { id: { in: read }, reportDeliveredAt: null },
        data: { reportDeliveredAt: now },
      });
    }
    // Messages from a parent that interrupted this turn are part of it now: their briefs would repeat them.
    const interrupts = [...run.inbox.handedOver].flatMap((id) =>
      id.startsWith(BRIEF_PREFIX) ? [id.slice(BRIEF_PREFIX.length)] : [],
    );
    if (interrupts.length) {
      await tx.chatMessage.deleteMany({
        where: {
          id: { in: interrupts },
          threadId: thread.id,
          role: ChatMessageRole.BRIEF,
        },
      });
    }
    await tx.chatRun.update({
      where: { id: runId },
      data: {
        responseMessageId: responseId,
        needsInput: outcome.awaitingUserInput,
        finishedAt: now,
        submission: Prisma.DbNull,
      },
    });
    const reply = outcome.awaitingUserInput
      ? ""
      : getMessageText({
          parts: visibleAssistantParts(
            getRunParts(parts as ProjectChatMessage["parts"], runId),
          ),
        }).trim();
    return { reply, finishedAt: now.getTime(), steps };
  });
}

/** What a thread's agent is told before the conversation, by its role. */
function instructionsFor(
  thread: ThreadRef,
  env: ReturnType<typeof sessionEnvironment>,
  signal: AbortSignal,
) {
  const role = agentRole(thread);
  if (role === "side")
    return sideChatInstructions(
      thread.projectId,
      thread.branchedFrom as { label?: string } | null,
    );
  if (role === "main") return agentInstructions(env, signal);
  return subagentInstructions(role, env, signal);
}
