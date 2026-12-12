import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import type { OpenGalleryItem, OpenGroupItem, OpenListResponse, OpenSiteItem } from '@spaceport/shared';
import { buildApp } from '../src/app';
import { resetRateLimits } from '../src/lib/rate-limit';
import { prisma } from '../src/prisma';
import { generateClientCredentials } from '../src/services/oauth';

// 开放平台只读数据接口集成测试：应用凭证鉴权、只返回已发布内容、
// 字段白名单（不泄露内部字段）、筛选/排序/分页、非法参数与按应用限流。

const USER_EMAIL = 'open-data@test.dev';
const USER_UID = 900301;
const PASSWORD = 'Passw0rd!test';
const TAG_A_SLUG = 'open-data-a';
const TAG_B_SLUG = 'open-data-b';

describe('开放平台只读数据接口', () => {
  let app: FastifyInstance;
  let userId: string;
  let mainApp: { id: string; clientId: string; clientSecret: string };
  let disabledApp: { id: string; clientId: string; clientSecret: string };
  let limiterApp: { id: string; clientId: string; clientSecret: string };
  let g1Id: string;
  let g3Id: string;
  let s1Id: string;
  let i1Id: string;
  let i2Id: string;
  const groupIds: string[] = [];
  const siteIds: string[] = [];
  const imageIds: string[] = [];
  const tagIds: string[] = [];

  const createOAuthApp = async (name: string, status: 'ACTIVE' | 'DISABLED') => {
    const { clientId, clientSecret, clientSecretHash } = generateClientCredentials();
    const record = await prisma.oAuthApp.create({
      data: {
        name,
        clientId,
        clientSecretHash,
        redirectUris: JSON.stringify(['https://open-data.example.com/callback']),
        status,
        createdById: userId,
      },
    });
    return { id: record.id, clientId, clientSecret };
  };

  const getData = (
    url: string,
    query?: Record<string, string>,
    client: { clientId: string; clientSecret: string } = mainApp,
  ) =>
    app.inject({
      method: 'GET',
      url,
      query,
      headers: { 'x-client-id': client.clientId, 'x-client-secret': client.clientSecret },
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    resetRateLimits();

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const user = await prisma.user.create({
      data: {
        email: USER_EMAIL,
        nickname: '开放数据上传者',
        passwordHash,
        uid: USER_UID,
        avatarUrl: 'https://img.test/avatar.png',
      },
    });
    userId = user.id;

    mainApp = await createOAuthApp('开放数据应用', 'ACTIVE');
    disabledApp = await createOAuthApp('禁用数据应用', 'DISABLED');
    limiterApp = await createOAuthApp('限流数据应用', 'ACTIVE');

    const tagA = await prisma.tag.create({
      data: { name: '开放标签', slug: TAG_A_SLUG, scope: 'BOTH' },
    });
    const tagB = await prisma.tag.create({
      data: { name: '其他标签', slug: TAG_B_SLUG, scope: 'BOTH' },
    });
    tagIds.push(tagA.id, tagB.id);

    const g1 = await prisma.group.create({
      data: {
        name: '开放测试群',
        platform: 'QQ',
        groupNumber: '987654321',
        type: 'REGION',
        regionCode: 'EAST',
        regionName: '华东',
        province: '上海市',
        city: '市辖区',
        description: '关键词Alpha 测试群',
        joinUrl: 'https://jq.qq.com/test',
        uploaderId: userId,
        published: true,
        createdAt: new Date('2026-12-02T00:00:00Z'),
        tags: { create: [{ tagId: tagA.id }] },
      },
    });
    const g2 = await prisma.group.create({
      data: {
        name: '未发布群',
        type: 'GENERAL',
        description: '隐藏内容',
        published: false,
        createdAt: new Date('2026-12-03T00:00:00Z'),
      },
    });
    const g3 = await prisma.group.create({
      data: {
        name: '综合交流群',
        type: 'GENERAL',
        description: '普通描述',
        published: true,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        tags: { create: [{ tagId: tagB.id }] },
      },
    });
    g1Id = g1.id;
    g3Id = g3.id;
    groupIds.push(g1.id, g2.id, g3.id);

    const s1 = await prisma.site.create({
      data: {
        title: '开放站点',
        url: 'https://open-site.test/home',
        description: '站点描述Beta',
        published: true,
        createdAt: new Date('2026-12-02T00:00:00Z'),
        tags: { create: [{ tagId: tagA.id }] },
      },
    });
    const s2 = await prisma.site.create({
      data: {
        title: '隐藏站点',
        url: 'https://hidden-site.test/',
        description: '隐藏内容',
        published: false,
      },
    });
    const s3 = await prisma.site.create({
      data: {
        title: '普通站点',
        url: 'https://plain-site.test/',
        description: '普通描述',
        published: true,
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    });
    s1Id = s1.id;
    siteIds.push(s1.id, s2.id, s3.id);

    const i1 = await prisma.galleryImage.create({
      data: {
        imageUrl: 'https://img.test/1.png',
        title: '绘画作品',
        mediaType: 'PAINTING',
        imageWidth: 800,
        imageHeight: 600,
        description: '作品描述',
        tags: JSON.stringify(['开放标签', '贺图']),
        likeCount: 5,
        uploaderId: userId,
        published: true,
        createdAt: new Date('2026-12-02T00:00:00Z'),
      },
    });
    const i2 = await prisma.galleryImage.create({
      data: {
        imageUrl: 'https://img.test/2.png',
        title: '摄影作品',
        mediaType: 'PHOTOGRAPHY',
        tags: JSON.stringify(['贺图册']),
        likeCount: 10,
        published: true,
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    });
    const i3 = await prisma.galleryImage.create({
      data: {
        imageUrl: 'https://img.test/3.png',
        title: '未发布作品',
        likeCount: 99,
        published: false,
      },
    });
    i1Id = i1.id;
    i2Id = i2.id;
    imageIds.push(i1.id, i2.id, i3.id);
  });

  afterAll(async () => {
    resetRateLimits();
    // 关联表（GroupTag/SiteTag/UserBadge 等）随主记录级联清理
    await prisma.galleryImage.deleteMany({ where: { id: { in: imageIds } } });
    await prisma.group.deleteMany({ where: { id: { in: groupIds } } });
    await prisma.site.deleteMany({ where: { id: { in: siteIds } } });
    await prisma.tag.deleteMany({ where: { id: { in: tagIds } } });
    await prisma.oAuthApp.deleteMany({
      where: { id: { in: [mainApp.id, disabledApp.id, limiterApp.id] } },
    });
    await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
    await prisma.$disconnect();
  });

  it('groups 只返回已发布内容，字段白名单且按创建时间倒序', async () => {
    const res = await getData('/api/open/groups');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as OpenListResponse<OpenGroupItem>;
    expect(body.total).toBe(2);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    expect(body.items.map((item) => item.id)).toEqual([g1Id, g3Id]);
    expect(body.items[0]).toMatchObject({
      name: '开放测试群',
      platform: 'QQ',
      groupNumber: '987654321',
      type: 'REGION',
      regionCode: 'EAST',
      regionName: '华东',
      joinUrl: 'https://jq.qq.com/test',
      tags: ['开放标签'],
    });
    expect(Number.isNaN(Date.parse(body.items[0].createdAt))).toBe(false);
    // 内部字段不外泄
    for (const secret of ['email', 'passwordHash', 'uploaderId', 'purpose', 'published', 'school', 'updatedAt']) {
      expect(res.body).not.toContain(secret);
    }
  });

  it('groups 支持大区与类型筛选', async () => {
    const byRegion = await getData('/api/open/groups', { regionCode: 'EAST' });
    expect(byRegion.statusCode, byRegion.body).toBe(200);
    const regionBody = byRegion.json() as OpenListResponse<OpenGroupItem>;
    expect(regionBody.total).toBe(1);
    expect(regionBody.items[0].id).toBe(g1Id);

    const byType = await getData('/api/open/groups', { type: 'GENERAL' });
    expect(byType.statusCode, byType.body).toBe(200);
    const typeBody = byType.json() as OpenListResponse<OpenGroupItem>;
    expect(typeBody.total).toBe(1);
    expect(typeBody.items[0].id).toBe(g3Id);
  });

  it('groups 标签按 slug 筛选，未知 slug 返回空列表', async () => {
    const res = await getData('/api/open/groups', { tag: TAG_A_SLUG });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as OpenListResponse<OpenGroupItem>;
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe(g1Id);

    const unknown = await getData('/api/open/groups', { tag: 'no-such-tag' });
    expect(unknown.statusCode, unknown.body).toBe(200);
    expect((unknown.json() as OpenListResponse<OpenGroupItem>).total).toBe(0);
  });

  it('groups 关键词命中名称/群号/描述', async () => {
    const byDescription = await getData('/api/open/groups', { q: 'Alpha' });
    expect((byDescription.json() as OpenListResponse<OpenGroupItem>).items.map((item) => item.id)).toEqual([g1Id]);

    const byNumber = await getData('/api/open/groups', { q: '987654321' });
    expect((byNumber.json() as OpenListResponse<OpenGroupItem>).items.map((item) => item.id)).toEqual([g1Id]);

    const byName = await getData('/api/open/groups', { q: '综合' });
    expect((byName.json() as OpenListResponse<OpenGroupItem>).items.map((item) => item.id)).toEqual([g3Id]);
  });

  it('groups 分页：page=2&pageSize=1 返回第二条且 total 不变', async () => {
    const res = await getData('/api/open/groups', { page: '2', pageSize: '1' });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as OpenListResponse<OpenGroupItem>;
    expect(body.total).toBe(2);
    expect(body.page).toBe(2);
    expect(body.pageSize).toBe(1);
    expect(body.items.map((item) => item.id)).toEqual([g3Id]);
  });

  it('sites 只返回已发布内容，支持标签与关键词筛选', async () => {
    const res = await getData('/api/open/sites');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as OpenListResponse<OpenSiteItem>;
    expect(body.total).toBe(2);
    expect(body.items[0]).toMatchObject({
      id: s1Id,
      title: '开放站点',
      url: 'https://open-site.test/home',
      tags: ['开放标签'],
    });
    for (const secret of ['email', 'passwordHash', 'uploaderId', 'published', 'updatedAt']) {
      expect(res.body).not.toContain(secret);
    }

    const byTag = await getData('/api/open/sites', { tag: TAG_A_SLUG });
    expect((byTag.json() as OpenListResponse<OpenSiteItem>).items.map((item) => item.id)).toEqual([s1Id]);

    const byUrl = await getData('/api/open/sites', { q: 'open-site' });
    expect((byUrl.json() as OpenListResponse<OpenSiteItem>).items.map((item) => item.id)).toEqual([s1Id]);
  });

  it('gallery 默认热门排序，仅已发布，uploader 为公开白名单', async () => {
    const res = await getData('/api/open/gallery');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as OpenListResponse<OpenGalleryItem>;
    expect(body.total).toBe(2);
    // hot：likeCount 降序（10 → 5）
    expect(body.items.map((item) => item.id)).toEqual([i2Id, i1Id]);
    expect(body.items[1]).toMatchObject({
      id: i1Id,
      title: '绘画作品',
      mediaType: 'PAINTING',
      imageWidth: 800,
      imageHeight: 600,
      tags: ['开放标签', '贺图'],
      likeCount: 5,
      uploader: { uid: USER_UID, nickname: '开放数据上传者', avatarUrl: 'https://img.test/avatar.png' },
    });
    expect(body.items[0].uploader).toBeNull();
    for (const secret of ['email', 'passwordHash', 'uploaderId', 'published', 'updatedAt']) {
      expect(res.body).not.toContain(secret);
    }
  });

  it('gallery 类型筛选与标签完整匹配（贺图不误命中贺图册）', async () => {
    const byType = await getData('/api/open/gallery', { mediaType: 'PAINTING' });
    expect(byType.statusCode, byType.body).toBe(200);
    expect((byType.json() as OpenListResponse<OpenGalleryItem>).items.map((item) => item.id)).toEqual([i1Id]);

    const byTag = await getData('/api/open/gallery', { tag: '贺图' });
    expect(byTag.statusCode, byTag.body).toBe(200);
    expect((byTag.json() as OpenListResponse<OpenGalleryItem>).items.map((item) => item.id)).toEqual([i1Id]);
  });

  it('gallery sort=latest 按创建时间倒序', async () => {
    const res = await getData('/api/open/gallery', { sort: 'latest' });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as OpenListResponse<OpenGalleryItem>).items.map((item) => item.id)).toEqual([i1Id, i2Id]);
  });

  it('非法参数返回 400', async () => {
    const cases: Array<[string, Record<string, string>]> = [
      ['/api/open/groups', { page: '0' }],
      ['/api/open/groups', { pageSize: '51' }],
      ['/api/open/groups', { q: 'x'.repeat(51) }],
      ['/api/open/groups', { regionCode: 'MARS' }],
      ['/api/open/groups', { type: 'BAD_TYPE' }],
      ['/api/open/sites', { tag: 'x'.repeat(31) }],
      ['/api/open/gallery', { mediaType: 'VIDEO' }],
      ['/api/open/gallery', { sort: 'top' }],
    ];
    for (const [url, query] of cases) {
      const res = await getData(url, query);
      expect(res.statusCode, `${url} ${JSON.stringify(query)}: ${res.body}`).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    }
  });

  it('三个端点缺少凭证均返回 401 UNAUTHORIZED', async () => {
    for (const url of ['/api/open/groups', '/api/open/sites', '/api/open/gallery']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, res.body).toBe(401);
      expect(res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    }
  });

  it('secret 错误或应用禁用返回 401 INVALID_CLIENT', async () => {
    const wrongSecret = await app.inject({
      method: 'GET',
      url: '/api/open/groups',
      headers: { 'x-client-id': mainApp.clientId, 'x-client-secret': '0'.repeat(64) },
    });
    expect(wrongSecret.statusCode).toBe(401);
    expect(wrongSecret.json()).toMatchObject({ error: { code: 'INVALID_CLIENT' } });

    const disabled = await getData('/api/open/groups', undefined, disabledApp);
    expect(disabled.statusCode).toBe(401);
    expect(disabled.json()).toMatchObject({ error: { code: 'INVALID_CLIENT' } });
  });

  it('按应用限流：120 次成功后第 121 次 429，且三端点共享额度', async () => {
    for (let i = 0; i < 120; i += 1) {
      const res = await getData('/api/open/groups', undefined, limiterApp);
      expect(res.statusCode, `第 ${i + 1} 次请求: ${res.body}`).toBe(200);
    }
    // 额度按应用共享：换端点仍被限流
    const limited = await getData('/api/open/sites', undefined, limiterApp);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: { code: 'OPEN_DATA_RATE_LIMIT' } });
  });
});
