import 'server-only';

import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import {
  emptyScorecard,
  runAgent,
  type AgentCheckpoint,
  type AgentOutcome,
} from '@/ai/agent';
import type { ReasoningEffort } from '@/ai/config';
import { budgetFor, resolveCompactAt } from '@/ai/context/budget';
import { agentInstructions, turnContext } from '@/ai/context/instructions';
import { userMetadataSchema } from '@/ai/message/metadata';
import type { ModelMessage } from '@/ai/model/messages';
import { subagentInstructions } from '@/ai/subagents';
import { validateUserInputResponse } from '@/ai/tools/request-user-input';
import { TraceLogger } from '@/ai/trace-logger';
import {
  sseStream,
  UIMessageBuilder,
  type UIChunk,
  type UIPart,
} from '@/ai/ui-stream';
import { Prisma } from '@/generated/prisma/client';
import {
  AssetStatus,
  ChatMessageRole,
  type SessionStatus,
} from '@/generated/prisma/enums';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { errorMessage } from '@/lib/utils';
import { checkoutRepository } from '@/lib/sessions/git.server';
import { sessionEnvironment } from '@/lib/sessions/agent-environment.server';
import { keepRunAwake } from '@/lib/sessions/sandbox-sync.server';
import {
  ensureMachine,
  touchMachine,
  backupWorkspace,
  type WorkspaceStartup,
} from '@/lib/sessions/machine.server';
import { buildSessionContext } from '@/lib/sessions/session-context.server';
import {
  titleSessionFromMessage,
  UNTITLED_SESSION,
} from '@/lib/sessions/session-title.server';
import { sideChatInstructions } from '@/lib/sessions/side-chat.server';
import type { MachineConfig } from '@/lib/sessions/machines';
import { checkFrequency } from '@/lib/sessions/limits.server';
import {
  checkpointUsage,
  recordUsage,
  checkUsageLimit,
} from '@/lib/sessions/usage.server';

import {
  failedRunActivity,
  lastPublishedPull,
  stepCount,
  type ActivityMarker,
} from './activity';
import { checkpointMessages } from './checkpoint.server';
import { getMessageText, requestsPullRequest } from './message';
import { normalizeSubmittedMessageAssets } from './message-assets.server';
import {
  getModelMessages,
  messageAssetIds,
  messageBoundaryFilter,
  type MessageBoundary,
} from './messages.server';
import { answeredQuestions } from './model-messages';
import {
  claim,
  enqueue,
  queuedRuns,
  queueLease,
  receiveSteering,
} from './queue.server';
import {
  BRIEF_PREFIX,
  SIDE_CHAT_TITLE,
  type ProjectChatMessage,
} from './protocol';
import {
  canRetryRun,
  getActiveChatRunId,
  latestRunOrder,
  liveRun,
  nextChatRunLease,
  recoverInterruptedRuns,
  registerChatRun,
  settleFailedRun,
  type ActiveRun,
} from './runs.server';
import {
  chatStreams,
  chatUnavailable,
  resumeChatStream,
  streamResponse,
} from './streams.server';
import { afterThreadRun, subagentHost, type RunEnd } from './subagents.server';
import {
  ACTIVE_STATUSES,
  SUBAGENT_KINDS,
  agentRole,
  isSubagent,
  threadSelect,
  type ThreadRef,
} from './threads.server';
import { lockWorkspace, workspaceBusy } from './workspace-owner.server';

/**
 * Runs the agent on a thread: the session's chat or a side chat when the person sends a message, a
 * subagent when its parent briefs it, any thread when a subagent's report wakes it. All turns
 * use resumable streams so another server can join them. Each run is saved as one assistant message whose model items replay
 * exactly on later turns.
 */

/** What a turn was started with, kept on the run so a failed turn can be retried. */
const submissionSchema = z.strictObject({ message: z.unknown() });
type ChatSubmission = z.infer<typeof submissionSchema>;

export const chatRequestSchema = z.union([
  z.strictObject({ requestId: z.uuid(), submission: submissionSchema }),
  z.strictObject({ requestId: z.uuid(), retryRunId: z.uuid() }),
]);

const textPartSchema = z.object({
  type: z.literal('text'),
  text: z.string().max(200_000),
});
const filePartSchema = z
  .object({
    type: z.literal('file'),
    url: z.string().max(2_000),
    mediaType: z.string().max(200),
    filename: z.string().max(500).optional(),
  })
  .passthrough();
const userMessageSchema = z.object({
  id: z.string().min(1).max(100),
  role: z.literal('user'),
  parts: z
    .array(z.union([textPartSchema, filePartSchema]))
    .min(1)
    .max(40),
  metadata: userMetadataSchema,
});
const continuationSchema = z.object({
  id: z.string().min(1).max(100),
  role: z.literal('assistant'),
  parts: z.array(z.record(z.string(), z.unknown())).max(2_000),
});

const invalidMessage = () => new HttpError(400, 'Invalid message');

/** What starts a run. */
type Trigger =
  /** The person sent a message (or answered the agent's questions, which continues its last reply). */
  | { kind: 'user'; message: ProjectChatMessage; continuation: Date | null }
  /** A brief, or reports from subagents, are already stored as the thread's latest messages. */
  | { kind: 'background' };

/** Submit a new message, answer a question, or retry the last turn. */
export async function startProjectChat(
  thread: ThreadRef,
  parsedBody: z.infer<typeof chatRequestSchema>,
  signal: AbortSignal,
) {
  const id = thread.projectId;
  const { requestId } = parsedBody;
  await recoverInterruptedRuns(id);
  const [existing, active] = await Promise.all([
    prisma.chatRun.findUnique({
      where: { threadId_requestId: { threadId: thread.id, requestId } },
      select: { id: true, status: true },
    }),
    getActiveChatRunId(thread.id),
  ]);
  if (existing) {
    if (existing.status === 'RUNNING') {
      try {
        const response = await resumeChatStream(existing.id, signal);
        if (response.status !== 204) {
          return response;
        }
      } catch {
        return chatUnavailable();
      }
    }
    throw new HttpError(409, 'This request was already accepted.', {
      runId: existing.id,
    });
  }
  if (active) {
    return workspaceBusy();
  }

  let body: ChatSubmission;
  if ('retryRunId' in parsedBody) {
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
    if (!retry?.success) {
      throw new HttpError(409, 'This turn is no longer available to retry.');
    }
    body = retry.data;
  } else {
    body = parsedBody.submission;
  }

  const logger = new TraceLogger(path.join(process.cwd(), 'logs', id));
  const trigger = await submissionTrigger(id, thread.id, body.message, logger);
  if (!trigger) {
    throw invalidMessage();
  }
  try {
    const stream = await startRun({ thread, requestId, trigger, logger });
    if (typeof stream === 'string') {
      for (let i = 0; i < 24; i++) {
        const response = await resumeChatStream(stream, signal);
        if (response.status !== 204) {
          return response;
        }
        await delay(250, undefined, { signal });
      }
      // The UI reconciles an accepted request with the saved run, even if it already finished.
      throw new HttpError(409, 'This request was already accepted.', {
        runId: stream,
      });
    }
    return stream ? streamResponse(stream) : chatUnavailable();
  } catch (error) {
    // Two requests raced for the same message or run.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return workspaceBusy();
    }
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
      ? { kind: 'user', message: normalized, continuation: null }
      : null;
  }
  const continuation = continuationSchema.safeParse(message);
  if (!continuation.success) {
    await logger.write('request.rejected', { errorCode: 'INVALID_MESSAGE' });
    return null;
  }
  // The answers go into the stored reply's open questions; everything else comes from storage.
  const stored = await prisma.chatMessage.findFirst({
    where: {
      id: continuation.data.id,
      threadId,
      role: ChatMessageRole.ASSISTANT,
    },
    select: { id: true, parts: true, updatedAt: true },
  });
  if (!stored) {
    return null;
  }
  const parts = stored.parts as ProjectChatMessage['parts'];
  const submitted = new Map(
    continuation.data.parts.flatMap(part =>
      part.type === 'tool-requestUserInput' && part.state === 'output-available'
        ? [[part.toolCallId as string, part.output] as const]
        : [],
    ),
  );
  const pending = parts.filter(
    part =>
      part.type === 'tool-requestUserInput' && part.state === 'input-available',
  );
  if (
    !pending.length ||
    pending.some(
      part => !submitted.has((part as { toolCallId: string }).toolCallId),
    )
  ) {
    return null;
  }
  try {
    const answered = parts.map(part =>
      part.type === 'tool-requestUserInput' && part.state === 'input-available'
        ? {
            ...part,
            state: 'output-available' as const,
            output: validateUserInputResponse(
              part.input,
              submitted.get(part.toolCallId),
            ),
          }
        : part,
    );
    return {
      kind: 'user',
      message: {
        id: stored.id,
        role: 'assistant',
        parts: answered,
      },
      continuation: stored.updatedAt,
    };
  } catch {
    return null;
  }
}

/** Starts a queued thread whose latest brief or reports are already stored. */
export async function startBackgroundRun(thread: ThreadRef): Promise<void> {
  const logger = new TraceLogger(
    path.join(process.cwd(), 'logs', thread.projectId),
  );
  await startRun({
    thread,
    requestId: crypto.randomUUID(),
    trigger: { kind: 'background' },
    logger,
  });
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
}): Promise<ReadableStream<string> | string | null> {
  const { userId } = await prisma.project.findUniqueOrThrow({
    where: { id: thread.projectId },
    select: { userId: true },
  });
  await checkUsageLimit(userId);
  await checkFrequency(userId, 'runs');
  const message = trigger.kind === 'user' ? trigger.message : null;
  const newMessage =
    trigger.kind === 'user' && !trigger.continuation ? trigger.message : null;
  const launched = await launchRun(
    { userId, threadId: thread.id, requestId, trigger, logger },
    async tx => {
      const machineState = await lockWorkspace(tx, thread.projectId);
      if (machineState === 'MISSING') {
        throw new HttpError(
          409,
          'Workspace missing. Check the workspace panel for recovery options.',
        );
      }
      if (machineState === 'STOPPING') {
        throw new HttpError(
          409,
          'The workspace is stopping. Try again shortly.',
        );
      }
      const busy = await tx.chatRun.findFirst({
        where: {
          ...liveRun(),
          ...(thread.kind === 'WORKER'
            ? { thread: { projectId: thread.projectId, kind: 'WORKER' } }
            : { threadId: thread.id }),
        },
        select: { id: true },
      });
      if (busy) {
        if (trigger.kind === 'background') {
          return null;
        }
        throw new HttpError(
          409,
          'The thread is busy. Try again when the current run finishes.',
        );
      }
      if (trigger.kind === 'background') {
        const queued = await tx.thread.findFirst({
          where: { id: thread.id, status: 'QUEUED' },
          select: { id: true },
        });
        if (!queued) {
          return null;
        }
      }
      const latest = newMessage
        ? null
        : await tx.chatMessage.findFirst({
            where: { threadId: thread.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true, updatedAt: true },
          });
      if (
        trigger.kind === 'user' &&
        trigger.continuation &&
        (latest?.id !== trigger.message.id ||
          latest.updatedAt.getTime() !== trigger.continuation.getTime())
      ) {
        throw new HttpError(
          409,
          'These questions have changed. Refresh the conversation before answering.',
        );
      }
      const target = message?.id ?? latest?.id ?? null;
      if (newMessage) {
        await storeUserMessage(
          tx,
          thread,
          newMessage,
          messageAssetIds([newMessage]),
        );
      }
      await tx.thread.update({
        where: { id: thread.id },
        data: { status: 'RUNNING', finishedAt: null },
      });
      if (thread.kind === 'MAIN' || trigger.kind === 'user') {
        await tx.project.update({
          where: { id: thread.projectId },
          data: {
            ...(thread.kind === 'MAIN' && {
              status: queuedRuns ? 'QUEUED' : 'RUNNING',
              unreadRunId: null,
            }),
            ...(trigger.kind === 'user' && { updatedAt: new Date() }),
          },
        });
      }
      return { thread, target };
    },
  );
  return launched?.stream ?? null;
}

/** Save the first text prompt with the session so a reload or slow navigation cannot delay the run. */
export async function createSession(
  userId: string,
  {
    machine,
    prompt,
    ...data
  }: {
    title: string;
    machine: MachineConfig;
    repository: string | null;
    branch: string | null;
    prompt?: string;
  },
) {
  const project = {
    userId,
    ...data,
    machineSystem: machine.system,
    cpus: machine.cpus,
    memoryGb: machine.memoryGb,
  };
  if (!prompt) {
    return prisma.project.create({
      data: { ...project, threads: { create: { kind: 'MAIN', path: '' } } },
      select: { id: true },
    });
  }
  const threadId = crypto.randomUUID();
  const parts = [{ type: 'text' as const, text: prompt }];
  const message: ProjectChatMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    parts,
  };
  const result = await launchRun(
    {
      userId,
      threadId,
      requestId: crypto.randomUUID(),
      newSession: true,
      trigger: { kind: 'user', message, continuation: null },
    },
    async tx => {
      const thread = await tx.thread.create({
        data: {
          id: threadId,
          kind: 'MAIN',
          path: '',
          status: 'RUNNING',
          project: {
            create: { ...project, status: queuedRuns ? 'QUEUED' : 'RUNNING' },
          },
          messages: { create: { id: message.id, role: 'USER', parts } },
        },
        select: threadSelect,
      });
      return { thread, target: message.id };
    },
  );
  if (!result) {
    throw new HttpError(
      503,
      'Chat streaming is unavailable. Try again shortly.',
    );
  }
  return { id: result.projectId };
}

async function launchRun(
  {
    userId,
    threadId,
    requestId,
    trigger,
    logger,
    newSession = false,
  }: {
    userId: string;
    threadId: string;
    requestId: string;
    trigger: Trigger;
    logger?: TraceLogger;
    newSession?: boolean;
  },
  reserve: (
    tx: Prisma.TransactionClient,
  ) => Promise<{ thread: ThreadRef; target: string | null } | null>,
) {
  const runId = crypto.randomUUID();
  const local = queuedRuns ? null : await openLocalRun(threadId, runId);
  if (!queuedRuns && !local) {
    return null;
  }
  let started = false;
  try {
    const message = trigger.kind === 'user' ? trigger.message : null;
    const leaseExpiresAt = queuedRuns ? queueLease() : nextChatRunLease();
    const reserved = await prisma.$transaction(async tx => {
      const reservation = await reserve(tx);
      if (!reservation) {
        return null;
      }
      const { thread, target } = reservation;
      const runRecord = await tx.chatRun.create({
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
        select: {
          createdAt: true,
          targetMessage: { select: { id: true, createdAt: true } },
        },
      });
      return { thread, runRecord };
    });
    if (!reserved) {
      return null;
    }
    const { thread, runRecord } = reserved;
    const { projectId } = thread;
    if (!local) {
      try {
        await enqueue({ runId });
      } catch (error) {
        await settleFailedRun(
          runId,
          'Could not queue the agent. You can retry.',
        );
        if (!newSession) {
          throw error;
        }
        await afterThreadRun(thread, {
          status: 'failed',
          startedAt: runRecord.createdAt,
          text: 'Could not queue the agent.',
        });
        // The session and prompt are already saved. Open them with the normal retry action.
        console.error('Could not queue the first run', error);
      }
      return { projectId, stream: runId };
    }
    started = true;
    const params = {
      thread,
      userId,
      runId,
      requestId,
      trigger,
      startedAt: runRecord.createdAt,
      target: runRecord.targetMessage,
      logger:
        logger ?? new TraceLogger(path.join(process.cwd(), 'logs', projectId)),
    };
    void produce(local, params, leaseExpiresAt).catch(console.error);
    if (newSession || trigger.kind === 'background') {
      void local.stream.pipeTo(new WritableStream()).catch(console.error);
      return { projectId, stream: null };
    }
    return { projectId, stream: local.stream };
  } finally {
    if (!started) {
      local?.close();
    }
  }
}

async function openLocalRun(threadId: string, streamId: string) {
  const registered = registerChatRun(threadId);
  if (!registered) {
    throw new HttpError(
      409,
      'The thread is busy. Try again when the current run finishes.',
    );
  }
  let output: ReadableStreamDefaultController<UIChunk> | undefined;
  try {
    const { context, redis } = await chatStreams();
    const stream = await context.createNewResumableStream(streamId, () =>
      sseStream(
        new ReadableStream<UIChunk>({
          start(controller) {
            output = controller;
          },
          cancel() {
            output = undefined;
          },
        }),
      ),
    );
    if (!stream) {
      throw new Error('Chat stream unavailable');
    }
    return {
      run: registered.run,
      redis,
      stream,
      write(chunk: UIChunk) {
        output?.enqueue(chunk);
      },
      close() {
        registered.unregister();
        output?.close();
        output = undefined;
      },
    };
  } catch (error) {
    registered.unregister();
    console.error('Could not open chat stream', error);
    return null;
  }
}

type Producer = NonNullable<Awaited<ReturnType<typeof openLocalRun>>>;
type Execution = Omit<Parameters<typeof execute>[0], 'run' | 'write'>;

async function produce(
  { run, write, close }: Producer,
  params: Execution,
  lease: Date,
) {
  run.startHeartbeat(params.runId, lease);
  const { thread, trigger, startedAt, runId } = params;
  const title =
    trigger.kind === 'user' && !trigger.continuation && !params.checkpoint
      ? nameFromFirstMessage(thread, getMessageText(trigger.message)).catch(
          () => undefined,
        )
      : undefined;
  let end;
  try {
    end = await execute({ ...params, run, write });
  } catch (error) {
    console.error('Chat generation failed', error);
    write({
      type: 'error',
      errorText: 'The run was interrupted. You can retry it.',
    });
    await settleFailedRun(runId, 'The run was interrupted. You can retry it.');
    end = {
      status: 'failed' as const,
      text: errorMessage(error, 'The run was interrupted.'),
      startedAt,
    };
  } finally {
    close();
  }
  let handedOff = false;
  try {
    if ('paused' in end) {
      const waiting = await prisma.chatRun.updateMany({
        where: { id: runId, ...liveRun(), stopRequestedAt: null },
        data: { leaseExpiresAt: queueLease() },
      });
      if (!waiting.count) {
        throw new Error('The run was stopped before handoff.');
      }
      await enqueue({ runId, checkpoint: end.paused });
      handedOff = true;
    } else {
      await afterThreadRun(thread, { ...end, target: params.target });
    }
  } finally {
    if (!handedOff) {
      await backupWorkspace(thread.projectId);
    }
  }
  await title;
}

/** Only a ticket issued after the database transaction can start a worker. */
export async function consumeAgentJob(ticket: string) {
  // Allow 20s for in-flight calls to settle and 30s for persistence and the 25s workspace backup.
  const now = Date.now();
  const job = await claim(ticket);
  if (!job) {
    return;
  }
  const claimedAt = Date.now();
  const { runId, checkpoint } = job;
  let record;
  let started = false;
  try {
    record = await prisma.chatRun.findFirst({
      where: { id: runId, ...liveRun() },
      select: {
        requestId: true,
        targetMessage: { select: { id: true, createdAt: true } },
        createdAt: true,
        submission: true,
        stopRequestedAt: true,
        thread: {
          select: { ...threadSelect, project: { select: { userId: true } } },
        },
      },
    });
    if (!record) {
      return;
    }
    const worker = {
      invokedAt: now,
      ticketMs: claimedAt - now,
      runLookupMs: Date.now() - claimedAt,
      pauseAt: now + 250_000,
      deadline: now + 270_000,
    };
    const { thread, requestId, createdAt: startedAt } = record;
    if (record.stopRequestedAt) {
      await settleFailedRun(runId, 'You stopped this run.');
      await afterThreadRun(thread, { status: 'stopped', text: '', startedAt });
      return;
    }
    const message = (
      record.submission as { message: ProjectChatMessage } | null
    )?.message;
    const trigger: Trigger = message
      ? {
          kind: 'user',
          message,
          continuation: message.role === 'assistant' ? startedAt : null,
        }
      : { kind: 'background' };
    const logger = new TraceLogger(
      path.join(process.cwd(), 'logs', thread.projectId),
    );
    const lease = nextChatRunLease();
    // Both operations must settle so a lost lease cannot leave a late stream registered.
    const [stream, claimed] = await Promise.allSettled([
      openLocalRun(thread.id, ticket),
      prisma.chatRun.updateMany({
        where: { id: runId, ...liveRun(), stopRequestedAt: null },
        data: { leaseExpiresAt: lease },
      }),
    ]);
    if (stream.status === 'rejected') {
      throw stream.reason;
    }
    const local = stream.value;
    if (!local) {
      throw new Error('Chat stream unavailable');
    }
    const drained = local.stream
      .pipeTo(new WritableStream())
      .catch(console.error);
    try {
      if (claimed.status === 'rejected') {
        throw claimed.reason;
      }
      if (!claimed.value.count || Date.now() >= lease.getTime()) {
        throw new Error('Run stopped before starting.');
      }
      if (thread.kind === 'MAIN' && !checkpoint) {
        await prisma.project.updateMany({
          where: {
            id: thread.projectId,
            status: 'QUEUED',
            threads: {
              some: {
                id: thread.id,
                runs: {
                  some: { id: runId, ...liveRun(), stopRequestedAt: null },
                },
              },
            },
          },
          data: { status: 'RUNNING' },
        });
      }
      await local.redis.set('origin:agent:stream:' + runId, ticket, {
        EX: 3600,
      });
    } catch (error) {
      local.close();
      throw error;
    }
    started = true;
    await produce(
      local,
      {
        userId: thread.project.userId,
        runId,
        thread,
        requestId,
        startedAt,
        target: record.targetMessage,
        trigger,
        logger,
        checkpoint,
        worker,
      },
      lease,
    );
    await drained;
  } catch (error) {
    console.error('Agent worker failed', error);
    await settleFailedRun(runId, 'The agent was interrupted. You can retry.');
    record ??= await prisma.chatRun.findUnique({
      where: { id: runId },
      select: {
        createdAt: true,
        thread: { select: threadSelect },
        targetMessage: { select: { id: true, createdAt: true } },
      },
    });
    if (record) {
      await afterThreadRun(record.thread, {
        status: 'failed',
        text: 'The agent was interrupted.',
        startedAt: record.createdAt,
        target: record.targetMessage,
      });
    }
  } finally {
    // The previous worker deferred its backup to this one. Once started, produce owns it.
    if (checkpoint && !started && record) {
      await backupWorkspace(record.thread.projectId);
    }
  }
}

/** The session is named by its first message, a side chat by its first question; later ones leave the name alone. */
async function nameFromFirstMessage(thread: ThreadRef, text: string) {
  if (thread.kind === 'SIDE' && thread.title === SIDE_CHAT_TITLE) {
    await prisma.thread.update({
      where: { id: thread.id },
      data: { title: text.trim().slice(0, 60) || SIDE_CHAT_TITLE },
    });
  } else if (thread.kind === 'MAIN') {
    const project = await prisma.project.findUnique({
      where: { id: thread.projectId },
      select: { title: true },
    });
    if (project?.title === UNTITLED_SESSION) {
      await titleSessionFromMessage(thread.projectId, text);
    }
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
    if (claimed.count !== assetIds.length) {
      throw new HttpError(400, 'One or more attachments are unavailable');
    }
  }
  const existing = await tx.chatMessage.findUnique({
    where: { id: message.id },
    select: {
      id: true,
      createdAt: true,
      threadId: true,
      role: true,
      parts: true,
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
    throw new HttpError(409, 'Message already exists');
  }
  const newer = await tx.chatMessage.findFirst({
    where: { threadId: thread.id, ...messageBoundaryFilter(existing) },
    select: { id: true },
  });
  if (newer) {
    throw new HttpError(409, 'This message already has a later turn');
  }
}

type RunScorecard = AgentOutcome['scorecard'] & {
  /** Elapsed from run creation. Workspace timings measure the shared boot and this run's wait. */
  startup?: {
    workerInvokedMs?: number;
    ticketMs?: number;
    runLookupMs?: number;
    contextMs?: number;
    workerStartedMs: number;
    workspaceMs?: number;
    checkoutMs?: number;
    workspace?: WorkspaceStartup;
    agentStartedMs?: number;
    firstOutputMs?: number;
  };
};

export type RunCheckpoint = {
  agent: AgentCheckpoint;
  responseId: string;
  chunks: UIChunk[];
  prepared: Prepared;
};

async function execute({
  userId,
  thread,
  trigger,
  run,
  runId,
  startedAt,
  target,
  requestId,
  logger,
  write: send,
  checkpoint,
  worker,
}: {
  userId: string;
  thread: ThreadRef;
  trigger: Trigger;
  run: ActiveRun;
  runId: string;
  startedAt: Date;
  target: MessageBoundary | null;
  requestId: string;
  logger: TraceLogger;
  write: (chunk: UIChunk) => void;
  checkpoint?: RunCheckpoint;
  worker?: {
    invokedAt: number;
    ticketMs: number;
    runLookupMs: number;
    pauseAt: number;
    deadline: number;
  };
}) {
  const deadline = worker?.deadline;
  const signal = deadline
    ? AbortSignal.any([
        run.controller.signal,
        AbortSignal.timeout(Math.max(0, deadline - Date.now())),
      ])
    : run.controller.signal;
  const continuation =
    trigger.kind === 'user' && trigger.continuation ? trigger.message : null;
  const scorecard: RunScorecard =
    checkpoint?.agent.scorecard ?? emptyScorecard();
  const elapsed = () => Date.now() - startedAt.getTime();
  if (!checkpoint) {
    scorecard.startup = {
      ...(worker && {
        workerInvokedMs: worker.invokedAt - startedAt.getTime(),
        ticketMs: worker.ticketMs,
        runLookupMs: worker.runLookupMs,
      }),
      workerStartedMs: elapsed(),
    };
    void logger.write('worker.started', {
      durationMs: scorecard.startup.workerStartedMs,
    });
  }
  const responseId =
    checkpoint?.responseId ?? continuation?.id ?? crypto.randomUUID();
  const builder = new UIMessageBuilder(
    continuation ? (continuation.parts as UIPart[]) : [],
  );
  // The reply's text is held back until it is saved, then sent whole (so a reload never shows a reply that was lost).
  const chunks: UIChunk[] = [];
  const write = (chunk: UIChunk) => {
    const startup = scorecard.startup;
    if (
      startup &&
      startup.firstOutputMs === undefined &&
      (chunk.type === 'tool-input-start' ||
        chunk.type === 'text-delta' ||
        chunk.type === 'reasoning-delta')
    ) {
      startup.firstOutputMs = elapsed();
    }
    if (deadline) {
      chunks.push(chunk);
    }
    builder.apply(chunk);
    if (!chunk.type.startsWith('text-')) {
      send(chunk);
    }
  };
  const activity: ActivityMarker = {
    type: 'data-activity',
    id: runId,
    data: { runId, startedAt: startedAt.getTime(), finishedAt: null, steps: 0 },
  };
  send({ type: 'data-run', data: { id: runId, requestId }, transient: true });
  send({ type: 'start', messageId: responseId });
  if (checkpoint) {
    for (const chunk of checkpoint.chunks) {
      write(chunk);
    }
  } else {
    write(activity as UIChunk);
  }

  if (queuedRuns) {
    run.inbox.refresh = () => receiveSteering(runId, run.inbox);
  }
  const env = sessionEnvironment(thread.projectId, deadline);
  let outcome: AgentOutcome | undefined;
  let aborted = false;
  let failure = 'The run ended before completion. You can retry it.';
  let saved: Awaited<ReturnType<typeof saveTurn>> | null = null;
  let stopKeepAlive: (() => void) | undefined;
  try {
    const [prepared, subagents] = await Promise.all([
      checkpoint?.prepared ??
        prepareContext(thread, trigger, env, signal, logger, target, scorecard),
      subagentHost(thread, runId),
    ]);
    signal.throwIfAborted();
    stopKeepAlive = keepRunAwake(thread.projectId, signal);
    if (scorecard.startup) {
      scorecard.startup.agentStartedMs ??= elapsed();
    }
    outcome = await runAgent({
      checkpoint: checkpoint?.agent,
      pauseAt: worker?.pauseAt,
      checkBudget: async () => {
        try {
          await checkpointUsage(
            userId,
            thread.projectId,
            runId,
            startedAt,
            scorecard,
          );
        } catch (error) {
          if (error instanceof HttpError) {
            failure = error.message;
          }
          throw error;
        }
      },
      scorecard,
      env: {
        ...env,
        subagents,
        openPullRequest: prepared.canPublish ? env.openPullRequest : undefined,
      },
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
    if (outcome.paused) {
      run.controller.signal.throwIfAborted();
      // Discard partial UI from a model request that will be regenerated after handoff.
      const lastStart = chunks.findLastIndex(
        chunk => chunk.type === 'start-step',
      );
      if (
        !outcome.paused.progress.pending &&
        lastStart > chunks.findLastIndex(chunk => chunk.type === 'finish-step')
      ) {
        chunks.length = lastStart;
      }
      return {
        paused: { agent: outcome.paused, prepared, responseId, chunks },
      };
    }
    signal.throwIfAborted();
    const finalText = outcome.text.trim();
    const complete =
      outcome.awaitingUserInput ||
      (!outcome.generationFailed &&
        outcome.finishReason === 'stop' &&
        finalText.length > 0);
    if (!complete) {
      await logger.write('generation.incomplete', {
        finishReason: outcome.finishReason,
        finalTextCharacters: finalText.length,
      });
      throw new Error('The agent did not finish.');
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
    await logger.write('response.persisted', {});
  } catch (error) {
    if (error instanceof HttpError) {
      failure = error.message;
    }
    aborted = run.controller.signal.aborted;
    if (!aborted && signal.aborted) {
      failure = 'This step exceeded the worker time limit. You can retry it.';
    }
    await logger.write('response.incomplete', { error });
    await prisma.chatRun
      .updateMany({
        where: { id: runId, status: 'RUNNING' },
        data: {
          failedActivity: failedRunActivity(
            builder.parts as ProjectChatMessage['parts'],
            runId,
          ) as unknown as Prisma.InputJsonValue,
        },
      })
      .catch(console.error);
    await settleFailedRun(
      runId,
      aborted ? 'You stopped this run.' : failure,
    ).catch(console.error);
  } finally {
    stopKeepAlive?.();
    // What the run cost, however it ended: failed and stopped runs spend tokens too.
    if (outcome || scorecard.steps) {
      await recordUsage(
        userId,
        thread.projectId,
        runId,
        startedAt,
        scorecard,
      ).catch(console.error);
    }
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
      send({ type: 'text-start', id: 'final-reply' });
      send({ type: 'text-delta', id: 'final-reply', delta: saved.reply });
      send({ type: 'text-end', id: 'final-reply' });
    }
    send({
      type: 'finish',
      finishReason: outcome?.awaitingUserInput ? 'tool-calls' : 'stop',
    });
  } else {
    send({
      type: aborted ? 'abort' : 'error',
      ...(aborted ? {} : { errorText: failure }),
    } as UIChunk);
  }
  return {
    status: saved
      ? outcome?.awaitingUserInput
        ? 'awaiting'
        : 'done'
      : aborted
        ? 'stopped'
        : 'failed',
    text: saved?.reply ?? outcome?.error ?? '',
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
  target: MessageBoundary | null,
  scorecard: RunScorecard,
) {
  const start = Date.now();
  const [
    { messages, storedModelParts, checkpointed, latestUser, contextMessageId },
    settings,
    machine,
  ] = await Promise.all([
    prepareHistory(thread, trigger, env, target),
    prisma.project.findUniqueOrThrow({
      where: { id: thread.projectId },
      select: {
        userId: true,
        repository: true,
        branch: true,
        compactAt: true,
        user: { select: { compactAt: true } },
      },
    }),
    ensureMachine(thread.projectId, signal).then(machine => {
      if (scorecard.startup) {
        scorecard.startup.workspaceMs = Date.now() - start;
        if (machine.startup) {
          scorecard.startup.workspace = machine.startup;
        }
      }
      return machine;
    }),
  ]);
  // Read repository instructions and the workspace tree only after checkout. Other context can load during it.
  const checkoutStarted = Date.now();
  const checkout =
    thread.kind === 'MAIN' && settings.repository
      ? checkoutRepository(
          machine,
          settings.repository,
          settings.branch,
          settings.userId,
          signal,
        ).then(() => {
          if (scorecard.startup) {
            scorecard.startup.checkoutMs = Date.now() - checkoutStarted;
          }
        })
      : Promise.resolve();
  const [instructions, context] = await Promise.all([
    checkout.then(() => instructionsFor(thread, env, signal)),
    contextMessageId
      ? buildSessionContext(thread.projectId, signal, checkout)
      : undefined,
  ]);
  const currentTurnContext =
    context === undefined ? undefined : turnContext(context);
  if (contextMessageId) {
    await prisma.chatMessage.update({
      where: { id: contextMessageId },
      data: { modelContext: currentTurnContext },
    });
  }
  if (scorecard.startup) {
    scorecard.startup.contextMs =
      Date.now() - checkoutStarted - (scorecard.startup.checkoutMs ?? 0);
  }
  const parts = (latestUser?.parts ?? []) as ProjectChatMessage['parts'];
  const compactAt = resolveCompactAt(
    settings.compactAt,
    settings.user.compactAt,
  );
  await logger.write('generation.prepared', {
    messageCount: messages.length,
    durationMs: Date.now() - start,
  });
  return {
    messages,
    storedModelParts,
    checkpointed,
    instructions,
    canPublish:
      thread.kind === 'MAIN' &&
      trigger.kind === 'user' &&
      !!settings.repository &&
      latestUser?.role === ChatMessageRole.USER &&
      requestsPullRequest(getMessageText({ parts })),
    turnContext: currentTurnContext,
    requiredAssetIds: messageAssetIds([{ parts }]),
    features: { budget: budgetFor(compactAt) },
  };
}

async function prepareHistory(
  thread: ThreadRef,
  trigger: Trigger,
  env: ReturnType<typeof sessionEnvironment>,
  target: MessageBoundary | null,
) {
  const continuation =
    trigger.kind === 'user' && trigger.continuation ? trigger.message : null;
  const checkpoint = await prisma.contextCheckpoint.findUnique({
    where: { threadId: thread.id },
    select: {
      checkpointMessages: true,
      throughMessage: { select: { id: true, createdAt: true } },
    },
  });
  // A continuation rewrites the checkpointed reply's ending, so its checkpoint no longer holds.
  const usable =
    checkpoint &&
    (!continuation || checkpoint.throughMessage.id !== continuation.id)
      ? checkpoint
      : null;
  const [{ rows, messages: history }, prior] = await Promise.all([
    getModelMessages(thread.id, {
      after: usable?.throughMessage,
      through: target,
    }),
    usable ? checkpointMessages(usable.checkpointMessages, env.assets) : [],
  ]);
  const messages: ModelMessage[] = [...prior, ...history];
  let storedModelParts: ModelMessage[] = [];
  if (continuation) {
    const last = rows.at(-1);
    if (last?.id !== continuation.id) {
      throw new Error('The questionnaire is no longer the latest message.');
    }
    storedModelParts = Array.isArray(last.modelParts)
      ? (last.modelParts as ModelMessage[])
      : [];
    const answers = answeredQuestions(storedModelParts, continuation.parts);
    if (answers) {
      messages.push(answers);
      storedModelParts = [...storedModelParts, answers];
    }
  }
  const latestUser = rows.findLast(
    row => row.role !== ChatMessageRole.ASSISTANT,
  );
  // A retry already includes its original turn context in history.
  const needsContext =
    trigger.kind === 'user' &&
    !trigger.continuation &&
    thread.kind === 'MAIN' &&
    !(latestUser?.id === trigger.message.id && latestUser.modelContext);
  return {
    messages,
    storedModelParts,
    checkpointed: Boolean(usable),
    latestUser,
    contextMessageId: needsContext ? trigger.message.id : null,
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
  const checkpoint = outcome.compacted
    ? {
        throughMessageId: responseId,
        checkpointMessages: JSON.parse(
          JSON.stringify(outcome.finalMessages),
        ) as Prisma.InputJsonValue,
      }
    : null;
  return prisma.$transaction(async tx => {
    signal.throwIfAborted();
    if (thread.kind === 'MAIN') {
      await lockWorkspace(tx, thread.projectId);
    }
    const committed = await tx.chatRun.updateMany({
      where: {
        id: runId,
        status: 'RUNNING',
        stopRequestedAt: null,
        leaseExpiresAt: { gt: new Date() },
      },
      data: { status: 'COMMITTED', leaseExpiresAt: null },
    });
    if (committed.count !== 1) {
      throw new Error('The run has already ended.');
    }
    const now = new Date();
    const kept = builder.parts.filter(
      part => !(part.type === 'reasoning' && !String(part.text ?? '').trim()),
    ) as ProjectChatMessage['parts'];
    const steps = stepCount(kept, runId);
    const parts = kept.map(part =>
      part.type === 'data-activity' && part.id === activity.id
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
    if (continuation) {
      await tx.chatMessage.update({ where: { id: continuation.id }, data });
    } else {
      await tx.chatMessage.create({
        data: {
          id: responseId,
          threadId: thread.id,
          role: ChatMessageRole.ASSISTANT,
          ...data,
        },
      });
    }
    if (checkpoint) {
      await tx.contextCheckpoint.upsert({
        where: { threadId: thread.id },
        create: { threadId: thread.id, ...checkpoint },
        update: checkpoint,
      });
    } else if (continuation && prepared.checkpointed === false) {
      await tx.contextCheckpoint.deleteMany({
        where: { threadId: thread.id, throughMessageId: continuation.id },
      });
    }
    // Reports this run's agent read are delivered; any it never read wake the thread once it ends.
    const reports = [...run.inbox.handedOver].flatMap(key => {
      if (!key.startsWith('subagent:')) {
        return [];
      }
      const [, id, reportId] = key.split(':');
      return reportId ? [{ id, reportId }] : [];
    });
    if (reports.length) {
      await tx.thread.updateMany({
        where: { parentId: thread.id, OR: reports, reportDeliveredAt: null },
        data: { reportDeliveredAt: now },
      });
    }
    // Messages from a parent that interrupted this turn are part of it now: their briefs would repeat them.
    const interrupts = [...run.inbox.handedOver].flatMap(id =>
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
        finishedAt: now,
        submission: Prisma.DbNull,
      },
    });
    if (thread.kind === 'MAIN') {
      const active = await tx.thread.count({
        where: {
          projectId: thread.projectId,
          kind: { in: [...SUBAGENT_KINDS] },
          status: { in: ACTIVE_STATUSES },
        },
      });
      const published = lastPublishedPull(parts, runId);
      let status: SessionStatus = 'COMPLETED';
      if (active) {
        status = 'RUNNING';
      } else if (outcome.awaitingUserInput) {
        status = 'AWAITING_INPUT';
      } else if (published) {
        status = `PR_${published.state}`;
      }
      await tx.project.update({
        where: { id: thread.projectId },
        data: { status, unreadRunId: runId },
      });
    }
    const reply = outcome.awaitingUserInput
      ? ''
      : getMessageText({
          parts: kept.slice(
            kept.findLastIndex(part => part.type === 'step-start') + 1,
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
  if (role === 'side') {
    return sideChatInstructions(thread.projectId, thread.branchLabel);
  }
  if (role === 'main') {
    return agentInstructions(env, signal);
  }
  return subagentInstructions(role, env, signal);
}
