import { afterEach, expect, it, vi } from "vitest";

import { emptyScorecard } from "@/ai/agent";
import { streamPrChat } from "@/lib/github/pr-chat.server";
import { startBackgroundRun } from "@/lib/project-chat/run.server";
import type { ThreadRef } from "@/lib/project-chat/threads.server";
import { checkpointUsage, monthlyUsage, recordUsage, usageLimitReached } from "./usage.server";

const ledger = vi.hoisted(() => ({
  aggregate: vi.fn(async () => ({ _sum: { costUsd: 5 } })),
  findMany: async () => [{ projectId: "one" }, { projectId: "pr:two" }],
  upsert: vi.fn(),
}));
const machines = vi.hoisted(() => ({
  hosted: false,
  findMany: vi.fn(),
  prices: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("./machine-runtime", async (original) => ({
  ...(await original<typeof import("./machine-runtime")>()),
  get usesDaytona() {
    return machines.hosted;
  },
}));
vi.mock("./daytona", () => ({ daytonaPrices: machines.prices }));
vi.mock("@/lib/prisma", () => ({
  default: {
    project: { findUniqueOrThrow: async () => ({ userId: "user" }) },
    usageRecord: ledger,
    daytonaSandbox: { findMany: machines.findMany },
  },
}));

afterEach(() => {
  vi.useRealTimers();
  machines.hosted = false;
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it("applies the same combined total to settings and spending checks, excluding other users' sandboxes", async () => {
  vi.stubEnv("MONTHLY_USAGE_LIMIT_USD", "50");
  machines.hosted = true;
  machines.findMany.mockResolvedValue([
    { organizationId: "org", id: "active" },
    { organizationId: "org", id: "deleted" },
  ]);
  machines.prices.mockResolvedValue(
    new Map([
      ["active", 20],
      ["deleted", 25],
      ["unrelated", 80],
    ]),
  );
  await expect(monthlyUsage("user")).resolves.toMatchObject({
    modelCostUsd: 5,
    daytonaCostUsd: 45,
    costUsd: 50,
    sessions: 1,
  });
  expect(machines.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "user" } }));
  await expect(usageLimitReached("user")).resolves.toContain("$50.00");
});

it("blocks spending when a sandbox bill cannot be verified, without blocking local Docker", async () => {
  vi.stubEnv("MONTHLY_USAGE_LIMIT_USD", "50");
  machines.hosted = true;
  machines.findMany.mockResolvedValue([{ organizationId: "org", id: "active" }]);
  machines.prices.mockRejectedValueOnce(new Error("Analytics unavailable"));
  await expect(usageLimitReached("user")).rejects.toMatchObject({ status: 503 });
  machines.hosted = false;
  await expect(usageLimitReached("user")).resolves.toBeNull();
  expect(machines.findMany).toHaveBeenCalledTimes(1);
});

it("blocks both background runs and PR chat before doing any model work at the cap", async () => {
  vi.stubEnv("MONTHLY_USAGE_LIMIT_USD", "5");
  const thread = { id: "thread", projectId: "project" } as ThreadRef;
  await expect(startBackgroundRun(thread)).rejects.toMatchObject({ status: 429 });
  await expect(
    streamPrChat("user", { owner: "acme", repo: "web", number: 1 }, [], new AbortController().signal),
  ).rejects.toMatchObject({ status: 429 });
  expect(ledger.aggregate).toHaveBeenCalledTimes(2);
});

it("writes usage idempotently without needing a surviving project", async () => {
  const start = new Date();
  await recordUsage("user", "deleted", "run", start, { ...emptyScorecard(), inputTokens: 100 });
  expect(ledger.upsert).toHaveBeenCalledWith({
    where: { runId_createdAt: { runId: "run", createdAt: start } },
    update: expect.objectContaining({ inputTokens: 100 }),
    create: expect.objectContaining({
      projectId: "deleted",
      runId: "run",
      userId: "user",
      createdAt: start,
      inputTokens: 100,
    }),
  });
});

it("allows a long run until the user's combined monthly usage reaches the limit", async () => {
  vi.stubEnv("MONTHLY_USAGE_LIMIT_USD", "10");
  const start = new Date();
  const card = { ...emptyScorecard(), steps: 2, costUsd: 6 };
  ledger.aggregate.mockResolvedValueOnce({ _sum: { costUsd: 9 } });
  await checkpointUsage("u", "p", "r", start, card);

  ledger.aggregate.mockResolvedValueOnce({ _sum: { costUsd: 10 } });
  await expect(
    checkpointUsage("u", "p", "r", start, { ...card, steps: 3, costUsd: 7 }),
  ).rejects.toMatchObject({
    status: 429,
  });
  expect(ledger.upsert).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { runId_createdAt: { runId: "r", createdAt: start } },
      update: expect.objectContaining({ costUsd: 7 }),
    }),
  );
});

it("charges only the new month's steps on repeated writes after a UTC rollover", async () => {
  const start = new Date("2026-12-31T23:59:59Z");
  const month = new Date("2027-01-01T00:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(month);
  const prior = {
    _sum: { inputTokens: 40n, outputTokens: 12n, cachedInputTokens: 5n, reasoningTokens: 4n, costUsd: 2 },
  };
  ledger.aggregate.mockResolvedValueOnce(prior).mockResolvedValueOnce(prior).mockResolvedValueOnce(prior);
  const card = {
    ...emptyScorecard(),
    inputTokens: 40,
    outputTokens: 12,
    cachedInputTokens: 5,
    reasoningTokens: 4,
    costUsd: 2,
  };
  await recordUsage("u", "p", "r", start, card);
  expect(ledger.upsert).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    await recordUsage("u", "p", "r", start, { ...card, inputTokens: 60, outputTokens: 30, costUsd: 3 });
  }
  expect(ledger.aggregate).toHaveBeenCalledWith(
    expect.objectContaining({ where: { runId: "r", createdAt: { lt: month } } }),
  );
  const delta = { inputTokens: 20, outputTokens: 18, cachedInputTokens: 0, reasoningTokens: 0, costUsd: 1 };
  expect(ledger.upsert).toHaveBeenCalledTimes(2);
  for (const [write] of ledger.upsert.mock.calls)
    expect(write).toMatchObject({
      where: { runId_createdAt: { runId: "r", createdAt: month } },
      create: { ...delta, createdAt: month },
      update: delta,
    });
});
