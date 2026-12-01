-- Sessions can be pinned to the top of the list.
ALTER TABLE "Project" ADD COLUMN "pinnedAt" TIMESTAMP(3);
