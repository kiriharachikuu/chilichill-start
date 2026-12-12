import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';

// 标签聚合页 /api/tags/:slug/overview 集成测试：三域计数、404 与画廊标签精确匹配

const TEST_IMAGE_URL_PREFIX = '/test/tags-overview/';
const TEST_SITE_URL_PREFIX = 'https://tags-overview.test/';
const GROUP_NAME_PREFIX = '标签聚合测试群';
const TAG_SLUG_PREFIX = 'test-overview-';
const slugA = `${TAG_SLUG_PREFIX}hetu-${randomUUID().slice(0, 8)}`;
const slugB = `${TAG_SLUG_PREFIX}hetuce-${randomUUID().slice(0, 8)}`;

let app: FastifyInstance;
let tagAId: string;
let tagBId: string;
let groupTaggedId: string; // 关联「贺图」
let groupOtherId: string; // 关联「贺图册」，不应出现在「贺图」聚合页
let siteTaggedId: string;
let galleryByNameId: string; // tags 存名称 '["贺图"]'
let galleryBySlugId: string; // tags 存 slug
let galleryOtherId: string; // tags '["贺图册"]'，不应被「贺图」命中
let galleryHiddenId: string; // 未发布

async function cleanup() {
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
  await prisma.site.deleteMany({ where: { url: { startsWith: TEST_SITE_URL_PREFIX } } });
  await prisma.group.deleteMany({ where: { name: { startsWith: GROUP_NAME_PREFIX } } });
  await prisma.tag.deleteMany({ where: { slug: { startsWith: TAG_SLUG_PREFIX } } });
}

async function createGalleryImage(tags: string[], published: boolean) {
  const image = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title: '标签聚合测试图',
      tags: JSON.stringify(tags),
      published,
    },
    select: { id: true },
  });
  return image.id;
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await cleanup();

  const tagA = await prisma.tag.create({
    data: { name: '贺图', slug: slugA, scope: 'BOTH', color: '#123456' },
    select: { id: true },
  });
  tagAId = tagA.id;
  const tagB = await prisma.tag.create({
    data: { name: '贺图册', slug: slugB, scope: 'BOTH' },
    select: { id: true },
  });
  tagBId = tagB.id;

  const groupTagged = await prisma.group.create({
    data: {
      name: `${GROUP_NAME_PREFIX}甲`,
      type: 'GENERAL',
      description: '标签聚合测试简介',
      published: true,
      tags: { create: { tagId: tagAId } },
    },
    select: { id: true },
  });
  groupTaggedId = groupTagged.id;

  const groupOther = await prisma.group.create({
    data: {
      name: `${GROUP_NAME_PREFIX}乙`,
      type: 'GENERAL',
      description: '标签聚合测试简介',
      published: true,
      tags: { create: { tagId: tagBId } },
    },
    select: { id: true },
  });
  groupOtherId = groupOther.id;

  // 未发布群即使打了标签也不计入
  await prisma.group.create({
    data: {
      name: `${GROUP_NAME_PREFIX}隐藏`,
      type: 'GENERAL',
      description: '未发布',
      published: false,
      tags: { create: { tagId: tagAId } },
    },
  });

  const siteTagged = await prisma.site.create({
    data: {
      title: '标签聚合测试站',
      url: `${TEST_SITE_URL_PREFIX}${randomUUID()}`,
      description: '',
      published: true,
      tags: { create: { tagId: tagAId } },
    },
    select: { id: true },
  });
  siteTaggedId = siteTagged.id;

  await prisma.site.create({
    data: {
      title: '标签聚合测试站隐藏',
      url: `${TEST_SITE_URL_PREFIX}${randomUUID()}`,
      description: '',
      published: false,
      tags: { create: { tagId: tagAId } },
    },
  });

  galleryByNameId = await createGalleryImage(['贺图'], true);
  galleryBySlugId = await createGalleryImage([slugA], true);
  galleryOtherId = await createGalleryImage(['贺图册'], true);
  galleryHiddenId = await createGalleryImage(['贺图'], false);
});

afterAll(async () => {
  await cleanup();
  await app.close();
  await prisma.$disconnect();
});

describe('标签聚合页 /api/tags/:slug/overview', () => {
  it('三域计数正确，返回标签信息与序列化内容', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/tags/${slugA}/overview` });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.tag).toEqual({ id: tagAId, name: '贺图', slug: slugA, color: '#123456', scope: 'BOTH' });

    expect(body.groups.total).toBe(1);
    expect(body.groups.items[0].id).toBe(groupTaggedId);
    expect(body.groups.items[0].tags.map((tag: { id: string }) => tag.id)).toContain(tagAId);

    expect(body.sites.total).toBe(1);
    expect(body.sites.items[0].id).toBe(siteTaggedId);

    // 画廊：名称命中 + slug 命中各 1；未发布与「贺图册」不计入
    expect(body.gallery.total).toBe(2);
    const galleryIds = body.gallery.items.map((item: { id: string }) => item.id);
    expect(galleryIds.sort()).toEqual([galleryByNameId, galleryBySlugId].sort());
    expect(body.gallery.items[0]).toMatchObject({ liked: false, likeCount: 0, published: true });
  });

  it('未知 slug 返回 404', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/tags/${TAG_SLUG_PREFIX}not-exist/overview` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('「贺图」不命中 tags 为「贺图册」的图（完整标签匹配）', async () => {
    const resA = await app.inject({ method: 'GET', url: `/api/tags/${slugA}/overview` });
    const idsA = resA.json().gallery.items.map((item: { id: string }) => item.id);
    expect(idsA).not.toContain(galleryOtherId);
    expect(idsA).not.toContain(galleryHiddenId);

    // 反向验证：「贺图册」聚合页只命中自己的图与群
    const resB = await app.inject({ method: 'GET', url: `/api/tags/${slugB}/overview` });
    expect(resB.statusCode).toBe(200);
    const bodyB = resB.json();
    expect(bodyB.gallery.total).toBe(1);
    expect(bodyB.gallery.items[0].id).toBe(galleryOtherId);
    expect(bodyB.groups.total).toBe(1);
    expect(bodyB.groups.items[0].id).toBe(groupOtherId);
    expect(bodyB.sites.total).toBe(0);
  });
});
