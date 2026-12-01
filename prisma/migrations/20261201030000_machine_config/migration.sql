-- A session's machine becomes its system, vCPUs and memory instead of a named size.
ALTER TABLE "Project" ADD COLUMN "machineSystem" TEXT NOT NULL DEFAULT 'ubuntu-24.04',
ADD COLUMN "cpus" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN "memoryGb" INTEGER NOT NULL DEFAULT 4;

UPDATE "Project" SET "cpus" = 4, "memoryGb" = 8 WHERE "machineType" = 'ubuntu-large';

ALTER TABLE "Project" DROP COLUMN "machineType";
