-- CreateTable
CREATE TABLE "Badge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "icon" TEXT NOT NULL DEFAULT '🏅',
    "conditionType" TEXT NOT NULL DEFAULT 'EXTERNAL',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "UserBadge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "badgeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "actorType" TEXT,
    "actorId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserBadge_badgeId_fkey" FOREIGN KEY ("badgeId") REFERENCES "Badge" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "UserBadge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BadgeGrantLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "badgeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "actorType" TEXT,
    "actorId" TEXT,
    "requestId" TEXT,
    "outcome" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BadgeGrantLog_badgeId_fkey" FOREIGN KEY ("badgeId") REFERENCES "Badge" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_OAuthApp" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "logoUrl" TEXT,
    "homepageUrl" TEXT,
    "clientId" TEXT NOT NULL,
    "clientSecretHash" TEXT NOT NULL,
    "redirectUris" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "badgeGrantEnabled" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "OAuthApp_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_OAuthApp" ("clientId", "clientSecretHash", "createdAt", "createdById", "description", "homepageUrl", "id", "logoUrl", "name", "redirectUris", "status", "updatedAt") SELECT "clientId", "clientSecretHash", "createdAt", "createdById", "description", "homepageUrl", "id", "logoUrl", "name", "redirectUris", "status", "updatedAt" FROM "OAuthApp";
DROP TABLE "OAuthApp";
ALTER TABLE "new_OAuthApp" RENAME TO "OAuthApp";
CREATE UNIQUE INDEX "OAuthApp_clientId_key" ON "OAuthApp"("clientId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Badge_key_key" ON "Badge"("key");

-- CreateIndex
CREATE INDEX "UserBadge_userId_createdAt_idx" ON "UserBadge"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UserBadge_badgeId_userId_key" ON "UserBadge"("badgeId", "userId");

-- CreateIndex
CREATE INDEX "BadgeGrantLog_badgeId_createdAt_idx" ON "BadgeGrantLog"("badgeId", "createdAt");

-- CreateIndex
CREATE INDEX "BadgeGrantLog_userId_createdAt_idx" ON "BadgeGrantLog"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BadgeGrantLog_actorId_requestId_key" ON "BadgeGrantLog"("actorId", "requestId");

-- Seed: 内置「欢迎加入」注册勋章，开箱即用
INSERT INTO "Badge" ("id", "key", "name", "description", "icon", "conditionType", "enabled", "sortOrder", "createdAt", "updatedAt")
VALUES ('badge-welcome', 'welcome', '欢迎加入', '成功注册空间站通行证后自动获得', '🎉', 'REGISTER', 1, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
