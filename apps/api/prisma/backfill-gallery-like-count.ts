import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createPrismaClient } from '../src/prisma';

// 画廊点赞数冗余字段回填 CLI：按 GalleryLike 实际记录重算每张图的 likeCount。
// 部署热门排序后运行一次即可覆盖存量数据；幂等（值一致时跳过），可安全重复执行。
// 用法：npm run gallery:backfill-likes
export async function backfillGalleryLikeCounts(client: PrismaClient): Promise<number> {
  const counts = await client.galleryLike.groupBy({
    by: ['imageId'],
    _count: { _all: true },
  });
  const countMap = new Map(counts.map((row) => [row.imageId, row._count._all]));

  const images = await client.galleryImage.findMany({ select: { id: true, likeCount: true } });
  let updated = 0;
  for (const image of images) {
    // 无点赞记录的图重置为 0，保证重复执行结果一致
    const likeCount = countMap.get(image.id) ?? 0;
    if (image.likeCount !== likeCount) {
      await client.galleryImage.update({ where: { id: image.id }, data: { likeCount } });
      updated += 1;
    }
  }
  return updated;
}

// 仅在直接运行时执行（测试通过 import 复用回填函数，不触发 CLI 逻辑）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const prisma = createPrismaClient();
  backfillGalleryLikeCounts(prisma)
    .then((updated) => {
      console.log(`[backfill] 画廊点赞数回填完成，更新 ${updated} 张图`);
    })
    .catch((error) => {
      console.error('[backfill] 画廊点赞数回填失败:', error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
