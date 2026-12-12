import type { FastifyBaseLogger } from 'fastify';
import type { GalleryRankingPeriod } from '@spaceport/shared';
import { prisma } from '../prisma';
import { createNotification } from './notify';

// ===== 画廊榜单快照生成 =====
// 周期边界按上海时区（与日报口径一致）：周榜从本 ISO 周周一 00:00 起，月榜从本月 1 日 00:00 起。
// 统计周期内 GalleryLike 记录数（仅已发布作品），top20 写入快照；
// 同 periodKey 重跑先删后写（事务内），幂等可重复执行。
// 首次进榜（写入前该期无此作品快照）且 rank<=10 且作者非空时发 RANKING_ENTERED 通知。

const SHANGHAI_OFFSET_MS = 8 * 3600_000;
const DAY_MS = 24 * 3600_000;
const TOP_N = 20;
const NOTIFY_TOP_N = 10;

/**
 * 计算周期 key 与起点（UTC Date）。
 * periodKey：ISO 周 '2026-W50'（周四定周）或月份 '2026-12'；零填充保证字典序即时间序。
 */
export function rankingPeriodRange(
  period: GalleryRankingPeriod,
  now = new Date(),
): { periodKey: string; start: Date } {
  // 平移到上海时区后用 UTC getter 读取当地年月日
  const local = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const date = local.getUTCDate();

  if (period === 'MONTHLY') {
    const periodKey = `${year}-${String(month + 1).padStart(2, '0')}`;
    const start = new Date(Date.UTC(year, month, 1) - SHANGHAI_OFFSET_MS);
    return { periodKey, start };
  }

  // WEEKLY：本 ISO 周周一（周一=0），ISO 周归属由该周周四决定
  const weekday = (local.getUTCDay() + 6) % 7;
  const mondayLocal = Date.UTC(year, month, date - weekday);
  const thursday = new Date(mondayLocal + 3 * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  // 1 月 4 日恒在 ISO 第 1 周，由此定位第 1 周周一
  const jan4 = Date.UTC(isoYear, 0, 4);
  const jan4Weekday = (new Date(jan4).getUTCDay() + 6) % 7;
  const week1Monday = jan4 - jan4Weekday * DAY_MS;
  const week = Math.round((mondayLocal - week1Monday) / (7 * DAY_MS)) + 1;
  const periodKey = `${isoYear}-W${String(week).padStart(2, '0')}`;
  const start = new Date(mondayLocal - SHANGHAI_OFFSET_MS);
  return { periodKey, start };
}

function truncateTitle(text: string, max = 30): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 生成单个周期的快照；失败向上抛出由调用方兜底 */
async function generatePeriodSnapshot(
  period: GalleryRankingPeriod,
  log: FastifyBaseLogger,
  now: Date,
): Promise<void> {
  const { periodKey, start } = rankingPeriodRange(period, now);

  // 写入前的既有快照：用于判断「首次进榜」（重跑不重复通知）
  const existing = await prisma.galleryRankingSnapshot.findMany({
    where: { period, periodKey },
    select: { imageId: true },
  });
  const existingIds = new Set(existing.map((row) => row.imageId));

  const grouped = await prisma.galleryLike.groupBy({
    by: ['imageId'],
    where: { createdAt: { gte: start }, image: { published: true } },
    _count: { _all: true },
  });

  const imageIds = grouped.map((row) => row.imageId);
  const images = imageIds.length
    ? await prisma.galleryImage.findMany({
        where: { id: { in: imageIds } },
        select: { id: true, title: true, uploaderId: true, createdAt: true },
      })
    : [];
  const imageById = new Map(images.map((image) => [image.id, image]));

  // 排序：周期赞数 desc → 作品创建时间 desc → imageId（稳定兜底）
  const ranked = grouped
    .map((row) => ({ imageId: row.imageId, likeCount: row._count._all, image: imageById.get(row.imageId) }))
    .filter((row): row is typeof row & { image: NonNullable<typeof row.image> } => Boolean(row.image))
    .sort(
      (a, b) =>
        b.likeCount - a.likeCount ||
        b.image.createdAt.getTime() - a.image.createdAt.getTime() ||
        a.imageId.localeCompare(b.imageId),
    )
    .slice(0, TOP_N);

  // 同 periodKey 重跑：先删后写，事务保证原子性
  await prisma.$transaction([
    prisma.galleryRankingSnapshot.deleteMany({ where: { period, periodKey } }),
    ...(ranked.length > 0
      ? [
          prisma.galleryRankingSnapshot.createMany({
            data: ranked.map((row, index) => ({
              period,
              periodKey,
              imageId: row.imageId,
              rank: index + 1,
              likeCount: row.likeCount,
            })),
          }),
        ]
      : []),
  ]);

  // 首次进榜通知：rank<=10 且作者非空；单条失败仅记日志不影响其他
  const periodLabel = period === 'WEEKLY' ? '周榜' : '月榜';
  for (const [index, row] of ranked.entries()) {
    const rank = index + 1;
    if (rank > NOTIFY_TOP_N || !row.image.uploaderId || existingIds.has(row.imageId)) {
      continue;
    }
    try {
      await createNotification({
        userId: row.image.uploaderId,
        type: 'RANKING_ENTERED',
        content: `你的作品《${truncateTitle(row.image.title ?? '未命名作品')}》登上${periodLabel}第 ${rank} 名`,
        linkUrl: `/gallery?focus=${row.imageId}`,
      });
    } catch (error) {
      log.error({ err: error, imageId: row.imageId, period, periodKey }, '上榜通知发送失败');
    }
  }

  log.info({ event: 'gallery-rankings', period, periodKey, count: ranked.length }, '画廊榜单快照已生成');
}

/**
 * 生成周榜 + 月榜快照（每日 cron 与一次性回填共用）。
 * 单周期失败只记日志，不影响另一周期。
 */
export async function generateRankingSnapshots(log: FastifyBaseLogger, now = new Date()): Promise<void> {
  for (const period of ['WEEKLY', 'MONTHLY'] as const) {
    try {
      await generatePeriodSnapshot(period, log, now);
    } catch (error) {
      log.error({ err: error, period }, '画廊榜单快照生成失败');
    }
  }
}