import 'server-only';

import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after } from 'next/server';

import { z } from 'zod';

import {
  emptyScorecard,
  runAgent,
  type AgentCheckpoint,
  type AgentOutcome,
} from '@/ai/agent';
import type { ReasoningEffort } from '@/ai/config';
import type { ModelMessage } from '@/ai/model/messages';
import {
  budgetFor,
  resolveCompactAt,
  type ContextBudget,
} from '@/ai/context/budget';
import { agentInstructions, turnContext } from '@/ai/context/instructions';
import { userMetadataSchema } from '@/ai/message/metadata';
import { subagentInstructions } from '@/ai/subagents';
import { validateUserInputResponse } from '@/ai/tools/request-user-input';
import { TraceLogger } from '@/ai/trace-logger';
import { sseStream, type UIChunk } from '@/ai/ui-stream';
import { Prisma } from '@/generated/prisma/client';
import {
  ChatMessageRole,
  type PublishIntent,
  type SessionStatus,
} from '@/generated/prisma/enums';
import { filePartSchema } from '@/lib/assets';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import { errorMessage } from '@/lib/utils';
import { checkoutRepository } from '@/lib/sessions/git.server';
import {
  sessionAssets,
  sessionEnvironment,
} from '@/lib/sessions/agent-environment.server';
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
  splitReply,
  type ActivityMarker,
} from './activity';
import { compressMessages } from './compression';
import { chatSubmission, getMessageText, requestsPullRequest } from './message';
import {
  messageAssetIds,
  normalizeSubmittedMessageAssets,
} from './message-assets.server';
import {
  assembleReply,
  prepareHistory,
  storeUserMessages,
  type MessageBoundary,
} from './messages.server';
import {
  claim,
  beginExecution,
  enqueue,
  queuedRuns,
  queueLease,
  receiveSteering,
} from './queue.server';
import {
  BRIEF_PREFIX,
  MAX_CHAT_BATCH,
  SIDE_CHAT_TITLE,
  type ProjectChatMessage,
} from './protocol';
import {
  canRetryRun,
  expireInterruptedRun,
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
  streamKey,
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

const textPartSchema = z.object({
  type: z.literal('text'),
  text: z.string().max(200_000),
});
const userMessagesSchema = z.array(
  z.object({
    id: z.string().min(1).max(100),
    role: z.literal('user'),
    parts: z
      .array(z.discriminatedUnion('type', [textPartSchema, filePartSchema]))
      .min(1)
      .max(40),
    metadata: userMetadataSchema.transform(value => value ?? undefined),
  }),
);
const submissionSchema = z.union([
  z.strictObject({ messages: userMessagesSchema.min(1).max(MAX_CHAT_BATCH) }),
  z.strictObject({
    messageId: z.string().min(1).max(100),
    answers: z
      .array(
        z.strictObject({
          toolCallId: z.string().min(1),
          output: z.unknown(),
        }),
      )
      .min(1)
      .max(2_000),
  }),
]);

type Submission = z.infer<typeof submissionSchema>;

export const chatRequestSchema = z.union([
  z.strictObject({ requestId: z.uuid(), submission: submissionSchema }),
  z.strictObject({ requestId: z.uuid(), retryRunId: z.uuid() }),
]);

type SubmittedTurn =
  | { kind: 'new'; messages: ProjectChatMessage[] }
  | {
      kind: 'retry';
      messages: ProjectChatMessage[];
      publishIntent: PublishIntent | null;
    }
  | { kind: 'answers'; messages: [ProjectChatMessage]; updatedAt: Date };

export async function startProjectChat(
  userId: string,
  thread: ThreadRef,
  parsedBody: z.infer<typeof chatRequestSchema>,
  signal: AbortSignal,
) {
  const id = thread.projectId;
  const { requestId } = parsedBody;
  await recoverInterruptedRuns(id);
  const conflicts = await prisma.chatRun.findMany({
    where: { threadId: thread.id, OR: [{ requestId }, liveRun()] },
    select: { id: true, requestId: true, status: true },
  });
  const existing = conflicts.find(run => run.requestId === requestId);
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
  if (conflicts.length) {
    return workspaceBusy();
  }

  const turn = await submittedTurn(thread, parsedBody);
  try {
    const stream = await startRun(userId, thread, requestId, turn);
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

async function submittedTurn(
  thread: ThreadRef,
  request: z.infer<typeof chatRequestSchema>,
): Promise<SubmittedTurn> {
  const retry = 'retryRunId' in request;
  let submission: Submission;
  let publishIntent: PublishIntent | null = null;
  if (retry) {
    const latest = await prisma.chatRun.findFirst({
      where: { threadId: thread.id },
      orderBy: latestRunOrder,
      select: {
        id: true,
        status: true,
        targetMessageId: true,
        publishIntent: true,
        submission: true,
      },
    });
    const saved =
      latest?.id === request.retryRunId && canRetryRun(latest)
        ? submissionSchema.safeParse(latest.submission)
        : null;
    if (!saved?.success) {
      throw new HttpError(409, 'This turn is no longer available to retry.');
    }
    if (latest?.status === 'FAILED') {
      publishIntent = latest.publishIntent;
    }
    submission = saved.data;
  } else {
    submission = request.submission;
  }
  if ('messages' in submission) {
    const { messages } = submission;
    if (new Set(messages.map(({ id }) => id)).size !== messages.length) {
      throw new HttpError(400, 'Invalid message');
    }
    const normalized = await normalizeSubmittedMessageAssets(
      thread.projectId,
      messages,
    );
    if (!normalized) {
      throw new HttpError(400, 'Invalid message');
    }
    return retry
      ? { kind: 'retry', messages: normalized, publishIntent }
      : { kind: 'new', messages: normalized };
  }
  const stored = await prisma.chatMessage.findFirst({
    where: {
      id: submission.messageId,
      threadId: thread.id,
      role: ChatMessageRole.ASSISTANT,
    },
    select: { id: true, parts: true, updatedAt: true },
  });
  if (!stored) {
    throw new HttpError(400, 'Invalid message');
  }
  return {
    kind: 'answers',
    messages: [answeredReply(stored, submission.answers)],
    updatedAt: stored.updatedAt,
  };
}

function answeredReply(
  stored: { id: string; parts: Prisma.JsonValue },
  answers: { toolCallId: string; output: unknown }[],
): ProjectChatMessage {
  const submitted = new Map(
    answers.map(({ toolCallId, output }) => [toolCallId, output]),
  );
  if (submitted.size !== answers.length) {
    throw new HttpError(400, 'Duplicate answers');
  }
  const parts = stored.parts as ProjectChatMessage['parts'];
  const answered = parts.map(part => {
    if (
      part.type !== 'tool-requestUserInput' ||
      part.state !== 'input-available'
    ) {
      return part;
    }
    try {
      const output = validateUserInputResponse(
        part.input,
        submitted.get(part.toolCallId),
      );
      submitted.delete(part.toolCallId);
      return { ...part, state: 'output-available' as const, output };
    } catch {
      throw new HttpError(400, 'Invalid answer');
    }
  });
  if (submitted.size) {
    throw new HttpError(400, 'Unknown question');
  }
  return { id: stored.id, role: 'assistant', parts: answered };
}

/** Starts a queued thread whose latest brief or reports are already stored. */
export async function startBackgroundRun(thread: ThreadRef): Promise<void> {
  const { userId } = await prisma.project.findUniqueOrThrow({
    where: { id: thread.projectId },
    select: { userId: true },
  });
  await startRun(userId, thread, crypto.randomUUID(), null);
}

async function startRun(
  userId: string,
  thread: ThreadRef,
  requestId: string,
  turn: SubmittedTurn | null,
) {
  await checkUsageLimit(userId);
  await checkFrequency(userId, 'runs');
  const messages = turn?.messages ?? null;
  const submitted = messages?.at(-1);
  const launched = await launchRun(
    {
      userId,
      threadId: thread.id,
      requestId,
      messages,
      retryIntent: turn?.kind === 'retry' ? turn.publishIntent : undefined,
    },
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
        if (!turn) {
          return null;
        }
        throw new HttpError(
          409,
          'The thread is busy. Try again when the current run finishes.',
        );
      }
      if (!turn) {
        const queued = await tx.thread.findFirst({
          where: { id: thread.id, status: 'QUEUED' },
          select: { id: true },
        });
        if (!queued) {
          return null;
        }
      }
      const latest =
        turn?.kind === 'new'
          ? null
          : await tx.chatMessage.findFirst({
              where: { threadId: thread.id },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: { id: true, updatedAt: true },
            });
      if (
        turn?.kind === 'answers' &&
        (latest?.id !== turn.messages[0].id ||
          latest.updatedAt.getTime() !== turn.updatedAt.getTime())
      ) {
        throw new HttpError(
          409,
          'These questions have changed. Refresh the conversation before answering.',
        );
      }
      if (turn?.kind === 'retry' && latest?.id !== submitted?.id) {
        throw new HttpError(409, 'This turn is no longer available to retry.');
      }
      const target = submitted?.id ?? latest?.id ?? null;
      if (turn?.kind === 'new') {
        await storeUserMessages(tx, thread, turn.messages);
      }
      await tx.thread.update({
        where: { id: thread.id },
        data: { status: 'RUNNING', finishedAt: null },
        select: { id: true },
      });
      if (thread.kind === 'MAIN' || turn) {
        await tx.project.update({
          where: { id: thread.projectId },
          select: { id: true },
          data: {
            ...(thread.kind === 'MAIN' && {
              status: queuedRuns ? 'QUEUED' : 'RUNNING',
              unreadRunId: null,
            }),
            ...(turn && { updatedAt: new Date() }),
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
      messages: [message],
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
    messages,
    retryIntent,
    newSession = false,
  }: {
    userId: string;
    threadId: string;
    requestId: string;
    messages: ProjectChatMessage[] | null;
    retryIntent?: PublishIntent | null;
    newSession?: boolean;
  },
  reserve: (
    tx: Prisma.TransactionClient,
  ) => Promise<{ thread: ThreadRef; target: string | null } | null>,
) {
  const runId = crypto.randomUUID();
  const local = queuedRuns ? null : await openRunStream(threadId, runId);
  if (!queuedRuns && !local) {
    return null;
  }
  let started = false;
  try {
    const leaseExpiresAt = queuedRuns ? queueLease() : nextChatRunLease();
    const reserved = await prisma.$transaction(async tx => {
      const reservation = await reserve(tx);
      if (!reservation) {
        return null;
      }
      const { thread, target } = reservation;
      const latest = messages?.at(-1);
      const prompt = latest?.role === 'user' ? getMessageText(latest) : '';
      let publishIntent = retryIntent ?? null;
      if (
        retryIntent === undefined &&
        thread.kind === 'MAIN' &&
        requestsPullRequest(prompt)
      ) {
        publishIntent = /\bdraft\b/i.test(prompt) ? 'DRAFT' : 'PR';
      }
      const runRecord = await tx.chatRun.create({
        data: {
          id: runId,
          threadId: thread.id,
          requestId,
          leaseExpiresAt,
          targetMessageId: target,
          publishIntent,
          submission: messages
            ? (chatSubmission(messages) as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
        select: {
          createdAt: true,
          publishIntent: true,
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
      const delivery = enqueue({
        runId,
        continuation: messages?.[0].role === 'assistant',
      }).catch(async error => {
        await settleFailedRun(
          runId,
          'Could not queue the agent. You can retry.',
        );
        await afterThreadRun(thread, {
          status: 'failed',
          startedAt: runRecord.createdAt,
          target: runRecord.targetMessage,
          text: 'Could not queue the agent.',
        });
        if (!newSession && messages) {
          throw error;
        }
        console.error('Could not queue the agent', error);
      });
      if (newSession) {
        // The prompt and run are committed. Keep delivery alive while the browser opens the session.
        after(delivery);
      } else {
        await delivery;
      }
      return { projectId, stream: runId };
    }
    started = true;
    const params = {
      thread,
      userId,
      runId,
      requestId,
      submittedMessages: messages,
      publishIntent: runRecord.publishIntent,
      startedAt: runRecord.createdAt,
      target: runRecord.targetMessage,
      settings: Promise.resolve(
        prisma.project.findUniqueOrThrow({
          where: { id: projectId },
          select: settingsSelect,
        }),
      ),
    };
    void produce(local, params, leaseExpiresAt).catch(console.error);
    if (newSession || !messages) {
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

async function openRunStream(threadId: string, streamId: string) {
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

type Producer = NonNullable<Awaited<ReturnType<typeof openRunStream>>>;

const settingsSelect = {
  userId: true,
  title: true,
  repository: true,
  branch: true,
  compactAt: true,
  user: { select: { compactAt: true, subagentDepth: true } },
} satisfies Prisma.ProjectSelect;

interface Execution {
  userId: string;
  thread: ThreadRef;
  submittedMessages: ProjectChatMessage[] | null;
  publishIntent: PublishIntent | null;
  runId: string;
  startedAt: Date;
  target: MessageBoundary | null;
  requestId: string;
  settings: Promise<
    Prisma.ProjectGetPayload<{ select: typeof settingsSelect }>
  >;
  checkpoint?: RunCheckpoint;
  worker?: {
    invokedAt: number;
    ticketMs: number;
    runLookupMs: number;
    pauseAt: number;
    deadline: number;
  };
}

async function produce(producer: Producer, params: Execution, lease: Date) {
  producer.run.startHeartbeat(params.runId, lease);
  const { thread, submittedMessages, startedAt, runId, settings } = params;
  const first = submittedMessages?.[0];
  const title =
    first?.role === 'user' && !params.checkpoint
      ? settings
          .then(({ title }) =>
            nameFromFirstMessage(thread, title, getMessageText(first)),
          )
          .catch(console.error)
      : undefined;
  let end;
  try {
    end = await execute(params, producer);
  } catch (error) {
    console.error('Chat generation failed', error);
    producer.write({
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
    producer.close();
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
      await enqueue({
        runId,
        continuation: first?.role === 'assistant',
        checkpoint: end.paused,
      });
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
        targetMessage: {
          select: { id: true, createdAt: true, parts: job.continuation },
        },
        createdAt: true,
        submission: !checkpoint || job.continuation,
        publishIntent: true,
        stopRequestedAt: true,
        thread: {
          select: { ...threadSelect, project: { select: settingsSelect } },
        },
      },
    });
    if (!record) {
      await expireInterruptedRun(runId);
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
    const submission = record.submission as Submission | null;
    let submittedMessages: ProjectChatMessage[] | null = null;
    if (submission && 'answers' in submission) {
      if (record.targetMessage?.id !== submission.messageId) {
        throw new Error('The questionnaire is no longer available.');
      }
      submittedMessages = [
        answeredReply(record.targetMessage, submission.answers),
      ];
    } else if (submission) {
      submittedMessages = submission.messages;
    }
    const lease = nextChatRunLease();
    // Both operations must settle so a lost lease cannot leave a late stream registered.
    const [stream, claimed] = await Promise.allSettled([
      openRunStream(thread.id, ticket),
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
      if (!(await beginExecution(ticket, job.owner, runId))) {
        local.close();
        return;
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
      await local.redis.set(streamKey(runId), ticket, {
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
        submittedMessages,
        publishIntent: record.publishIntent,
        settings: Promise.resolve(thread.project),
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
async function nameFromFirstMessage(
  thread: ThreadRef,
  title: string,
  text: string,
) {
  if (thread.kind === 'SIDE' && thread.title === SIDE_CHAT_TITLE) {
    await prisma.thread.update({
      where: { id: thread.id },
      data: { title: text.trim().slice(0, 60) || SIDE_CHAT_TITLE },
      select: { id: true },
    });
  } else if (thread.kind === 'MAIN' && title === UNTITLED_SESSION) {
    await titleSessionFromMessage(thread.projectId, text);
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

export interface RunCheckpoint {
  agent: AgentCheckpoint;
  responseId: string;
  chunks: UIChunk[];
  prepared: Prepared;
}

async function execute(params: Execution, { run, write: send }: Producer) {
  const {
    userId,
    thread,
    submittedMessages,
    runId,
    startedAt,
    requestId,
    settings,
    checkpoint,
    worker,
  } = params;
  const logger = new TraceLogger(
    path.join(process.cwd(), 'logs', thread.projectId),
  );
  const deadline = worker?.deadline;
  const signal = deadline
    ? AbortSignal.any([
        run.controller.signal,
        AbortSignal.timeout(Math.max(0, deadline - Date.now())),
      ])
    : run.controller.signal;
  const first = submittedMessages?.[0];
  const continuation = first?.role === 'assistant' ? first : null;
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
  const chunks = checkpoint?.chunks ?? [];
  let usageIndex = chunks.findIndex(
    chunk => chunk.type === 'data-context-usage',
  );
  // Reply text is sent only after the turn commits.
  const sendLive = (chunk: UIChunk) => {
    if (!chunk.type.startsWith('text-')) {
      send(chunk);
    }
  };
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
    sendLive(chunk);
    const last = chunks.at(-1);
    if (
      (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') &&
      last?.type === chunk.type &&
      last.id === chunk.id
    ) {
      chunks[chunks.length - 1] = { ...chunk, delta: last.delta + chunk.delta };
      return;
    }
    if (chunk.type === 'data-context-usage') {
      if (usageIndex !== -1) {
        chunks[usageIndex] = chunk;
        return;
      }
      usageIndex = chunks.length;
    }
    chunks.push(chunk);
  };
  // Bypass write() so startup labels never enter saved replies or worker checkpoints.
  const startup = (label: string | null) =>
    send({ type: 'data-startup', data: label, transient: true });
  const activity: ActivityMarker = {
    type: 'data-activity',
    id: runId,
    data: { runId, startedAt: startedAt.getTime(), finishedAt: null },
  };
  send({ type: 'data-run', data: { id: runId, requestId }, transient: true });
  send({ type: 'start', messageId: responseId });
  if (checkpoint) {
    for (const chunk of chunks) {
      sendLive(chunk);
    }
  } else {
    startup('Preparing workspace');
    write(activity);
  }

  if (queuedRuns) {
    run.inbox.refresh = () => receiveSteering(runId, run.inbox);
  }
  let reply: Promise<ProjectChatMessage['parts']> | undefined;
  const getParts = () => (reply ??= assembleReply(chunks, continuation));
  let outcome: AgentOutcome | undefined;
  let aborted = false;
  let failure = 'The run ended before completion. You can retry it.';
  let saved: Awaited<ReturnType<typeof saveTurn>> | null = null;
  let stopKeepAlive: (() => void) | undefined;
  try {
    const { env, machine, prepared, ...source } = await prepareContext(
      params,
      continuation,
      logger,
      signal,
      scorecard,
      startup,
    );
    const { user } = await settings;
    signal.throwIfAborted();
    stopKeepAlive = keepRunAwake(machine, signal);
    if (scorecard.startup) {
      scorecard.startup.agentStartedMs ??= elapsed();
    }
    if (!checkpoint) {
      startup(null);
    }
    outcome = await runAgent({
      ...source,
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
        subagents: subagentHost(thread, runId, user.subagentDepth),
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
      replyParts: await getParts(),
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
    const parts = await getParts().catch(error => {
      console.error('Failed to assemble chat activity', error);
      return [];
    });
    await prisma.chatRun
      .updateMany({
        where: { id: runId, status: 'RUNNING' },
        data: {
          activity: failedRunActivity(parts, runId) as Prisma.InputJsonValue,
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

  if (!saved) {
    send(aborted ? { type: 'abort' } : { type: 'error', errorText: failure });
    return {
      status: aborted ? 'stopped' : 'failed',
      text: outcome?.error ?? '',
      startedAt,
    } satisfies RunEnd;
  }
  send(saved.activity);
  if (saved.reply) {
    send({ type: 'text-start', id: 'final-reply' });
    send({ type: 'text-delta', id: 'final-reply', delta: saved.reply });
    send({ type: 'text-end', id: 'final-reply' });
  }
  send({
    type: 'finish',
    finishReason: outcome?.awaitingUserInput ? 'tool-calls' : 'stop',
  });
  return {
    status: outcome?.awaitingUserInput ? 'awaiting' : 'done',
    text: saved.reply,
    startedAt,
    finishedAt: saved.finishedAt,
  } satisfies RunEnd;
}

interface Prepared {
  storedModelParts: ModelMessage[];
  checkpointed: boolean;
  instructions: string;
  turnContext?: string;
  requiredAssetIds: string[];
  features: { budget: ContextBudget };
}

async function prepareContext(
  {
    thread,
    userId,
    submittedMessages,
    target,
    settings: project,
    runId,
    publishIntent,
    worker,
    checkpoint,
  }: Execution,
  continuation: ProjectChatMessage | null,
  logger: TraceLogger,
  signal: AbortSignal,
  scorecard: RunScorecard,
  startup: (label: string) => void,
) {
  const start = Date.now();
  const assets = sessionAssets(thread.projectId);
  const [machine, settings, turn] = await Promise.all([
    ensureMachine(thread.projectId, signal, action => {
      startup(action === 'create' ? 'Setting up machine' : 'Waking machine');
    }).then(machine => {
      if (!checkpoint && scorecard.startup) {
        scorecard.startup.workspaceMs = Date.now() - start;
        scorecard.startup.workspace = machine.startup;
      }
      return machine;
    }),
    project,
    checkpoint ?? prepareHistory(thread.id, target, continuation, assets),
  ]);
  signal.throwIfAborted();
  const env = sessionEnvironment(
    thread.projectId,
    machine,
    assets,
    thread.kind === 'MAIN' && settings.repository && target && publishIntent
      ? { runId, messageId: target.id, intent: publishIntent }
      : undefined,
    worker?.deadline,
  );
  if ('agent' in turn) {
    return { machine, env, prepared: turn.prepared, checkpoint: turn.agent };
  }
  const { messages, storedModelParts, checkpointed, latestUser } = turn;
  // Retries already include the saved turn context.
  const freshPrompts = continuation ? null : submittedMessages;
  const contextMessageId =
    freshPrompts && thread.kind === 'MAIN' && !latestUser?.modelContext
      ? latestUser?.id
      : null;
  // Read repository instructions and the workspace tree only after checkout. Other context can load during it.
  const checkoutStarted = Date.now();
  const { repository, branch } = settings;
  const checkout =
    thread.kind === 'MAIN' && repository
      ? checkoutRepository(machine, repository, branch, userId, signal, () => {
          startup(`Cloning ${repository}`);
        }).then(() => {
          if (scorecard.startup) {
            scorecard.startup.checkoutMs = Date.now() - checkoutStarted;
          }
        })
      : Promise.resolve();
  const [instructions, context] = await Promise.all([
    checkout.then(() => {
      startup('Preparing context');
      return instructionsFor(thread, env, signal);
    }),
    contextMessageId
      ? buildSessionContext(thread.projectId, signal, checkout, machine)
      : undefined,
  ]);
  const currentTurnContext =
    context === undefined ? undefined : turnContext(context);
  if (contextMessageId) {
    await prisma.chatMessage.update({
      where: { id: contextMessageId },
      data: { modelContext: currentTurnContext },
      select: { id: true },
    });
  }
  if (scorecard.startup) {
    scorecard.startup.contextMs =
      Date.now() - checkoutStarted - (scorecard.startup.checkoutMs ?? 0);
  }
  const prompts = freshPrompts ?? [{ parts: latestUser?.parts ?? [] }];
  const compactAt = resolveCompactAt(
    settings.compactAt,
    settings.user.compactAt,
  );
  await logger.write('generation.prepared', {
    messageCount: messages.length,
    durationMs: Date.now() - start,
  });
  const prepared = {
    storedModelParts,
    checkpointed,
    instructions,
    turnContext: currentTurnContext,
    requiredAssetIds: messageAssetIds(prompts),
    features: { budget: budgetFor(compactAt) },
  };
  return { machine, env, prepared, messages };
}

/** Saves the run's reply (its parts for the chat, its model items for replay) and commits the run. */
async function saveTurn({
  thread,
  runId,
  responseId,
  continuation,
  prepared,
  outcome,
  replyParts,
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
  replyParts: ProjectChatMessage['parts'];
  activity: ActivityMarker;
  run: ActiveRun;
  signal: AbortSignal;
}) {
  const [modelParts, checkpointMessages] = await Promise.all([
    compressMessages([
      ...prepared.storedModelParts,
      ...outcome.responseMessages,
    ]),
    outcome.compacted ? compressMessages(outcome.finalMessages) : null,
  ]);
  const now = new Date();
  const finishedActivity = {
    ...activity,
    data: { ...activity.data, finishedAt: now.getTime() },
  };
  const parts = replyParts.map(part =>
    part.type === 'data-activity' && part.id === activity.id
      ? finishedActivity
      : part,
  );
  const { summary, activityByRun } = splitReply(parts);
  const data = {
    parts: summary as Prisma.InputJsonValue,
    modelParts,
  };
  const reply = outcome.awaitingUserInput
    ? ''
    : getMessageText({
        parts: parts.slice(
          parts.findLastIndex(part => part.type === 'step-start') + 1,
        ),
      }).trim();

  const reports: { id: string; reportId: string }[] = [];
  const interrupts: string[] = [];
  for (const key of run.inbox.handedOver) {
    if (key.startsWith(BRIEF_PREFIX)) {
      interrupts.push(key.slice(BRIEF_PREFIX.length));
    } else if (key.startsWith('subagent:')) {
      const [, id, reportId] = key.split(':');
      if (reportId) {
        reports.push({ id, reportId });
      }
    }
  }

  return prisma.$transaction(async tx => {
    signal.throwIfAborted();
    if (thread.kind === 'MAIN') {
      await lockWorkspace(tx, thread.projectId);
    }
    if (continuation) {
      await tx.chatMessage.update({
        where: { id: continuation.id },
        data,
        select: { id: true },
      });
    } else {
      await tx.chatMessage.create({
        select: { id: true },
        data: {
          id: responseId,
          threadId: thread.id,
          role: ChatMessageRole.ASSISTANT,
          ...data,
        },
      });
    }
    // The reply must exist for the foreign key. Losing the lease rolls back both writes.
    const committed = await tx.chatRun.updateMany({
      where: { id: runId, ...liveRun(), stopRequestedAt: null },
      data: {
        status: 'COMMITTED',
        leaseExpiresAt: null,
        responseMessageId: responseId,
        activity: (activityByRun.get(runId) ?? []) as Prisma.InputJsonValue,
        finishedAt: now,
        submission: Prisma.DbNull,
      },
    });
    if (committed.count !== 1) {
      throw new Error('The run has already ended.');
    }
    if (checkpointMessages) {
      const checkpoint = { throughMessageId: responseId, checkpointMessages };
      await tx.contextCheckpoint.upsert({
        select: { threadId: true },
        where: { threadId: thread.id },
        create: { threadId: thread.id, ...checkpoint },
        update: checkpoint,
      });
    } else if (continuation && !prepared.checkpointed) {
      await tx.contextCheckpoint.deleteMany({
        where: { threadId: thread.id, throughMessageId: continuation.id },
      });
    }
    // Acknowledge only the reports and briefs the model actually received.
    if (reports.length) {
      await tx.thread.updateMany({
        where: { parentId: thread.id, OR: reports, reportDeliveredAt: null },
        data: { reportDeliveredAt: now },
      });
    }
    if (interrupts.length) {
      await tx.chatMessage.deleteMany({
        where: {
          id: { in: interrupts },
          threadId: thread.id,
          role: ChatMessageRole.BRIEF,
        },
      });
    }
    if (thread.kind === 'MAIN') {
      const active = await tx.thread.count({
        where: {
          projectId: thread.projectId,
          kind: { in: [...SUBAGENT_KINDS] },
          status: { in: ACTIVE_STATUSES },
        },
      });
      const published = lastPublishedPull(summary, runId);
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
        select: { id: true },
      });
    }
    return { reply, finishedAt: now, activity: finishedActivity };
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
