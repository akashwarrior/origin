-- CreateEnum
CREATE TYPE "PublishIntent" AS ENUM ('PR', 'DRAFT');

-- CreateEnum
CREATE TYPE "PublishProgress" AS ENUM ('PREPARED', 'PUSHING', 'PUSHED', 'SUBMITTING', 'PUBLISHED');

-- AlterTable
ALTER TABLE "ChatRun" ADD COLUMN     "publishIntent" "PublishIntent";

-- CreateTable
CREATE TABLE "PullPublication" (
    "messageId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "base" TEXT NOT NULL,
    "head" TEXT NOT NULL,
    "previousHead" TEXT,
    "number" INTEGER,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "draft" BOOLEAN NOT NULL,
    "progress" "PublishProgress" NOT NULL DEFAULT 'PREPARED',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PullPublication_pkey" PRIMARY KEY ("messageId")
);

-- CreateIndex
CREATE INDEX "PullPublication_projectId_branch_idx" ON "PullPublication"("projectId", "branch");

-- AddForeignKey
ALTER TABLE "PullPublication" ADD CONSTRAINT "PullPublication_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
