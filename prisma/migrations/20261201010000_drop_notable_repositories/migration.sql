-- DropForeignKey
ALTER TABLE "Repository" DROP CONSTRAINT "Repository_userId_fkey";
-- DropTable
DROP TABLE "Repository";
-- DropEnum
DROP TYPE "GitProvider";
