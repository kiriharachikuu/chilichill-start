import type { FastifyInstance } from 'fastify';
import { openBadgeGrantSchema, type OpenBadgeGrantResponse } from '@spaceport/shared';
import { HttpError } from '../lib/errors';
import { enforceRateLimit } from '../lib/rate-limit';
import { prisma } from '../prisma';
import { grantBadge } from '../services/badges';
import { resolveAccessToken, verifyClient } from '../services/oauth';

// ===== 外部勋章发放接口 =====
// 双通道鉴权：
// - 通道 A（应用凭证）：X-Client-Id / X-Client-Secret 头，body 必须携带目标用户 uid；
// - 通道 B（用户令牌）：Authorization: Bearer <access_token>，只能给令牌本人发放，
//   body 若携带 uid 必须与令牌用户一致。
// 防重：requestId 按应用维度唯一（BadgeGrantLog 唯一索引），重复请求幂等回放成功语义。

export function openBadgeRoutes(app: FastifyInstance) {
  app.post('/api/open/badges/grant', async (request): Promise<OpenBadgeGrantResponse> => {
    const body = openBadgeGrantSchema.parse(request.body ?? {});

    const clientId = request.headers['x-client-id'];
    const clientSecret = request.headers['x-client-secret'];
    const authHeader = request.headers.authorization;

    let appId: string;
    let badgeGrantEnabled: boolean;
    let targetUserId: string;

    if (typeof clientId === 'string' && typeof clientSecret === 'string' && clientId && clientSecret) {
      // 通道 A：应用凭证，可指定任意用户
      const oauthApp = await verifyClient(clientId, clientSecret);
      appId = oauthApp.id;
      badgeGrantEnabled = oauthApp.badgeGrantEnabled;

      if (body.uid === undefined) {
        throw new HttpError(400, 'UID_REQUIRED', '应用凭证通道必须携带目标用户 uid');
      }
      const target = await prisma.user.findUnique({ where: { uid: body.uid } });
      if (!target) {
        throw new HttpError(404, 'USER_NOT_FOUND', '目标用户不存在');
      }
      if (target.bannedAt) {
        throw new HttpError(403, 'USER_BANNED', '目标账号已被封禁，无法发放勋章');
      }
      targetUserId = target.id;
    } else if (authHeader?.startsWith('Bearer ')) {
      // 通道 B：用户令牌，只能给自己发放（resolveAccessToken 已校验应用/账号状态）
      const token = authHeader.slice('Bearer '.length).trim();
      const { app: tokenApp, user } = await resolveAccessToken(token);
      appId = tokenApp.id;

      if (body.uid !== undefined && body.uid !== user.uid) {
        throw new HttpError(403, 'UID_MISMATCH', '用户令牌通道只能为令牌本人发放勋章');
      }
      targetUserId = user.id;

      const oauthApp = await prisma.oAuthApp.findUnique({
        where: { id: appId },
        select: { badgeGrantEnabled: true },
      });
      badgeGrantEnabled = oauthApp?.badgeGrantEnabled ?? false;
    } else {
      throw new HttpError(401, 'UNAUTHORIZED', '缺少应用凭证或 Bearer 访问令牌');
    }

    if (!badgeGrantEnabled) {
      throw new HttpError(403, 'BADGE_GRANT_FORBIDDEN', '该应用未开通勋章发放权限');
    }

    // 按应用维度限流，防止凭证泄露后被刷接口
    enforceRateLimit({
      key: `badge-grant:app:${appId}`,
      limit: 60,
      windowMs: 60_000,
      code: 'GRANT_RATE_LIMIT',
      message: '勋章发放请求过于频繁，请稍后再试',
    });

    // 仅允许发放启用中的外部类勋章，注册类勋章由系统自动发放
    const badge = await prisma.badge.findUnique({ where: { key: body.badgeKey } });
    if (!badge) {
      throw new HttpError(404, 'BADGE_NOT_FOUND', '勋章不存在');
    }
    if (!badge.enabled || badge.conditionType !== 'EXTERNAL') {
      throw new HttpError(400, 'BADGE_NOT_GRANTABLE', '该勋章不支持外部接口发放');
    }

    const result = await grantBadge({
      badgeId: badge.id,
      userId: targetUserId,
      source: 'EXTERNAL',
      actorType: 'OAUTH_APP',
      actorId: appId,
      requestId: body.requestId,
      log: request.log,
    });

    return {
      granted: result.granted,
      duplicate: result.duplicate,
      badgeKey: badge.key,
      grantedAt: result.grantedAt,
    };
  });
}