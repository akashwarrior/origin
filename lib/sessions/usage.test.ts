import { afterEach, expect, it, vi } from "vitest";

import { emptyScorecard } from "@/ai/agent";
import { streamPrChat } from "@/lib/github/pr-chat.server";
import { startBackgroundRun } from "@/lib/project-chat/run.server";
import type { ThreadRef } from "@/lib/project-chat/threads.server";
import { checkRunBudget, recordUsage } from "./usage.server";

const ledger = vi.hoisted(() => ({
  aggregate: vi.fn(async () => ({ _sum: { costUsd: 5 } })),
  upsert: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/prisma", () => ({
  default: {
    project: { findUniqueOrThrow: async () => ({ userId: "user" }) },
    usageRecord: ledger,
  },
}));

afterEach(() => vi.unstubAllEnvs());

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
    where: { runId: "run" },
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

it("checkpoints running usage and stops additional steps when the run cap is reached", async () => {
  vi.stubEnv("RUN_USAGE_LIMIT_USD", "1");
  const card = { ...emptyScorecard(), steps: 2, costUsd: 1.01 };
  await expect(checkRunBudget("u", "p", "r", new Date(), card)).rejects.toMatchObject({ status: 429 });
  expect(ledger.upsert).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { runId: "r" },
      update: expect.objectContaining({ costUsd: 1.01 }),
    }),
  );
});
