import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { backfillGalleryLikeCounts } from '../prisma/backfill-gallery-like-count';
import { prisma } from '../src/prisma';

// 点赞数冗余字段回填脚本测试：修正虚高 / 偏低值，无赞归零，重复执行幂等

const TEST_EMAILS = ['backfill-a@test.dev', 'backfill-b@test.dev'];
const TEST_IMAGE_URL_PREFIX = '/test/backfill/';

let userAId: string;
let userBId: string;
let imageNoLikesId: string; // 冗余值虚高（7），实际 0 赞 → 应归零
let imageTwoLikesId: string; // 冗余值偏低（0），实际 2 赞
let imageOneLikeId: string; // 冗余值虚高（3），实际 1 赞

async function cleanup() {
  await prisma.galleryLike.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });
}

async function readLikeCounts() {
  const rows = await prisma.galleryImage.findMany({
    where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } },
    select: { id: true, likeCount: true },
  });
  return new Map(rows.map((row) => [row.id, row.likeCount]));
}

beforeAll(async () => {
  await cleanup();

  const userA = await prisma.user.create({
    data: { email: 'backfill-a@test.dev', nickname: '回填甲', passwordHash: 'test-only', uid: 900121 },
    select: { id: true },
  });
  userAId = userA.id;
  const userB = await prisma.user.create({
    data: { email: 'backfill-b@test.dev', nickname: '回填乙', passwordHash: 'test-only', uid: 900122 },
    select: { id: true },
  });
  userBId = userB.id;

  const createImage = async (likeCount: number) => {
    const image = await prisma.galleryImage.create({
      data: { imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`, title: '回填测试图', likeCount, published: true },
      select: { id: true },
    });
    return image.id;
  };
  imageNoLikesId = await createImage(7);
  imageTwoLikesId = await createImage(0);
  imageOneLikeId = await createImage(3);

  await prisma.galleryLike.createMany({
    data: [
      { imageId: imageTwoLikesId, userId: userAId },
      { imageId: imageTwoLikesId, userId: userBId },
      { imageId: imageOneLikeId, userId: userAId },
    ],
  });
});

afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe('画廊点赞数回填 backfillGalleryLikeCounts', () => {
  it('回填后各图 likeCount 与实际点赞记录数一致', async () => {
    const updated = await backfillGalleryLikeCounts(prisma);
    expect(updated).toBe(3);

    const counts = await readLikeCounts();
    expect(counts.get(imageNoLikesId)).toBe(0);
    expect(counts.get(imageTwoLikesId)).toBe(2);
    expect(counts.get(imageOneLikeId)).toBe(1);
  });

  it('重复执行幂等：返回 0 且数值不变', async () => {
    const updated = await backfillGalleryLikeCounts(prisma);
    expect(updated).toBe(0);

    const counts = await readLikeCounts();
    expect(counts.get(imageNoLikesId)).toBe(0);
    expect(counts.get(imageTwoLikesId)).toBe(2);
    expect(counts.get(imageOneLikeId)).toBe(1);
  });
});
