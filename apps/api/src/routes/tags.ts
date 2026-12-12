import type { FastifyInstance } from 'fastify';
import type { TagOverviewResponse } from '@spaceport/shared';
import { TAG_SCOPES } from '@spaceport/shared';
import { z } from 'zod';
import { HttpError } from '../lib/errors';
import { optionalEnumQuery, optionalQueryString } from '../lib/query';
import {
  galleryUploaderSelect,
  serializeGalleryImage,
  serializeGroup,
  serializeSite,
  toTag,
} from '../lib/serialize';
import { prisma } from '../prisma';
import { suggestTags } from '../services/classification';

const tagsQuerySchema = z.object({
  scope: optionalEnumQuery(TAG_SCOPES),
});

const suggestionsQuerySchema = z.object({
  q: optionalQueryString,
});

export function tagsRoutes(app: FastifyInstance) {
  app.get('/api/tags', async (request) => {
    const query = tagsQuerySchema.parse(request.query ?? {});
    const where =
      query.scope === 'GROUP'
        ? { scope: { in: ['GROUP', 'BOTH'] } }
        : query.scope === 'SITE'
          ? { scope: { in: ['SITE', 'BOTH'] } }
          : {};

    const tags = await prisma.tag.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });

    return { items: tags.map(toTag) };
  });

  // 标签聚合页：一次返回该标签下的群 / 站点 / 画廊精选与命中总数
  app.get<{ Params: { slug: string } }>('/api/tags/:slug/overview', async (request) => {
    const tag = await prisma.tag.findUnique({ where: { slug: request.params.slug } });
    if (!tag) {
      throw new HttpError(404, 'NOT_FOUND', '标签不存在');
    }

    const taggedWhere = { published: true, tags: { some: { tagId: tag.id } } };
    // 画廊 tags 为 JSON 字符串数组（历史数据可能存名称或 slug），带引号匹配完整标签
    const galleryWhere = {
      published: true,
      OR: [{ tags: { contains: `"${tag.name}"` } }, { tags: { contains: `"${tag.slug}"` } }],
    };
    const tagInclude = { tags: { include: { tag: true } } } as const;

    const [groupTotal, groups, siteTotal, sites, galleryTotal, gallery] = await Promise.all([
      prisma.group.count({ where: taggedWhere }),
      prisma.group.findMany({
        where: taggedWhere,
        include: tagInclude,
        orderBy: { createdAt: 'desc' },
        take: 6,
      }),
      prisma.site.count({ where: taggedWhere }),
      prisma.site.findMany({
        where: taggedWhere,
        include: tagInclude,
        orderBy: { createdAt: 'desc' },
        take: 6,
      }),
      prisma.galleryImage.count({ where: galleryWhere }),
      prisma.galleryImage.findMany({
        where: galleryWhere,
        orderBy: { createdAt: 'desc' },
        take: 12,
        include: {
          uploader: { select: galleryUploaderSelect },
          _count: { select: { likes: true, comments: true } },
        },
      }),
    ]);

    const { id, name, slug, color, scope } = toTag(tag);
    const response: TagOverviewResponse = {
      tag: { id, name, slug, color, scope },
      groups: { total: groupTotal, items: groups.map(serializeGroup) },
      sites: { total: siteTotal, items: sites.map(serializeSite) },
      gallery: { total: galleryTotal, items: gallery.map((image) => serializeGalleryImage(image, null)) },
    };
    return response;
  });

  app.get('/api/groups/tag-suggestions', async (request) => {
    const query = suggestionsQuerySchema.parse(request.query ?? {});
    const q = query.q ?? '';

    if (q.length < 2) {
      return { items: [] };
    }

    const items = await suggestTags(q, 'GROUP');
    return { items };
  });
}
