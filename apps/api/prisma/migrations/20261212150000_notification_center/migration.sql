-- P0 方向二：通知中心与互动反馈闭环
-- Notification 增加站内跳转链接（历史通知为 NULL）
ALTER TABLE "Notification" ADD COLUMN "linkUrl" TEXT;

-- GalleryComment 楼中楼（仅一层）：自关联 parentId，删顶层级联删回复
ALTER TABLE "GalleryComment" ADD COLUMN "parentId" TEXT REFERENCES "GalleryComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 回复按顶层评论 + 时间升序拉取
CREATE INDEX "GalleryComment_parentId_createdAt_idx" ON "GalleryComment"("parentId", "createdAt");
