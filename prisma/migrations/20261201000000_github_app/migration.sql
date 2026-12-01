-- GitHub access moves from a pasted personal access token to the Origin GitHub App: sign-in gives a
-- user token (kept by better-auth on the GitHub account), and installations say which repositories.

-- DropForeignKey
ALTER TABLE "GitHubConnection" DROP CONSTRAINT "GitHubConnection_userId_fkey";

-- DropTable
DROP TABLE "GitHubConnection";

-- CreateTable
CREATE TABLE "GitHubInstallation" (
    "id" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "accountLogin" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "repositorySelection" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitHubInstallation_pkey" PRIMARY KEY ("userId","id")
);

-- AddForeignKey
ALTER TABLE "GitHubInstallation" ADD CONSTRAINT "GitHubInstallation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
