import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { prisma } from '../src/prisma';
import {
  createNotification,
  notifySubmissionReviewedInBackground,
} from '../src/services/notify';
import { setMailTransport, type MailMessage } from '../src/services/mail/mailer';
import { invalidateMailSettingsCache, saveStoredMailSettings } from '../src/services/mail/settings';
import {
  invalidateNotificationSettingsCache,
  saveStoredNotificationSettings,
} from '../src/services/notification-settings';
import {
  invalidateQQBotSettingsCache,
  saveStoredQQBotSettings,
} from '../src/services/qq-bot/settings';

// 站内通知中心集成测试：
// - 通知路由（未读数 / 全部已读幂等 / unreadOnly 过滤 / 本人已读 / 序列化契约）
// - createNotification 服务规则（自触发跳过 / LIKE 未读去重 / 已读后新建 / 包装吞异常）
// - 审核结果邮件（默认关闭零发送；开启且邮件已配置才追发；绝对 / 相对链接口径）
// - 管理端通知设置 GET / PUT
// 邮件通过 setMailTransport 注入内存捕获，不发真实请求；设置项测试后全部还原。

const TEST_EMAILS = ['notif-a@test.dev', 'notif-b@test.dev', 'notif-admin@test.dev'];

interface TestUser {
  id: string;
  nickname: string;
  role: string;
  email: string;
}

let app: FastifyInstance;
let userA: TestUser;
let userB: TestUser;
let admin: TestUser;

const auth = (user: TestUser) => ({
  headers: { cookie: `spaceport_token=${app.jwt.sign({ sub: user.id, role: user.role, nickname: user.nickname })}` },
});

function mockLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as FastifyBaseLogger;
}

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

async function cleanupSettings() {
  await prisma.systemSetting.deleteMany({ where: { key: { in: ['mail', 'notification', 'qq-bot'] } } });
  invalidateMailSettingsCache();
  invalidateNotificationSettingsCache();
  invalidateQQBotSettingsCache();
  setMailTransport(null);
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await cleanupSettings();

  // 幂等清理：先删通知（外键），再删历史遗留测试用户
  const stale = await prisma.user.findMany({ where: { email: { in: TEST_EMAILS } }, select: { id: true } });
  const staleIds = stale.map((row) => row.id);
  if (staleIds.length > 0) {
    await prisma.notification.deleteMany({ where: { userId: { in: staleIds } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });

  userA = await prisma.user.create({
    // uid 900041+ 避开正式号段与其他测试文件占用
    data: { email: 'notif-a@test.dev', nickname: '通知甲', passwordHash: 'test-only', uid: 900041 },
    select: { id: true, nickname: true, role: true, email: true },
  });
  userB = await prisma.user.create({
    data: { email: 'notif-b@test.dev', nickname: '通知乙', passwordHash: 'test-only', uid: 900042 },
    select: { id: true, nickname: true, role: true, email: true },
  });
  admin = await prisma.user.create({
    data: { email: 'notif-admin@test.dev', nickname: '通知管理员', passwordHash: 'test-only', uid: 900043, role: 'ADMIN' },
    select: { id: true, nickname: true, role: true, email: true },
  });
});

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { userId: { in: [userA.id, userB.id, admin.id] } } });
  await prisma.user.deleteMany({ where: { email: { in: TEST_EMAILS } } });
  await cleanupSettings();
  await app.close();
  await prisma.$disconnect();
});

describe('通知路由', () => {
  let firstId: string; // 最早一条（linkUrl 为 null，验证序列化兜底）
  let secondId: string;

  beforeAll(async () => {
    // 显式错开 createdAt，保证倒序断言稳定
    const now = Date.now();
    const first = await prisma.notification.create({
      data: {
        userId: userA.id,
        type: 'PENALTY',
        title: '处罚通知',
        content: '你收到一次警告',
        linkUrl: null,
        createdAt: new Date(now - 3000),
      },
    });
    firstId = first.id;
    const second = await prisma.notification.create({
      data: {
        userId: userA.id,
        type: 'LIKE_RECEIVED',
        title: '收到点赞',
        content: '通知乙 赞了你的作品《测试》',
        linkUrl: '/gallery?focus=seed-image',
        createdAt: new Date(now - 2000),
      },
    });
    secondId = second.id;
    await prisma.notification.create({
      data: {
        userId: userA.id,
        type: 'COMMENT_RECEIVED',
        title: '收到评论',
        content: '通知乙 评论了你的作品《测试》：好看',
        linkUrl: '/gallery?focus=seed-image',
        createdAt: new Date(now - 1000),
      },
    });
  });

  it('未登录访问通知接口返回 401', async () => {
    const count = await app.inject({ method: 'GET', url: '/api/users/me/notifications/unread-count' });
    expect(count.statusCode).toBe(401);
    const list = await app.inject({ method: 'GET', url: '/api/users/me/notifications' });
    expect(list.statusCode).toBe(401);
    const readAll = await app.inject({ method: 'POST', url: '/api/users/me/notifications/read-all' });
    expect(readAll.statusCode).toBe(401);
  });

  it('未读数只统计本人未读通知', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users/me/notifications/unread-count', ...auth(userA) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ count: 3 });

    const resB = await app.inject({ method: 'GET', url: '/api/users/me/notifications/unread-count', ...auth(userB) });
    expect(resB.json()).toEqual({ count: 0 });
  });

  it('标记单条已读仅限本人：他人 404，本人 success 且未读数减少', async () => {
    const other = await app.inject({
      method: 'POST',
      url: `/api/users/me/notifications/${firstId}/read`,
      ...auth(userB),
    });
    expect(other.statusCode).toBe(404);
    expect(other.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });

    const missing = await app.inject({
      method: 'POST',
      url: '/api/users/me/notifications/not-exist/read',
      ...auth(userA),
    });
    expect(missing.statusCode).toBe(404);

    const res = await app.inject({
      method: 'POST',
      url: `/api/users/me/notifications/${firstId}/read`,
      ...auth(userA),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true });

    const count = await app.inject({ method: 'GET', url: '/api/users/me/notifications/unread-count', ...auth(userA) });
    expect(count.json()).toEqual({ count: 2 });
  });

  it('read-all 幂等：首次 updated=2，重复调用 updated=0', async () => {
    const first = await app.inject({ method: 'POST', url: '/api/users/me/notifications/read-all', ...auth(userA) });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ updated: 2 });

    const second = await app.inject({ method: 'POST', url: '/api/users/me/notifications/read-all', ...auth(userA) });
    expect(second.json()).toEqual({ updated: 0 });

    const count = await app.inject({ method: 'GET', url: '/api/users/me/notifications/unread-count', ...auth(userA) });
    expect(count.json()).toEqual({ count: 0 });
  });

  it('unreadOnly 过滤生效，非法值返回 400', async () => {
    // 新增一条未读，此时甲共 4 条通知（3 已读 + 1 未读）
    await prisma.notification.create({
      data: { userId: userA.id, type: 'BADGE_GRANTED', title: '获得勋章', content: '恭喜获得勋章「测试」', linkUrl: null },
    });

    const unread = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { unreadOnly: 'true' },
      ...auth(userA),
    });
    expect(unread.statusCode).toBe(200);
    expect(unread.json().total).toBe(1);
    expect(unread.json().items[0]).toMatchObject({ type: 'BADGE_GRANTED', readAt: null });

    const all = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { unreadOnly: 'false' },
      ...auth(userA),
    });
    expect(all.json().total).toBe(4);

    const bad = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { unreadOnly: 'yes' },
      ...auth(userA),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('列表序列化契约：倒序分页、linkUrl null 兜底、时间为 ISO 字符串', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { page: '1', pageSize: '2' },
      ...auth(userA),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ total: 4, page: 1, pageSize: 2 });
    expect(body.items).toHaveLength(2);
    // 倒序：最新的 BADGE_GRANTED 在前
    expect(body.items[0].type).toBe('BADGE_GRANTED');
    expect(body.items[0].linkUrl).toBeNull();
    expect(new Date(body.items[0].createdAt).toISOString()).toBe(body.items[0].createdAt);

    const lastPage = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { page: '2', pageSize: '2' },
      ...auth(userA),
    });
    const items = lastPage.json().items as { id: string; linkUrl: string | null; readAt: string | null }[];
    expect(items.map((item) => item.id)).toEqual([secondId, firstId]);
    expect(items[1].linkUrl).toBeNull();
    expect(items[1].readAt).toEqual(expect.any(String));

    // 默认 pageSize=10
    const defaults = await app.inject({ method: 'GET', url: '/api/users/me/notifications', ...auth(userA) });
    expect(defaults.json()).toMatchObject({ page: 1, pageSize: 10 });
  });

  it('category 分组筛选：点赞/评论/动态/系统各自命中，可与 unreadOnly 组合，非法分组 400', async () => {
    // 追加社交通知与评论回复（此时甲已有 3 条已读 + BADGE_GRANTED 未读）
    await prisma.notification.create({
      data: {
        userId: userA.id,
        type: 'FOLLOW_RECEIVED',
        title: '新增关注',
        content: '通知乙 关注了你',
        linkUrl: '/space/900042',
      },
    });
    await prisma.notification.create({
      data: {
        userId: userA.id,
        type: 'COMMENT_REPLY',
        title: '评论被回复',
        content: '通知乙 回复了你的评论：收到',
        linkUrl: '/gallery?focus=seed-image',
      },
    });

    const cases: [string, number][] = [
      ['LIKE', 1],
      ['COMMENT', 2],
      ['SOCIAL', 1],
      ['SYSTEM', 2],
    ];
    for (const [category, total] of cases) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users/me/notifications',
        query: { category },
        ...auth(userA),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().total, `category=${category}`).toBe(total);
    }

    // 分组与 unreadOnly 组合：系统组仅 BADGE_GRANTED 未读，评论组仅 COMMENT_REPLY 未读
    const systemUnread = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { category: 'SYSTEM', unreadOnly: 'true' },
      ...auth(userA),
    });
    expect(systemUnread.json().total).toBe(1);
    expect(systemUnread.json().items[0].type).toBe('BADGE_GRANTED');

    const commentUnread = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { category: 'COMMENT', unreadOnly: 'true' },
      ...auth(userA),
    });
    expect(commentUnread.json().total).toBe(1);
    expect(commentUnread.json().items[0].type).toBe('COMMENT_REPLY');

    const bad = await app.inject({
      method: 'GET',
      url: '/api/users/me/notifications',
      query: { category: 'FOLLOW' },
      ...auth(userA),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });
});

describe('createNotification 服务规则', () => {
  const linkUrl = '/gallery?focus=unit-test';

  it('触发者与接收者相同时跳过（自赞 / 自评不产生通知）', async () => {
    const before = await prisma.notification.count({ where: { userId: userA.id } });
    await createNotification({
      userId: userA.id,
      actorId: userA.id,
      type: 'LIKE_RECEIVED',
      content: '自己赞了自己',
      linkUrl,
    });
    expect(await prisma.notification.count({ where: { userId: userA.id } })).toBe(before);
  });

  it('LIKE_RECEIVED 未读去重：命中同 linkUrl 未读通知时更新聚合文案，不新增', async () => {
    await createNotification({
      userId: userA.id,
      actorId: userB.id,
      type: 'LIKE_RECEIVED',
      content: '通知乙 赞了你的作品《测试》',
      linkUrl,
    });
    const first = await prisma.notification.findFirst({ where: { userId: userA.id, linkUrl } });
    expect(first).toBeTruthy();

    await sleep(15); // 错开毫秒级时间戳，保证 createdAt 更新可断言
    await createNotification({
      userId: userA.id,
      actorId: admin.id,
      type: 'LIKE_RECEIVED',
      content: '通知管理员 赞了你的作品《测试》',
      aggregateContent: '通知管理员 等赞了你的作品《测试》',
      linkUrl,
    });
    const rows = await prisma.notification.findMany({ where: { userId: userA.id, linkUrl } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(first!.id);
    expect(rows[0]!.content).toBe('通知管理员 等赞了你的作品《测试》');
    expect(rows[0]!.createdAt.getTime()).toBeGreaterThan(first!.createdAt.getTime());
    // title 取类型文案
    expect(rows[0]!.title).toBe('收到点赞');
  });

  it('已读后再收到点赞则新建通知', async () => {
    await prisma.notification.updateMany({
      where: { userId: userA.id, linkUrl },
      data: { readAt: new Date() },
    });
    await createNotification({
      userId: userA.id,
      actorId: userB.id,
      type: 'LIKE_RECEIVED',
      content: '通知乙 赞了你的作品《测试》',
      linkUrl,
    });
    const rows = await prisma.notification.findMany({ where: { userId: userA.id, linkUrl } });
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.readAt === null)).toHaveLength(1);
  });

  it('background 包装吞异常：接收者不存在（外键失败）仅记日志不抛出', async () => {
    const log = mockLogger();
    expect(() =>
      notifySubmissionReviewedInBackground(
        {
          submitterId: 'user-not-exist',
          reviewerId: userB.id,
          approved: true,
          entityType: 'GALLERY',
          title: '不存在用户的投稿',
          targetId: 'img-x',
        },
        log,
      ),
    ).not.toThrow();
    await waitFor(() => (log.error as ReturnType<typeof vi.fn>).mock.calls.length > 0);
    expect((log.error as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe('审核结果通知发送失败');
    expect(await prisma.notification.count({ where: { userId: 'user-not-exist' } })).toBe(0);
  });
});

describe('审核结果邮件（默认关闭，开启且邮件已配置才追发）', () => {
  const sent: MailMessage[] = [];

  beforeAll(() => {
    // 内存捕获传输：不发真实请求
    setMailTransport({
      name: 'memory',
      send: async (message) => {
        sent.push(message);
        return { messageId: `mem-${sent.length}` };
      },
    });
  });

  it('默认关闭：只写站内通知，零邮件发送', async () => {
    const log = mockLogger();
    notifySubmissionReviewedInBackground(
      {
        submitterId: userA.id,
        reviewerId: admin.id,
        approved: true,
        entityType: 'GALLERY',
        title: '邮件默认关闭测试',
        targetId: 'img-mail-off',
      },
      log,
    );
    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: userA.id, type: 'SUBMISSION_APPROVED' } })) > 0,
    );
    await sleep(50); // 留出后台邮件分支执行窗口，确认零发送
    expect(sent).toHaveLength(0);
  });

  it('开启且邮件已配置：驳回追发结果邮件，含驳回原因与相对链接', async () => {
    await saveStoredMailSettings({ apiKey: 're_test_key', from: 'noreply@test.dev', fromName: '测试站', replyTo: null });
    await saveStoredNotificationSettings({ reviewResultMailEnabled: true });

    const log = mockLogger();
    notifySubmissionReviewedInBackground(
      {
        submitterId: userA.id,
        reviewerId: admin.id,
        approved: false,
        entityType: 'GROUP',
        title: '邮件驳回测试',
        reviewNote: '资料不完整',
      },
      log,
    );
    await waitFor(() => sent.length === 1);
    const message = sent[0]!;
    expect(message.to).toBe(userA.email);
    expect(message.subject).toContain('未通过');
    expect(message.text).toContain('邮件驳回测试');
    expect(message.text).toContain('驳回原因：资料不完整');
    // 未配置站点域名：邮件内为站内相对路径
    expect(message.text).toContain('查看详情：/me?tab=submissions');
    expect(message.html).toContain('/me?tab=submissions');

    // 站内驳回通知同样落库
    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: userA.id, type: 'SUBMISSION_REJECTED' } })) > 0,
    );
  });

  it('配置站点域名后：通过邮件使用绝对链接（focus 跳转）', async () => {
    await saveStoredQQBotSettings({
      appId: '',
      appSecret: '',
      groupOpenId: null,
      channelId: null,
      enabled: false,
      notify: { submission: false, report: false, dailyReport: false, newGroup: false, newSite: false },
      dailyReportTime: '10:00',
      siteBaseUrl: 'https://chilichill.test/',
    });

    notifySubmissionReviewedInBackground(
      {
        submitterId: userA.id,
        reviewerId: admin.id,
        approved: true,
        entityType: 'GALLERY',
        title: '邮件绝对链接测试',
        targetId: 'img-mail-abs',
      },
      mockLogger(),
    );
    await waitFor(() => sent.length === 2);
    const message = sent[1]!;
    expect(message.subject).toContain('已通过');
    // 域名尾部斜杠去重后拼接 focus 链接
    expect(message.text).toContain('查看详情：https://chilichill.test/gallery?focus=img-mail-abs');
  });

  it('关闭开关后（邮件仍已配置）：不再追发', async () => {
    await saveStoredNotificationSettings({ reviewResultMailEnabled: false });
    const before = await prisma.notification.count({ where: { userId: userA.id, type: 'SUBMISSION_APPROVED' } });
    notifySubmissionReviewedInBackground(
      {
        submitterId: userA.id,
        reviewerId: admin.id,
        approved: true,
        entityType: 'GALLERY',
        title: '邮件开关关闭测试',
        targetId: 'img-mail-off-2',
      },
      mockLogger(),
    );
    await waitFor(async () =>
      (await prisma.notification.count({ where: { userId: userA.id, type: 'SUBMISSION_APPROVED' } })) > before,
    );
    await sleep(50);
    expect(sent).toHaveLength(2);
  });
});

describe('管理端通知设置', () => {
  it('未登录 401，普通用户 403', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/admin/settings/notification' });
    expect(anon.statusCode).toBe(401);
    const user = await app.inject({ method: 'GET', url: '/api/admin/settings/notification', ...auth(userA) });
    expect(user.statusCode).toBe(403);
    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings/notification',
      ...auth(userA),
      payload: { reviewResultMailEnabled: true },
    });
    expect(put.statusCode).toBe(403);
  });

  it('管理员 GET / PUT 往返生效，非法 body 返回 400', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/admin/settings/notification', ...auth(admin) });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ item: { reviewResultMailEnabled: false } });

    const updated = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings/notification',
      ...auth(admin),
      payload: { reviewResultMailEnabled: true },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toEqual({ item: { reviewResultMailEnabled: true } });

    const after = await app.inject({ method: 'GET', url: '/api/admin/settings/notification', ...auth(admin) });
    expect(after.json()).toEqual({ item: { reviewResultMailEnabled: true } });

    const missing = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings/notification',
      ...auth(admin),
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const badType = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings/notification',
      ...auth(admin),
      payload: { reviewResultMailEnabled: 'yes' },
    });
    expect(badType.statusCode).toBe(400);
  });
});
