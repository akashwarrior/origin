-- CreateEnum
CREATE TYPE "PullState" AS ENUM ('OPEN', 'DRAFT', 'CLOSED', 'MERGED');

-- AlterTable
ALTER TABLE "ChatRun" ADD COLUMN     "needsInput" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "seen" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SessionPullRequest" ADD COLUMN     "checkCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "checks" JSONB,
ADD COLUMN     "ci" TEXT,
ADD COLUMN     "conflict" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "headSha" TEXT,
ADD COLUMN     "nextSyncAt" TIMESTAMP(3),
ADD COLUMN     "review" TEXT,
ADD COLUMN     "state" "PullState" NOT NULL DEFAULT 'OPEN',
ADD COLUMN     "syncedAt" TIMESTAMP(3),
ADD COLUMN     "unread" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "SessionPullRequest_repoFullName_number_idx" ON "SessionPullRequest"("repoFullName", "number");

-- CreateIndex
CREATE INDEX "SessionPullRequest_repoFullName_headSha_idx" ON "SessionPullRequest"("repoFullName", "headSha");

-- CreateIndex
CREATE INDEX "SessionPullRequest_nextSyncAt_idx" ON "SessionPullRequest"("nextSyncAt");

-- Existing conversations start read. Recover explicit unanswered questions from their saved replies.
UPDATE "ChatRun" SET "seen" = true WHERE status <> 'RUNNING';
UPDATE "ChatRun" r SET "needsInput" = true
FROM "ChatMessage" m WHERE m.id = r."responseMessageId"
  AND m.parts @> '[{"type":"tool-requestUserInput","state":"input-available"}]'::jsonb;

-- Schedule a first snapshot for PRs published before status tracking.
UPDATE "SessionPullRequest" SET "nextSyncAt" = CURRENT_TIMESTAMP;
