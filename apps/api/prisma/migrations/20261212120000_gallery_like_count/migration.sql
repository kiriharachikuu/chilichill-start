-- AlterTable
ALTER TABLE "GalleryImage" ADD COLUMN "likeCount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "GalleryImage_published_likeCount_idx" ON "GalleryImage"("published", "likeCount");
