-- Run usage moves from ChatRun.usage (deleted with its session) to a ledger that outlives sessions.

-- CreateTable
CREATE TABLE "UsageRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "inputTokens" BIGINT NOT NULL,
    "cachedInputTokens" BIGINT NOT NULL,
    "outputTokens" BIGINT NOT NULL,
    "reasoningTokens" BIGINT NOT NULL,
    "costUsd" DOUBLE PRECISION NOT NULL,
    "scorecard" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UsageRecord_runId_key" ON "UsageRecord"("runId");

-- CreateIndex
CREATE INDEX "UsageRecord_userId_createdAt_idx" ON "UsageRecord"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "UsageRecord" ADD CONSTRAINT "UsageRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep the usage of runs that still exist.
INSERT INTO "UsageRecord" ("id", "userId", "projectId", "runId", "inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens", "costUsd", "scorecard", "createdAt")
SELECT gen_random_uuid()::text, p."userId", t."projectId", r."id",
    COALESCE((r."usage"->>'inputTokens')::numeric, 0)::bigint,
    COALESCE((r."usage"->>'cachedInputTokens')::numeric, 0)::bigint,
    COALESCE((r."usage"->>'outputTokens')::numeric, 0)::bigint,
    COALESCE((r."usage"->>'reasoningTokens')::numeric, 0)::bigint,
    COALESCE((r."usage"->>'costUsd')::double precision, 0),
    r."usage", r."createdAt"
FROM "ChatRun" r
JOIN "Thread" t ON t."id" = r."threadId"
JOIN "Project" p ON p."id" = t."projectId"
WHERE r."usage" IS NOT NULL;

-- AlterTable
ALTER TABLE "ChatRun" DROP COLUMN "usage";
