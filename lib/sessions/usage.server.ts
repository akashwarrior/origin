import "server-only";

import type { Scorecard } from "@/ai/agent";
import { Prisma } from "@/generated/prisma/client";
import { HttpError } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import type { UsageSummary } from "./session-types";

/** Agent usage per user, from the ledger of runs (`UsageRecord`), which deleting a session leaves alone. */

function startOfMonth(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function budget(key: string, standard: number) {
  const value = Number(process.env[key] || standard);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Invalid ${key}. Set a positive USD amount.`);
  return value;
}

const monthlyLimitUsd = () => budget("MONTHLY_USAGE_LIMIT_USD", 25);

/** Checkpoint completed model calls before another one starts. A provider call already in flight can cross a limit. */
export async function checkRunBudget(
  userId: string,
  projectId: string,
  runId: string,
  startedAt: Date,
  card: Scorecard,
) {
  if (!card.steps) return;
  await recordUsage(userId, projectId, runId, startedAt, card);
  const cap = budget("RUN_USAGE_LIMIT_USD", 5);
  if (card.costUsd >= cap)
    throw new HttpError(429, `This run reached its $${cap.toFixed(2)} spending limit.`);
  const reached = await usageLimitReached(userId);
  if (reached) throw new HttpError(429, reached);
}

/** Saves what a run cost to the user's ledger, which outlives the session. */
export async function recordUsage(
  userId: string,
  projectId: string,
  runId: string,
  startedAt: Date,
  card: Scorecard,
) {
  const amounts = {
    inputTokens: card.inputTokens,
    cachedInputTokens: card.cachedInputTokens,
    outputTokens: card.outputTokens,
    reasoningTokens: card.reasoningTokens,
    costUsd: card.costUsd,
    scorecard: card as unknown as Prisma.InputJsonValue,
  };
  await prisma.usageRecord.upsert({
    where: { runId },
    update: amounts,
    create: { userId, projectId, runId, createdAt: startedAt, ...amounts },
  });
}

/** This month's usage, deleted sessions included. */
export async function monthlyUsage(userId: string): Promise<UsageSummary> {
  const since = startOfMonth();
  const where = { userId, createdAt: { gte: since } };
  const [totals, sessions] = await Promise.all([
    prisma.usageRecord.aggregate({
      where,
      _count: true,
      _sum: { inputTokens: true, cachedInputTokens: true, outputTokens: true, costUsd: true },
    }),
    prisma.usageRecord.findMany({ where, distinct: ["projectId"], select: { projectId: true } }),
  ]);
  return {
    since: since.toISOString(),
    runs: totals._count,
    sessions: sessions.filter(({ projectId }) => !projectId.startsWith("pr:")).length,
    inputTokens: Number(totals._sum.inputTokens ?? 0),
    cachedInputTokens: Number(totals._sum.cachedInputTokens ?? 0),
    outputTokens: Number(totals._sum.outputTokens ?? 0),
    costUsd: totals._sum.costUsd ?? 0,
    limitUsd: monthlyLimitUsd(),
  };
}

/** Why a new run can't start, if the user has reached their monthly cap. */
export async function usageLimitReached(userId: string) {
  const limit = monthlyLimitUsd();
  const totals = await prisma.usageRecord.aggregate({
    where: { userId, createdAt: { gte: startOfMonth() } },
    _sum: { costUsd: true },
  });
  const costUsd = totals._sum.costUsd ?? 0;
  return costUsd >= limit
    ? `This month's agent usage limit ($${limit.toFixed(2)}) is reached. It resets on the 1st.`
    : null;
}
