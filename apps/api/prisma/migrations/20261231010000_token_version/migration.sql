-- 会话失效版本号：改密码时自增，使该用户所有已签发 JWT 立即失效（旧 token 无 ver 字段按 0 处理）
ALTER TABLE "User" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;
