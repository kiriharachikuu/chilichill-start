import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client';
import {
  GALLERY_MEDIA_TYPES,
  GALLERY_SORTS,
  GROUP_TYPES,
  REGION_CODES,
  type GalleryMediaType,
  type GroupPlatform,
  type GroupType,
  type OpenGalleryItem,
  type OpenGroupItem,
  type OpenListResponse,
  type OpenSiteItem,
  type RegionCode,
} from '@spaceport/shared';
import { HttpError } from '../lib/errors';
import { enforceRateLimit } from '../lib/rate-limit';
import { optionalEnumQuery, pageQuery, pageSizeQuery } from '../lib/query';
import { galleryUploaderSelect, toPublicUploader } from '../lib/serialize';
import { prisma } from '../prisma';
import { verifyClient } from '../services/oauth';

// ===== 开放平台只读数据接口 =====
// 鉴权：X-Client-Id / X-Client-Secret 应用凭证头（verifyClient 校验应用启用与密钥）。
// 仅返回已发布内容；字段白名单手写序列化，不暴露 email/passwordHash/uploaderId 等内部字段。
// 三个端点共享按应用维度的限流额度。

function emptyToUndefined(value: unknown) {
  return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

const keywordQuery = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(50).optional());
const tagQuery = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(30).optional());

const groupsQuerySchema = z.object({
  regionCode: optionalEnumQuery(REGION_CODES),
  type: optionalEnumQuery(GROUP_TYPES),
  tag: tagQuery,
  q: keywordQuery,
  page: pageQuery,
  pageSize: pageSizeQuery(20, 50),
});

const sitesQuerySchema = z.object({
  tag: tagQuery,
  q: keywordQuery,
  page: pageQuery,
  pageSize: pageSizeQuery(20, 50),
});

const galleryQuerySchema = z.object({
  mediaType: optionalEnumQuery(GALLERY_MEDIA_TYPES),
  tag: tagQuery,
  sort: z.preprocess(emptyToUndefined, z.enum(GALLERY_SORTS).default('hot')),
  page: pageQuery,
  pageSize: pageSizeQuery(20, 50),
});

/** 校验应用凭证并按应用维度限流（三端点共享额度） */
async function authenticateApp(request: FastifyRequest): Promise<void> {
  const clientId = request.headers['x-client-id'];
  const clientSecret = request.headers['x-client-secret'];
  if (typeof clientId !== 'string' || typeof clientSecret !== 'string' || !clientId || !clientSecret) {
    throw new HttpError(401, 'UNAUTHORIZED', '缺少应用凭证');
  }
  const oauthApp = await verifyClient(clientId, clientSecret);

  enforceRateLimit({
    key: `open-data:app:${oauthApp.id}`,
    limit: 120,
    windowMs: 60_000,
    code: 'OPEN_DATA_RATE_LIMIT',
    message: '数据接口请求过于频繁，请稍后再试',
  });
}

// gallery tags 为 JSON 字符串数组，容错解析
function parseGalleryTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === 'string') : [];
  } catch {
    return [];
  }
}

export function openDataRoutes(app: FastifyInstance) {
  // 粉丝群列表：大区 / 类型 / 标签（slug）/ 关键词筛选，创建时间倒序
  app.get('/api/open/groups', async (request): Promise<OpenListResponse<OpenGroupItem>> => {
    const query = groupsQuerySchema.parse(request.query ?? {});
    await authenticateApp(request);

    const where: Prisma.GroupWhereInput = { published: true };
    if (query.regionCode) where.regionCode = query.regionCode;
    if (query.type) where.type = query.type;
    if (query.tag) where.tags = { some: { tag: { slug: query.tag } } };
    if (query.q) {
      where.OR = [
        { name: { contains: query.q } },
        { groupNumber: { contains: query.q } },
        { description: { contains: query.q } },
      ];
    }

    const skip = (query.page - 1) * query.pageSize;
    const [total, groups] = await Promise.all([
      prisma.group.count({ where }),
      prisma.group.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.pageSize,
        include: { tags: { include: { tag: true } } },
      }),
    ]);

    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: groups.map((group) => ({
        id: group.id,
        name: group.name,
        platform: group.platform as GroupPlatform,
        groupNumber: group.groupNumber,
        type: group.type as GroupType,
        city: group.city,
        province: group.province,
        regionCode: group.regionCode as RegionCode | null,
        regionName: group.regionName,
        description: group.description,
        joinUrl: group.joinUrl,
        qrcodeUrl: group.qrcodeUrl,
        avatarUrl: group.avatarUrl,
        tags: group.tags.map((link) => link.tag.name),
        createdAt: group.createdAt.toISOString(),
      })),
    };
  });

  // 站点列表：标签（slug）/ 关键词筛选，创建时间倒序
  app.get('/api/open/sites', async (request): Promise<OpenListResponse<OpenSiteItem>> => {
    const query = sitesQuerySchema.parse(request.query ?? {});
    await authenticateApp(request);

    const where: Prisma.SiteWhereInput = { published: true };
    if (query.tag) where.tags = { some: { tag: { slug: query.tag } } };
    if (query.q) {
      where.OR = [
        { title: { contains: query.q } },
        { description: { contains: query.q } },
        { url: { contains: query.q } },
      ];
    }

    const skip = (query.page - 1) * query.pageSize;
    const [total, sites] = await Promise.all([
      prisma.site.count({ where }),
      prisma.site.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.pageSize,
        include: { tags: { include: { tag: true } } },
      }),
    ]);

    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: sites.map((site) => ({
        id: site.id,
        title: site.title,
        url: site.url,
        description: site.description,
        coverUrl: site.coverUrl,
        tags: site.tags.map((link) => link.tag.name),
        createdAt: site.createdAt.toISOString(),
      })),
    };
  });

  // 画廊作品列表：类型 / 标签（名称）筛选，默认热门排序（点赞数降序）
  app.get('/api/open/gallery', async (request): Promise<OpenListResponse<OpenGalleryItem>> => {
    const query = galleryQuerySchema.parse(request.query ?? {});
    await authenticateApp(request);

    const where: Prisma.GalleryImageWhereInput = { published: true };
    if (query.mediaType) where.mediaType = query.mediaType;
    if (query.tag) {
      // tags 为 JSON 字符串数组，带引号匹配完整标签，避免「贺图」误命中「贺图册」
      where.tags = { contains: `"${query.tag}"` };
    }
    const orderBy: Prisma.GalleryImageOrderByWithRelationInput[] =
      query.sort === 'hot'
        ? [{ likeCount: 'desc' }, { createdAt: 'desc' }]
        : [{ createdAt: 'desc' }];

    const skip = (query.page - 1) * query.pageSize;
    const [total, images] = await Promise.all([
      prisma.galleryImage.count({ where }),
      prisma.galleryImage.findMany({
        where,
        orderBy,
        skip,
        take: query.pageSize,
        include: { uploader: { select: galleryUploaderSelect } },
      }),
    ]);

    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: images.map((image) => ({
        id: image.id,
        title: image.title,
        imageUrl: image.imageUrl,
        mediaType: image.mediaType as GalleryMediaType | null,
        imageWidth: image.imageWidth,
        imageHeight: image.imageHeight,
        description: image.description,
        tags: parseGalleryTags(image.tags),
        likeCount: image.likeCount,
        createdAt: image.createdAt.toISOString(),
        uploader: toPublicUploader(image.uploader),
      })),
    };
  });
}
