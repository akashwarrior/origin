-- Every asset is an upload, and nothing set a cache key.
DROP INDEX "Asset_projectId_source_claimedAt_updatedAt_idx";
DROP INDEX "Asset_projectId_cacheKey_idx";
ALTER TABLE "Asset" DROP COLUMN "source", DROP COLUMN "cacheKey";
DROP TYPE "AssetSource";
CREATE INDEX "Asset_projectId_claimedAt_updatedAt_idx" ON "Asset"("projectId", "claimedAt", "updatedAt");
