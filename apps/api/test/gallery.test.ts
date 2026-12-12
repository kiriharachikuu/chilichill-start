import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { NOTIFICATION_TYPE_LABELS } from '@spaceport/shared';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';

// 画廊点赞 / 评论核心功能集成测试（fastify.inject，不占真实端口）
// 鉴权为 cookie JWT：authenticate 仅验签不查库，测试直接用 app.jwt.sign 签发 token

const TEST_EMAILS = ['gallery-a@test.dev', 'gallery-b@test.dev'];
const TEST_IMAGE_URL_PREFIX = '/test/gallery/';

interface TestUser {
  id: string;
  nickname: string;
}

let app: FastifyInstance;
let userA: TestUser;
let userB: TestUser;
let imageId: string; // 主测试图（点赞 + 评论）
let hiddenImageId: string; // 未发布图
let listImageId: string; // 列表冒烟测试图
let filterImageAId: string; // 筛选图：星空画（PAINTING，tags 星空/绘画）
let filterImageBId: string; // 筛选图：星空摄影（PHOTOGRAPHY，tags 星空）
let filterImageCId: string; // 筛选图：海边摄影（PHOTOGRAPHY，tags 海边，创建最晚）
let hiddenFilterImageId: string; // 未发布的星空图（筛选不应命中）

const auth = (user: TestUser) => ({
  headers: { cookie: `spaceport_token=${signToken(user)}` },
});

function signToken(user: TestUser) {
  return app.jwt.sign({ sub: user.id, role: 'USER', nickname: user.nickname });
}

async function likeCount(imageIdValue: string) {
  return prisma.galleryLike.count({ where: { imageId: imageIdValue } });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();

  // 幂等清理：删除本轮及历史遗留的测试数据
  await prisma.galleryLike.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryComment.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
  // CommentReport.reporterId 外键无级联，删用户前先清举报
  await prisma.commentReport.deleteMany({ where: { reporter: { email: { in: TEST_EMAILS } } } });
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });

  userA = await prisma.user.create({
    // uid 必填（非空才会被 toPublicUploader 序列化），900001+ 避开正式号段
    data: { email: 'gallery-a@test.dev', nickname: '测试甲', passwordHash: 'test-only', uid: 900001 },
    select: { id: true, nickname: true },
  });
  userB = await prisma.user.create({
    data: { email: 'gallery-b@test.dev', nickname: '测试乙', passwordHash: 'test-only', uid: 900002 },
    select: { id: true, nickname: true },
  });

  const image = await prisma.galleryImage.create({
    data: { imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`, title: '点赞评论主图', published: true },
    select: { id: true },
  });
  imageId = image.id;

  const hidden = await prisma.galleryImage.create({
    data: { imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`, title: '未发布图', published: false },
    select: { id: true },
  });
  hiddenImageId = hidden.id;

  const listImage = await prisma.galleryImage.create({
    data: { imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`, title: '列表冒烟图', published: true },
    select: { id: true },
  });
  listImageId = listImage.id;

  // 筛选 / 排序测试图：错开毫秒级创建时间，保证最新排序与热门同分 tie-break 断言稳定
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 15));
  const filterA = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title: '筛选星空画',
      description: '一片星海',
      tags: '["星空","绘画"]',
      mediaType: 'PAINTING',
      published: true,
    },
    select: { id: true },
  });
  filterImageAId = filterA.id;
  await sleep();

  const filterB = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title: '筛选星空摄影',
      tags: '["星空"]',
      mediaType: 'PHOTOGRAPHY',
      published: true,
    },
    select: { id: true },
  });
  filterImageBId = filterB.id;
  await sleep();

  const filterC = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title: '筛选海边摄影',
      tags: '["海边"]',
      mediaType: 'PHOTOGRAPHY',
      published: true,
    },
    select: { id: true },
  });
  filterImageCId = filterC.id;
  await sleep();

  const hiddenFilter = await prisma.galleryImage.create({
    data: {
      imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
      title: '筛选星空未发布',
      tags: '["星空"]',
      mediaType: 'PAINTING',
      published: false,
    },
    select: { id: true },
  });
  hiddenFilterImageId = hiddenFilter.id;
});

afterAll(async () => {
  await prisma.galleryLike.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryComment.deleteMany({ where: { image: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } } });
  await prisma.galleryImage.deleteMany({ where: { imageUrl: { startsWith: TEST_IMAGE_URL_PREFIX } } });
  await prisma.commentReport.deleteMany({ where: { reporter: { email: { in: TEST_EMAILS } } } });
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });
  await app.close();
  await prisma.$disconnect();
});

describe('画廊点赞 toggle', () => {
  it('未登录点赞返回 401', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like` });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    expect(await likeCount(imageId)).toBe(0);
  });

  it('首次点赞：liked=true 且计数为 1', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userA) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ imageId, liked: true, likeCount: 1 });
    expect(await likeCount(imageId)).toBe(1);
  });

  it('再次点赞（取消）：liked=false 且计数回落为 0', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userA) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ imageId, liked: false, likeCount: 0 });
    expect(await likeCount(imageId)).toBe(0);
  });

  it('并发双击只产生一条点赞记录（唯一约束兜底）', async () => {
    const [first, second] = await Promise.all([
      app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userA) }),
      app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userA) }),
    ]);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(first.json().likeCount).toBe(1);
    expect(await likeCount(imageId)).toBe(1);

    // 还原：取消点赞
    await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userA) });
  });

  it('多用户点赞计数独立：各赞一次计 2，甲取消后计 1', async () => {
    await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userA) });
    await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userB) });
    expect(await likeCount(imageId)).toBe(2);

    await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userA) });
    expect(await likeCount(imageId)).toBe(1);

    // 乙的点赞状态不受甲取消影响
    const detail = await app.inject({ method: 'GET', url: `/api/gallery/${imageId}`, ...auth(userB) });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().item).toMatchObject({ liked: true, likeCount: 1 });

    // 未登录视角不含用户态，仅计数
    const anon = await app.inject({ method: 'GET', url: `/api/gallery/${imageId}` });
    expect(anon.json().item).toMatchObject({ liked: false, likeCount: 1 });

    // 还原
    await app.inject({ method: 'POST', url: `/api/gallery/${imageId}/like`, ...auth(userB) });
  });

  it('未发布作品点赞返回 404', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/gallery/${hiddenImageId}/like`, ...auth(userA) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});

describe('画廊评论', () => {
  it('未登录提交评论返回 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/gallery/${imageId}/comments`,
      payload: { content: '想评论' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('空内容与超长内容返回 400', async () => {
    const empty = await app.inject({
      method: 'POST',
      url: `/api/gallery/${imageId}/comments`,
      ...auth(userA),
      payload: { content: '   ' },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const tooLong = await app.inject({
      method: 'POST',
      url: `/api/gallery/${imageId}/comments`,
      ...auth(userA),
      payload: { content: '好'.repeat(201) },
    });
    expect(tooLong.statusCode).toBe(400);
  });

  it('登录提交评论成功，返回评论项与最新计数', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/gallery/${imageId}/comments`,
      ...auth(userB),
      payload: { content: '太棒了，收藏了！' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.item).toMatchObject({ content: '太棒了，收藏了！' });
    expect(body.item.user).toMatchObject({ nickname: '测试乙' });
    expect(body.commentCount).toBe(1);

    const second = await app.inject({
      method: 'POST',
      url: `/api/gallery/${imageId}/comments`,
      ...auth(userA),
      payload: { content: '同好！' },
    });
    expect(second.statusCode, `第二次提交失败: ${second.body}`).toBe(200);
    expect(second.json().commentCount).toBe(2);
  });

  it('评论列表按时间倒序返回历史评论与总数', async () => {
    // 等待毫秒级时间戳错开，保证排序断言稳定
    await new Promise((resolve) => setTimeout(resolve, 15));
    const res = await app.inject({ method: 'GET', url: `/api/gallery/${imageId}/comments` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({ content: '同好！' });
    expect(body.items[0].user).toMatchObject({ nickname: '测试甲' });
    expect(body.items[1]).toMatchObject({ content: '太棒了，收藏了！' });
    expect(body.items[1].user).toMatchObject({ nickname: '测试乙' });
  });

  it('图片详情的 commentCount 与评论数同步', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/gallery/${imageId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().item.commentCount).toBe(2);
  });

  it('不存在的作品评论接口返回 404', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/gallery/not-exist/comments' });
    expect(list.statusCode).toBe(404);
    const create = await app.inject({
      method: 'POST',
      url: '/api/gallery/not-exist/comments',
      ...auth(userA),
      payload: { content: '占位' },
    });
    expect(create.statusCode).toBe(404);
  });

  it('未发布作品无法评论', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/gallery/${hiddenImageId}/comments`,
      ...auth(userA),
      payload: { content: '应该看不见我' },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('画廊列表与点赞状态回显', () => {
  it('未登录列表返回分页数据且 liked=false', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gallery', query: { page: '1', pageSize: '12' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(12);
    expect(body.hasMore).toBe(false);
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThanOrEqual(2);
    const target = body.items.find((item: { id: string }) => item.id === listImageId);
    expect(target).toBeTruthy();
    expect(target.liked).toBe(false);
  });

  it('登录用户列表回显自己的点赞状态', async () => {
    await app.inject({ method: 'POST', url: `/api/gallery/${listImageId}/like`, ...auth(userA) });
    const res = await app.inject({ method: 'GET', url: '/api/gallery', ...auth(userA) });
    const target = res.json().items.find((item: { id: string }) => item.id === listImageId);
    expect(target.liked).toBe(true);
    expect(target.likeCount).toBe(1);

    await app.inject({ method: 'POST', url: `/api/gallery/${listImageId}/like`, ...auth(userA) });
    const after = await app.inject({ method: 'GET', url: '/api/gallery', ...auth(userA) });
    const afterTarget = after.json().items.find((item: { id: string }) => item.id === listImageId);
    expect(afterTarget.liked).toBe(false);
  });
});

describe('画廊列表筛选与排序', () => {
  it('q 匹配标题与描述，未发布不出现', async () => {
    const byTitle = await app.inject({ method: 'GET', url: '/api/gallery', query: { q: '星空' } });
    expect(byTitle.statusCode).toBe(200);
    const titleBody = byTitle.json();
    expect(titleBody.total).toBe(2);
    const ids = titleBody.items.map((item: { id: string }) => item.id);
    expect(ids.sort()).toEqual([filterImageAId, filterImageBId].sort());
    expect(ids).not.toContain(hiddenFilterImageId);

    const byDescription = await app.inject({ method: 'GET', url: '/api/gallery', query: { q: '星海' } });
    expect(byDescription.json().total).toBe(1);
    expect(byDescription.json().items[0].id).toBe(filterImageAId);
  });

  it('tag 按完整标签精确匹配', async () => {
    const sky = await app.inject({ method: 'GET', url: '/api/gallery', query: { tag: '星空' } });
    expect(sky.statusCode).toBe(200);
    expect(sky.json().total).toBe(2);
    const ids = sky.json().items.map((item: { id: string }) => item.id);
    expect(ids.sort()).toEqual([filterImageAId, filterImageBId].sort());

    const sea = await app.inject({ method: 'GET', url: '/api/gallery', query: { tag: '海边' } });
    expect(sea.json().total).toBe(1);
    expect(sea.json().items[0].id).toBe(filterImageCId);
  });

  it('mediaType 按作品类型筛选', async () => {
    const photography = await app.inject({ method: 'GET', url: '/api/gallery', query: { mediaType: 'PHOTOGRAPHY' } });
    expect(photography.statusCode).toBe(200);
    expect(photography.json().total).toBe(2);
    const ids = photography.json().items.map((item: { id: string }) => item.id);
    expect(ids.sort()).toEqual([filterImageBId, filterImageCId].sort());

    const painting = await app.inject({ method: 'GET', url: '/api/gallery', query: { mediaType: 'PAINTING' } });
    expect(painting.json().total).toBe(1);
    expect(painting.json().items[0].id).toBe(filterImageAId);
  });

  it('q / tag / mediaType 组合筛选取交集', async () => {
    const qAndType = await app.inject({ method: 'GET', url: '/api/gallery', query: { q: '星空', mediaType: 'PAINTING' } });
    expect(qAndType.json().total).toBe(1);
    expect(qAndType.json().items[0].id).toBe(filterImageAId);

    const tagAndType = await app.inject({ method: 'GET', url: '/api/gallery', query: { tag: '星空', mediaType: 'PHOTOGRAPHY' } });
    expect(tagAndType.json().total).toBe(1);
    expect(tagAndType.json().items[0].id).toBe(filterImageBId);

    const qAndTag = await app.inject({ method: 'GET', url: '/api/gallery', query: { q: '星空', tag: '绘画' } });
    expect(qAndTag.json().total).toBe(1);
    expect(qAndTag.json().items[0].id).toBe(filterImageAId);
  });

  it('非法 sort / mediaType / 超长 q、tag 返回 400', async () => {
    const badSort = await app.inject({ method: 'GET', url: '/api/gallery', query: { sort: 'popular' } });
    expect(badSort.statusCode).toBe(400);
    expect(badSort.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const badType = await app.inject({ method: 'GET', url: '/api/gallery', query: { mediaType: 'VIDEO' } });
    expect(badType.statusCode).toBe(400);

    const longQ = await app.inject({ method: 'GET', url: '/api/gallery', query: { q: '词'.repeat(51) } });
    expect(longQ.statusCode).toBe(400);

    const longTag = await app.inject({ method: 'GET', url: '/api/gallery', query: { tag: '签'.repeat(31) } });
    expect(longTag.statusCode).toBe(400);
  });

  it('无参数默认最新排序（行为回归）', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gallery' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(35);
    expect(body.total).toBe(5);
    expect(body.hasMore).toBe(false);
    // 最新创建的已发布图排最前
    expect(body.items[0].id).toBe(filterImageCId);
  });

  it('空字符串参数视为未传，与无参数行为一致', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/gallery',
      query: { q: '', tag: '', mediaType: '', sort: '' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(5);
    expect(body.items[0].id).toBe(filterImageCId);
  });

  it('hot 按点赞数降序，同分按创建时间倒序', async () => {
    // 甲乙各赞 A（2 赞）；甲赞 B（1 赞）；乙赞 C（1 赞，创建更晚应排 B 前）
    await app.inject({ method: 'POST', url: `/api/gallery/${filterImageAId}/like`, ...auth(userA) });
    await app.inject({ method: 'POST', url: `/api/gallery/${filterImageAId}/like`, ...auth(userB) });
    await app.inject({ method: 'POST', url: `/api/gallery/${filterImageBId}/like`, ...auth(userA) });
    await app.inject({ method: 'POST', url: `/api/gallery/${filterImageCId}/like`, ...auth(userB) });

    const res = await app.inject({ method: 'GET', url: '/api/gallery', query: { sort: 'hot', q: '筛选' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([
      filterImageAId,
      filterImageCId,
      filterImageBId,
    ]);
    expect(body.items.map((item: { likeCount: number }) => item.likeCount)).toEqual([2, 1, 1]);
  });

  it('点赞 / 取消后冗余 likeCount 与点赞表记录数一致', async () => {
    // 上一用例写入后：A=2 B=1 C=1
    for (const id of [filterImageAId, filterImageBId, filterImageCId]) {
      const row = await prisma.galleryImage.findUnique({ where: { id }, select: { likeCount: true } });
      expect(row?.likeCount).toBe(await likeCount(id));
    }

    // 甲取消对 A 的点赞，冗余字段同步回落
    await app.inject({ method: 'POST', url: `/api/gallery/${filterImageAId}/like`, ...auth(userA) });
    const row = await prisma.galleryImage.findUnique({ where: { id: filterImageAId }, select: { likeCount: true } });
    expect(row?.likeCount).toBe(1);
    expect(row?.likeCount).toBe(await likeCount(filterImageAId));
  });
});

// ===== 互动站内通知与楼中楼（P0 方向二）=====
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

describe('画廊互动通知与楼中楼', () => {
  let notifyImageId: string; // userA 上传的作品（评论/点赞通知目标）
  let topCommentId: string; // 乙的顶层评论
  let selfTopCommentId: string; // 作者甲的顶层评论（自评不发通知）
  let replyToSelfId: string; // 乙对作者评论的回复
  let reportId: string; // 乙对作者评论的举报

  // 新图在本 describe 内创建，避免影响前面列表用例的 total 断言
  beforeAll(async () => {
    const image = await prisma.galleryImage.create({
      data: {
        imageUrl: `${TEST_IMAGE_URL_PREFIX}${randomUUID()}.jpg`,
        title: '通知测试图',
        published: true,
        uploaderId: userA.id,
      },
      select: { id: true },
    });
    notifyImageId = image.id;
  });

  const notifCount = (userId: string, type: string) =>
    prisma.notification.count({ where: { userId, type } });

  it('他人评论通知作品作者（COMMENT_RECEIVED）', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/gallery/${notifyImageId}/comments`,
      ...auth(userB),
      payload: { content: '画得真好' },
    });
    expect(res.statusCode, res.body).toBe(200);
    topCommentId = res.json().item.id;

    await waitFor(async () => (await notifCount(userA.id, 'COMMENT_RECEIVED')) === 1);
    const notification = await prisma.notification.findFirst({
      where: { userId: userA.id, type: 'COMMENT_RECEIVED' },
    });
    expect(notification).toMatchObject({
      title: NOTIFICATION_TYPE_LABELS.COMMENT_RECEIVED,
      content: '测试乙 评论了你的作品《通知测试图》：画得真好',
      linkUrl: `/gallery?focus=${notifyImageId}`,
      readAt: null,
    });
  });

  it('回复通知父评论作者（COMMENT_REPLY），触发者自己不收通知', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/gallery/${notifyImageId}/comments`,
      ...auth(userA),
      payload: { content: '谢谢支持', parentId: topCommentId },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().item.parentId).toBe(topCommentId);
    // commentCount 为作品维度全部评论数（含回复）
    expect(res.json().commentCount).toBe(2);

    await waitFor(async () => (await notifCount(userB.id, 'COMMENT_REPLY')) === 1);
    const notification = await prisma.notification.findFirst({
      where: { userId: userB.id, type: 'COMMENT_REPLY' },
    });
    expect(notification).toMatchObject({
      title: NOTIFICATION_TYPE_LABELS.COMMENT_REPLY,
      content: '测试甲 回复了你在《通知测试图》下的评论：谢谢支持',
      linkUrl: `/gallery?focus=${notifyImageId}`,
    });
    // 甲既是作品作者又是触发者：不给自己发 RECEIVED
    expect(await notifCount(userA.id, 'COMMENT_RECEIVED')).toBe(1);
  });

  it('同一人既是作者又被回复：只发一条 REPLY（覆盖 RECEIVED）；自评不发', async () => {
    const self = await app.inject({
      method: 'POST',
      url: `/api/gallery/${notifyImageId}/comments`,
      ...auth(userA),
      payload: { content: '作者自评' },
    });
    expect(self.statusCode, self.body).toBe(200);
    selfTopCommentId = self.json().item.id;
    await sleep(100);
    // 自评不新增任何通知
    expect(await notifCount(userA.id, 'COMMENT_RECEIVED')).toBe(1);

    const reply = await app.inject({
      method: 'POST',
      url: `/api/gallery/${notifyImageId}/comments`,
      ...auth(userB),
      payload: { content: '回复作者', parentId: selfTopCommentId },
    });
    expect(reply.statusCode, reply.body).toBe(200);
    replyToSelfId = reply.json().item.id;

    await waitFor(async () => (await notifCount(userA.id, 'COMMENT_REPLY')) === 1);
    await sleep(50);
    // REPLY 优先于 RECEIVED：作者只收到回复通知，不叠加评论通知
    expect(await notifCount(userA.id, 'COMMENT_RECEIVED')).toBe(1);
    const notification = await prisma.notification.findFirst({
      where: { userId: userA.id, type: 'COMMENT_REPLY' },
    });
    expect(notification?.content).toBe('测试乙 回复了你在《通知测试图》下的评论：回复作者');
  });

  it('回复校验：父不存在 / 跨作品 / 回复的回复均 400', async () => {
    const otherImageComment = await prisma.galleryComment.findFirst({
      where: { imageId },
      select: { id: true },
    });
    for (const parentId of ['not-exist', otherImageComment!.id, replyToSelfId]) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/gallery/${notifyImageId}/comments`,
        ...auth(userB),
        payload: { content: '非法回复', parentId },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    }
  });

  it('评论列表契约：顶层分页 + replies 升序 + replyCount；commentCount 含回复', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/gallery/${notifyImageId}/comments` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // total 只计顶层评论（2 条），回复不占分页位
    expect(body.total).toBe(2);
    expect(body.items).toHaveLength(2);
    // 顶层按时间倒序：作者自评创建更晚排最前
    expect(body.items[0].id).toBe(selfTopCommentId);
    expect(body.items[1].id).toBe(topCommentId);
    for (const item of body.items) {
      expect(item.parentId).toBeNull();
      expect(Array.isArray(item.replies)).toBe(true);
      expect(item.replies).toHaveLength(1);
      expect(item.replyCount).toBe(1);
    }
    expect(body.items[1].replies[0]).toMatchObject({ content: '谢谢支持', parentId: topCommentId });
    expect(body.items[0].replies[0]).toMatchObject({ content: '回复作者', parentId: selfTopCommentId });

    // 作品维度 commentCount 含回复：2 顶层 + 2 回复
    const detail = await app.inject({ method: 'GET', url: `/api/gallery/${notifyImageId}` });
    expect(detail.json().item.commentCount).toBe(4);
  });

  it('点赞通知：自赞不发；取消不发；未读去重聚合；已读后新建', async () => {
    // 自赞不产生通知
    await app.inject({ method: 'POST', url: `/api/gallery/${notifyImageId}/like`, ...auth(userA) });
    await sleep(100);
    expect(await notifCount(userA.id, 'LIKE_RECEIVED')).toBe(0);

    // 乙首次点赞 → 作者收到 1 条
    await app.inject({ method: 'POST', url: `/api/gallery/${notifyImageId}/like`, ...auth(userB) });
    await waitFor(async () => (await notifCount(userA.id, 'LIKE_RECEIVED')) === 1);
    const first = await prisma.notification.findFirst({
      where: { userId: userA.id, type: 'LIKE_RECEIVED' },
    });
    expect(first).toMatchObject({
      title: NOTIFICATION_TYPE_LABELS.LIKE_RECEIVED,
      content: '测试乙 赞了你的作品《通知测试图》',
      linkUrl: `/gallery?focus=${notifyImageId}`,
    });

    // 取消点赞不发通知，也不撤下已有通知
    await app.inject({ method: 'POST', url: `/api/gallery/${notifyImageId}/like`, ...auth(userB) });
    await sleep(100);
    expect(await notifCount(userA.id, 'LIKE_RECEIVED')).toBe(1);

    // 再次点赞：命中未读去重，只更新聚合文案不新增
    await app.inject({ method: 'POST', url: `/api/gallery/${notifyImageId}/like`, ...auth(userB) });
    await waitFor(async () => {
      const row = await prisma.notification.findFirst({
        where: { userId: userA.id, type: 'LIKE_RECEIVED' },
      });
      return row?.content === '测试乙 等赞了你的作品《通知测试图》';
    });
    expect(await notifCount(userA.id, 'LIKE_RECEIVED')).toBe(1);

    // 标记已读后取消再点赞 → 新建通知
    await prisma.notification.updateMany({
      where: { userId: userA.id, type: 'LIKE_RECEIVED', readAt: null },
      data: { readAt: new Date() },
    });
    await app.inject({ method: 'POST', url: `/api/gallery/${notifyImageId}/like`, ...auth(userB) });
    await app.inject({ method: 'POST', url: `/api/gallery/${notifyImageId}/like`, ...auth(userB) });
    await waitFor(async () => (await notifCount(userA.id, 'LIKE_RECEIVED')) === 2);
  });

  it('举报约束：不能举报自己 400；重复举报 409', async () => {
    const selfReport = await app.inject({
      method: 'POST',
      url: `/api/gallery/comments/${selfTopCommentId}/report`,
      ...auth(userA),
      payload: { reason: '举报自己的评论' },
    });
    expect(selfReport.statusCode).toBe(400);

    const report = await app.inject({
      method: 'POST',
      url: `/api/gallery/comments/${selfTopCommentId}/report`,
      ...auth(userB),
      payload: { reason: '测试举报原因' },
    });
    expect(report.statusCode, report.body).toBe(200);
    expect(report.json().item.status).toBe('PENDING');
    reportId = report.json().item.id;

    const duplicate = await app.inject({
      method: 'POST',
      url: `/api/gallery/comments/${selfTopCommentId}/report`,
      ...auth(userB),
      payload: { reason: '再次举报试试' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('删除评论：非本人 403；本人删顶层级联删回复且举报转 RESOLVED', async () => {
    const forbidden = await app.inject({
      method: 'DELETE',
      url: `/api/gallery/comments/${selfTopCommentId}`,
      ...auth(userB),
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/gallery/comments/${selfTopCommentId}`,
      ...auth(userA),
    });
    expect(res.statusCode, res.body).toBe(200);
    // 4 条评论删掉顶层及其回复后剩 2（乙的顶层 + 甲的回复）
    expect(res.json().commentCount).toBe(2);
    expect(
      await prisma.galleryComment.count({ where: { id: { in: [selfTopCommentId, replyToSelfId] } } }),
    ).toBe(0);

    // 被删评论上的待处理举报标记已处理
    const report = await prisma.commentReport.findUnique({ where: { id: reportId } });
    expect(report).toMatchObject({ status: 'RESOLVED' });
    expect(report?.handledAt).toBeTruthy();
  });

  it('禁言用户评论与回复均 403 ACCOUNT_MUTED', async () => {
    const penalty = await prisma.penalty.create({
      data: {
        userId: userB.id,
        type: 'MUTE',
        durationDays: 1,
        endsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        reason: '测试禁言',
      },
      select: { id: true },
    });
    try {
      const comment = await app.inject({
        method: 'POST',
        url: `/api/gallery/${notifyImageId}/comments`,
        ...auth(userB),
        payload: { content: '禁言期间发言' },
      });
      expect(comment.statusCode).toBe(403);
      expect(comment.json()).toMatchObject({ error: { code: 'ACCOUNT_MUTED' } });

      const reply = await app.inject({
        method: 'POST',
        url: `/api/gallery/${notifyImageId}/comments`,
        ...auth(userB),
        payload: { content: '禁言期间回复', parentId: topCommentId },
      });
      expect(reply.statusCode).toBe(403);
      expect(reply.json()).toMatchObject({ error: { code: 'ACCOUNT_MUTED' } });
    } finally {
      await prisma.penalty.delete({ where: { id: penalty.id } });
    }
  });
});
