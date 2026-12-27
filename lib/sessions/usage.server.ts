import "server-only";

import type { Scorecard } from "@/ai/agent";
import { Prisma } from "@/generated/prisma/client";
import { HttpError } from "@/lib/http.server";
import prisma from "@/lib/prisma";
import { daytonaPrices } from "./daytona";
import { usesDaytona } from "./machine-runtime";
import type { UsageSummary } from "./session-types";

function startOfMonth(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function monthlyLimitUsd() {
  const value = Number(process.env.MONTHLY_USAGE_LIMIT_USD || 50);
  if (!Number.isFinite(value) || value <= 0)
    throw new Error("Invalid MONTHLY_USAGE_LIMIT_USD. Set a positive USD amount.");
  return value;
}

async function daytonaCost(userId: string, since: Date) {
  if (!usesDaytona) return 0;
  const sandboxes = await prisma.daytonaSandbox.findMany({
    where: { userId },
    select: { id: true, organizationId: true },
  });
  let cost = 0;
  for (const [org, owned] of Map.groupBy(sandboxes, (sandbox) => sandbox.organizationId)) {
    const prices = await daytonaPrices(org, since).catch(() => {
      throw new HttpError(503, "Could not verify Daytona usage. Try again shortly.");
    });
    for (const { id } of owned) cost += prices.get(id) ?? 0;
  }
  return cost;
}

/** Count completed steps toward the user's monthly limit before starting the next model call. */
export async function checkpointUsage(
  userId: string,
  projectId: string,
  runId: string,
  startedAt: Date,
  card: Scorecard,
) {
  if (!card.steps) return;
  await recordUsage(userId, projectId, runId, startedAt, card);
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
  const [totals, sessions, daytonaCostUsd] = await Promise.all([
    prisma.usageRecord.aggregate({
      where,
      _count: true,
      _sum: { inputTokens: true, cachedInputTokens: true, outputTokens: true, costUsd: true },
    }),
    prisma.usageRecord.findMany({ where, distinct: ["projectId"], select: { projectId: true } }),
    daytonaCost(userId, since),
  ]);
  const modelCostUsd = totals._sum.costUsd ?? 0;
  return {
    since: since.toISOString(),
    runs: totals._count,
    sessions: sessions.filter(({ projectId }) => !projectId.startsWith("pr:")).length,
    inputTokens: Number(totals._sum.inputTokens ?? 0),
    cachedInputTokens: Number(totals._sum.cachedInputTokens ?? 0),
    outputTokens: Number(totals._sum.outputTokens ?? 0),
    modelCostUsd,
    daytonaCostUsd,
    costUsd: modelCostUsd + daytonaCostUsd,
    limitUsd: monthlyLimitUsd(),
  };
}

/** Why a new run can't start, if the user has reached their monthly cap. */
export async function usageLimitReached(userId: string) {
  const limit = monthlyLimitUsd();
  const since = startOfMonth();
  const [totals, daytonaCostUsd] = await Promise.all([
    prisma.usageRecord.aggregate({
      where: { userId, createdAt: { gte: since } },
      _sum: { costUsd: true },
    }),
    daytonaCost(userId, since),
  ]);
  const costUsd = (totals._sum.costUsd ?? 0) + daytonaCostUsd;
  return costUsd >= limit
    ? `You've reached your monthly usage limit of $${limit.toFixed(2)}. It resets on the 1st (UTC).`
    : null;
}
