BEGIN;

ALTER TABLE "ChatRun" RENAME COLUMN "failedActivity" TO "activity";

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM "ChatRun"
    WHERE "responseMessageId" IS NOT NULL AND "activity" IS NULL
  ) THEN
    RAISE EXCEPTION 'Run prisma/migrations/20270101175345_store_run_activity/prepare.ts before migrating existing replies';
  END IF;
END $$;

COMMIT;
