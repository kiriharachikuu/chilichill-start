import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Prisma } from '../generated/prisma/client';
import type {
  SearchActivityItem,
  SearchDomainResult,
  SearchGalleryItem,
  SearchGroupItem,
  SearchResponse,
  SearchSiteItem,
} from '@spaceport/shared';
import { z } from 'zod';
import { prisma } from '../prisma';

const searchQuerySchema = z.object({
  // 关键词必填：空白视为缺失，超长直接拒绝（防止超大 LIKE 扫描）
  q: z.string().trim().min(1).max(50),
  limit: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().min(1).max(10).default(5),
  ),
});

// 单域查询失败不影响其他域：降级为空结果并记录告警，保证聚合搜索整体可用
async function searchDomain<T>(
  domain: string,
  log: FastifyBaseLogger,
  run: () => Promise<SearchDomainResult<T>>,
): Promise<SearchDomainResult<T>> {
  try {
    return await run();
  } catch (error) {
    log.warn({ err: error, domain }, '聚合搜索单域查询失败，已降级为空结果');
    return { total: 0, items: [] };
  }
}

export function searchRoutes(app: FastifyInstance) {
  // 全站聚合搜索：一次返回群 / 站点 / 画廊 / 活动四域的轻量卡片与命中总数
  app.get('/api/search', async (request) => {
    const { q, limit } = searchQuerySchema.parse(request.query ?? {});

    const groupWhere: Prisma.GroupWhereInput = {
      published: true,
      OR: [
        { name: { contains: q } },
        { groupNumber: { contains: q } },
        { description: { contains: q } },
      ],
    };
    const siteWhere: Prisma.SiteWhereInput = {
      published: true,
      OR: [
        { title: { contains: q } },
        { description: { contains: q } },
        { url: { contains: q } },
      ],
    };
    const galleryWhere: Prisma.GalleryImageWhereInput = {
      published: true,
      OR: [{ title: { contains: q } }, { description: { contains: q } }],
    };
    const activityWhere: Prisma.ActivityWhereInput = {
      published: true,
      OR: [{ title: { contains: q } }, { description: { contains: q } }],
    };

    const [groups, sites, gallery, activities] = await Promise.all([
      searchDomain<SearchGroupItem>('groups', request.log, async () => {
        const [total, rows] = await Promise.all([
          prisma.group.count({ where: groupWhere }),
          prisma.group.findMany({
            where: groupWhere,
            orderBy: { createdAt: 'desc' },
            take: limit,
            select: { id: true, name: true, groupNumber: true, regionCode: true, avatarUrl: true, qrcodeUrl: true },
          }),
        ]);
        return {
          total,
          items: rows.map((row) => ({
            id: row.id,
            name: row.name,
            groupNumber: row.groupNumber,
            regionCode: row.regionCode as SearchGroupItem['regionCode'],
            // 群没有独立封面：头像优先，二维码兜底
            coverUrl: row.avatarUrl ?? row.qrcodeUrl ?? null,
          })),
        };
      }),
      searchDomain<SearchSiteItem>('sites', request.log, async () => {
        const [total, rows] = await Promise.all([
          prisma.site.count({ where: siteWhere }),
          prisma.site.findMany({
            where: siteWhere,
            orderBy: { createdAt: 'desc' },
            take: limit,
            select: { id: true, title: true, url: true, coverUrl: true },
          }),
        ]);
        return { total, items: rows };
      }),
      searchDomain<SearchGalleryItem>('gallery', request.log, async () => {
        const [total, rows] = await Promise.all([
          prisma.galleryImage.count({ where: galleryWhere }),
          prisma.galleryImage.findMany({
            where: galleryWhere,
            orderBy: { createdAt: 'desc' },
            take: limit,
            // likeCount 用冗余字段，避免搜索场景逐图聚合点赞表
            select: { id: true, title: true, imageUrl: true, likeCount: true },
          }),
        ]);
        return { total, items: rows };
      }),
      searchDomain<SearchActivityItem>('activities', request.log, async () => {
        const [total, rows] = await Promise.all([
          prisma.activity.count({ where: activityWhere }),
          prisma.activity.findMany({
            where: activityWhere,
            orderBy: { createdAt: 'desc' },
            take: limit,
            select: { id: true, title: true, coverUrl: true, description: true, linkUrl: true },
          }),
        ]);
        return { total, items: rows };
      }),
    ]);

    const response: SearchResponse = {
      query: q,
      domains: { groups, sites, gallery, activities },
    };
    return response;
  });
}
