import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { NOTIFICATION_TYPE_LABELS } from '@spaceport/shared';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';

// 关注关系集成测试：toggle、参数校验、通知、关注/粉丝列表分页、空间计数与 isFollowed。
// 鉴权为 cookie JWT：authenticate 仅验签不查库，测试直接用 app.jwt.sign 签发 token。

const TEST_EMAILS = ['follow-a@test.dev', 'follow-b@test.dev', 'follow-c@test.dev'];

interface TestUser {
  id: string;
  uid: number;
  nickname: string;
}

let app: FastifyInstance;
let userA: TestUser; // 关注者
let userB: TestUser; // 被关注者
let userC: TestUser; // 第二个被关注者

const auth = (user: TestUser) => ({
  headers: { cookie: `spaceport_token=${app.jwt.sign({ sub: user.id, role: 'USER', nickname: user.nickname })}` },
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 后台任务为 fire-and-forget：轮询等待条件成立（支持 async 条件查库）
async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error('waitFor 超时：后台任务未执行');
    }
    await sleep(20);
  }
}

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { in: TEST_EMAILS } }, select: { id: true } });
  const ids = users.map((user) => user.id);
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.follow.deleteMany({ where: { OR: [{ followerId: { in: ids } }, { followeeId: { in: ids } }] } });
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await cleanup();

  userA = await prisma.user.create({
    data: { email: 'follow-a@test.dev', nickname: '关注甲', passwordHash: 'test-only', uid: 900300 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
  userB = await prisma.user.create({
    data: { email: 'follow-b@test.dev', nickname: '关注乙', passwordHash: 'test-only', uid: 900301, bio: '乙的简介' },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
  userC = await prisma.user.create({
    data: { email: 'follow-c@test.dev', nickname: '关注丙', passwordHash: 'test-only', uid: 900302 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await prisma.$disconnect();
});

describe('关注 toggle 与校验', () => {
  it('未登录关注返回 401', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/users/${userB.uid}/follow` });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });

  it('非法 uid 返回 400 INVALID_UID', async () => {
    for (const uid of ['abc', '0', '-1']) {
      const res = await app.inject({ method: 'POST', url: `/api/users/${uid}/follow`, ...auth(userA) });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'INVALID_UID' } });
    }
  });

  it('不存在的用户返回 404', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/users/999999/follow', ...auth(userA) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('不能关注自己：400 BAD_REQUEST', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/users/${userA.uid}/follow`, ...auth(userA) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
  });

  it('首次关注：following=true 且对方收到 FOLLOW_RECEIVED 通知', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/users/${userB.uid}/follow`, ...auth(userA) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ following: true, followerCount: 1 });

    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: userB.id, type: 'FOLLOW_RECEIVED' } })) === 1,
    );
    const notification = await prisma.notification.findFirst({
      where: { userId: userB.id, type: 'FOLLOW_RECEIVED' },
    });
    expect(notification).toMatchObject({
      title: NOTIFICATION_TYPE_LABELS.FOLLOW_RECEIVED,
      content: '关注甲 关注了你',
      linkUrl: `/space/${userA.uid}`,
      readAt: null,
    });
  });

  it('再次调用取关：following=false，不新增通知', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/users/${userB.uid}/follow`, ...auth(userA) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ following: false, followerCount: 0 });
    await sleep(100);
    expect(await prisma.notification.count({ where: { userId: userB.id, type: 'FOLLOW_RECEIVED' } })).toBe(1);
  });
});

describe('关注 / 粉丝列表', () => {
  beforeAll(async () => {
    // 甲关注乙（更早）→ 甲关注丙（更晚）；乙回关甲
    await app.inject({ method: 'POST', url: `/api/users/${userB.uid}/follow`, ...auth(userA) });
    await sleep(15);
    await app.inject({ method: 'POST', url: `/api/users/${userC.uid}/follow`, ...auth(userA) });
    await app.inject({ method: 'POST', url: `/api/users/${userA.uid}/follow`, ...auth(userB) });
  });

  it('未登录访问列表返回 401', async () => {
    const following = await app.inject({ method: 'GET', url: '/api/users/me/following' });
    expect(following.statusCode).toBe(401);
    const followers = await app.inject({ method: 'GET', url: '/api/users/me/followers' });
    expect(followers.statusCode).toBe(401);
  });

  it('我的关注：按关注时间倒序，字段契约完整', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users/me/following', ...auth(userA) });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    expect(body.items).toHaveLength(2);
    // 后关注的丙排最前
    expect(body.items[0]).toMatchObject({ uid: userC.uid, nickname: '关注丙', avatarUrl: null, bio: '' });
    expect(body.items[1]).toMatchObject({ uid: userB.uid, nickname: '关注乙', bio: '乙的简介' });
    expect(new Date(body.items[0].followedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(body.items[1].followedAt).getTime(),
    );
  });

  it('我的粉丝：乙回关后甲有 1 个粉丝', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users/me/followers', ...auth(userA) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(1);
    expect(body.items[0]).toMatchObject({ uid: userB.uid, nickname: '关注乙' });
    expect(typeof body.items[0].followedAt).toBe('string');
  });

  it('分页：pageSize=1 第二页返回更早关注的乙', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/users/me/following',
      query: { page: '2', pageSize: '1' },
      ...auth(userA),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.page).toBe(2);
    expect(body.pageSize).toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].uid).toBe(userB.uid);
  });

  it('pageSize 超过上限 50 返回 400', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/users/me/following',
      query: { pageSize: '51' },
      ...auth(userA),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });
});

describe('个人空间关注计数与 isFollowed', () => {
  it('未登录视角：计数正确且 isFollowed=false，原结构不变', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/users/uid/${userB.uid}` });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    // 乙的粉丝：甲；乙的关注：甲（回关）
    expect(body.followerCount).toBe(1);
    expect(body.followingCount).toBe(1);
    expect(body.isFollowed).toBe(false);
    expect(body.user).toMatchObject({ uid: userB.uid, nickname: '关注乙' });
    expect(body.counts).toMatchObject({ groups: 0, sites: 0, gallery: 0 });
  });

  it('已关注视角 isFollowed=true；未关注他人视角 false', async () => {
    const followed = await app.inject({ method: 'GET', url: `/api/users/uid/${userB.uid}`, ...auth(userA) });
    expect(followed.json().isFollowed).toBe(true);
    const notFollowed = await app.inject({ method: 'GET', url: `/api/users/uid/${userB.uid}`, ...auth(userC) });
    expect(notFollowed.json().isFollowed).toBe(false);
    // 自己看自己恒为 false
    const self = await app.inject({ method: 'GET', url: `/api/users/uid/${userB.uid}`, ...auth(userB) });
    expect(self.json().isFollowed).toBe(false);
  });
});
