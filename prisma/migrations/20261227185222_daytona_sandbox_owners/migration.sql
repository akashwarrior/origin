-- CreateTable
CREATE TABLE "DaytonaSandbox" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "DaytonaSandbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DaytonaSandbox_userId_idx" ON "DaytonaSandbox"("userId");

-- AddForeignKey
ALTER TABLE "DaytonaSandbox" ADD CONSTRAINT "DaytonaSandbox_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
