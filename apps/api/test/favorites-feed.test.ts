import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';

// 画廊收藏与关注动态流集成测试：收藏 toggle、我的收藏列表、favorited 回显、feed 过滤与排序。

const TEST_EMAILS = ['fav-a@test.dev', 'fav-b@test.dev', 'fav-c@test.dev'];
const TEST_IMAGE_URL_PREFIX = '/test/favfeed/';
const TITLE_TOKEN = '收藏流测试';

interface TestUser {
  id: string;
  uid: number;
  nickname: string;
}

let app: FastifyInstance;
let userA: TestUser; // 收藏者 / 关注者
let userB: TestUser; // 作者乙（2 张已发布 + 1 张未发布）
let userC: TestUser; // 作者丙（1 张已发布）
let imageB1Id: string; // 乙的较早作品
let imageB2Id: string; // 乙的较晚作品
let imageC1Id: string; // 丙的作品（创建最晚）
let hiddenImageId: string; // 乙的未发布作品

const auth = (user: TestUser) => ({
  headers: { cookie: `spaceport_token=${app.jwt.sign({ sub: user.id, role: 'USER', nickname: user.nickname })}` },
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function createImage(uploaderId: string, title: string, published = true) {
  const image = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title: `${TITLE_TOKEN}${title}`,
      published,
      uploaderId,
    },
    select: { id: true },
  });
  return image.id;
}

async function cleanup() {
  await prisma.galleryFavorite.deleteMany({
    where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } },
  });
  await prisma.galleryLike.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryComment.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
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
    data: { email: 'fav-a@test.dev', nickname: '收藏甲', passwordHash: 'test-only', uid: 900320 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
  userB = await prisma.user.create({
    data: { email: 'fav-b@test.dev', nickname: '作者乙', passwordHash: 'test-only', uid: 900321 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;
  userC = await prisma.user.create({
    data: { email: 'fav-c@test.dev', nickname: '作者丙', passwordHash: 'test-only', uid: 900322 },
    select: { id: true, uid: true, nickname: true },
  }) as TestUser;

  // 错开毫秒级创建时间，保证 feed 倒序断言稳定
  imageB1Id = await createImage(userB.id, '乙早');
  await sleep(15);
  imageB2Id = await createImage(userB.id, '乙晚');
  await sleep(15);
  imageC1Id = await createImage(userC.id, '丙');
  hiddenImageId = await createImage(userB.id, '未发布', false);
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await prisma.$disconnect();
});

describe('收藏 toggle', () => {
  it('未登录收藏返回 401', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/gallery/${imageB1Id}/favorite` });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });

  it('不存在 / 未发布作品收藏返回 404', async () => {
    const notExist = await app.inject({ method: 'POST', url: '/api/gallery/not-exist/favorite', ...auth(userA) });
    expect(notExist.statusCode).toBe(404);
    expect(notExist.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    const hidden = await app.inject({ method: 'POST', url: `/api/gallery/${hiddenImageId}/favorite`, ...auth(userA) });
    expect(hidden.statusCode).toBe(404);
  });

  it('首次收藏 favorited=true，再次调用取消 favorited=false', async () => {
    const first = await app.inject({ method: 'POST', url: `/api/gallery/${imageB1Id}/favorite`, ...auth(userA) });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ favorited: true });

    const second = await app.inject({ method: 'POST', url: `/api/gallery/${imageB1Id}/favorite`, ...auth(userA) });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ favorited: false });
    expect(await prisma.galleryFavorite.count({ where: { userId: userA.id, imageId: imageB1Id } })).toBe(0);
  });

  it('并发双击只产生一条收藏记录（唯一约束兜底）', async () => {
    const [first, second] = await Promise.all([
      app.inject({ method: 'POST', url: `/api/gallery/${imageB1Id}/favorite`, ...auth(userA) }),
      app.inject({ method: 'POST', url: `/api/gallery/${imageB1Id}/favorite`, ...auth(userA) }),
    ]);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    // 并发下最多一条记录；若两次请求被串行化为「新增+取消」，补一次收藏供后续用例使用
    const count = await prisma.galleryFavorite.count({ where: { userId: userA.id, imageId: imageB1Id } });
    expect(count).toBeLessThanOrEqual(1);
    if (count === 0) {
      await app.inject({ method: 'POST', url: `/api/gallery/${imageB1Id}/favorite`, ...auth(userA) });
    }
  });
});

describe('我的收藏列表', () => {
  beforeAll(async () => {
    // 上一组用例后甲已收藏乙早；再按时间先后收藏乙晚、丙
    await sleep(15);
    await app.inject({ method: 'POST', url: `/api/gallery/${imageB2Id}/favorite`, ...auth(userA) });
    await sleep(15);
    await app.inject({ method: 'POST', url: `/api/gallery/${imageC1Id}/favorite`, ...auth(userA) });
  });

  it('未登录访问返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users/me/favorites' });
    expect(res.statusCode).toBe(401);
  });

  it('结构与画廊列表一致：收藏时间倒序，pageSize 固定 35，含 favorited/liked', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users/me/favorites', ...auth(userA) });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(35);
    expect(body.hasMore).toBe(false);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([imageC1Id, imageB2Id, imageB1Id]);
    for (const item of body.items) {
      expect(item.favorited).toBe(true);
      expect(item.liked).toBe(false);
      expect(item.uploader).toBeTruthy();
    }
  });

  it('已下架作品不出现在收藏列表（即使存在收藏记录）', async () => {
    // 直接落库一条对未发布作品的收藏（绕过接口 404 拦截）
    await prisma.galleryFavorite.create({ data: { userId: userA.id, imageId: hiddenImageId } });
    const res = await app.inject({ method: 'GET', url: '/api/users/me/favorites', ...auth(userA) });
    expect(res.json().total).toBe(3);
    expect(res.json().items.map((item: { id: string }) => item.id)).not.toContain(hiddenImageId);
    await prisma.galleryFavorite.deleteMany({ where: { userId: userA.id, imageId: hiddenImageId } });
  });

  it('取消收藏后列表同步减少', async () => {
    await app.inject({ method: 'POST', url: `/api/gallery/${imageC1Id}/favorite`, ...auth(userA) });
    const res = await app.inject({ method: 'GET', url: '/api/users/me/favorites', ...auth(userA) });
    expect(res.json().total).toBe(2);
    expect(res.json().items.map((item: { id: string }) => item.id)).toEqual([imageB2Id, imageB1Id]);
    // 还原：重新收藏丙（后续 feed 用例断言 favorited）
    await sleep(15);
    await app.inject({ method: 'POST', url: `/api/gallery/${imageC1Id}/favorite`, ...auth(userA) });
  });
});

describe('画廊列表 / 详情 favorited 回显', () => {
  it('详情：收藏者 favorited=true，未登录 false', async () => {
    const mine = await app.inject({ method: 'GET', url: `/api/gallery/${imageB1Id}`, ...auth(userA) });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().item).toMatchObject({ favorited: true, liked: false });

    const anon = await app.inject({ method: 'GET', url: `/api/gallery/${imageB1Id}` });
    expect(anon.json().item.favorited).toBe(false);

    const other = await app.inject({ method: 'GET', url: `/api/gallery/${imageB1Id}`, ...auth(userB) });
    expect(other.json().item.favorited).toBe(false);
  });

  it('列表：收藏者视角命中作品 favorited=true', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gallery', query: { q: TITLE_TOKEN }, ...auth(userA) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    for (const item of body.items) {
      expect(item.favorited).toBe(true);
    }
  });
});

describe('关注动态流 feed', () => {
  it('未登录访问返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gallery/feed' });
    expect(res.statusCode).toBe(401);
  });

  it('无关注时返回空列表', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gallery/feed', ...auth(userC) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ items: [], total: 0, page: 1, pageSize: 35, hasMore: false });
  });

  it('关注后 feed 返回关注者已发布作品，按发布时间倒序，含用户态', async () => {
    await app.inject({ method: 'POST', url: `/api/users/${userB.uid}/follow`, ...auth(userA) });
    await app.inject({ method: 'POST', url: `/api/users/${userC.uid}/follow`, ...auth(userA) });

    const res = await app.inject({ method: 'GET', url: '/api/gallery/feed', ...auth(userA) });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.pageSize).toBe(35);
    expect(body.hasMore).toBe(false);
    // 创建时间倒序：丙 → 乙晚 → 乙早；未发布作品不出现
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([imageC1Id, imageB2Id, imageB1Id]);
    for (const item of body.items) {
      expect(item.favorited).toBe(true);
      expect(item.liked).toBe(false);
    }
  });

  it('取关后 feed 同步移除该作者作品', async () => {
    await app.inject({ method: 'POST', url: `/api/users/${userC.uid}/follow`, ...auth(userA) });
    const res = await app.inject({ method: 'GET', url: '/api/gallery/feed', ...auth(userA) });
    expect(res.json().total).toBe(2);
    expect(res.json().items.map((item: { id: string }) => item.id)).toEqual([imageB2Id, imageB1Id]);
  });

  it('feed 不包含未关注作者与自己的作品', async () => {
    // 甲自己发一张作品：feed 只含关注者（乙）的作品
    const ownImageId = await createImage(userA.id, '甲自发');
    const res = await app.inject({ method: 'GET', url: '/api/gallery/feed', ...auth(userA) });
    const ids = res.json().items.map((item: { id: string }) => item.id);
    expect(ids).not.toContain(ownImageId);
    expect(ids).not.toContain(imageC1Id);
    expect(res.json().total).toBe(2);
  });
});
