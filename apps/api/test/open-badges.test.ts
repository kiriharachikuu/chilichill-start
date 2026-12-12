import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import type { OpenBadgeGrantResponse } from '@spaceport/shared';
import { buildApp } from '../src/app';
import { resetRateLimits } from '../src/lib/rate-limit';
import { prisma } from '../src/prisma';
import { generateClientCredentials, issueAccessToken } from '../src/services/oauth';

// 外部勋章发放接口集成测试：双通道鉴权、权限开关、幂等防重、限流与错误分支。
// 测试库无种子数据，应用/勋章/令牌全部由用例自建自清。

const PASSWORD = 'Passw0rd!test';
const USER_EMAIL = 'open-badge@test.dev';
const BANNED_EMAIL = 'open-banned@test.dev';
const USER_UID = 900230;
const BANNED_UID = 900231;

const BADGE_KEYS = ['ext-test', 'ext-b', 'ext-reg', 'ext-off'];

// 后台任务为 fire-and-forget：轮询等待条件成立（支持 async 条件查库）
async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error('waitFor 超时：后台通知任务未执行');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('外部勋章发放接口', () => {
  let app: FastifyInstance;
  let userId: string;
  let bannedUserId: string;

  // 应用 A：开通发放权限；应用 B：未开通；应用 C：限流专用
  let appA: { id: string; clientId: string; clientSecret: string };
  let appB: { id: string; clientId: string; clientSecret: string };
  let appC: { id: string; clientId: string; clientSecret: string };
  let userToken: string;

  const grantByClient = (
    client: { clientId: string; clientSecret: string },
    payload: object,
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/open/badges/grant',
      payload,
      headers: { 'x-client-id': client.clientId, 'x-client-secret': client.clientSecret },
    });

  const grantByToken = (token: string, payload: object) =>
    app.inject({
      method: 'POST',
      url: '/api/open/badges/grant',
      payload,
      headers: { authorization: `Bearer ${token}` },
    });

  const createOAuthApp = async (name: string, badgeGrantEnabled: boolean) => {
    const { clientId, clientSecret, clientSecretHash } = generateClientCredentials();
    const record = await prisma.oAuthApp.create({
      data: {
        name,
        clientId,
        clientSecretHash,
        redirectUris: JSON.stringify(['https://ext.example.com/callback']),
        status: 'ACTIVE',
        badgeGrantEnabled,
        createdById: userId,
      },
    });
    return { id: record.id, clientId, clientSecret };
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    resetRateLimits();

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const user = await prisma.user.create({
      data: { email: USER_EMAIL, nickname: '外部目标用户', passwordHash, uid: USER_UID },
    });
    userId = user.id;
    const banned = await prisma.user.create({
      data: {
        email: BANNED_EMAIL,
        nickname: '封禁用户',
        passwordHash,
        uid: BANNED_UID,
        bannedAt: new Date(),
      },
    });
    bannedUserId = banned.id;

    appA = await createOAuthApp('外部应用A', true);
    appB = await createOAuthApp('外部应用B', false);
    appC = await createOAuthApp('外部应用C', true);
    userToken = (await issueAccessToken(appA.id, userId)).accessToken;

    await prisma.badge.createMany({
      data: [
        { key: 'ext-test', name: '外部测试勋章', conditionType: 'EXTERNAL', enabled: true },
        { key: 'ext-b', name: '令牌通道勋章', conditionType: 'EXTERNAL', enabled: true },
        { key: 'ext-reg', name: '注册勋章', conditionType: 'REGISTER', enabled: true },
        { key: 'ext-off', name: '停用勋章', conditionType: 'EXTERNAL', enabled: false },
      ],
    });
  });

  afterAll(async () => {
    // 勋章级联清理 UserBadge/GrantLog；应用级联清理令牌；最后删用户（createdById 外键）
    await prisma.badge.deleteMany({ where: { key: { in: BADGE_KEYS } } });
    await prisma.oAuthApp.deleteMany({ where: { id: { in: [appA.id, appB.id, appC.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, bannedUserId] } } });
    await prisma.$disconnect();
    await app.close();
  });

  it('缺少凭证 401；secret 错误 401 INVALID_CLIENT；requestId 非法 400', async () => {
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/open/badges/grant',
      payload: { badgeKey: 'ext-test', requestId: 'req-anonymous-1', uid: USER_UID },
    });
    expect(anonymous.statusCode).toBe(401);

    const wrongSecret = await grantByClient(
      { clientId: appA.clientId, clientSecret: 'wrong-secret' },
      { badgeKey: 'ext-test', requestId: 'req-wrong-secret', uid: USER_UID },
    );
    expect(wrongSecret.statusCode).toBe(401);
    expect(wrongSecret.json<{ error: { code: string } }>().error.code).toBe('INVALID_CLIENT');

    const badRequestId = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'short', uid: USER_UID });
    expect(badRequestId.statusCode).toBe(400);
  });

  it('通道 A 发放成功并写日志；同 requestId 重放与新 requestId 重复发放均幂等', async () => {
    const first = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-00000001', uid: USER_UID });
    expect(first.statusCode, first.body).toBe(200);
    const firstBody = first.json<OpenBadgeGrantResponse>();
    expect(firstBody).toMatchObject({ granted: true, duplicate: false, badgeKey: 'ext-test' });

    const badge = await prisma.badge.findUnique({ where: { key: 'ext-test' } });
    expect(await prisma.userBadge.count({ where: { badgeId: badge!.id, userId } })).toBe(1);
    const log = await prisma.badgeGrantLog.findFirst({
      where: { badgeId: badge!.id, actorId: appA.id, requestId: 'req-00000001' },
    });
    expect(log).toMatchObject({ source: 'EXTERNAL', actorType: 'OAUTH_APP', outcome: 'GRANTED' });

    // 同 requestId 重放：幂等回放首次结果
    const replay = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-00000001', uid: USER_UID });
    expect(replay.statusCode, replay.body).toBe(200);
    const replayBody = replay.json<OpenBadgeGrantResponse>();
    expect(replayBody).toMatchObject({ granted: false, duplicate: true });
    expect(replayBody.grantedAt).toBe(firstBody.grantedAt);

    // 换新 requestId 重复发放：已拥有同样幂等成功
    const again = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-00000002', uid: USER_UID });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json<OpenBadgeGrantResponse>()).toMatchObject({ granted: false, duplicate: true });
    expect(await prisma.userBadge.count({ where: { badgeId: badge!.id, userId } })).toBe(1);
  });

  it('通道 A：缺 uid 400；用户不存在 404；封禁用户 403', async () => {
    const noUid = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-no-uid-001' });
    expect(noUid.statusCode).toBe(400);
    expect(noUid.json<{ error: { code: string } }>().error.code).toBe('UID_REQUIRED');

    const missing = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-missing-001', uid: 999999 });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('USER_NOT_FOUND');

    const banned = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-banned-001', uid: BANNED_UID });
    expect(banned.statusCode).toBe(403);
    expect(banned.json<{ error: { code: string } }>().error.code).toBe('USER_BANNED');
  });

  it('未开通权限 403；注册类/停用勋章 400；勋章不存在 404', async () => {
    const forbidden = await grantByClient(appB, { badgeKey: 'ext-test', requestId: 'req-forbidden1', uid: USER_UID });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json<{ error: { code: string } }>().error.code).toBe('BADGE_GRANT_FORBIDDEN');

    const registerBadge = await grantByClient(appA, { badgeKey: 'ext-reg', requestId: 'req-register-1', uid: USER_UID });
    expect(registerBadge.statusCode).toBe(400);
    expect(registerBadge.json<{ error: { code: string } }>().error.code).toBe('BADGE_NOT_GRANTABLE');

    const disabledBadge = await grantByClient(appA, { badgeKey: 'ext-off', requestId: 'req-disabled-1', uid: USER_UID });
    expect(disabledBadge.statusCode).toBe(400);
    expect(disabledBadge.json<{ error: { code: string } }>().error.code).toBe('BADGE_NOT_GRANTABLE');

    const missingBadge = await grantByClient(appA, { badgeKey: 'ext-none', requestId: 'req-no-badge-1', uid: USER_UID });
    expect(missingBadge.statusCode).toBe(404);
    expect(missingBadge.json<{ error: { code: string } }>().error.code).toBe('BADGE_NOT_FOUND');
  });

  it('通道 B：令牌本人发放成功；uid 不一致 403；无效令牌 401；未开通应用令牌 403', async () => {
    const self = await grantByToken(userToken, { badgeKey: 'ext-b', requestId: 'req-token-0001' });
    expect(self.statusCode, self.body).toBe(200);
    expect(self.json<OpenBadgeGrantResponse>()).toMatchObject({ granted: true, badgeKey: 'ext-b' });

    // 显式携带本人 uid 也允许（幂等重复）
    const selfWithUid = await grantByToken(userToken, { badgeKey: 'ext-b', requestId: 'req-token-0002', uid: USER_UID });
    expect(selfWithUid.statusCode, selfWithUid.body).toBe(200);
    expect(selfWithUid.json<OpenBadgeGrantResponse>()).toMatchObject({ granted: false, duplicate: true });

    const mismatch = await grantByToken(userToken, { badgeKey: 'ext-b', requestId: 'req-token-0003', uid: BANNED_UID });
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json<{ error: { code: string } }>().error.code).toBe('UID_MISMATCH');

    const invalidToken = await grantByToken('not-a-real-token', { badgeKey: 'ext-b', requestId: 'req-token-0004' });
    expect(invalidToken.statusCode).toBe(401);
    expect(invalidToken.json<{ error: { code: string } }>().error.code).toBe('INVALID_TOKEN');

    const appBToken = (await issueAccessToken(appB.id, userId)).accessToken;
    const forbidden = await grantByToken(appBToken, { badgeKey: 'ext-b', requestId: 'req-token-0005' });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json<{ error: { code: string } }>().error.code).toBe('BADGE_GRANT_FORBIDDEN');
  });

  it('应用维度限流：60 次/分钟后 429 GRANT_RATE_LIMIT', async () => {
    for (let index = 0; index < 60; index += 1) {
      const response = await grantByClient(appC, {
        badgeKey: 'ext-test',
        requestId: 'req-rate-limit-1',
        uid: USER_UID,
      });
      expect(response.statusCode, response.body).toBe(200);
    }

    const limited = await grantByClient(appC, { badgeKey: 'ext-test', requestId: 'req-rate-limit-1', uid: USER_UID });
    expect(limited.statusCode).toBe(429);
    const body = limited.json<{ error: { code: string; retryAfterSeconds?: number } }>();
    expect(body.error.code).toBe('GRANT_RATE_LIMIT');
    expect(body.error.retryAfterSeconds).toBeGreaterThan(0);

    // 其他应用不受影响
    const otherApp = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-rate-other', uid: USER_UID });
    expect(otherApp.statusCode, otherApp.body).toBe(200);
  });

  it('发放成功产生站内通知；幂等重放不重复通知', async () => {
    const where = { userId, type: 'BADGE_GRANTED', content: '恭喜获得勋章「外部测试勋章」' } as const;
    await waitFor(async () => (await prisma.notification.count({ where })) === 1);
    const notification = await prisma.notification.findFirst({ where });
    expect(notification).toMatchObject({ linkUrl: `/space/${USER_UID}?tab=badges`, readAt: null });
    // 令牌通道发放的勋章同样只有一条通知（前面多次幂等重复不叠加）
    expect(
      await prisma.notification.count({
        where: { userId, type: 'BADGE_GRANTED', content: '恭喜获得勋章「令牌通道勋章」' },
      }),
    ).toBe(1);

    // 同 requestId 重放：幂等回放且不新增通知
    const replay = await grantByClient(appA, { badgeKey: 'ext-test', requestId: 'req-00000001', uid: USER_UID });
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json<OpenBadgeGrantResponse>()).toMatchObject({ granted: false, duplicate: true });
    await sleep(100);
    expect(await prisma.notification.count({ where })).toBe(1);
  });
});