-- 轻社区关系与创作者激励：关注关系 / 作品收藏 / 榜单快照 / 行为勋章阈值（纯增量）

-- CreateTable
CREATE TABLE "Follow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "followerId" TEXT NOT NULL,
    "followeeId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Follow_followerId_fkey" FOREIGN KEY ("followerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Follow_followeeId_fkey" FOREIGN KEY ("followeeId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GalleryFavorite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "imageId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GalleryFavorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GalleryFavorite_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "GalleryImage" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GalleryRankingSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "period" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "imageId" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "likeCount" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GalleryRankingSnapshot_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "GalleryImage" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Badge 行为达标阈值（非行为类为 NULL）
ALTER TABLE "Badge" ADD COLUMN "conditionValue" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "Follow_followerId_followeeId_key" ON "Follow"("followerId", "followeeId");

-- CreateIndex
CREATE INDEX "Follow_followeeId_idx" ON "Follow"("followeeId");

-- CreateIndex
CREATE UNIQUE INDEX "GalleryFavorite_userId_imageId_key" ON "GalleryFavorite"("userId", "imageId");

-- CreateIndex
CREATE INDEX "GalleryFavorite_userId_createdAt_idx" ON "GalleryFavorite"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GalleryRankingSnapshot_period_periodKey_imageId_key" ON "GalleryRankingSnapshot"("period", "periodKey", "imageId");

-- CreateIndex
CREATE INDEX "GalleryRankingSnapshot_period_periodKey_rank_idx" ON "GalleryRankingSnapshot"("period", "periodKey", "rank");
