CREATE TABLE "CreatorVerification" (
 "userId" TEXT NOT NULL PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "status" TEXT NOT NULL, "materials" TEXT NOT NULL DEFAULT '', "title" TEXT NOT NULL DEFAULT '',
 "reason" TEXT NOT NULL DEFAULT '', "version" TEXT NOT NULL, "updatedAt" DATETIME NOT NULL
);
CREATE INDEX "CreatorVerification_status_updatedAt_idx" ON "CreatorVerification"("status", "updatedAt");
