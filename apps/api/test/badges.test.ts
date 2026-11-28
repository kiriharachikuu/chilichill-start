import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { BadgeWallResponse } from '@spaceport/shared';
import { buildApp } from '../src/app';
import { HttpError } from '../src/lib/errors';
import { resetRateLimits } from '../src/lib/rate-limit';
import { prisma } from '../src/prisma';
import { grantBadge, grantRegisterBadges } from '../src/services/badges';
import { saveStoredRegistrationSettings } from '../src/services/registration-settings';

// 勋章发放服务回归：注册自动发放、两段式幂等、requestId 防重回放、
// 停用/不存在勋章拦截、并发发放唯一性、发放失败不阻断注册。
// 测试库由 db push 重建（无种子数据），所有勋章在 beforeAll 自建。

const REGISTER_EMAILS = ['badge-reg1@test.dev', 'badge-reg2@test.dev'];
const SERVICE_EMAIL = 'badge-service@test.dev';
const PASSWORD = 'correct-password-123';

const BADGE_IDS = ['badge-welcome', 'badge-test-ext', 'badge-test-off', 'badge-test-reg2', 'badge-test-reg-off'];

let app: FastifyInstance;
let serviceUserId: string;

async function register(email: string) {
  return app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { email, password: PASSWORD, nickname: '勋章测试员', agreedPolicy: true },
  });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  resetRateLimits();
  await saveStoredRegistrationSettings({ emailCodeRequired: false });

  await prisma.badge.deleteMany({ where: { id: { in: BADGE_IDS } } });
  await prisma.user.deleteMany({ where: { email: { in: [...REGISTER_EMAILS, SERVICE_EMAIL] } } });

  await prisma.badge.createMany({
    data: [
      { id: 'badge-welcome', key: 'welcome', name: '欢迎加入', icon: '🎉', conditionType: 'REGISTER' },
      { id: 'badge-test-ext', key: 'test-ext', name: '外部测试勋章', conditionType: 'EXTERNAL' },
      { id: 'badge-test-off', key: 'test-off', name: '停用勋章', conditionType: 'EXTERNAL', enabled: false },
      { id: 'badge-test-reg2', key: 'test-reg2', name: '第二注册勋章', conditionType: 'REGISTER', sortOrder: 1 },
      { id: 'badge-test-reg-off', key: 'test-reg-off', name: '停用注册勋章', conditionType: 'REGISTER', enabled: false },
    ],
  });

  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const user = await prisma.user.create({
    data: { email: SERVICE_EMAIL, nickname: '服务测试用户', passwordHash, uid: 900201 },
  });
  serviceUserId = user.id;
});

afterAll(async () => {
  resetRateLimits();
  await prisma.badge.deleteMany({ where: { id: { in: BADGE_IDS } } });
  await prisma.user.deleteMany({ where: { email: { in: [...REGISTER_EMAILS, SERVICE_EMAIL] } } });
  // 恢复默认注册设置，避免影响其他测试文件
  await saveStoredRegistrationSettings({ emailCodeRequired: true });
  await app.close();
  await prisma.$disconnect();
});

describe('注册自动发放', () => {
  it('注册成功自动获得全部启用的 REGISTER 勋章，停用的不发', async () => {
    const res = await register(REGISTER_EMAILS[0]);
    expect(res.statusCode, res.body).toBe(201);
    const { user } = res.json<{ user: { id: string } }>();

    const grants = await prisma.userBadge.findMany({ where: { userId: user.id } });
    const badgeIds = grants.map((grant) => grant.badgeId).sort();
    expect(badgeIds).toEqual(['badge-test-reg2', 'badge-welcome']);
    for (const grant of grants) {
      expect(grant.source).toBe('AUTO_REGISTER');
      expect(grant.actorType).toBe('SYSTEM');
    }

    const logs = await prisma.badgeGrantLog.findMany({ where: { userId: user.id } });
    expect(logs).toHaveLength(2);
    expect(logs.every((log) => log.outcome === 'GRANTED')).toBe(true);
  });

  it('发放失败不阻断注册（不存在的用户吞错只记日志）', async () => {
    await expect(grantRegisterBadges('no-such-user-id', app.log)).resolves.toBeUndefined();

    // 主流程仍正常：再注册一个用户成功
    const res = await register(REGISTER_EMAILS[1]);
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe('grantBadge 幂等', () => {
  it('重复发放返回 duplicate 且获取时间不变，仅一条 UserBadge', async () => {
    const first = await grantBadge({ badgeId: 'badge-test-ext', userId: serviceUserId, source: 'ADMIN', actorType: 'ADMIN' });
    expect(first.granted).toBe(true);
    expect(first.duplicate).toBe(false);

    const second = await grantBadge({ badgeId: 'badge-test-ext', userId: serviceUserId, source: 'ADMIN', actorType: 'ADMIN' });
    expect(second.granted).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.grantedAt).toBe(first.grantedAt);

    const count = await prisma.userBadge.count({ where: { badgeId: 'badge-test-ext', userId: serviceUserId } });
    expect(count).toBe(1);

    const logs = await prisma.badgeGrantLog.findMany({
      where: { badgeId: 'badge-test-ext', userId: serviceUserId },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((log) => log.outcome)).toEqual(['GRANTED', 'DUPLICATE']);
  });

  it('同应用同 requestId 重放直接回放 DUPLICATE，日志仅一条', async () => {
    const opts = {
      badgeKey: 'test-ext',
      userId: serviceUserId,
      source: 'EXTERNAL' as const,
      actorType: 'OAUTH_APP' as const,
      actorId: 'test-app-actor',
      requestId: 'req-replay-0001',
    };
    const first = await grantBadge(opts);
    // 前一个用例已发过该勋章 → 首次即 DUPLICATE，但 requestId 日志已落库
    expect(first.duplicate).toBe(true);

    const replay = await grantBadge(opts);
    expect(replay.granted).toBe(false);
    expect(replay.duplicate).toBe(true);
    expect(replay.grantedAt).toBe(first.grantedAt);

    const logs = await prisma.badgeGrantLog.findMany({
      where: { actorId: 'test-app-actor', requestId: 'req-replay-0001' },
    });
    expect(logs).toHaveLength(1);
  });

  it('并发发放同一勋章仅一次 GRANTED', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        grantBadge({ badgeKey: 'test-reg2', userId: serviceUserId, source: 'ADMIN', actorType: 'ADMIN' }),
      ),
    );
    expect(results.filter((result) => result.granted)).toHaveLength(1);
    expect(results.every((result) => result.grantedAt === results[0].grantedAt)).toBe(true);

    const count = await prisma.userBadge.count({ where: { badgeId: 'badge-test-reg2', userId: serviceUserId } });
    expect(count).toBe(1);
  });
});

describe('grantBadge 校验', () => {
  it('勋章不存在返回 404 BADGE_NOT_FOUND', async () => {
    const error = await grantBadge({ badgeKey: 'no-such-badge', userId: serviceUserId, source: 'ADMIN' }).catch((e) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(404);
    expect((error as HttpError).code).toBe('BADGE_NOT_FOUND');
  });

  it('停用勋章返回 400 BADGE_DISABLED', async () => {
    const error = await grantBadge({ badgeId: 'badge-test-off', userId: serviceUserId, source: 'ADMIN' }).catch((e) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(400);
    expect((error as HttpError).code).toBe('BADGE_DISABLED');
  });
});

describe('勋章墙路由', () => {
  const WALL_EMAIL = 'badge-wall@test.dev';
  // 避开服务用户 900201 与注册顺延取号（900202+）
  const WALL_UID = 900210;
  let wallUserId: string;
  let wallCookie: string;

  beforeAll(async () => {
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const user = await prisma.user.create({
      data: { email: WALL_EMAIL, nickname: '勋章墙用户', passwordHash, uid: WALL_UID },
    });
    wallUserId = user.id;
    await grantBadge({ badgeId: 'badge-welcome', userId: wallUserId, source: 'ADMIN', actorType: 'ADMIN' });

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: WALL_EMAIL, password: PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(200);
    wallCookie = res.cookies.find((entry) => entry.name === 'spaceport_token')?.value ?? '';
    expect(wallCookie).toBeTruthy();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: WALL_EMAIL } });
  });

  it('GET /api/me/badges 返回全部启用勋章，含未获得项与获得状态', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/me/badges',
      headers: { cookie: `spaceport_token=${wallCookie}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    const { items } = res.json<BadgeWallResponse>();
    // 启用勋章仅 welcome / test-ext / test-reg2，停用的不返回
    expect(items.map((item) => item.key).sort()).toEqual(['test-ext', 'test-reg2', 'welcome']);
    const welcome = items.find((item) => item.key === 'welcome');
    expect(welcome?.earned).toBe(true);
    expect(welcome?.grantedAt).toBeTruthy();
    const ext = items.find((item) => item.key === 'test-ext');
    expect(ext?.earned).toBe(false);
    expect(ext?.grantedAt).toBeNull();
  });

  it('未登录访问 /api/me/badges 返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me/badges' });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/users/uid/:uid/badges 仅返回已获得勋章且含获取时间', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/users/uid/${WALL_UID}/badges` });
    expect(res.statusCode, res.body).toBe(200);
    const { items } = res.json<BadgeWallResponse>();
    expect(items).toHaveLength(1);
    expect(items[0].key).toBe('welcome');
    expect(items[0].earned).toBe(true);
    expect(items[0].grantedAt).toBeTruthy();
  });

  it('封号用户公开勋章墙返回空列表', async () => {
    await prisma.user.update({ where: { id: wallUserId }, data: { bannedAt: new Date() } });
    const res = await app.inject({ method: 'GET', url: `/api/users/uid/${WALL_UID}/badges` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<BadgeWallResponse>().items).toHaveLength(0);
    await prisma.user.update({ where: { id: wallUserId }, data: { bannedAt: null } });
  });

  it('uid 非法返回 400，用户不存在返回 404', async () => {
    const bad = await app.inject({ method: 'GET', url: '/api/users/uid/abc/badges' });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({ method: 'GET', url: '/api/users/uid/999999/badges' });
    expect(missing.statusCode).toBe(404);
  });
});