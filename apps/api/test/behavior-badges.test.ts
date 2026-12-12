import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';
import { evaluateBehaviorBadgesInBackground } from '../src/services/badges';

// 行为达标勋章与关注动态通知集成测试：
// 后台阈值校验、投稿过审 / 获赞钩子、达标发放与幂等、停用不发、自赞跳过、
// FOLLOWED_NEW_WORK 粉丝通知、后台故障不阻断主流程。

const TEST_EMAILS = [
  'beh-admin@test.dev',
  'beh-author@test.dev',
  'beh-fan@test.dev',
  'beh-liker@test.dev',
  'beh-other@test.dev',
];
const TEST_IMAGE_URL_PREFIX = '/test/behavior/';
const BADGE_KEY_PREFIX = 'beh-';

interface TestUser {
  id: string;
  uid: number;
  nickname: string;
  role: string;
}

let app: FastifyInstance;
let admin: TestUser;
let author: TestUser; // 投稿作者 / 作品作者
let fan: TestUser; // 关注了 author
let liker: TestUser;
let other: TestUser; // 未关注 author
let subBadgeId: string; // SUBMISSION_COUNT 阈值 2
let likeBadgeId: string; // LIKES_RECEIVED 阈值 2
let disabledBadgeId: string; // SUBMISSION_COUNT 阈值 1 但停用
let firstImageId: string; // 第一条过审投稿生成的作品

const auth = (user: TestUser) => ({
  headers: { cookie: `spaceport_token=${app.jwt.sign({ sub: user.id, role: user.role, nickname: user.nickname })}` },
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error('waitFor 超时：后台任务未执行');
    }
    await sleep(20);
  }
}

function mockLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as FastifyBaseLogger;
}

async function createSubmission(title: string) {
  const submission = await prisma.submission.create({
    data: {
      submitterId: author.id,
      entityType: 'GALLERY',
      mode: 'CREATE',
      status: 'PENDING',
      payload: JSON.stringify({
        imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
        title,
        mediaType: 'PAINTING',
      }),
    },
    select: { id: true },
  });
  return submission.id;
}

async function approve(submissionId: string) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/admin/submissions/${submissionId}/approve`,
    payload: {},
    ...auth(admin),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().targetId as string;
}

const userBadgeCount = (userId: string, badgeId: string) =>
  prisma.userBadge.count({ where: { userId, badgeId } });

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { in: TEST_EMAILS } }, select: { id: true } });
  const ids = users.map((user) => user.id);
  const badges = await prisma.badge.findMany({
    where: { key: { startsWith: BADGE_KEY_PREFIX } },
    select: { id: true },
  });
  const badgeIds = badges.map((badge) => badge.id);
  await prisma.badgeGrantLog.deleteMany({
    where: { OR: [{ userId: { in: ids } }, { badgeId: { in: badgeIds } }] },
  });
  await prisma.userBadge.deleteMany({ where: { OR: [{ userId: { in: ids } }, { badgeId: { in: badgeIds } }] } });
  await prisma.badge.deleteMany({ where: { key: { startsWith: BADGE_KEY_PREFIX } } });
  await prisma.adminAuditLog.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.submission.deleteMany({ where: { submitterId: { in: ids } } });
  await prisma.galleryLike.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryComment.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.follow.deleteMany({ where: { OR: [{ followerId: { in: ids } }, { followeeId: { in: ids } }] } });
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await cleanup();

  const create = async (email: string, nickname: string, uid: number, role: 'USER' | 'ADMIN' = 'USER') =>
    (await prisma.user.create({
      data: { email, nickname, passwordHash: 'test-only', uid, role },
      select: { id: true, uid: true, nickname: true, role: true },
    })) as TestUser;

  admin = await create('beh-admin@test.dev', '行为管理员', 900360, 'ADMIN');
  author = await create('beh-author@test.dev', '行为作者', 900361);
  fan = await create('beh-fan@test.dev', '行为粉丝', 900362);
  liker = await create('beh-liker@test.dev', '行为点赞者', 900363);
  other = await create('beh-other@test.dev', '行为路人', 900364);

  await prisma.follow.create({ data: { followerId: fan.id, followeeId: author.id } });

  const subBadge = await prisma.badge.create({
    data: {
      key: 'beh-sub',
      name: '投稿达标勋章',
      conditionType: 'SUBMISSION_COUNT',
      conditionValue: 2,
      enabled: true,
    },
    select: { id: true },
  });
  subBadgeId = subBadge.id;
  const likeBadge = await prisma.badge.create({
    data: {
      key: 'beh-like',
      name: '获赞达标勋章',
      conditionType: 'LIKES_RECEIVED',
      conditionValue: 2,
      enabled: true,
    },
    select: { id: true },
  });
  likeBadgeId = likeBadge.id;
  const disabledBadge = await prisma.badge.create({
    data: {
      key: 'beh-off',
      name: '停用勋章',
      conditionType: 'SUBMISSION_COUNT',
      conditionValue: 1,
      enabled: false,
    },
    select: { id: true },
  });
  disabledBadgeId = disabledBadge.id;
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await prisma.$disconnect();
});

describe('后台行为类勋章阈值校验', () => {
  it('创建行为类勋章缺 conditionValue 返回 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/badges',
      payload: { key: 'beh-invalid', name: '缺阈值', conditionType: 'SUBMISSION_COUNT' },
      ...auth(admin),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('非行为类勋章 conditionValue 存 null；改为行为类且无阈值时 PATCH 400', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/badges',
      payload: { key: 'beh-ext', name: '外部勋章', conditionType: 'EXTERNAL', conditionValue: 5 },
      ...auth(admin),
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().item.conditionValue).toBeNull();

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/admin/badges/${created.json().item.id}`,
      payload: { conditionType: 'SUBMISSION_COUNT' },
      ...auth(admin),
    });
    expect(patched.statusCode).toBe(400);
    expect(patched.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });
});

describe('投稿过审钩子与达标发放', () => {
  it('未达标不发放：0 条过审投稿时评估无动作', async () => {
    evaluateBehaviorBadgesInBackground(author.id, 'SUBMISSION_APPROVED', mockLogger());
    await sleep(150);
    expect(await userBadgeCount(author.id, subBadgeId)).toBe(0);
    expect(await prisma.notification.count({ where: { userId: author.id, type: 'BADGE_GRANTED' } })).toBe(0);
  });

  it('第一条投稿过审：粉丝收到 FOLLOWED_NEW_WORK，非粉丝不收；1 条未达标不发勋章', async () => {
    const submissionId = await createSubmission('行为作品一');
    firstImageId = await approve(submissionId);
    expect(firstImageId).toBeTruthy();

    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: fan.id, type: 'FOLLOWED_NEW_WORK' } })) === 1,
    );
    const notification = await prisma.notification.findFirst({
      where: { userId: fan.id, type: 'FOLLOWED_NEW_WORK' },
    });
    expect(notification).toMatchObject({
      content: '行为作者 发布了新作品《行为作品一》',
      linkUrl: `/gallery?focus=${firstImageId}`,
    });
    await sleep(150);
    expect(await prisma.notification.count({ where: { userId: other.id, type: 'FOLLOWED_NEW_WORK' } })).toBe(0);
    // 阈值 2：过审 1 条不发；停用勋章（阈值 1）也不发
    expect(await userBadgeCount(author.id, subBadgeId)).toBe(0);
    expect(await userBadgeCount(author.id, disabledBadgeId)).toBe(0);
  });

  it('第二条投稿过审达标：自动发放并通知；来源 AUTO_BEHAVIOR / SYSTEM', async () => {
    const submissionId = await createSubmission('行为作品二');
    await approve(submissionId);

    await waitFor(async () => (await userBadgeCount(author.id, subBadgeId)) === 1);
    const grant = await prisma.userBadge.findFirst({ where: { userId: author.id, badgeId: subBadgeId } });
    expect(grant).toMatchObject({ source: 'AUTO_BEHAVIOR', actorType: 'SYSTEM' });

    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: author.id, type: 'BADGE_GRANTED' } })) === 1,
    );
    const notification = await prisma.notification.findFirst({
      where: { userId: author.id, type: 'BADGE_GRANTED' },
    });
    expect(notification).toMatchObject({
      content: '恭喜获得勋章「投稿达标勋章」',
      linkUrl: `/space/${author.uid}?tab=badges`,
    });
    // 第二条过审也给粉丝发动态
    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: fan.id, type: 'FOLLOWED_NEW_WORK' } })) === 2,
    );
  });

  it('重复评估幂等：不重复发放、不重复通知', async () => {
    evaluateBehaviorBadgesInBackground(author.id, 'SUBMISSION_APPROVED', mockLogger());
    await sleep(200);
    expect(await userBadgeCount(author.id, subBadgeId)).toBe(1);
    expect(await prisma.notification.count({ where: { userId: author.id, type: 'BADGE_GRANTED' } })).toBe(1);
  });
});

describe('获赞钩子', () => {
  it('他人点赞未达标不发；自赞达标也不触发评估；再获他人赞达标发放', async () => {
    // 他人第 1 赞：总数 1 < 2
    await app.inject({ method: 'POST', url: `/api/gallery/${firstImageId}/like`, ...auth(liker) });
    await sleep(150);
    expect(await userBadgeCount(author.id, likeBadgeId)).toBe(0);

    // 作者自赞：冗余计数到 2（达标）但自赞不触发评估
    await app.inject({ method: 'POST', url: `/api/gallery/${firstImageId}/like`, ...auth(author) });
    await sleep(150);
    expect(await userBadgeCount(author.id, likeBadgeId)).toBe(0);

    // 粉丝点赞：触发评估，总数 3 ≥ 2 → 发放
    await app.inject({ method: 'POST', url: `/api/gallery/${firstImageId}/like`, ...auth(fan) });
    await waitFor(async () => (await userBadgeCount(author.id, likeBadgeId)) === 1);
    const grant = await prisma.userBadge.findFirst({ where: { userId: author.id, badgeId: likeBadgeId } });
    expect(grant).toMatchObject({ source: 'AUTO_BEHAVIOR', actorType: 'SYSTEM' });
  });

  it('取消点赞不触发评估；点赞者不因他人获赞拿到勋章', async () => {
    await app.inject({ method: 'POST', url: `/api/gallery/${firstImageId}/like`, ...auth(liker) });
    await sleep(150);
    expect(await userBadgeCount(liker.id, likeBadgeId)).toBe(0);
    expect(await userBadgeCount(author.id, likeBadgeId)).toBe(1);
  });
});

describe('后台故障不阻断', () => {
  it('评估内部异常仅记日志不抛出', async () => {
    const log = mockLogger();
    const spy = vi.spyOn(prisma.badge, 'findMany').mockRejectedValueOnce(new Error('mock 故障'));
    try {
      expect(() =>
        evaluateBehaviorBadgesInBackground(author.id, 'SUBMISSION_APPROVED', log),
      ).not.toThrow();
      await waitFor(() => (log.error as ReturnType<typeof vi.fn>).mock.calls.length > 0);
      expect((log.error as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe('行为勋章评估失败');
    } finally {
      spy.mockRestore();
    }
    // 故障后再次评估恢复正常（幂等，不新增发放）
    evaluateBehaviorBadgesInBackground(author.id, 'SUBMISSION_APPROVED', mockLogger());
    await sleep(150);
    expect(await userBadgeCount(author.id, subBadgeId)).toBe(1);
  });
});
