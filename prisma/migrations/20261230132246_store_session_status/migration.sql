BEGIN;

CREATE TYPE "SessionStatus" AS ENUM ('NEW', 'QUEUED', 'RUNNING', 'AWAITING_INPUT', 'COMPLETED', 'STOPPED', 'FAILED', 'PR_OPEN', 'PR_DRAFT', 'PR_MERGED', 'PR_CLOSED');
ALTER TABLE "Project"
  ADD COLUMN "status" "SessionStatus" NOT NULL DEFAULT 'NEW',
  ADD COLUMN "unreadRunId" TEXT;

-- Preserve the latest main run's result before removing the PR cache. A continued
-- assistant message can include publications from earlier runs.
WITH latest AS (
  SELECT t."projectId", t.status AS thread_status, r.*
  FROM "Thread" t
  LEFT JOIN LATERAL (
    SELECT * FROM "ChatRun" WHERE "threadId" = t.id
    ORDER BY "createdAt" DESC, id DESC LIMIT 1
  ) r ON true
  WHERE t.kind = 'MAIN'
)
UPDATE "Project" p SET status = (CASE
  WHEN r.status = 'RUNNING' AND r."stopRequestedAt" IS NOT NULL THEN 'STOPPED'
  WHEN r.status = 'RUNNING' OR EXISTS (
    SELECT 1 FROM "Thread" child WHERE child."projectId" = r."projectId"
    AND child.kind IN ('EXPLORE', 'WORKER') AND child.status IN ('QUEUED', 'RUNNING')
  ) THEN 'RUNNING'
  WHEN r.thread_status = 'QUEUED' THEN 'QUEUED'
  WHEN r.id IS NULL THEN 'NEW'
  WHEN r.status IN ('STOPPED', 'FAILED') THEN r.status::text
  WHEN r."needsInput" THEN 'AWAITING_INPUT'
  WHEN pr.state IS NOT NULL THEN 'PR_' || pr.state::text
  ELSE 'COMPLETED'
END)::"SessionStatus",
"unreadRunId" = CASE WHEN NOT r.seen AND r.status IN ('COMMITTED', 'FAILED') THEN r.id END
FROM latest r
LEFT JOIN LATERAL (
  SELECT s.state
  FROM "SessionPullRequest" s
  JOIN "ChatMessage" m ON m.id = r."responseMessageId"
  CROSS JOIN LATERAL jsonb_array_elements(m.parts) WITH ORDINALITY AS part(value, pos)
  WHERE s."projectId" = r."projectId"
    AND part.value->>'type' = 'tool-openPullRequest'
    AND part.value->>'state' = 'output-available'
    AND part.value #>> '{output,status}' IN ('opened','updated')
    AND lower(part.value #>> '{output,url}') = lower(s.url)
    AND part.pos > (
      SELECT marker.pos FROM jsonb_array_elements(m.parts) WITH ORDINALITY AS marker(value, pos)
      WHERE marker.value->>'type' = 'data-activity' AND marker.value #>> '{data,runId}' = r.id
      LIMIT 1
    )
  ORDER BY part.pos DESC LIMIT 1
) pr ON true
WHERE p.id = r."projectId";

ALTER TABLE "ChatRun" DROP COLUMN "needsInput", DROP COLUMN "seen";
DROP TABLE "SessionPullRequest";
DROP TYPE "PullState";

COMMIT;
