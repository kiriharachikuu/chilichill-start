import type { FastifyInstance } from 'fastify';
import type { Prisma } from '../generated/prisma/client';
import {
  commentReportSchema,
  galleryCommentSchema,
  GALLERY_MEDIA_TYPES,
  GALLERY_SORTS,
  type GalleryCommentItem,
  type GalleryCommentListResponse,
  type GalleryFavoriteState,
  type GalleryLikeState,
  type GalleryListResponse,
  type GalleryRankingPeriod,
  type GalleryRankingResponse,
} from '@spaceport/shared';
import { z } from 'zod';
import { HttpError, isUniqueViolation } from '../lib/errors';
import { optionalEnumQuery, pageParams, pageQuery, pageSizeQuery } from '../lib/query';
import {
  galleryUploaderSelect,
  serializeGalleryComment,
  serializeGalleryImage,
  viewerFlagsInclude,
} from '../lib/serialize';
import { requireUser } from '../plugins/auth';
import { evaluateBehaviorBadgesInBackground } from '../services/badges';
import {
  notifyCommentInBackground,
  notifyLikeReceivedInBackground,
} from '../services/notify';
import { assertNotMuted } from '../services/penalty';
import { notifyCommentReportInBackground } from '../services/qq-bot/notify';
import { prisma } from '../prisma';

function emptyToUndefined(value: unknown) {
  return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

const galleryQuerySchema = z.object({
  q: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(50).optional()),
  tag: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(30).optional()),
  mediaType: optionalEnumQuery(GALLERY_MEDIA_TYPES),
  sort: z.preprocess(emptyToUndefined, z.enum(GALLERY_SORTS).default('latest')),
  page: pageQuery,
  pageSize: pageSizeQuery(35, 35),
});

const commentQuerySchema = z.object({
  page: pageQuery,
  pageSize: pageSizeQuery(10, 30),
});

// 榜单查询：period 仅接受 weekly / monthly（小写），默认 weekly，非法值 400
const rankingQuerySchema = z.object({
  period: z.preprocess(emptyToUndefined, z.enum(['weekly', 'monthly']).default('weekly')),
});

async function requirePublishedImage(id: string) {
  const image = await prisma.galleryImage.findFirst({
    where: { id, published: true },
    select: { id: true },
  });
  if (!image) {
    throw new HttpError(404, 'NOT_FOUND', '作品不存在或未发布');
  }
  return image;
}

export function publicGalleryRoutes(app: FastifyInstance) {
  // 瀑布流列表：支持关键词 / 标签 / 类型筛选与最新 / 热门排序；登录用户附带 liked 状态
  app.get('/api/gallery', { preHandler: [app.optionalAuthenticate] }, async (request) => {
    const query = galleryQuerySchema.parse(request.query ?? {});
    const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
      pageSize: 35,
      maxPageSize: 35,
    });
    const viewerId = request.user?.sub ?? null;

    const where: Prisma.GalleryImageWhereInput = { published: true };
    if (query.q) {
      where.OR = [{ title: { contains: query.q } }, { description: { contains: query.q } }];
    }
    if (query.tag) {
      // tags 为 JSON 字符串数组，带引号匹配完整标签，避免「贺图」误命中「贺图册」
      where.tags = { contains: `"${query.tag}"` };
    }
    if (query.mediaType) {
      where.mediaType = query.mediaType;
    }
    // hot：冗余点赞数降序，同分按创建时间倒序；latest：创建时间倒序
    const orderBy: Prisma.GalleryImageOrderByWithRelationInput[] =
      query.sort === 'hot'
        ? [{ likeCount: 'desc' }, { createdAt: 'desc' }]
        : [{ createdAt: 'desc' }];

    const [total, images] = await Promise.all([
      prisma.galleryImage.count({ where }),
      prisma.galleryImage.findMany({
        where,
        orderBy,
        skip,
        take,
        include: {
          uploader: { select: galleryUploaderSelect },
          _count: { select: { likes: true, comments: true } },
          ...viewerFlagsInclude(viewerId),
        },
      }),
    ]);

    const response: GalleryListResponse = {
      items: images.map((image) => serializeGalleryImage(image, viewerId)),
      total,
      page,
      pageSize,
      hasMore: skip + take < total,
    };
    return response;
  });

  // 关注动态流：我关注的人的已发布作品，按发布时间倒序；无关注返回空列表
  app.get('/api/gallery/feed', { preHandler: [app.authenticate] }, async (request) => {
    const userId = requireUser(request).sub;
    const query = galleryQuerySchema.pick({ page: true, pageSize: true }).parse(request.query ?? {});
    const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
      pageSize: 35,
      maxPageSize: 35,
    });

    const follows = await prisma.follow.findMany({
      where: { followerId: userId },
      select: { followeeId: true },
    });
    if (follows.length === 0) {
      const empty: GalleryListResponse = { items: [], total: 0, page, pageSize, hasMore: false };
      return empty;
    }

    const where: Prisma.GalleryImageWhereInput = {
      published: true,
      uploaderId: { in: follows.map((follow) => follow.followeeId) },
    };
    const [total, images] = await Promise.all([
      prisma.galleryImage.count({ where }),
      prisma.galleryImage.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          uploader: { select: galleryUploaderSelect },
          _count: { select: { likes: true, comments: true } },
          ...viewerFlagsInclude(userId),
        },
      }),
    ]);

    const response: GalleryListResponse = {
      items: images.map((image) => serializeGalleryImage(image, userId)),
      total,
      page,
      pageSize,
      hasMore: skip + take < total,
    };
    return response;
  });

  // 榜单（公开）：读最新一期快照按 rank 升序；likeCount 为周期内获赞快照。
  // 静态段路由，先于 /api/gallery/:id 注册避免参数路由抢占
  app.get('/api/gallery/rankings', { preHandler: [app.optionalAuthenticate] }, async (request) => {
    const query = rankingQuerySchema.parse(request.query ?? {});
    const period: GalleryRankingPeriod = query.period === 'monthly' ? 'MONTHLY' : 'WEEKLY';
    const viewerId = request.user?.sub ?? null;

    // periodKey 零填充（2026-W05 / 2026-01），字典序即时间序，取最新一期
    const latest = await prisma.galleryRankingSnapshot.findFirst({
      where: { period },
      orderBy: { periodKey: 'desc' },
      select: { periodKey: true },
    });
    if (!latest) {
      const empty: GalleryRankingResponse = { period, periodKey: null, generatedAt: null, items: [] };
      return empty;
    }

    const rows = await prisma.galleryRankingSnapshot.findMany({
      where: { period, periodKey: latest.periodKey },
      orderBy: { rank: 'asc' },
      include: {
        image: {
          include: {
            uploader: { select: galleryUploaderSelect },
            _count: { select: { likes: true, comments: true } },
            ...viewerFlagsInclude(viewerId),
          },
        },
      },
    });
    // 快照生成后被下架的作品不再展示
    const published = rows.filter((row) => row.image.published);

    const response: GalleryRankingResponse = {
      period,
      periodKey: latest.periodKey,
      generatedAt: rows[0]?.createdAt.toISOString() ?? null,
      items: published.map((row) => ({
        rank: row.rank,
        likeCount: row.likeCount,
        image: serializeGalleryImage(row.image, viewerId),
      })),
    };
    return response;
  });

  app.get<{ Params: { id: string } }>(
    '/api/gallery/:id',
    { preHandler: [app.optionalAuthenticate] },
    async (request) => {
      const viewerId = request.user?.sub ?? null;
      const image = await prisma.galleryImage.findFirst({
        where: { id: request.params.id, published: true },
        include: {
          uploader: { select: galleryUploaderSelect },
          _count: { select: { likes: true, comments: true } },
          ...viewerFlagsInclude(viewerId),
        },
      });

      if (!image) {
        throw new HttpError(404, 'NOT_FOUND', '作品不存在或未发布');
      }

      return { item: serializeGalleryImage(image, viewerId) };
    },
  );

  // 点赞 toggle：已赞则取消，未赞则新增；返回最新状态
  app.post<{ Params: { id: string } }>(
    '/api/gallery/:id/like',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const imageId = request.params.id;
      const image = await prisma.galleryImage.findFirst({
        where: { id: imageId, published: true },
        select: { id: true, title: true, uploaderId: true },
      });
      if (!image) {
        throw new HttpError(404, 'NOT_FOUND', '作品不存在或未发布');
      }

      const existing = await prisma.galleryLike.findUnique({
        where: { imageId_userId: { imageId, userId } },
        select: { id: true },
      });

      if (existing) {
        try {
          await prisma.galleryLike.delete({ where: { id: existing.id } });
        } catch (error) {
          // 并发取消点赞时记录可能已被删除（P2025），视为已取消即可
          if ((error as { code?: string }).code !== 'P2025') {
            throw error;
          }
        }
      } else {
        let created = false;
        try {
          await prisma.galleryLike.create({ data: { imageId, userId } });
          created = true;
        } catch (error) {
          // 并发双击可能触发唯一约束冲突，视为已点赞即可
          if (!isUniqueViolation(error)) {
            throw error;
          }
        }
        // 仅新增点赞通知作者（取消不发；自赞由服务内跳过）
        if (created) {
          notifyLikeReceivedInBackground(
            {
              imageId,
              imageTitle: image.title,
              uploaderId: image.uploaderId,
              actorId: userId,
            },
            request.log,
          );
          // 获赞行为勋章：仅他人新增点赞时评估（自赞/取消不触发）
          if (image.uploaderId && image.uploaderId !== userId) {
            evaluateBehaviorBadgesInBackground(image.uploaderId, 'LIKES_RECEIVED', request.log);
          }
        }
      }

      // 以写入后的实际状态为准，避免并发下基于请求开始时的快照返回过期 liked
      const [likeCount, current] = await Promise.all([
        prisma.galleryLike.count({ where: { imageId } }),
        prisma.galleryLike.findUnique({
          where: { imageId_userId: { imageId, userId } },
          select: { id: true },
        }),
      ]);
      // 同步冗余点赞数字段，供列表热门排序（sort=hot）直接使用
      await prisma.galleryImage.update({
        where: { id: imageId },
        data: { likeCount },
      });
      const state: GalleryLikeState = { imageId, liked: current !== null, likeCount };
      return state;
    },
  );

  // 收藏 toggle：已收藏则取消，未收藏则新增；不发通知
  app.post<{ Params: { id: string } }>(
    '/api/gallery/:id/favorite',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const imageId = request.params.id;
      await requirePublishedImage(imageId);

      const existing = await prisma.galleryFavorite.findUnique({
        where: { userId_imageId: { userId, imageId } },
        select: { id: true },
      });

      let favorited: boolean;
      if (existing) {
        try {
          await prisma.galleryFavorite.delete({ where: { id: existing.id } });
        } catch (error) {
          // 并发取消收藏时记录可能已被删除（P2025），视为已取消即可
          if ((error as { code?: string }).code !== 'P2025') {
            throw error;
          }
        }
        favorited = false;
      } else {
        favorited = true;
        try {
          await prisma.galleryFavorite.create({ data: { userId, imageId } });
        } catch (error) {
          // 并发双击可能触发唯一约束冲突，视为已收藏即可
          if (!isUniqueViolation(error)) {
            throw error;
          }
        }
      }

      const state: GalleryFavoriteState = { favorited };
      return state;
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/gallery/:id/comments',
    { preHandler: [app.optionalAuthenticate] },
    async (request) => {
      await requirePublishedImage(request.params.id);
      const query = commentQuerySchema.parse(request.query ?? {});
      const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
        pageSize: 10,
        maxPageSize: 30,
      });

      // 楼中楼：顶层评论分页（total 为顶层数），回复不占分页位
      const where = { imageId: request.params.id, parentId: null };
      const [total, comments] = await Promise.all([
        prisma.galleryComment.count({ where }),
        prisma.galleryComment.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
          include: { user: { select: galleryUploaderSelect } },
        }),
      ]);

      // 一次拉取本页顶层评论的全部回复（createdAt asc），每条顶层最多展示 50 条；
      // replyCount 用 groupBy 取真实总数，不受截断影响
      const topIds = comments.map((comment) => comment.id);
      const [replies, replyCounts] = await Promise.all([
        prisma.galleryComment.findMany({
          where: { parentId: { in: topIds } },
          orderBy: { createdAt: 'asc' },
          include: { user: { select: galleryUploaderSelect } },
        }),
        prisma.galleryComment.groupBy({
          by: ['parentId'],
          where: { parentId: { in: topIds } },
          _count: { _all: true },
        }),
      ]);
      const repliesByParent = new Map<string, GalleryCommentItem[]>();
      for (const reply of replies) {
        if (!reply.parentId) {
          continue;
        }
        const list = repliesByParent.get(reply.parentId) ?? [];
        if (list.length < 50) {
          list.push(serializeGalleryComment(reply));
        }
        repliesByParent.set(reply.parentId, list);
      }
      const countByParent = new Map(
        replyCounts.map((entry) => [entry.parentId, entry._count._all]),
      );

      const response: GalleryCommentListResponse = {
        items: comments.map((comment) =>
          serializeGalleryComment(comment, {
            replies: repliesByParent.get(comment.id) ?? [],
            replyCount: countByParent.get(comment.id) ?? 0,
          }),
        ),
        total,
        page,
        pageSize,
        hasMore: skip + take < total,
      };
      return response;
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/gallery/:id/comments',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const imageId = request.params.id;
      const image = await prisma.galleryImage.findFirst({
        where: { id: imageId, published: true },
        select: { id: true, title: true, uploaderId: true },
      });
      if (!image) {
        throw new HttpError(404, 'NOT_FOUND', '作品不存在或未发布');
      }
      const body = galleryCommentSchema.parse(request.body ?? {});
      // 禁言处罚生效期间禁止发言/评论（含回复）
      await assertNotMuted(userId);

      // 楼中楼仅一层：父评论必须存在、属于同一作品且自身为顶层评论
      let parentAuthorId: string | null = null;
      if (body.parentId) {
        const parent = await prisma.galleryComment.findUnique({
          where: { id: body.parentId },
          select: { id: true, imageId: true, parentId: true, userId: true },
        });
        if (!parent || parent.imageId !== imageId || parent.parentId !== null) {
          throw new HttpError(400, 'VALIDATION_ERROR', '回复的评论不存在或不可回复');
        }
        parentAuthorId = parent.userId;
      }

      const comment = await prisma.galleryComment.create({
        data: { imageId, userId, content: body.content, parentId: body.parentId ?? null },
        include: { user: { select: galleryUploaderSelect } },
      });

      // 站内通知（写入成功后 fire-and-forget；失败仅记日志不影响评论）
      notifyCommentInBackground(
        {
          imageId,
          imageTitle: image.title,
          uploaderId: image.uploaderId,
          actorId: userId,
          parentAuthorId,
          commentContent: body.content,
        },
        request.log,
      );

      // commentCount 为作品维度全部评论数（含回复）
      const commentCount = await prisma.galleryComment.count({ where: { imageId } });
      return { item: serializeGalleryComment(comment), commentCount };
    },
  );

  // 删除自己的评论：即时生效且不可恢复；管理员可删除任意评论
  app.delete<{ Params: { commentId: string } }>(
    '/api/gallery/comments/:commentId',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const comment = await prisma.galleryComment.findUnique({
        where: { id: request.params.commentId },
        select: { id: true, userId: true, imageId: true, parentId: true },
      });
      if (!comment) {
        throw new HttpError(404, 'NOT_FOUND', '评论不存在或已删除');
      }
      if (comment.userId !== userId && request.user?.role !== 'ADMIN') {
        throw new HttpError(403, 'FORBIDDEN', '只能删除自己发布的评论');
      }

      // 删除顶层评论时级联删除其全部回复；回复上的待处理举报一并标记已处理
      const replyIds =
        comment.parentId === null
          ? (
              await prisma.galleryComment.findMany({
                where: { parentId: comment.id },
                select: { id: true },
              })
            ).map((reply) => reply.id)
          : [];
      const removedIds = [comment.id, ...replyIds];

      // 评论删除的同时把关联举报标记为已处理（评论已删除，无需再人工跟进）
      // 必须先 updateMany 再 delete：外键为 SetNull，先删评论会把 commentId 置空导致匹配不到举报
      await prisma.$transaction([
        prisma.commentReport.updateMany({
          where: { commentId: { in: removedIds }, status: 'PENDING' },
          data: { status: 'RESOLVED', handledAt: new Date() },
        }),
        ...(replyIds.length > 0
          ? [prisma.galleryComment.deleteMany({ where: { parentId: comment.id } })]
          : []),
        prisma.galleryComment.delete({ where: { id: comment.id } }),
      ]);

      const commentCount = await prisma.galleryComment.count({ where: { imageId: comment.imageId } });
      return { commentCount };
    },
  );

  // 举报他人评论：必填原因，进入人工审核队列；同一用户对同一评论只能举报一次
  app.post<{ Params: { commentId: string } }>(
    '/api/gallery/comments/:commentId/report',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const body = commentReportSchema.parse(request.body ?? {});

      const comment = await prisma.galleryComment.findUnique({
        where: { id: request.params.commentId },
        include: { user: { select: { nickname: true } } },
      });
      if (!comment) {
        throw new HttpError(404, 'NOT_FOUND', '评论不存在或已删除');
      }
      if (comment.userId === userId) {
        throw new HttpError(400, 'BAD_REQUEST', '不能举报自己发布的评论');
      }

      try {
        const report = await prisma.commentReport.create({
          data: {
            commentId: comment.id,
            commentContent: comment.content,
            commentUserId: comment.userId,
            commentUserNickname: comment.user?.nickname ?? null,
            reporterId: userId,
            reason: body.reason,
          },
        });
        // 推送审核提醒（best-effort，不阻塞响应）
        notifyCommentReportInBackground(
          {
            reporterNickname: request.user?.nickname ?? '未知用户',
            commentContent: comment.content,
            commentUserNickname: comment.user?.nickname ?? null,
            reason: body.reason,
          },
          request.log,
        );
        return { item: { id: report.id, status: report.status } };
      } catch (error) {
        // 唯一约束：同一用户对同一评论重复举报
        if (isUniqueViolation(error)) {
          throw new HttpError(409, 'CONFLICT', '您已举报过该评论，请耐心等待处理');
        }
        throw error;
      }
    },
  );
}
