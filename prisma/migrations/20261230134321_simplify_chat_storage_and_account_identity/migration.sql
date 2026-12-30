BEGIN;

CREATE UNIQUE INDEX "account_providerId_accountId_key" ON "account"("providerId", "accountId");

ALTER TABLE "Thread" ADD COLUMN "branchLabel" TEXT;
UPDATE "Thread" SET "branchLabel" = "branchedFrom" ->> 'label' WHERE "branchedFrom" IS NOT NULL;
ALTER TABLE "Thread" DROP COLUMN "branchedFrom";

ALTER TABLE "ContextCheckpoint" DROP COLUMN "retainedAssetIds";

COMMIT;
