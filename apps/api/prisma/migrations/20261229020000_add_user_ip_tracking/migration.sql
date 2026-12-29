-- 注册/登录 IP 留痕：滥用溯源与安全审计（纯增量，不影响存量数据）

-- AlterTable
ALTER TABLE "User" ADD COLUMN "registerIp" TEXT;
ALTER TABLE "User" ADD COLUMN "lastLoginIp" TEXT;
ALTER TABLE "User" ADD COLUMN "lastLoginAt" DATETIME;
