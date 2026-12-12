import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';

// 全站聚合搜索 /api/search 集成测试：四域命中、未发布过滤、参数校验与空结果结构

const TEST_IMAGE_URL_PREFIX = '/test/search/';
const TEST_SITE_URL_PREFIX = 'https://search.test/';
const GROUP_NAME_PREFIX = '聚合搜索测试群';
const ACTIVITY_TITLE_PREFIX = '聚合搜索测试活动';
// 随机关键词保证不受库内其他数据干扰，命中数可精确断言
const KEYWORD = `聚合词${randomUUID().slice(0, 8)}`;

let app: FastifyInstance;
let groupAId: string; // 名称命中，头像 + 二维码都有
let groupBId: string; // 简介命中，仅二维码（coverUrl 兜底）
let hiddenGroupId: string;
let siteId: string;
let siteUrl: string;
let hiddenSiteId: string;
let galleryId: string;
let galleryImageUrl: string;
let hiddenGalleryId: string;
let activityId: string;
let hiddenActivityId: string;

async function cleanup() {
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
  await prisma.site.deleteMany({ where: { url: { startsWith: TEST_SITE_URL_PREFIX } } });
  await prisma.group.deleteMany({ where: { name: { startsWith: GROUP_NAME_PREFIX } } });
  await prisma.activity.deleteMany({ where: { title: { startsWith: ACTIVITY_TITLE_PREFIX } } });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await cleanup();

  const groupA = await prisma.group.create({
    data: {
      name: `${GROUP_NAME_PREFIX}甲·${KEYWORD}`,
      type: 'GENERAL',
      description: '聚合搜索测试简介',
      avatarUrl: `${TEST_IMAGE_URL_PREFIX}avatar.png`,
      qrcodeUrl: `${TEST_IMAGE_URL_PREFIX}qr-a.png`,
      published: true,
    },
    select: { id: true },
  });
  groupAId = groupA.id;

  const groupB = await prisma.group.create({
    data: {
      name: `${GROUP_NAME_PREFIX}乙`,
      type: 'GENERAL',
      description: `简介含${KEYWORD}`,
      qrcodeUrl: `${TEST_IMAGE_URL_PREFIX}qr-b.png`,
      published: true,
    },
    select: { id: true },
  });
  groupBId = groupB.id;

  const hiddenGroup = await prisma.group.create({
    data: { name: `${GROUP_NAME_PREFIX}隐藏·${KEYWORD}`, type: 'GENERAL', description: '未发布', published: false },
    select: { id: true },
  });
  hiddenGroupId = hiddenGroup.id;

  siteUrl = `${TEST_SITE_URL_PREFIX}${randomUUID()}`;
  const site = await prisma.site.create({
    data: {
      title: `聚合搜索测试站·${KEYWORD}`,
      url: siteUrl,
      description: '',
      coverUrl: `${TEST_IMAGE_URL_PREFIX}cover.png`,
      published: true,
    },
    select: { id: true },
  });
  siteId = site.id;

  const hiddenSite = await prisma.site.create({
    data: {
      title: `聚合搜索测试站隐藏·${KEYWORD}`,
      url: `${TEST_SITE_URL_PREFIX}${randomUUID()}`,
      description: '',
      published: false,
    },
    select: { id: true },
  });
  hiddenSiteId = hiddenSite.id;

  galleryImageUrl = `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`;
  const gallery = await prisma.galleryImage.create({
    data: {
      imageUrl: galleryImageUrl,
      title: `聚合搜索测试图·${KEYWORD}`,
      // 冗余点赞数与点赞表故意不一致：搜索应直接读冗余字段
      likeCount: 3,
      published: true,
    },
    select: { id: true },
  });
  galleryId = gallery.id;

  const hiddenGallery = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title: `聚合搜索测试图隐藏·${KEYWORD}`,
      published: false,
    },
    select: { id: true },
  });
  hiddenGalleryId = hiddenGallery.id;

  const activity = await prisma.activity.create({
    data: {
      title: `${ACTIVITY_TITLE_PREFIX}·${KEYWORD}`,
      description: '活动简介',
      coverUrl: `${TEST_IMAGE_URL_PREFIX}activity.png`,
      linkUrl: `${TEST_SITE_URL_PREFIX}activity`,
      published: true,
    },
    select: { id: true },
  });
  activityId = activity.id;

  const hiddenActivity = await prisma.activity.create({
    data: { title: `${ACTIVITY_TITLE_PREFIX}隐藏·${KEYWORD}`, published: false },
    select: { id: true },
  });
  hiddenActivityId = hiddenActivity.id;
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await prisma.$disconnect();
});

describe('聚合搜索 /api/search', () => {
  it('四域各返回命中卡片与总数，未发布内容不出现', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search', query: { q: KEYWORD } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.query).toBe(KEYWORD);

    // 群：甲名称命中 + 乙简介命中，按创建时间倒序（乙在前）
    expect(body.domains.groups.total).toBe(2);
    expect(body.domains.groups.items.map((item: { id: string }) => item.id)).toEqual([groupBId, groupAId]);
    const groupAItem = body.domains.groups.items.find((item: { id: string }) => item.id === groupAId);
    expect(groupAItem).toEqual({
      id: groupAId,
      name: `${GROUP_NAME_PREFIX}甲·${KEYWORD}`,
      groupNumber: null,
      regionCode: null,
      coverUrl: `${TEST_IMAGE_URL_PREFIX}avatar.png`,
    });
    // 无头像时 coverUrl 用二维码兜底
    const groupBItem = body.domains.groups.items.find((item: { id: string }) => item.id === groupBId);
    expect(groupBItem.coverUrl).toBe(`${TEST_IMAGE_URL_PREFIX}qr-b.png`);

    expect(body.domains.sites.total).toBe(1);
    expect(body.domains.sites.items[0]).toEqual({
      id: siteId,
      title: `聚合搜索测试站·${KEYWORD}`,
      url: siteUrl,
      coverUrl: `${TEST_IMAGE_URL_PREFIX}cover.png`,
    });

    expect(body.domains.gallery.total).toBe(1);
    expect(body.domains.gallery.items[0]).toEqual({
      id: galleryId,
      title: `聚合搜索测试图·${KEYWORD}`,
      imageUrl: galleryImageUrl,
      likeCount: 3,
    });

    expect(body.domains.activities.total).toBe(1);
    expect(body.domains.activities.items[0]).toEqual({
      id: activityId,
      title: `${ACTIVITY_TITLE_PREFIX}·${KEYWORD}`,
      coverUrl: `${TEST_IMAGE_URL_PREFIX}activity.png`,
      description: '活动简介',
      linkUrl: `${TEST_SITE_URL_PREFIX}activity`,
    });

    // 未发布内容不出现在任何域
    const allIds = Object.values(body.domains).flatMap((domain) =>
      (domain as { items: { id: string }[] }).items.map((item) => item.id),
    );
    for (const hiddenId of [hiddenGroupId, hiddenSiteId, hiddenGalleryId, hiddenActivityId]) {
      expect(allIds).not.toContain(hiddenId);
    }
  });

  it('关键词两端空白被裁剪', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search', query: { q: `  ${KEYWORD}  ` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().query).toBe(KEYWORD);
    expect(res.json().domains.gallery.total).toBe(1);
  });

  it('limit 限制每域返回条数但 total 为全量命中数', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search', query: { q: KEYWORD, limit: '1' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.domains.groups.total).toBe(2);
    expect(body.domains.groups.items).toHaveLength(1);
    expect(body.domains.sites.items).toHaveLength(1);
  });

  it('q 缺失 / 空白 / 超长返回 400', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/search' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const blank = await app.inject({ method: 'GET', url: '/api/search', query: { q: '   ' } });
    expect(blank.statusCode).toBe(400);

    const tooLong = await app.inject({ method: 'GET', url: '/api/search', query: { q: '词'.repeat(51) } });
    expect(tooLong.statusCode).toBe(400);
  });

  it('limit 越界返回 400', async () => {
    const zero = await app.inject({ method: 'GET', url: '/api/search', query: { q: KEYWORD, limit: '0' } });
    expect(zero.statusCode).toBe(400);
    const over = await app.inject({ method: 'GET', url: '/api/search', query: { q: KEYWORD, limit: '11' } });
    expect(over.statusCode).toBe(400);
  });

  it('无命中时返回 200 与四域空结构', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search', query: { q: `无命中${randomUUID()}` } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    for (const domain of ['groups', 'sites', 'gallery', 'activities']) {
      expect(body.domains[domain]).toEqual({ total: 0, items: [] });
    }
  });
});
