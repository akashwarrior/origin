import 'server-only';

import { createUIMessageStream } from 'ai';
import type { AssetStore } from '@/ai/environment';
import type { ModelMessage } from '@/ai/model/messages';
import type { UIChunk } from '@/ai/ui-stream';
import { Prisma } from '@/generated/prisma/client';
import { AssetStatus, ChatMessageRole } from '@/generated/prisma/enums';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';

import { messageAssetIds } from './message-assets.server';
import {
  answeredQuestions,
  checkpointMessages,
  type HistoryRow,
  messageOrigin,
  rowModelMessages,
} from './model-messages';
import {
  MAX_CHAT_BATCH,
  type ChatPage,
  type ChatRun,
  type ProjectChatMessage,
  type ProjectChatSnapshot,
} from './protocol';
import { canRetryRun } from './runs.server';
import { isSubagent, threadName, type ThreadRef } from './threads.server';

export async function assembleReply(
  chunks: UIChunk[],
  continuation: ProjectChatMessage | null,
) {
  let parts: ProjectChatMessage['parts'] = [];
  const stream = createUIMessageStream<ProjectChatMessage>({
    originalMessages: continuation ? [continuation] : [],
    execute({ writer }) {
      for (const chunk of chunks) {
        writer.write(chunk);
      }
    },
    onEnd({ responseMessage }) {
      parts = responseMessage.parts;
    },
  });
  await stream.pipeTo(new WritableStream());
  return parts;
}

interface MessageRow {
  id: string;
  role: ChatMessageRole;
  parts: unknown;
  metadata: unknown;
  createdAt: number;
  updatedAt: number;
}

/** Briefs and reports read as user messages, with their role in metadata. */
function toChatMessage(row: MessageRow): ProjectChatMessage {
  const parts = row.parts as ProjectChatMessage['parts'];
  const kind = messageOrigin(row.role);
  const assistant = row.role === ChatMessageRole.ASSISTANT;
  const stored = row.metadata as ProjectChatMessage['metadata'];
  return {
    id: row.id,
    role: assistant ? 'assistant' : 'user',
    parts,
    metadata: {
      kind,
      ...(kind === 'report' && { subagent: stored?.subagent }),
      ...(row.role === ChatMessageRole.USER && { replyTo: stored?.replyTo }),
      updatedAt: row.updatedAt,
      createdAt: row.createdAt,
    },
  };
}

interface ChatCursor {
  before?: string;
  after?: string;
  updatedAt?: number;
}
interface PageRow {
  messages: MessageRow[];
  failedRuns: ChatPage['failedRuns'];
  hasMore: boolean;
  after: string | null;
  run:
    | (Omit<ChatRun, 'canRetry'> & {
        targetMessageId: string | null;
        submission: boolean;
      })
    | null;
}

async function readPage(
  scope: Prisma.Sql,
  { before, after, updatedAt }: ChatCursor,
) {
  const limit = before ? 20 : 5;
  // A sync can include the cursor, a full batch and its reply. Only fetch parts for the delta.
  const lookahead = after ? MAX_CHAT_BATCH + 2 : limit + 1;
  const older = before
    ? Prisma.sql`AND ("createdAt", id) < (
        SELECT "createdAt", id FROM "ChatMessage" WHERE "threadId" = (SELECT id FROM scope) AND id = ${before}
      )`
    : Prisma.empty;
  const latest = before
    ? Prisma.sql`NULL`
    : Prisma.sql`(
        SELECT row_to_json(r) FROM (
          SELECT id, "requestId", status, error, "targetMessageId", submission IS NOT NULL AS submission
          FROM "ChatRun" WHERE "threadId" = scope.id
          ORDER BY "createdAt" DESC, id DESC LIMIT 1
        ) r
      )`;
  const [row] = await prisma.$queryRaw<PageRow[]>`
    WITH scope AS (${scope}), recent AS (
      SELECT id, "createdAt", "updatedAt" FROM "ChatMessage"
      WHERE "threadId" = (SELECT id FROM scope) ${older}
      ORDER BY "createdAt" DESC, id DESC LIMIT ${lookahead}
    ), anchor AS (
      SELECT id, "createdAt" FROM recent
      WHERE id = ${after ?? null} AND "updatedAt" = ${updatedAt == null ? null : new Date(updatedAt)}
    ), page AS (
      SELECT * FROM recent
      WHERE NOT EXISTS (SELECT 1 FROM anchor)
         OR ("createdAt", id) > (SELECT "createdAt", id FROM anchor)
      ORDER BY "createdAt" DESC, id DESC
      LIMIT CASE WHEN EXISTS (SELECT 1 FROM anchor) THEN NULL ELSE ${limit}::int END
    )
    SELECT
      (SELECT count(*) > ${limit} FROM recent) AS "hasMore",
      (SELECT id FROM anchor) AS after,
      ${latest} AS run,
      ARRAY(
        SELECT row_to_json(m) FROM (
          SELECT c.id, c.role, c.parts, c.metadata,
                 extract(epoch FROM c."createdAt") * 1000 AS "createdAt",
                 extract(epoch FROM c."updatedAt") * 1000 AS "updatedAt"
          FROM page p JOIN "ChatMessage" c ON c.id = p.id
          ORDER BY p."createdAt", p.id
        ) m
      ) AS messages,
      ARRAY(
        SELECT row_to_json(f) FROM (
          SELECT id, "targetMessageId", status, error,
                 extract(epoch FROM "createdAt") * 1000 AS "startedAt",
                 extract(epoch FROM "finishedAt") * 1000 AS "finishedAt",
                 coalesce(jsonb_array_length(activity), 0) AS steps
          FROM "ChatRun" WHERE "threadId" = scope.id
            AND status IN ('FAILED', 'STOPPED') AND "finishedAt" IS NOT NULL
            AND "targetMessageId" IN (SELECT id FROM page UNION ALL SELECT id FROM anchor)
          ORDER BY "createdAt", id
        ) f
      ) AS "failedRuns"
    FROM scope
  `;
  if (!row) {
    throw new HttpError(404, 'Thread not found');
  }
  const messages = row.messages.map(toChatMessage);
  return {
    messages,
    before: row.hasMore && !row.after ? messages[0].id : null,
    failedRuns: row.failedRuns,
    after: row.after,
    run: row.run,
  };
}

export async function getChatHistory(
  userId: string,
  projectId: string,
  threadId: string | null,
  before: string,
): Promise<ChatPage> {
  const scope = Prisma.sql`
    SELECT t.id FROM "Thread" t JOIN "Project" p ON p.id = t."projectId"
    WHERE p.id = ${projectId} AND p."userId" = ${userId}
      AND ${threadId ? Prisma.sql`t.id = ${threadId}` : Prisma.sql`t.path = ''`}
  `;
  const page = await readPage(scope, { before });
  return {
    messages: page.messages,
    failedRuns: page.failedRuns,
    before: page.before,
  };
}

export async function getChatSnapshot(
  thread: Pick<ThreadRef, 'id' | 'kind' | 'path' | 'title' | 'branchLabel'>,
  cursor: Pick<ChatCursor, 'after' | 'updatedAt'> = {},
): Promise<ProjectChatSnapshot> {
  // A subagent can consume and remove a brief. Refresh its latest page instead of appending.
  const { run, after, ...page } = await readPage(
    Prisma.sql`SELECT ${thread.id}::text AS id`,
    isSubagent(thread) ? {} : cursor,
  );
  return {
    ...page,
    ...(after && { after }),
    run: run && {
      id: run.id,
      requestId: run.requestId,
      status: run.status,
      error: run.error,
      canRetry: canRetryRun(run),
    },
    thread: {
      id: thread.id,
      name: threadName(thread),
      title: thread.title,
      branchLabel: thread.branchLabel,
    },
  };
}

/** Where a stretch of conversation starts or ends: a message, by its place in order. */
export interface MessageBoundary {
  id: string;
  createdAt: Date;
}

/** Messages after `boundary`, in conversation order (time, then id). */
export function messageBoundaryFilter(boundary: MessageBoundary) {
  return {
    OR: [
      { createdAt: { gt: boundary.createdAt } },
      { createdAt: boundary.createdAt, id: { gt: boundary.id } },
    ],
  };
}

export async function storeUserMessages(
  tx: Prisma.TransactionClient,
  thread: ThreadRef,
  messages: ProjectChatMessage[],
) {
  const assetIds = messageAssetIds(messages);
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
  // Conversation order uses createdAt, then ID. A bulk insert otherwise ties on the timestamp.
  const start = Date.now();
  await tx.chatMessage.createMany({
    data: messages.map((message, index) => ({
      id: message.id,
      threadId: thread.id,
      role: ChatMessageRole.USER,
      createdAt: new Date(start + index),
      parts: message.parts as Prisma.InputJsonValue,
      metadata:
        message.metadata == null
          ? Prisma.DbNull
          : (message.metadata as Prisma.InputJsonValue),
    })),
  });
}

/** Replay the checkpoint and ordered messages through the turn's target. */
export async function prepareHistory(
  threadId: string,
  through: MessageBoundary | null,
  continuation: ProjectChatMessage | null,
  assets: AssetStore,
) {
  // A continuation rewrites the checkpointed reply's ending.
  const checkpoint = await prisma.contextCheckpoint.findUnique({
    where: {
      threadId,
      ...(continuation && { NOT: { throughMessageId: continuation.id } }),
    },
    select: {
      checkpointMessages: true,
      throughMessage: { select: { id: true, createdAt: true } },
    },
  });
  const after = checkpoint?.throughMessage;
  const [rows, prior] = await Promise.all([
    prisma.$queryRaw<(HistoryRow & { id: string })[]>`
      SELECT id, role, metadata, "modelContext", "modelParts",
             CASE WHEN role <> 'ASSISTANT' THEN parts END AS parts
      FROM "ChatMessage"
      WHERE "threadId" = ${threadId}
        ${after ? Prisma.sql`AND ("createdAt", id) > (${after.createdAt}, ${after.id})` : Prisma.empty}
        ${through ? Prisma.sql`AND ("createdAt", id) <= (${through.createdAt}, ${through.id})` : Prisma.empty}
      ORDER BY "createdAt", id
    `,
    checkpoint ? checkpointMessages(checkpoint.checkpointMessages, assets) : [],
  ]);
  const history = await Promise.all(rows.map(rowModelMessages));
  let storedModelParts: ModelMessage[] = [];
  if (continuation) {
    const last = rows.at(-1);
    if (last?.id !== continuation.id || last.role !== 'ASSISTANT') {
      throw new Error('The questionnaire is no longer the latest message.');
    }
    storedModelParts = history[history.length - 1];
    const answers = answeredQuestions(storedModelParts, continuation.parts);
    if (answers) {
      storedModelParts.push(answers);
    }
  }
  const messages: ModelMessage[] = prior;
  for (const turn of history) {
    messages.push(...turn);
  }
  const latestUser = rows.findLast(
    row => row.role !== ChatMessageRole.ASSISTANT,
  );
  return {
    messages,
    storedModelParts,
    checkpointed: Boolean(checkpoint),
    latestUser,
  };
}
