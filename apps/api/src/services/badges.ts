import type { FastifyBaseLogger } from 'fastify';
import type { BadgeGrantSource } from '@spaceport/shared';
import { HttpError, isUniqueViolation } from '../lib/errors';
import { prisma } from '../prisma';
import { notifyBadgeGrantedInBackground } from './notify';

// ===== 勋章发放服务 =====
// 幂等核心：UserBadge @@unique([badgeId, userId]) 保证一人一勋章仅一条；
// 外部通道 requestId 通过 BadgeGrantLog @@unique([actorId, requestId]) 防重，
// 重放请求直接回放既有结果（granted=false, duplicate=true），不报错。

export interface GrantBadgeOptions {
  /** badgeId 与 badgeKey 二选一 */
  badgeId?: string;
  badgeKey?: string;
  userId: string;
  source: BadgeGrantSource;
  actorType?: 'SYSTEM' | 'OAUTH_APP' | 'ADMIN';
  /** 管理员 userId 或 OAuthApp id */
  actorId?: string;
  /** 外部发放幂等键（外部通道必填） */
  requestId?: string;
  /** 传入时发放成功会发站内通知（注册自动发放不传、不通知） */
  log?: FastifyBaseLogger;
}

export interface GrantBadgeResult {
  granted: boolean;
  duplicate: boolean;
  /** 首次获得时间（ISO 字符串），重复发放返回既有记录的获取时间 */
  grantedAt: string;
}

/** 写发放日志；requestId 撞唯一约束说明并发重放，忽略即可（防重由唯一索引兜底） */
async function writeGrantLog(
  opts: GrantBadgeOptions & { badgeId: string },
  outcome: 'GRANTED' | 'DUPLICATE',
): Promise<void> {
  try {
    await prisma.badgeGrantLog.create({
      data: {
        badgeId: opts.badgeId,
        userId: opts.userId,
        source: opts.source,
        actorType: opts.actorType ?? null,
        actorId: opts.actorId ?? null,
        requestId: opts.requestId ?? null,
        outcome,
      },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

/**
 * 发放勋章（两段式幂等）：
 * 1. 外部 requestId 已有日志 → 直接回放 DUPLICATE；
 * 2. 先查 UserBadge 已存在 → 记 DUPLICATE；
 * 3. create UserBadge，唯一冲突（并发）兜底转 DUPLICATE。
 */
export async function grantBadge(opts: GrantBadgeOptions): Promise<GrantBadgeResult> {
  const badge = opts.badgeId
    ? await prisma.badge.findUnique({ where: { id: opts.badgeId } })
    : opts.badgeKey
      ? await prisma.badge.findUnique({ where: { key: opts.badgeKey } })
      : null;
  if (!badge) {
    throw new HttpError(404, 'BADGE_NOT_FOUND', '勋章不存在');
  }
  if (!badge.enabled) {
    throw new HttpError(400, 'BADGE_DISABLED', '该勋章已停用，无法发放');
  }

  const findExisting = () =>
    prisma.userBadge.findUnique({
      where: { badgeId_userId: { badgeId: badge.id, userId: opts.userId } },
    });

  // 1. 同应用同 requestId 已处理过 → 幂等回放
  if (opts.requestId && opts.actorId) {
    const replay = await prisma.badgeGrantLog.findUnique({
      where: { actorId_requestId: { actorId: opts.actorId, requestId: opts.requestId } },
    });
    if (replay) {
      const existing = await findExisting();
      return {
        granted: false,
        duplicate: true,
        grantedAt: (existing?.createdAt ?? replay.createdAt).toISOString(),
      };
    }
  }

  // 2. 已拥有 → 记 DUPLICATE 日志并返回既有获取时间
  const existing = await findExisting();
  if (existing) {
    await writeGrantLog({ ...opts, badgeId: badge.id }, 'DUPLICATE');
    return { granted: false, duplicate: true, grantedAt: existing.createdAt.toISOString() };
  }

  // 3. 首次发放；并发撞唯一约束时转为 DUPLICATE
  try {
    const created = await prisma.userBadge.create({
      data: {
        badgeId: badge.id,
        userId: opts.userId,
        source: opts.source,
        actorType: opts.actorType ?? null,
        actorId: opts.actorId ?? null,
      },
    });
    await writeGrantLog({ ...opts, badgeId: badge.id }, 'GRANTED');
    // 发放成功站内通知（开放接口 / 后台手动）；重复发放与并发重复不发
    if (opts.source !== 'AUTO_REGISTER' && opts.log) {
      notifyBadgeGrantedInBackground(opts.userId, badge.name, opts.log);
    }
    return { granted: true, duplicate: false, grantedAt: created.createdAt.toISOString() };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const raced = await findExisting();
    await writeGrantLog({ ...opts, badgeId: badge.id }, 'DUPLICATE');
    return {
      granted: false,
      duplicate: true,
      grantedAt: (raced?.createdAt ?? new Date()).toISOString(),
    };
  }
}

/**
 * 注册成功后自动发放所有启用的 REGISTER 类勋章。
 * 任何失败只记日志，绝不阻断注册主流程。
 */
export async function grantRegisterBadges(userId: string, log: FastifyBaseLogger): Promise<void> {
  try {
    const badges = await prisma.badge.findMany({
      where: { enabled: true, conditionType: 'REGISTER' },
    });
    for (const badge of badges) {
      try {
        await grantBadge({
          badgeId: badge.id,
          userId,
          source: 'AUTO_REGISTER',
          actorType: 'SYSTEM',
        });
      } catch (error) {
        log.error({ err: error, badgeId: badge.id, userId }, '注册勋章发放失败');
      }
    }
  } catch (error) {
    log.error({ err: error, userId }, '注册勋章查询失败');
  }
}

export type BehaviorBadgeEvent = 'SUBMISSION_APPROVED' | 'LIKES_RECEIVED';

/**
 * 行为达标勋章评估（fire-and-forget）：投稿过审 / 获赞后调用。
 * 按事件统计当前行为量，达到 conditionValue 阈值的启用勋章逐个幂等发放；
 * 任何失败只记日志，绝不阻断主流程；单个勋章失败不影响其他勋章。
 */
export function evaluateBehaviorBadgesInBackground(
  userId: string,
  event: BehaviorBadgeEvent,
  log: FastifyBaseLogger,
): void {
  void (async () => {
    try {
      const conditionType = event === 'SUBMISSION_APPROVED' ? 'SUBMISSION_COUNT' : 'LIKES_RECEIVED';
      const badges = await prisma.badge.findMany({
        where: { enabled: true, conditionType, conditionValue: { not: null } },
      });
      if (badges.length === 0) {
        return;
      }

      let count: number;
      if (event === 'SUBMISSION_APPROVED') {
        count = await prisma.submission.count({ where: { submitterId: userId, status: 'APPROVED' } });
      } else {
        const aggregate = await prisma.galleryImage.aggregate({
          where: { uploaderId: userId, published: true },
          _sum: { likeCount: true },
        });
        count = aggregate._sum.likeCount ?? 0;
      }

      for (const badge of badges) {
        if (badge.conditionValue === null || count < badge.conditionValue) {
          continue;
        }
        try {
          await grantBadge({
            badgeId: badge.id,
            userId,
            source: 'AUTO_BEHAVIOR',
            actorType: 'SYSTEM',
            log,
          });
        } catch (error) {
          log.error({ err: error, badgeId: badge.id, userId }, '行为勋章发放失败');
        }
      }
    } catch (error) {
      log.error({ err: error, userId, event }, '行为勋章评估失败');
    }
  })();
}