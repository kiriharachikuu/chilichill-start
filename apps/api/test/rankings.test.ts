import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { NOTIFICATION_TYPE_LABELS } from '@spaceport/shared';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';
import { generateRankingSnapshots, rankingPeriodRange } from '../src/services/gallery-rankings';

// 画廊榜单集成测试：周期计算（上海时区）、快照生成与幂等重跑、首次进榜通知、下架过滤、API 契约。
// 快照直接调用 generateRankingSnapshots 生成（与每日 cron / 回填脚本同一入口）。

const TEST_EMAILS = ['rank-a@test.dev', 'rank-b@test.dev', 'rank-c@test.dev', 'rank-d@test.dev'];
const TEST_IMAGE_URL_PREFIX = '/test/rankings/';

interface TestUser {
  id: string;
  uid: number;
  nickname: string;
}

let app: FastifyInstance;
let author: TestUser; // 上榜作品作者
let likerB: TestUser;
let likerC: TestUser;
let likerD: TestUser;
let hotImageId: string; // 周期内 3 赞
let warmImageId: string; // 周期内 1 赞（另有 1 条周期外旧赞）
let hiddenImageId: string; // 未发布（点赞不计入榜单）
let now: Date;

const auth = (user: TestUser) => ({
  headers: { cookie: `spaceport_token=${app.jwt.sign({ sub: user.id, role: 'USER', nickname: user.nickname })}` },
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

async function createImage(title: string, published = true) {
  const image = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title,
      published,
      uploaderId: author.id,
    },
    select: { id: true },
  });
  return image.id;
}

async function cleanup() {
  // 快照表仅本测试文件涉及，可全量清理
  await prisma.galleryRankingSnapshot.deleteMany({});
  await prisma.galleryLike.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryComment.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
  const users = await prisma.user.findMany({ where: { email: { in: TEST_EMAILS } }, select: { id: true } });
  const ids = users.map((user) => user.id);
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await cleanup();
  now = new Date();

  author = await prisma.user.create({
    data: { email: 'rank-a@test.dev', nickname: '榜单作者', passwordHash: 'test-only', uid: 900340 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
  likerB = await prisma.user.create({
    data: { email: 'rank-b@test.dev', nickname: '点赞乙', passwordHash: 'test-only', uid: 900341 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
  likerC = await prisma.user.create({
    data: { email: 'rank-c@test.dev', nickname: '点赞丙', passwordHash: 'test-only', uid: 900342 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
  likerD = await prisma.user.create({
    data: { email: 'rank-d@test.dev', nickname: '点赞丁', passwordHash: 'test-only', uid: 900343 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;

  hotImageId = await createImage('榜单热图');
  warmImageId = await createImage('榜单温图');
  hiddenImageId = await createImage('榜单未发布', false);

  // 周期内点赞：热图 3 赞、温图 1 赞；未发布图 1 赞（不计入）
  await prisma.galleryLike.createMany({
    data: [
      { imageId: hotImageId, userId: likerB.id },
      { imageId: hotImageId, userId: likerC.id },
      { imageId: hotImageId, userId: likerD.id },
      { imageId: warmImageId, userId: likerB.id },
      { imageId: hiddenImageId, userId: likerB.id },
    ],
  });
  // 周期外旧赞（40 天前）：不计入周榜 / 月榜
  await prisma.galleryLike.create({
    data: { imageId: warmImageId, userId: likerC.id, createdAt: new Date(now.getTime() - 40 * 24 * 3600_000) },
  });
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await prisma.$disconnect();
});

describe('周期计算（上海时区）', () => {
  it('周榜：ISO 周周四定周，周一 00:00（UTC+8）为起点', () => {
    // 2026-12-12（周六）属 ISO 2026-W50，周一为 2026-12-07
    const weekly = rankingPeriodRange('WEEKLY', new Date('2026-12-12T10:00:00+08:00'));
    expect(weekly.periodKey).toBe('2026-W50');
    expect(weekly.start.toISOString()).toBe('2026-12-06T16:00:00.000Z');
  });

  it('月榜：本月 1 日 00:00（UTC+8）为起点', () => {
    const monthly = rankingPeriodRange('MONTHLY', new Date('2026-12-12T10:00:00+08:00'));
    expect(monthly.periodKey).toBe('2026-12');
    expect(monthly.start.toISOString()).toBe('2026-11-30T16:00:00.000Z');
  });

  it('周边界按上海时间切换：UTC 周日 16:00 前后分属两周', () => {
    // UTC 2026-12-06 15:59:59 = 上海周日 23:59:59 → W49
    const before = rankingPeriodRange('WEEKLY', new Date('2026-12-06T15:59:59Z'));
    expect(before.periodKey).toBe('2026-W49');
    // UTC 2026-12-06 16:00:00 = 上海周一 00:00:00 → W50
    const after = rankingPeriodRange('WEEKLY', new Date('2026-12-06T16:00:00Z'));
    expect(after.periodKey).toBe('2026-W50');
  });

  it('跨年 ISO 周：2027-01-01（周五）归属 2026-W53', () => {
    const range = rankingPeriodRange('WEEKLY', new Date('2027-01-01T12:00:00+08:00'));
    expect(range.periodKey).toBe('2026-W53');
  });
});

describe('榜单 API 与快照生成', () => {
  it('无快照时返回空响应：periodKey/generatedAt 为 null，items 为空', async () => {
    const weekly = await app.inject({ method: 'GET', url: '/api/gallery/rankings' });
    expect(weekly.statusCode, weekly.body).toBe(200);
    expect(weekly.json()).toEqual({ period: 'WEEKLY', periodKey: null, generatedAt: null, items: [] });

    const monthly = await app.inject({ method: 'GET', url: '/api/gallery/rankings', query: { period: 'monthly' } });
    expect(monthly.json()).toEqual({ period: 'MONTHLY', periodKey: null, generatedAt: null, items: [] });
  });

  it('非法 period 返回 400', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gallery/rankings', query: { period: 'daily' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('生成快照：周期内赞数降序，未发布与周期外点赞不计入', async () => {
    const log = mockLogger();
    await generateRankingSnapshots(log, now);
    expect((log.error as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);

    const { periodKey } = rankingPeriodRange('WEEKLY', now);
    const weekly = await app.inject({ method: 'GET', url: '/api/gallery/rankings' });
    expect(weekly.statusCode).toBe(200);
    const body = weekly.json();
    expect(body.period).toBe('WEEKLY');
    expect(body.periodKey).toBe(periodKey);
    expect(typeof body.generatedAt).toBe('string');
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({ rank: 1, likeCount: 3 });
    expect(body.items[0].image.id).toBe(hotImageId);
    expect(body.items[1]).toMatchObject({ rank: 2, likeCount: 1 });
    expect(body.items[1].image.id).toBe(warmImageId);
    // 作品项为画廊列表同构（含 uploader 与用户态字段）
    expect(body.items[0].image.uploader).toMatchObject({ uid: author.uid });
    expect(body.items[0].image.favorited).toBe(false);

    const monthly = await app.inject({ method: 'GET', url: '/api/gallery/rankings', query: { period: 'monthly' } });
    const monthlyBody = monthly.json();
    expect(monthlyBody.period).toBe('MONTHLY');
    expect(monthlyBody.periodKey).toBe(rankingPeriodRange('MONTHLY', now).periodKey);
    expect(monthlyBody.items.map((item: { image: { id: string } }) => item.image.id)).toEqual([
      hotImageId,
      warmImageId,
    ]);
  });

  it('首次进榜（top10）通知作者：周榜 + 月榜各一条/作品；点赞者不收', async () => {
    // 2 张作品 × 2 个周期 = 4 条 RANKING_ENTERED
    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: author.id, type: 'RANKING_ENTERED' } })) === 4,
    );
    const first = await prisma.notification.findFirst({
      where: { userId: author.id, type: 'RANKING_ENTERED', content: { contains: '周榜第 1 名' } },
    });
    expect(first).toMatchObject({
      title: NOTIFICATION_TYPE_LABELS.RANKING_ENTERED,
      content: '你的作品《榜单热图》登上周榜第 1 名',
      linkUrl: `/gallery?focus=${hotImageId}`,
    });
    expect(
      await prisma.notification.count({
        where: { userId: author.id, type: 'RANKING_ENTERED', content: { contains: '月榜第 1 名' } },
      }),
    ).toBe(1);
    for (const liker of [likerB, likerC, likerD]) {
      expect(await prisma.notification.count({ where: { userId: liker.id, type: 'RANKING_ENTERED' } })).toBe(0);
    }
  });

  it('幂等重跑：快照先删后写数量不变，不重复发进榜通知', async () => {
    await generateRankingSnapshots(mockLogger(), now);
    expect(await prisma.galleryRankingSnapshot.count({})).toBe(4); // 周 2 + 月 2
    await sleep(150);
    expect(await prisma.notification.count({ where: { userId: author.id, type: 'RANKING_ENTERED' } })).toBe(4);

    const weekly = await app.inject({ method: 'GET', url: '/api/gallery/rankings' });
    expect(weekly.json().items).toHaveLength(2);
    expect(weekly.json().items[0]).toMatchObject({ rank: 1, likeCount: 3 });
  });

  it('快照生成后下架的作品不再展示，其余排名保留', async () => {
    await prisma.galleryImage.update({ where: { id: warmImageId }, data: { published: false } });
    const res = await app.inject({ method: 'GET', url: '/api/gallery/rankings' });
    const body = res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ rank: 1, likeCount: 3 });
    expect(body.items[0].image.id).toBe(hotImageId);
    // 还原
    await prisma.galleryImage.update({ where: { id: warmImageId }, data: { published: true } });
  });

  it('登录视角回显 liked：点赞过的作品 liked=true', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gallery/rankings', ...auth(likerB) });
    expect(res.statusCode).toBe(200);
    expect(res.json().items[0].image.liked).toBe(true);
    const anon = await app.inject({ method: 'GET', url: '/api/gallery/rankings' });
    expect(anon.json().items[0].image.liked).toBe(false);
  });
});
