import type { FastifyInstance } from 'fastify';
import {
  badgeAdminInputSchema,
  badgeAdminUpdateSchema,
  badgeManualGrantSchema,
  isBehaviorBadgeCondition,
  type AdminBadgeView,
  type BadgeConditionType,
  type BadgeGrantSource,
} from '@spaceport/shared';
import { HttpError, isUniqueViolation } from '../../lib/errors';
import { recordAudit } from '../../lib/audit';
import { pageParams } from '../../lib/query';
import { requireUser } from '../../plugins/auth';
import { prisma } from '../../prisma';
import { grantBadge } from '../../services/badges';

// 勋章后台管理：配置 CRUD + 获得记录 + 手动发放/撤销，全部操作审计留痕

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

function toAdminBadgeView(badge: BadgeRow, grantCount: number): AdminBadgeView {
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
    grantCount,
  };
}

export function adminBadgeRoutes(app: FastifyInstance) {
  // 全量列表（含禁用）+ 发放数
  app.get('/api/admin/badges', { preHandler: [app.requireAdmin] }, async () => {
    const badges = await prisma.badge.findMany({
      include: { _count: { select: { grants: true } } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return { items: badges.map((badge) => toAdminBadgeView(badge, badge._count.grants)) };
  });

  // 创建勋章：key 冲突 → 400 BADGE_KEY_EXISTS
  app.post('/api/admin/badges', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const body = badgeAdminInputSchema.parse(request.body ?? {});
    const actor = requireUser(request);

    try {
      const badge = await prisma.badge.create({
        data: {
          ...body,
          // 行为类必须带阈值（Zod 已校验）；非行为类统一置 null
          conditionValue: isBehaviorBadgeCondition(body.conditionType) ? (body.conditionValue ?? null) : null,
        },
      });
      await recordAudit({
        actorId: actor.sub,
        actorNickname: actor.nickname,
        action: 'badge.create',
        targetType: 'Badge',
        targetId: badge.id,
        detail: { key: badge.key, name: badge.name, conditionType: badge.conditionType },
      });
      return reply.status(201).send({ item: toAdminBadgeView(badge, 0) });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(400, 'BADGE_KEY_EXISTS', '勋章标识已存在，请换一个');
      }
      throw error;
    }
  });

  // 更新勋章（key 创建后不可改；partial 字段 undefined 时 Prisma 自动忽略）
  app.patch<{ Params: { id: string } }>(
    '/api/admin/badges/:id',
    { preHandler: [app.requireAdmin] },
    async (request) => {
      const body = badgeAdminUpdateSchema.parse(request.body ?? {});
      const id = request.params.id;
      const actor = requireUser(request);

      const existing = await prisma.badge.findUnique({ where: { id } });
      if (!existing) {
        throw new HttpError(404, 'BADGE_NOT_FOUND', '勋章不存在');
      }

      // conditionValue 按「合并后最终状态」校验：行为类必须有阈值，非行为类置 null
      const finalType = body.conditionType ?? existing.conditionType;
      let conditionValue: number | null;
      if (isBehaviorBadgeCondition(finalType)) {
        const merged = body.conditionValue ?? existing.conditionValue;
        if (merged == null) {
          throw new HttpError(400, 'VALIDATION_ERROR', '行为类勋章必须设置达标阈值');
        }
        conditionValue = merged;
      } else {
        conditionValue = null;
      }

      const badge = await prisma.badge.update({
        where: { id },
        data: {
          name: body.name,
          description: body.description,
          icon: body.icon,
          conditionType: body.conditionType,
          conditionValue,
          enabled: body.enabled,
          sortOrder: body.sortOrder,
        },
        include: { _count: { select: { grants: true } } },
      });

      await recordAudit({
        actorId: actor.sub,
        actorNickname: actor.nickname,
        action: 'badge.update',
        targetType: 'Badge',
        targetId: id,
        detail: { key: badge.key, ...body },
      });

      return { item: toAdminBadgeView(badge, badge._count.grants) };
    },
  );

  // 删除勋章：UserBadge / BadgeGrantLog 级联清理
  app.delete<{ Params: { id: string } }>(
    '/api/admin/badges/:id',
    { preHandler: [app.requireAdmin] },
    async (request, reply) => {
      const id = request.params.id;
      const actor = requireUser(request);
      const existing = await prisma.badge.findUnique({ where: { id } });
      if (!existing) {
        throw new HttpError(404, 'BADGE_NOT_FOUND', '勋章不存在');
      }

      await prisma.badge.delete({ where: { id } });
      await recordAudit({
        actorId: actor.sub,
        actorNickname: actor.nickname,
        action: 'badge.delete',
        targetType: 'Badge',
        targetId: id,
        detail: { key: existing.key, name: existing.name },
      });
      return reply.status(204).send();
    },
  );

  // 获得记录列表（分页）
  app.get<{ Params: { id: string }; Querystring: { page?: string; pageSize?: string } }>(
    '/api/admin/badges/:id/grants',
    { preHandler: [app.requireAdmin] },
    async (request) => {
      const id = request.params.id;
      const badge = await prisma.badge.findUnique({ where: { id } });
      if (!badge) {
        throw new HttpError(404, 'BADGE_NOT_FOUND', '勋章不存在');
      }

      const { page, pageSize, skip, take } = pageParams(request.query.page, request.query.pageSize, {
        pageSize: 20,
        maxPageSize: 100,
      });
      const [grants, total] = await Promise.all([
        prisma.userBadge.findMany({
          where: { badgeId: id },
          include: { user: { select: { uid: true, nickname: true } } },
          orderBy: { createdAt: 'desc' },
          skip,
          take,
        }),
        prisma.userBadge.count({ where: { badgeId: id } }),
      ]);

      return {
        items: grants.map((grant) => ({
          userId: grant.userId,
          uid: grant.user.uid,
          nickname: grant.user.nickname,
          source: grant.source as BadgeGrantSource,
          actorType: grant.actorType,
          actorId: grant.actorId,
          createdAt: grant.createdAt.toISOString(),
        })),
        total,
        page,
        pageSize,
      };
    },
  );

  // 手动发放：按 uid 指定用户，幂等（重复 → duplicate）
  app.post<{ Params: { id: string } }>(
    '/api/admin/badges/:id/grant',
    { preHandler: [app.requireAdmin] },
    async (request) => {
      const id = request.params.id;
      const body = badgeManualGrantSchema.parse(request.body ?? {});
      const actor = requireUser(request);

      const user = await prisma.user.findUnique({ where: { uid: body.uid }, select: { id: true } });
      if (!user) {
        throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
      }

      const result = await grantBadge({
        badgeId: id,
        userId: user.id,
        source: 'ADMIN',
        actorType: 'ADMIN',
        actorId: actor.sub,
        log: request.log,
      });

      await recordAudit({
        actorId: actor.sub,
        actorNickname: actor.nickname,
        action: 'badge.grant',
        targetType: 'Badge',
        targetId: id,
        detail: { uid: body.uid, granted: result.granted, duplicate: result.duplicate },
      });

      return result;
    },
  );

  // 撤销指定用户的该勋章（保留历史发放日志）
  app.delete<{ Params: { id: string; userId: string } }>(
    '/api/admin/badges/:id/grants/:userId',
    { preHandler: [app.requireAdmin] },
    async (request, reply) => {
      const { id, userId } = request.params;
      const actor = requireUser(request);

      const grant = await prisma.userBadge.findUnique({
        where: { badgeId_userId: { badgeId: id, userId } },
        include: { user: { select: { uid: true } }, badge: { select: { key: true } } },
      });
      if (!grant) {
        throw new HttpError(404, 'NOT_FOUND', '该用户未获得此勋章');
      }

      await prisma.userBadge.delete({ where: { id: grant.id } });
      await recordAudit({
        actorId: actor.sub,
        actorNickname: actor.nickname,
        action: 'badge.revoke',
        targetType: 'Badge',
        targetId: id,
        detail: { badgeKey: grant.badge.key, uid: grant.user.uid },
      });
      return reply.status(204).send();
    },
  );
}