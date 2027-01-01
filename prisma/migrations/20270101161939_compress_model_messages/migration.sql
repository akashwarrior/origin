BEGIN;

LOCK TABLE "ChatMessage", "ContextCheckpoint" IN ACCESS EXCLUSIVE MODE;

-- PostgreSQL cannot encode Brotli. prepare.ts converts existing arrays to JSON strings.
DO $$
BEGIN
  IF EXISTS (SELECT FROM "ChatMessage" WHERE jsonb_typeof("modelParts") <> 'string')
    OR EXISTS (SELECT FROM "ContextCheckpoint" WHERE jsonb_typeof("checkpointMessages") <> 'string')
  THEN
    RAISE EXCEPTION 'Run prisma/migrations/20270101161939_compress_model_messages/prepare.ts before migrating existing history';
  END IF;
END $$;

ALTER TABLE "ChatMessage" ALTER COLUMN "modelParts" TYPE TEXT USING ("modelParts" #>> '{}');
ALTER TABLE "ContextCheckpoint" ALTER COLUMN "checkpointMessages" TYPE TEXT USING ("checkpointMessages" #>> '{}');

COMMIT;
