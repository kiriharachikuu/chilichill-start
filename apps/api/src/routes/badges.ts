import type { FastifyInstance } from 'fastify';
import type { BadgeConditionType, BadgeView, BadgeWallResponse } from '@spaceport/shared';
import { HttpError } from '../lib/errors';
import { prisma } from '../prisma';
import { requireUser } from '../plugins/auth';

// 勋章墙用户端路由：
// - /api/me/badges：全部启用勋章 + 我的获得状态（含未获得）
// - /api/users/uid/:uid/badges：公开查看他人已获得的勋章（封号用户返回空列表）

interface BadgeRow {
  id: string;
  key: string;
  name: string;
  description: string;
  icon: string;
  conditionType: string;
  conditionValue: number | null;
  enabled: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

function toBadgeView(badge: BadgeRow): BadgeView {
  return {
    id: badge.id,
    key: badge.key,
    name: badge.name,
    description: badge.description,
    icon: badge.icon,
    conditionType: badge.conditionType as BadgeConditionType,
    conditionValue: badge.conditionValue,
    enabled: badge.enabled,
    sortOrder: badge.sortOrder,
    createdAt: badge.createdAt.toISOString(),
    updatedAt: badge.updatedAt.toISOString(),
  };
}

export function badgeRoutes(app: FastifyInstance) {
  // 我的勋章墙：全部启用勋章按 sortOrder 排序，附获得状态与获取时间
  app.get('/api/me/badges', { preHandler: [app.authenticate] }, async (request) => {
    const userId = requireUser(request).sub;
    const [badges, grants] = await Promise.all([
      prisma.badge.findMany({
        where: { enabled: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.userBadge.findMany({ where: { userId } }),
    ]);
    const grantedAtByBadge = new Map(grants.map((grant) => [grant.badgeId, grant.createdAt]));

    const response: BadgeWallResponse = {
      items: badges.map((badge) => {
        const grantedAt = grantedAtByBadge.get(badge.id);
        return {
          ...toBadgeView(badge),
          earned: Boolean(grantedAt),
          grantedAt: grantedAt ? grantedAt.toISOString() : null,
        };
      }),
    };
    return response;
  });

  // 他人勋章墙（公开）：仅已获得且勋章仍启用；封号用户返回空列表
  app.get<{ Params: { uid: string } }>('/api/users/uid/:uid/badges', async (request) => {
    const uid = Number(request.params.uid);
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new HttpError(400, 'INVALID_UID', 'uid 格式不正确');
    }

    const user = await prisma.user.findUnique({
      where: { uid },
      select: { id: true, bannedAt: true },
    });
    if (!user) {
      throw new HttpError(404, 'NOT_FOUND', '用户不存在');
    }
    if (user.bannedAt) {
      const response: BadgeWallResponse = { items: [] };
      return response;
    }

    const grants = await prisma.userBadge.findMany({
      where: { userId: user.id, badge: { enabled: true } },
      orderBy: [{ badge: { sortOrder: 'asc' } }, { createdAt: 'asc' }],
      include: { badge: true },
    });

    const response: BadgeWallResponse = {
      items: grants.map((grant) => ({
        ...toBadgeView(grant.badge),
        earned: true,
        grantedAt: grant.createdAt.toISOString(),
      })),
    };
    return response;
  });
}