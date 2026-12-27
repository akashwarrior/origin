/*
  Warnings:

  - A unique constraint covering the columns `[sandboxId]` on the table `Project` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "MachineState" ADD VALUE 'STOPPING';
ALTER TYPE "MachineState" ADD VALUE 'ARCHIVING';
ALTER TYPE "MachineState" ADD VALUE 'ARCHIVED';
ALTER TYPE "MachineState" ADD VALUE 'MISSING';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "backupAt" TIMESTAMP(3),
ADD COLUMN     "backupFailed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "machineCheckedAt" TIMESTAMP(3),
ADD COLUMN     "restorePending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sandboxId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Project_sandboxId_key" ON "Project"("sandboxId");
