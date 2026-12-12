import type { FastifyInstance } from 'fastify';
import {
  formatLocation,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_TYPES,
  profileUpdateSchema,
  type FollowListResponse,
  type FollowToggleResponse,
  type GalleryListResponse,
  type NotificationItem,
  type NotificationListResponse,
  type NotificationReadAllResponse,
  type NotificationUnreadCountResponse,
  type OAuthAppStatus,
  type OAuthAuthorizedApp,
  type OAuthAuthorizedAppListResponse,
  type PenaltyStatus,
  type SpaceResourcesResponse,
} from '@spaceport/shared';
import { z } from 'zod';
import { HttpError, isUniqueViolation } from '../lib/errors';
import { optionalEnumQuery, pageParams, pageQuery, pageSizeQuery } from '../lib/query';
import {
  galleryUploaderSelect,
  serializeGalleryImage,
  serializeGroup,
  serializeSite,
  viewerFlagsInclude,
  type GalleryImageRow,
} from '../lib/serialize';
import { prisma } from '../prisma';
import { requireUser } from '../plugins/auth';
import { notifyFollowReceivedInBackground } from '../services/notify';
import { getPenaltyStatus } from '../services/penalty';

const resourceQuerySchema = z.object({
  type: z.enum(['GROUP', 'SITE', 'GALLERY']),
  page: pageQuery,
  pageSize: pageSizeQuery(6, 24),
});

// 关注/粉丝列表分页（默认 20）
const followListQuerySchema = z.object({
  page: pageQuery,
  pageSize: pageSizeQuery(20, 50),
});

// 我的收藏分页：口径与画廊列表一致（每页 35）
const favoriteListQuerySchema = z.object({
  page: pageQuery,
  pageSize: pageSizeQuery(35, 35),
});

// 通知列表：unreadOnly 仅接受 'true' / 'false'，category 按分组筛选，非法值由 Zod 拦截为 400
const notificationQuerySchema = z.object({
  page: pageQuery,
  pageSize: pageSizeQuery(10, 30),
  unreadOnly: optionalEnumQuery(['true', 'false']),
  category: optionalEnumQuery(NOTIFICATION_CATEGORIES),
});

function serializeNotification(notification: {
  id: string;
  type: string;
  title: string;
  content: string;
  linkUrl: string | null;
  readAt: Date | null;
  createdAt: Date;
}): NotificationItem {
  return {
    id: notification.id,
    type: notification.type as NotificationItem['type'],
    title: notification.title,
    content: notification.content,
    // 历史通知无 linkUrl 时补 null，前端按类型给默认跳转
    linkUrl: notification.linkUrl ?? null,
    readAt: notification.readAt ? notification.readAt.toISOString() : null,
    createdAt: notification.createdAt.toISOString(),
  };
}

// 个人空间：按 uid 公开查询用户资料与其上传且已发布的资源
export function userRoutes(app: FastifyInstance) {
  app.patch('/api/users/me', { preHandler: [app.authenticate] }, async (request) => {
    const user = requireUser(request);
    const body = profileUpdateSchema.parse(request.body ?? {});

    const updated = await prisma.user.update({
      where: { id: user.sub },
      data: {
        ...(body.nickname !== undefined ? { nickname: body.nickname } : {}),
        ...(body.avatarUrl !== undefined ? { avatarUrl: body.avatarUrl || null } : {}),
        ...(body.bannerUrl !== undefined ? { bannerUrl: body.bannerUrl || null } : {}),
        ...(body.bio !== undefined ? { bio: body.bio || null } : {}),
        ...(body.province !== undefined ? { province: body.province || null } : {}),
        ...(body.city !== undefined ? { city: body.city || null } : {}),
      },
    });

    return {
      user: {
        id: updated.id,
        uid: updated.uid,
        email: updated.email,
        nickname: updated.nickname,
        avatarUrl: updated.avatarUrl,
        bannerUrl: updated.bannerUrl,
        bio: updated.bio,
        province: updated.province,
        city: updated.city,
        role: updated.role,
      },
    };
  });

  // 我的处罚状态（实时）：累计有效警告/禁言次数、当前生效禁言与剩余时长、封号状态
  app.get('/api/users/me/penalty-status', { preHandler: [app.authenticate] }, async (request) => {
    const status: PenaltyStatus = await getPenaltyStatus(requireUser(request).sub);
    return status;
  });

  // 我的授权应用：按应用去重汇总已通过通行证授权的外部网站（含已过期/已禁用，便于用户了解授权历史）
  app.get('/api/users/me/oauth-apps', { preHandler: [app.authenticate] }, async (request) => {
    const userId = requireUser(request).sub;
    const now = Date.now();

    // 令牌按签发时间倒序：每个应用遇到的第一条即最近一次授权
    const tokens = await prisma.oAuthAccessToken.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        appId: true,
        createdAt: true,
        expiresAt: true,
        revokedAt: true,
        app: {
          select: {
            id: true,
            name: true,
            description: true,
            logoUrl: true,
            homepageUrl: true,
            status: true,
          },
        },
      },
    });

    const byApp = new Map<string, OAuthAuthorizedApp>();
    for (const token of tokens) {
      let item = byApp.get(token.appId);
      if (!item) {
        item = {
          id: token.app.id,
          name: token.app.name,
          description: token.app.description,
          logoUrl: token.app.logoUrl,
          homepageUrl: token.app.homepageUrl,
          status: token.app.status as OAuthAppStatus,
          authorizedAt: token.createdAt.toISOString(),
          active: false,
        };
        byApp.set(token.appId, item);
      }
      if (!token.revokedAt && token.expiresAt.getTime() > now) {
        item.active = true;
      }
    }

    const response: OAuthAuthorizedAppListResponse = { items: Array.from(byApp.values()) };
    return response;
  });

  // 未读通知数（铃铛红点）
  app.get(
    '/api/users/me/notifications/unread-count',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const count = await prisma.notification.count({ where: { userId, readAt: null } });
      const response: NotificationUnreadCountResponse = { count };
      return response;
    },
  );

  // 全部标记已读：updateMany 天然幂等，重复调用 updated 为 0
  app.post(
    '/api/users/me/notifications/read-all',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const result = await prisma.notification.updateMany({
        where: { userId, readAt: null },
        data: { readAt: new Date() },
      });
      const response: NotificationReadAllResponse = { updated: result.count };
      return response;
    },
  );

  // 我的系统通知：处罚/审核结果/互动反馈等，按时间倒序分页；unreadOnly=true 仅看未读
  app.get('/api/users/me/notifications', { preHandler: [app.authenticate] }, async (request) => {
    const userId = requireUser(request).sub;
    const query = notificationQuerySchema.parse(request.query ?? {});
    const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
      pageSize: 10,
      maxPageSize: 30,
    });

    const where = {
      userId,
      ...(query.unreadOnly === 'true' ? { readAt: null } : {}),
      ...(query.category ? { type: { in: [...NOTIFICATION_CATEGORY_TYPES[query.category]] } } : {}),
    };
    const [total, notifications] = await Promise.all([
      prisma.notification.count({ where }),
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
    ]);

    const response: NotificationListResponse = {
      items: notifications.map(serializeNotification),
      total,
      page,
      pageSize,
    };
    return response;
  });

  // 标记通知已读：仅限本人
  app.post<{ Params: { id: string } }>(
    '/api/users/me/notifications/:id/read',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const notification = await prisma.notification.findUnique({
        where: { id: request.params.id },
        select: { id: true, userId: true, readAt: true },
      });
      if (!notification || notification.userId !== userId) {
        throw new HttpError(404, 'NOT_FOUND', '通知不存在');
      }
      if (!notification.readAt) {
        await prisma.notification.update({
          where: { id: notification.id },
          data: { readAt: new Date() },
        });
      }
      return { success: true };
    },
  );

  app.get<{ Params: { uid: string } }>(
    '/api/users/uid/:uid',
    { preHandler: [app.optionalAuthenticate] },
    async (request) => {
      const uid = Number(request.params.uid);
      if (!Number.isInteger(uid) || uid <= 0) {
        throw new HttpError(400, 'INVALID_UID', 'uid 格式不正确');
      }

      const user = await prisma.user.findUnique({
        where: { uid },
        include: { _count: { select: { followers: true, following: true } } },
      });
      if (!user) {
        throw new HttpError(404, 'NOT_FOUND', '用户不存在');
      }

      const where = { uploaderId: user.id, published: true };
      const viewerId = request.user?.sub ?? null;
      const [groupCount, siteCount, galleryCount, viewerFollow] = await Promise.all([
        prisma.group.count({ where }),
        prisma.site.count({ where }),
        prisma.galleryImage.count({ where }),
        viewerId && viewerId !== user.id
          ? prisma.follow.findUnique({
              where: { followerId_followeeId: { followerId: viewerId, followeeId: user.id } },
              select: { id: true },
            })
          : Promise.resolve(null),
      ]);

      return {
        followerCount: user._count.followers,
        followingCount: user._count.following,
        isFollowed: viewerFollow !== null,
        user: {
          uid: user.uid,
          nickname: user.nickname,
          avatarUrl: user.avatarUrl,
          bannerUrl: user.bannerUrl,
          bio: user.bio,
          province: user.province,
          city: user.city,
          location: formatLocation(user.province, user.city) || null,
          createdAt: user.createdAt.toISOString(),
        },
        counts: { groups: groupCount, sites: siteCount, gallery: galleryCount },
      };
    },
  );

  // 个人空间资源分页列表：type 区分内容类型，前端 Tab 内分页
  app.get<{ Params: { uid: string } }>(
    '/api/users/uid/:uid/resources',
    { preHandler: [app.optionalAuthenticate] },
    async (request) => {
      const uid = Number(request.params.uid);
      if (!Number.isInteger(uid) || uid <= 0) {
        throw new HttpError(400, 'INVALID_UID', 'uid 格式不正确');
      }
      const query = resourceQuerySchema.parse(request.query ?? {});
      const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
        pageSize: 12,
        maxPageSize: 24,
      });

      const user = await prisma.user.findUnique({ where: { uid }, select: { id: true } });
      if (!user) {
        throw new HttpError(404, 'NOT_FOUND', '用户不存在');
      }

      const uploaderSelect = { select: { uid: true, nickname: true, avatarUrl: true } };
      const where = { uploaderId: user.id, published: true };
      const common = { where, orderBy: { createdAt: 'desc' as const }, skip, take };
      const viewerId = request.user?.sub ?? null;

      if (query.type === 'GROUP') {
        const [total, groups] = await Promise.all([
          prisma.group.count({ where }),
          prisma.group.findMany({
            ...common,
            include: { tags: { include: { tag: true } }, uploader: uploaderSelect },
          }),
        ]);
        const response: SpaceResourcesResponse = {
          items: groups.map((group) => serializeGroup(group)),
          total,
          page,
          pageSize,
        };
        return response;
      }

      if (query.type === 'GALLERY') {
        const [total, images] = await Promise.all([
          prisma.galleryImage.count({ where }),
          prisma.galleryImage.findMany({
            ...common,
            include: {
              uploader: { select: galleryUploaderSelect },
              _count: { select: { likes: true, comments: true } },
              ...viewerFlagsInclude(viewerId),
            },
          }),
        ]);
        const response: SpaceResourcesResponse = {
          items: images.map((image) => serializeGalleryImage(image as GalleryImageRow, viewerId)),
          total,
          page,
          pageSize,
        };
        return response;
      }

      const [total, sites] = await Promise.all([
        prisma.site.count({ where }),
        prisma.site.findMany({
          ...common,
          include: { tags: { include: { tag: true } }, uploader: uploaderSelect },
        }),
      ]);
      const response: SpaceResourcesResponse = {
        items: sites.map((site) => serializeSite(site)),
        total,
        page,
        pageSize,
      };
      return response;
    },
  );

  // 关注 toggle：已关注则取关，未关注则新增；新关注 best-effort 通知对方（取关不发）
  app.post<{ Params: { uid: string } }>(
    '/api/users/:uid/follow',
    { preHandler: [app.authenticate] },
    async (request) => {
      const userId = requireUser(request).sub;
      const uid = Number(request.params.uid);
      if (!Number.isInteger(uid) || uid <= 0) {
        throw new HttpError(400, 'INVALID_UID', 'uid 格式不正确');
      }
      const target = await prisma.user.findUnique({ where: { uid }, select: { id: true } });
      if (!target) {
        throw new HttpError(404, 'NOT_FOUND', '用户不存在');
      }
      if (target.id === userId) {
        throw new HttpError(400, 'BAD_REQUEST', '不能关注自己');
      }

      const existing = await prisma.follow.findUnique({
        where: { followerId_followeeId: { followerId: userId, followeeId: target.id } },
        select: { id: true },
      });

      let following: boolean;
      if (existing) {
        try {
          await prisma.follow.delete({ where: { id: existing.id } });
        } catch (error) {
          // 并发取关时记录可能已被删除（P2025），视为已取关即可
          if ((error as { code?: string }).code !== 'P2025') {
            throw error;
          }
        }
        following = false;
      } else {
        following = true;
        try {
          await prisma.follow.create({ data: { followerId: userId, followeeId: target.id } });
        } catch (error) {
          // 并发双击可能触发唯一约束冲突，视为已关注即可
          if (!isUniqueViolation(error)) {
            throw error;
          }
        }
        notifyFollowReceivedInBackground(userId, target.id, request.log);
      }

      const followerCount = await prisma.follow.count({ where: { followeeId: target.id } });
      const response: FollowToggleResponse = { following, followerCount };
      return response;
    },
  );

  // 我的关注列表：按关注时间倒序分页
  app.get('/api/users/me/following', { preHandler: [app.authenticate] }, async (request) => {
    const userId = requireUser(request).sub;
    const query = followListQuerySchema.parse(request.query ?? {});
    const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
      pageSize: 20,
      maxPageSize: 50,
    });

    const where = { followerId: userId };
    const [total, rows] = await Promise.all([
      prisma.follow.count({ where }),
      prisma.follow.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: { followee: { select: { uid: true, nickname: true, avatarUrl: true, bio: true } } },
      }),
    ]);

    const response: FollowListResponse = {
      items: rows.map((row) => ({
        uid: row.followee.uid ?? 0,
        nickname: row.followee.nickname,
        avatarUrl: row.followee.avatarUrl,
        bio: row.followee.bio ?? '',
        followedAt: row.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize,
    };
    return response;
  });

  // 我的粉丝列表：按被关注时间倒序分页
  app.get('/api/users/me/followers', { preHandler: [app.authenticate] }, async (request) => {
    const userId = requireUser(request).sub;
    const query = followListQuerySchema.parse(request.query ?? {});
    const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
      pageSize: 20,
      maxPageSize: 50,
    });

    const where = { followeeId: userId };
    const [total, rows] = await Promise.all([
      prisma.follow.count({ where }),
      prisma.follow.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: { follower: { select: { uid: true, nickname: true, avatarUrl: true, bio: true } } },
      }),
    ]);

    const response: FollowListResponse = {
      items: rows.map((row) => ({
        uid: row.follower.uid ?? 0,
        nickname: row.follower.nickname,
        avatarUrl: row.follower.avatarUrl,
        bio: row.follower.bio ?? '',
        followedAt: row.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize,
    };
    return response;
  });

  // 我的收藏列表：结构与画廊列表完全一致（含 liked/favorited），按收藏时间倒序；
  // 已下架（未发布）作品不展示
  app.get('/api/users/me/favorites', { preHandler: [app.authenticate] }, async (request) => {
    const userId = requireUser(request).sub;
    const query = favoriteListQuerySchema.parse(request.query ?? {});
    const { page, pageSize, skip, take } = pageParams(query.page, query.pageSize, {
      pageSize: 35,
      maxPageSize: 35,
    });

    const where = { userId, image: { published: true } };
    const [total, favorites] = await Promise.all([
      prisma.galleryFavorite.count({ where }),
      prisma.galleryFavorite.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          image: {
            include: {
              uploader: { select: galleryUploaderSelect },
              _count: { select: { likes: true, comments: true } },
              ...viewerFlagsInclude(userId),
            },
          },
        },
      }),
    ]);

    const response: GalleryListResponse = {
      items: favorites.map((favorite) => serializeGalleryImage(favorite.image, userId)),
      total,
      page,
      pageSize,
      hasMore: skip + take < total,
    };
    return response;
  });
}
