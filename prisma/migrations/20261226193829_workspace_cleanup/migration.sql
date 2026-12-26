-- CreateTable
CREATE TABLE "WorkspaceCleanup" (
    "projectId" TEXT NOT NULL,
    "objectKeys" TEXT[],
    "retryAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceCleanup_pkey" PRIMARY KEY ("projectId")
);

-- CreateIndex
CREATE INDEX "WorkspaceCleanup_retryAt_idx" ON "WorkspaceCleanup"("retryAt");
