BEGIN;

ALTER TABLE "Thread" ADD COLUMN "reportId" TEXT;
UPDATE "Thread" SET "reportId" = gen_random_uuid()::text WHERE "report" IS NOT NULL;

CREATE UNIQUE INDEX "UsageRecord_runId_createdAt_key" ON "UsageRecord"("runId", "createdAt");
DROP INDEX "UsageRecord_runId_key";

COMMIT;
